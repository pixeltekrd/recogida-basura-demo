import { $, DAYS, api, createMap, createTruckLayer, dot, drawRoutes, el, listen, metres, schedule, setupLogin, time, tripCard } from './common.js';

let map;
let routeLayer;
let editLayer;
let drawTrucks;
let routes = [];
let trips = [];
let trucks = [];
let draft = null;
let editingTruck = null;
let planRequest = 0;
let planTimer;

const routeForm = $('#routeForm');
const truckForm = $('#truckForm');

const run = (action) => async (event) => {
  event?.preventDefault?.();
  $('#error').textContent = '';
  try {
    await action();
  } catch (e) {
    if (e.status === 401) return location.reload();
    $('#error').textContent = e.message;
    $('#error').scrollIntoView({ block: 'nearest' });
  }
};

function showTab(name) {
  for (const b of document.querySelectorAll('[data-tab]')) b.setAttribute('aria-current', b.dataset.tab === name);
  for (const p of document.querySelectorAll('[data-panel]')) p.hidden = p.dataset.panel !== name;
  $('#error').textContent = '';
  if (name !== 'routes') closeRoute();
  if (name === 'history') run(loadHistory)();
}

const onTrip = (truck) => trips.some((t) => t.truckId === truck.id);
const truckStatus = (truck) => (truck.faultAt ? 'broken' : onTrip(truck) ? 'active' : 'idle');
const STATUS = { active: 'En ruta', idle: 'Disponible', broken: 'Averiado' };

function renderSummary() {
  const count = (status) => trucks.filter((t) => truckStatus(t) === status).length;
  $('#summary').replaceChildren(...[['active', 'En ruta'], ['idle', 'Disponibles'], ['broken', 'Averiados']].map(([status, label]) => (
    el('button', { className: `stat ${status}`, onclick: () => showTab('trucks') }, el('strong', {}, String(count(status))), label))));
}

function renderLive() {
  renderSummary();
  if (!draft) drawRoutes(routeLayer, routes, trips);
  drawTrucks(trips);
  $('#trips').replaceChildren(...(trips.length ? trips.map((t) => tripCard(t,
    t.offRoute && el('p', { className: 'error' }, 'Fuera de ruta'),
    el('div', { className: 'row' },
      t.position && el('button', { onclick: () => map.setView([t.position.lat, t.position.lng], 16) }, 'Ver'),
      el('button', {
        className: 'danger',
        onclick: run(async () => { if (confirm('¿Finalizar este recorrido?')) await api(`/admin/trips/${t.id}/end`, 'POST'); }),
      }, 'Finalizar'))))
    : [el('p', { className: 'muted' }, 'No hay recorridos en curso.')]));
  $('#fleet').replaceChildren(...(trucks.length ? trucks.map((t) => el('p', {}, el('strong', {}, t.code), ' ',
    t.ts ? `${Math.round(t.speed)} km/h · ${new Date(t.ts).toLocaleString('es-DO')}` : 'sin datos'))
    : [el('p', { className: 'muted' }, 'Registre un camión en la pestaña Camiones.')]));
}

function renderTrucks() {
  $('#trucks').replaceChildren(...trucks.map((t) => el('div', { className: 'card' },
    el('h3', {}, `${t.code} · ${t.name}`, el('span', { className: `badge ${truckStatus(t)}` }, STATUS[truckStatus(t)])),
    t.faultAt && el('p', { className: 'error' }, `${t.faultNote || 'Sin motivo indicado'} · desde ${new Date(t.faultAt).toLocaleDateString('es-DO')}`),
    el('p', { className: 'muted' }, t.imei ? `IMEI ${t.imei}` : 'GPS: celular o tablet del chofer'),
    el('div', { className: 'row' },
      el('button', { onclick: run(() => toggleFault(t)) }, t.faultAt ? 'Marcar reparado' : 'Marcar averiado'),
      el('button', { onclick: () => editTruck(t) }, 'Editar'),
      t.imei && el('button', {
        onclick: run(async () => {
          if (confirm('La clave anterior dejará de funcionar. ¿Continuar?')) showKey((await api(`/admin/trucks/${t.id}/key`, 'POST')).deviceKey);
        }),
      }, 'Nueva clave HTTP'),
      el('button', {
        className: 'danger',
        onclick: run(async () => { if (confirm(`¿Dar de baja ${t.code}?`)) await api(`/admin/trucks/${t.id}`, 'DELETE'); }),
      }, 'Dar de baja')))));
}

async function toggleFault(truck) {
  if (truck.faultAt) {
    if (confirm(`¿${truck.code} ya está reparado?`)) await api(`/admin/trucks/${truck.id}/fault`, 'POST', { broken: false });
    return;
  }
  const warning = onTrip(truck) ? ' Su recorrido en curso se finalizará.' : '';
  const note = prompt(`Marcar ${truck.code} como averiado.${warning} Motivo (opcional):`);
  if (note !== null) await api(`/admin/trucks/${truck.id}/fault`, 'POST', { broken: true, note: note.trim() });
}

