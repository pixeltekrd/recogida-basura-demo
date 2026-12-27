// Demo estática: sustituye al servidor dentro del navegador. Los datos son ficticios
// y se guardan solo en este navegador. No se usa en la instalación real.
import { createRouter } from './routing.js';
import { pointAt } from './geo.js';

const STORAGE = 'basura-demo-v4';
const SPEED = 9;
const CENTER = [19.56378, -70.87582];
const TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const WASTE = ['Domésticos', 'Orgánicos', 'Reciclables', 'Comerciales', 'Escombros', 'Poda y voluminosos'];
const PIN = '123456';
const PASSWORD = 'demo-admin';
const SEEDS = [
  { name: 'Ruta 1', wasteType: 'Domésticos', color: '#1769aa', startTime: '07:00', days: [1, 3, 5], shape: [[0, 0], [1.5, 2], [4, 2.5], [5, 0], [4, -2.5], [1.5, -3]] },
  { name: 'Ruta 2', wasteType: 'Reciclables', color: '#b8560b', startTime: '08:30', days: [2, 4, 6], shape: [[-1.5, 1], [-2.5, 3.5], [-5, 4], [-6, 1], [-4.5, -2]] },
  { name: 'Ruta 3', wasteType: 'Orgánicos', color: '#6a3d9a', startTime: '09:00', days: [0, 1, 2, 3, 4, 5, 6], shape: [[2, -4], [4, -5], [6, -7], [5, -9.5], [3, -10], [1, -9], [-0.5, -7], [0.5, -5]] },
];

const realFetch = window.fetch.bind(window);
const plan = createRouter('https://router.project-osrm.org', realFetch);
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
let db;

const save = () => localStorage.setItem(STORAGE, JSON.stringify(db));
function load() {
  const raw = localStorage.getItem(STORAGE);
  if (raw) db = JSON.parse(raw);
  return Boolean(raw);
}

async function buildRoute(body, id, snapStops) {
  const p = await plan(body.stops.map((s) => [s.lat, s.lng]));
  return {
    id,
    name: body.name,
    wasteType: body.wasteType,
    color: body.color,
    days: body.days,
    startTime: body.startTime,
    geometry: p.geometry,
    steps: p.steps,
    distance: p.offsets.at(-1),
    snapped: p.snapped,
    lastEndedAt: null,
    stops: body.stops.map((s, i) => {
      const [lat, lng] = snapStops ? pointAt(p.geometry, p.offsets[i]) : [s.lat, s.lng];
      return { seq: i + 1, name: s.name, lat, lng, offset: p.offsets[i] };
    }),
  };
}

async function seed() {
  // De una en una: el servicio público de calles rechaza las peticiones simultáneas.
  const routes = [];
  for (const { shape, ...r } of SEEDS) {
    routes.push(await buildRoute({
      ...r, stops: shape.map(([y, x], n) => ({ name: `${r.name}, punto ${n + 1}`, lat: CENTER[0] + y / 1000, lng: CENTER[1] + x / 1000 })),
    }, routes.length + 1, true));
  }
  const now = Date.now();
  db = {
    nextId: 100,
    routes,
    trucks: [1, 2, 3, 4].map((n) => ({
      id: n, code: `C${n}`, name: `Camión ${n}`, imei: `35000000000000${n}`, pin: PIN,
      faultAt: n === 4 ? now - 86_400_000 : null, faultNote: n === 4 ? 'Falla de motor' : null,
    })),
    trips: [1, 2].map((n) => ({ id: n, routeId: n, truckId: n, startedAt: now - n * 25_000, auto: true })),
    history: [],
    session: null,
  };
  save();
}

// Si la primera vez no hubo calles, se piden de nuevo: sin ellas no hay giros que anunciar.
async function retryStreets() {
  for (const { id } of db.routes.filter((r) => !r.snapped)) {
    const route = await buildRoute(db.routes.find((r) => r.id === id), id, true);
    if (!route.snapped) return;
    load();
    db.routes = db.routes.map((r) => (r.id === id ? { ...route, lastEndedAt: r.lastEndedAt } : r));
    for (const trip of db.trips) if (trip.routeId === id) trip.startedAt = Date.now();
    save();
  }
}

const ready = load() ? retryStreets() : seed();

// La posición depende solo de la hora: todas las pestañas ven lo mismo.
function view(trip) {
  const now = Date.now();
  const route = db.routes.find((r) => r.id === trip.routeId);
  const truck = db.trucks.find((t) => t.id === trip.truckId);
  const progress = Math.min(route.distance, (now - trip.startedAt) / 1000 * SPEED);
  const [lat, lng] = pointAt(route.geometry, progress);
  return {
    id: trip.id,
    truckId: truck.id,
    routeId: route.id,
    routeName: route.name,
    color: route.color,
    truckName: truck.name,
    startedAt: trip.startedAt,
    progress,
    position: { ts: now, lat, lng, speed: SPEED * 3.6, heading: 0 },
    stale: false,
    offRoute: false,
    stops: route.stops.map(({ offset, ...s }) => {
      const status = progress >= offset ? 'done' : 'pending';
      return {
        ...s,
        status,
        resolvedAt: status === 'pending' ? null : trip.startedAt + offset / SPEED * 1000,
        eta: status === 'pending' ? now + Math.max(0, offset - progress) / SPEED * 1000 : null,
      };
    }),
  };
}

function finish(trip) {
  const v = view(trip);
  const count = (status) => v.stops.filter((s) => s.status === status).length;
  db.history.unshift({
    id: trip.id, route: v.routeName, truck: v.truckName, startedAt: trip.startedAt, endedAt: Date.now(),
    total: v.stops.length, done: count('done'), skipped: count('skipped'),
  });
  db.history.length = Math.min(db.history.length, 50);
  db.routes.find((r) => r.id === trip.routeId).lastEndedAt = Date.now();
  db.trips = db.trips.filter((t) => t !== trip);
}

function live() {
  load();
  let changed = false;
  for (const trip of [...db.trips]) {
    const v = view(trip);
    const abandoned = v.progress >= db.routes.find((r) => r.id === trip.routeId).distance
      && Date.now() - trip.startedAt > 30 * 60_000;
    if (!abandoned && v.stops.some((s) => s.status === 'pending')) continue;
    finish(trip);
    if (trip.auto) db.trips.push({ ...trip, id: db.nextId++, startedAt: Date.now() });
    changed = true;
  }
  if (changed) save();
  return db.trips.map(view);
}

const publicRoute = ({ steps, ...r }) => ({ ...r, stops: r.stops.map(({ offset, ...s }) => s) });
const need = (role) => (db.session?.role === role ? db.session : fail(401, 'Inicie sesión'));
const ownTrip = () => db.trips.find((t) => t.truckId === need('driver').id) ?? fail(409, 'No hay ningún recorrido en curso');
const idle = (id) => { if (db.trips.some((t) => t.routeId === id)) fail(409, 'La ruta tiene un recorrido en curso'); };

function checkTruck(b, current) {
  if (!b.code?.trim() || !b.name?.trim()) fail(400, 'Escriba el código y el nombre');
  if (b.imei && !/^\d{15}$/.test(b.imei)) fail(400, 'El IMEI debe tener 15 dígitos');
  if ((b.pin || !current) && !/^\d{6,10}$/.test(b.pin ?? '')) fail(400, 'El PIN debe tener entre 6 y 10 dígitos');
  if (db.trucks.some((t) => t !== current && (t.code.toLowerCase() === b.code.trim().toLowerCase() || (b.imei && t.imei === b.imei)))) {
    fail(409, 'El código o el IMEI ya está en uso');
  }
  return { code: b.code.trim(), name: b.name.trim(), imei: b.imei || null, pin: b.pin || current?.pin };
}