function showKey(key) {
  $('#key').hidden = false;
  $('#key').textContent = `Clave para GPS por HTTP (no se volverá a mostrar): ${key}`;
}

function editTruck(truck) {
  editingTruck = truck;
  truckForm.reset();
  $('#key').hidden = true;
  $('#truckTitle').textContent = truck ? `Editar ${truck.code}` : 'Nuevo camión';
  truckForm.elements.pin.required = !truck;
  truckForm.elements.pin.placeholder = truck ? 'Vacío para no cambiarlo' : '';
  if (truck) for (const key of ['code', 'name', 'imei']) truckForm.elements[key].value = truck[key] ?? '';
}

truckForm.addEventListener('submit', run(async () => {
  const body = Object.fromEntries(new FormData(truckForm));
  if (editingTruck) {
    await api(`/admin/trucks/${editingTruck.id}`, 'PUT', body);
    editTruck(null);
  } else {
    const { deviceKey } = await api('/admin/trucks', 'POST', body);
    editTruck(null);
    if (body.imei) showKey(deviceKey);
  }
}));
$('#cancelTruck').addEventListener('click', () => editTruck(null));

async function loadRoutes() {
  routes = await api('/public/routes');
  $('#routes').replaceChildren(...routes.map((r) => el('div', { className: 'card' },
    el('h3', {}, dot(r.color), r.name),
    el('p', {}, `${r.wasteType} · ${r.stops.length} paradas · ${metres(r.distance)}`),
    el('p', { className: 'muted' }, schedule(r)),
    !r.snapped && el('p', { className: 'error' }, 'Guardada con líneas rectas. Edítela y guárdela para recalcular.'),
    el('div', { className: 'row' },
      el('button', { onclick: () => openRoute(r) }, 'Editar'),
      el('button', {
        className: 'danger',
        onclick: run(async () => {
          if (!confirm(`¿Eliminar «${r.name}»?`)) return;
          await api(`/admin/routes/${r.id}`, 'DELETE');
          await loadRoutes();
        }),
      }, 'Eliminar')))));
  if (!draft) drawRoutes(routeLayer, routes, trips);
}

function openRoute(route) {
  draft = {
    id: route?.id ?? null,
    stops: (route?.stops ?? []).map((s) => ({ ...s })),
    geometry: route?.geometry ?? [],
  };
  $('#routeTitle').textContent = route ? 'Editar ruta' : 'Nueva ruta';
  const f = routeForm.elements;
  routeForm.reset();
  f.name.value = route?.name ?? '';
  f.wasteType.value = route?.wasteType ?? 'Domésticos';
  f.startTime.value = route?.startTime ?? '07:00';
  f.color.value = route?.color ?? '#1769aa';
  for (const box of document.querySelectorAll('#days input')) box.checked = route?.days.includes(Number(box.value)) ?? false;
  $('#routeList').hidden = true;
  routeForm.hidden = false;
  routeLayer.clearLayers();
  routeLayer.signature = null;
  if (route) map.fitBounds(L.latLngBounds(route.geometry), { padding: [30, 30] });
  $('#planInfo').textContent = route ? metres(route.distance) : '';
  renderDraft();
}

function closeRoute() {
  if (!draft) return;
  draft = null;
  planRequest++;
  clearTimeout(planTimer);
  editLayer.clearLayers();
  routeForm.hidden = true;
  $('#routeList').hidden = false;
  drawRoutes(routeLayer, routes, trips);
}

function renderDraft() {
  editLayer.clearLayers();
  if (draft.geometry.length) L.polyline(draft.geometry, { color: routeForm.elements.color.value, weight: 5 }).addTo(editLayer);
  draft.stops.forEach((stop, i) => {
    const pin = el('div', { className: 'truck' }, String(i + 1));
    pin.style.cssText = 'width:30px;height:30px;font-size:13px;background:#17231d;color:#fff';
    L.marker([stop.lat, stop.lng], { draggable: true, title: stop.name, icon: L.divIcon({ html: pin, className: '', iconSize: [30, 30] }) })
      .on('dragend', (event) => {
        const { lat, lng } = event.target.getLatLng().wrap();
        Object.assign(stop, { lat, lng });
        changed();
      }).addTo(editLayer);
  });
  const move = (i, by) => {
    const [stop] = draft.stops.splice(i, 1);
    draft.stops.splice(i + by, 0, stop);
    changed();
  };
  $('#stops').replaceChildren(...draft.stops.map((stop, i) => el('li', {}, el('div', { className: 'line' },
    el('input', { value: stop.name, maxLength: 80, required: true, ariaLabel: `Nombre de la parada ${i + 1}`, oninput: (e) => { stop.name = e.target.value; } }),
    el('button', { type: 'button', disabled: i === 0, ariaLabel: `Subir parada ${i + 1}`, onclick: () => move(i, -1) }, '↑'),
    el('button', { type: 'button', disabled: i === draft.stops.length - 1, ariaLabel: `Bajar parada ${i + 1}`, onclick: () => move(i, 1) }, '↓'),
    el('button', { type: 'button', ariaLabel: `Quitar parada ${i + 1}`, onclick: () => { draft.stops.splice(i, 1); changed(); } }, '✕')))));
}

function changed() {
  draft.geometry = [];
  renderDraft();
  clearTimeout(planTimer);
  const request = ++planRequest;
  if (draft.stops.length < 2) {
    $('#planInfo').textContent = '';
    return;
  }
  $('#planInfo').textContent = 'Calculando recorrido…';
  planTimer = setTimeout(async () => {
    try {
      const plan = await api('/admin/plan', 'POST', { stops: draft.stops });
      if (request !== planRequest) return;
      draft.geometry = plan.geometry;
      $('#planInfo').textContent = plan.snapped
        ? metres(plan.distance)
        : 'El servicio de calles no responde: se muestran líneas rectas, sin indicaciones de giro.';
      renderDraft();
    } catch (e) {
      if (request === planRequest) $('#planInfo').textContent = e.message;
    }
  }, 600);
}

routeForm.addEventListener('submit', run(async () => {
  const f = routeForm.elements;
  const body = {
    name: f.name.value,
    wasteType: f.wasteType.value,
    startTime: f.startTime.value,
    color: f.color.value,
    days: [...document.querySelectorAll('#days input:checked')].map((b) => Number(b.value)),
    stops: draft.stops.map(({ name, lat, lng }) => ({ name, lat, lng })),
  };
  await api(draft.id ? `/admin/routes/${draft.id}` : '/admin/routes', draft.id ? 'PUT' : 'POST', body);
  closeRoute();
  await loadRoutes();
}));
routeForm.elements.color.addEventListener('input', () => renderDraft());
$('#newRoute').addEventListener('click', () => openRoute(null));
$('#cancelRoute').addEventListener('click', closeRoute);

async function loadHistory() {
  const rows = await api('/admin/trips');
  $('#history').replaceChildren(rows.length ? el('table', {},
    el('thead', {}, el('tr', {}, ...['Ruta', 'Camión', 'Inicio', 'Fin', 'Paradas'].map((h) => el('th', {}, h)))),
    el('tbody', {}, ...rows.map((r) => el('tr', {},
      el('td', {}, r.route), el('td', {}, r.truck),
      el('td', {}, new Date(r.startedAt).toLocaleString('es-DO', { dateStyle: 'short', timeStyle: 'short' })),
      el('td', {}, r.endedAt ? time(r.endedAt) : 'En curso'),
      el('td', {}, `${r.done}/${r.total}${r.skipped ? `, ${r.skipped} saltadas` : ''}`)))))
    : el('p', { className: 'muted' }, 'Aún no hay recorridos.'));
}

async function open() {
  const config = await api('/config');
  await api('/admin/trips');
  $('#app').hidden = false;
  map = createMap(config);
  routeLayer = L.layerGroup().addTo(map);
  editLayer = L.layerGroup().addTo(map);
  drawTrucks = createTruckLayer(map);
  map.on('click', ({ latlng }) => {
    if (!draft) return;
    const { lat, lng } = latlng.wrap();
    draft.stops.push({ name: `Parada ${draft.stops.length + 1}`, lat, lng });
    changed();
  });
  routeForm.elements.wasteType.append(...config.wasteTypes.map((w) => el('option', {}, w)));
  $('#days').append(...[1, 2, 3, 4, 5, 6, 0].map((d) => el('label', {}, el('input', { type: 'checkbox', value: d }), DAYS[d])));
  for (const b of document.querySelectorAll('[data-tab]')) b.addEventListener('click', () => showTab(b.dataset.tab));
  showTab('live');
  editTruck(null);
  await loadRoutes();
  if (routes.length) map.fitBounds(L.latLngBounds(routes.flatMap((r) => r.geometry)), { padding: [30, 30] });
  listen('/admin/stream', (data) => {
    const summary = () => JSON.stringify(trucks.map((t) => [t.id, t.code, t.name, t.imei, t.faultAt, t.faultNote, truckStatus(t)]));
    const before = summary();
    ({ trips, trucks } = data);
    const fleetChanged = summary() !== before;
    renderLive();
    if (fleetChanged) renderTrucks();
  }, () => api('/admin/trips').catch((e) => { if (e.status === 401) location.reload(); }));
}

setupLogin('/admin/login', open);
open().catch(() => { $('#login').hidden = false; });