const handlers = [
  ['GET', /^\/config$/, () => ({ center: CENTER, municipality: 'Villa Bisonó (Navarrete), Rep. Dom.', tileUrl: TILES, wasteTypes: WASTE })],
  ['GET', /^\/public\/routes$/, () => db.routes.map(publicRoute)],
  ['POST', /^\/admin\/login$/, (b) => {
    if (b.password !== PASSWORD) fail(401, 'Datos de acceso incorrectos');
    db.session = { role: 'admin' };
  }],
  ['POST', /^\/driver\/login$/, (b) => {
    const truck = db.trucks.find((t) => t.code.toLowerCase() === b.code.trim().toLowerCase() && t.pin === b.pin);
    if (!truck) fail(401, 'Datos de acceso incorrectos');
    db.session = { role: 'driver', id: truck.id };
  }],
  ['POST', /^\/logout$/, () => { db.session = null; }],
  ['GET', /^\/driver\/me$/, () => {
    const { id } = need('driver');
    const truck = db.trucks.find((t) => t.id === id) ?? fail(401, 'Inicie sesión');
    return { code: truck.code, name: truck.name, usesPhone: false };
  }],
  ['GET', /^\/driver\/routes\/(\d+)$/, (b, id) => db.routes.find((r) => r.id === id) ?? fail(404, 'Ruta no encontrada')],
  ['POST', /^\/driver\/trip$/, (b) => {
    const { id } = need('driver');
    if (db.trucks.find((t) => t.id === id)?.faultAt) fail(409, 'El camión está marcado como averiado');
    if (db.trips.some((t) => t.truckId === id || t.routeId === b.routeId)) fail(409, 'El camión o la ruta ya tienen un recorrido en curso');
    db.trips.push({ id: db.nextId++, routeId: b.routeId, truckId: id, startedAt: Date.now(), auto: false });
  }],
  ['GET', /^\/admin\/trips$/, () => {
    need('admin');
    return [...db.trips.map((t) => {
      const v = view(t);
      return {
        id: t.id, route: v.routeName, truck: v.truckName, startedAt: t.startedAt, endedAt: null, total: v.stops.length,
        done: v.stops.filter((s) => s.status === 'done').length, skipped: v.stops.filter((s) => s.status === 'skipped').length,
      };
    }), ...db.history];
  }],
  ['POST', /^\/admin\/trips\/(\d+)\/end$/, (b, id) => {
    need('admin');
    finish(db.trips.find((t) => t.id === id) ?? fail(409, 'El recorrido ya había terminado'));
  }],
  ['POST', /^\/admin\/trucks$/, (b) => {
    need('admin');
    db.trucks.push({ id: db.nextId++, ...checkTruck(b) });
    return { deviceKey: 'clave-de-ejemplo' };
  }],
  ['PUT', /^\/admin\/trucks\/(\d+)$/, (b, id) => {
    need('admin');
    const truck = db.trucks.find((t) => t.id === id) ?? fail(404, 'Camión no encontrado');
    Object.assign(truck, checkTruck(b, truck));
  }],
  ['POST', /^\/admin\/trucks\/(\d+)\/key$/, () => ({ deviceKey: 'clave-de-ejemplo' })],
  ['POST', /^\/admin\/trucks\/(\d+)\/fault$/, (b, id) => {
    need('admin');
    const truck = db.trucks.find((t) => t.id === id) ?? fail(404, 'Camión no encontrado');
    Object.assign(truck, { faultAt: b.broken ? Date.now() : null, faultNote: b.broken ? b.note || null : null });
    const trip = b.broken && db.trips.find((t) => t.truckId === id);
    if (trip) finish(trip);
  }],
  ['DELETE', /^\/admin\/trucks\/(\d+)$/, (b, id) => {
    need('admin');
    if (db.trips.some((t) => t.truckId === id)) fail(409, 'El camión tiene un recorrido en curso');
    db.trucks = db.trucks.filter((t) => t.id !== id);
  }],
  ['POST', /^\/admin\/plan$/, async (b) => {
    const p = await plan(b.stops.map((s) => [s.lat, s.lng]));
    return { geometry: p.geometry, distance: p.offsets.at(-1), snapped: p.snapped };
  }],
  ['POST', /^\/admin\/routes$/, (b) => saveRoute(b, null)],
  ['PUT', /^\/admin\/routes\/(\d+)$/, (b, id) => saveRoute(b, id)],
  ['DELETE', /^\/admin\/routes\/(\d+)$/, (b, id) => {
    need('admin');
    idle(id);
    db.routes = db.routes.filter((r) => r.id !== id);
  }],
];

async function saveRoute(b, id) {
  need('admin');
  if (!b.name?.trim()) fail(400, 'Escriba el nombre');
  if (!b.days?.length) fail(400, 'Elija al menos un día');
  if (b.stops.length < 2) fail(400, 'La ruta necesita entre 2 y 90 paradas');
  if (id) idle(id);
  const route = await buildRoute(b, id, false);
  load();
  if (id) {
    idle(id);
    db.routes = db.routes.map((r) => (r.id === id ? { ...route, lastEndedAt: r.lastEndedAt } : r));
  } else db.routes.push({ ...route, id: db.nextId++ });
  return { snapped: route.snapped };
}

window.fetch = async (input, init = {}) => {
  if (typeof input !== 'string' || !input.startsWith('/api/')) return realFetch(input, init);
  const method = init.method ?? 'GET';
  const reply = (body, status) => new Response(JSON.stringify(body ?? { ok: true }), { status });
  try {
    await ready;
    load();
    for (const [verb, pattern, handle] of handlers) {
      const match = verb === method && input.slice(4).match(pattern);
      if (!match) continue;
      const result = await handle(init.body ? JSON.parse(init.body) : {}, Number(match[1]));
      if (method !== 'GET') save();
      return reply(result, 200);
    }
    return reply({ error: 'No encontrado' }, 404);
  } catch (error) {
    if (!error.status) console.error(error);
    return reply({ error: error.message }, error.status ?? 500);
  }
};

window.EventSource = class {
  static CLOSED = 2;

  constructor(url) {
    this.readyState = 0;
    const push = () => {
      const trips = live();
      let data = trips;
      if (url.includes('/driver/')) data = trips.find((t) => t.truckId === db.session?.id) ?? null;
      if (url.includes('/admin/')) {
        data = {
          trips,
          trucks: db.trucks.map(({ pin, ...t }) => {
            const p = trips.find((trip) => trip.truckId === t.id)?.position;
            return { ...t, ts: p?.ts ?? null, speed: p?.speed ?? 0 };
          }),
        };
      }
      this.onmessage?.({ data: JSON.stringify(data) });
    };
    ready.then(() => {
      if (this.readyState === 2) return;
      this.readyState = 1;
      this.onopen?.();
      push();
      this.timer = setInterval(push, 1000);
    });
  }

  close() {
    this.readyState = 2;
    clearInterval(this.timer);
  }
};

document.querySelector('#demo-reset').addEventListener('click', () => {
  localStorage.removeItem(STORAGE);
  location.reload();
});
