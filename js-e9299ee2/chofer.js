import { createPhoneGps } from './gps.js';
import { cumulative, project } from './geo.js';
import { $, api, createMap, createTruckLayer, dot, drawRoutes, el, isToday, listen, metres, nextStop, schedule, setupLogin } from './common.js';

const OFF_ROUTE = 60;
const APPROACH_RETRY = 15_000;
const ANGLES = { straight: 0, 'slight right': 45, right: 90, 'sharp right': 135, 'slight left': -45, left: -90, 'sharp left': -135 };

let map;
let routeLayer;
let drawTrucks;
let trip = null;
let route = null;
let voice = true;
let routeLane = null;
let approach = null;
let approachAt = 0;
let turnMarker = null;
let approachLine;
let spoken = new Set();
let wasActive = false;
let ready = false;
let usesPhone = false;

const phone = createPhoneGps(() => { if (trip && route) renderGuide(); });

function speak(message) {
  const utterance = new SpeechSynthesisUtterance(message);
  utterance.lang = 'es-MX';
  speechSynthesis.speak(utterance);
}

function say(key, message) {
  if (!voice || spoken.has(key)) return;
  spoken.add(key);
  speak(message);
}

function arrow(turn) {
  const shape = turn === 'uturn' ? '<path d="M7 22V9a4.5 4.5 0 0 1 9 0v8M12 13l4 4 4-4"/>'
    : turn === 'roundabout' ? '<circle cx="12" cy="13" r="4"/><path d="M12 22v-5M12 9V2M8.5 5.5 12 2l3.5 3.5"/>'
      : `<path d="M12 22V12"/><path transform="rotate(${ANGLES[turn] ?? 0} 12 12)" d="M12 12V3M7.5 7.5 12 3l4.5 4.5"/>`;
  return el('span', { className: 'arrow', innerHTML: `<svg viewBox="0 0 24 24" aria-hidden="true">${shape}</svg>` });
}

const lane = (plan) => ({ ...plan, cum: cumulative(plan.geometry), progress: 0 });

const run = (action) => async () => {
  $('#error').textContent = '';
  try {
    await action();
  } catch (e) {
    $('#error').textContent = e.message;
  }
};

async function renderChoices() {
  const routes = (await api('/public/routes')).sort((a, b) => isToday(b) - isToday(a));
  $('#routes').replaceChildren(
    wasActive ? el('p', { className: 'notice' }, 'Recorrido finalizado.') : '',
    ...(routes.length ? routes.map((r) => el('div', { className: 'card' },
      el('h3', {}, dot(r.color), r.name),
      el('p', {}, `${r.wasteType} · ${r.stops.length} paradas · ${metres(r.distance)}${isToday(r) ? ' · Hoy' : ''}`),
      el('p', { className: 'muted' }, schedule(r)),
      el('button', { className: 'primary big', onclick: run(() => {
        // El navegador solo permite la voz si empieza con un toque del chofer.
        if (voice) speak('Ruta iniciada');
        return api('/driver/trip', 'POST', { routeId: r.id });
      }) }, 'Iniciar ruta')))
      : [el('p', {}, 'No hay rutas creadas.')]));
}

async function loadApproach(position) {
  approachAt = Date.now();
  const { id } = trip;
  try {
    const plan = await api('/driver/approach', 'POST', { lat: position.lat, lng: position.lng });
    if (trip?.id !== id || !route) return;
    approach = plan.snapped ? lane(plan) : null;
    if (approach) renderGuide();
  } catch { /* se reintenta con la siguiente posición */ }
}

// Elige qué camino seguir: la ruta o, al empezar y tras un desvío, el que lleva a la próxima parada.
function currentLane(position, next, started) {
  if (!position) return { active: null, off: false };
  const point = [position.lat, position.lng];
  routeLane.progress = Math.max(routeLane.progress, trip.progress);
  const at = project(routeLane.geometry, routeLane.cum, point, trip.progress, routeLane.progress + 400, routeLane.progress);
  const off = started && (!at || at.dist > OFF_ROUTE);
  if (started && !off) {
    approach = null;
    routeLane.progress = at.offset;
    return { active: routeLane, off };
  }
  if (approach) {
    const near = project(approach.geometry, approach.cum, point, 0, approach.progress + 400, approach.progress);
    if (near.dist > OFF_ROUTE || approach.seq !== next?.seq) approach = null;
    else approach.progress = near.offset;
  }
  if (!approach && next && Date.now() - approachAt > APPROACH_RETRY) loadApproach(position);
  return { active: approach, off };
}

function renderTurn(active, next, awayFromStop) {
  const steps = active?.snapped ? active.steps.filter((s) => s.text && s.offset > active.progress + 5) : [];
  const [step] = steps;
  const street = active?.snapped && active.steps.findLast((s) => s.offset <= active.progress + 5)?.street;
  const away = step ? step.offset - active.progress : awayFromStop;
  $('#arrow').replaceChildren(arrow(step?.turn ?? 'straight'));
  $('#away').textContent = away === null ? '' : away < 20 && step ? 'Ahora' : `En ${metres(away)}`;
  $('#turn').textContent = step ? step.text : next ? `Llegue a la parada ${next.seq}` : '';
  $('#street').textContent = street ? `Va por ${street}` : '';
  $('#ahead').replaceChildren(...steps.slice(1, 4).map((s) => el('li', {}, arrow(s.turn),
    el('span', {}, s.text), el('b', {}, metres(s.offset - active.progress)))));

  turnMarker?.remove();
  turnMarker = null;
  if (!step) return;
  const key = `${active === routeLane ? 'ruta' : `parada-${next.seq}`}-${Math.round(step.offset)}`;
  if (away <= 40) say(`${key}-ahora`, step.text);
  else if (away <= 200) say(`${key}-aviso`, `En ${Math.round(away / 10) * 10} metros, ${step.text[0].toLowerCase()}${step.text.slice(1)}`);
  const corner = active.geometry[active.cum.findIndex((c) => c >= step.offset - 0.5)];
  const icon = el('div', { className: 'corner' }, arrow(step.turn));
  turnMarker = L.marker(corner, { interactive: false, icon: L.divIcon({ html: icon, className: '', iconSize: [36, 36] }) }).addTo(map);
}

function renderGuide() {
  if (phone.state.fix) trip = { ...trip, position: phone.state.fix, stale: false };
  const { error: gpsError, offline, pending } = phone.state;
  const next = nextStop(trip);
  const started = trip.stops.some((s) => s.status !== 'pending');
  const at = trip.position && L.latLng(trip.position.lat, trip.position.lng);
  const { active, off } = currentLane(trip.position, next, started);
  const warning = offline ? `Sin conexión: ${pending} posiciones guardadas para enviar`
    : gpsError ? gpsError
    : !trip.position ? 'Esperando señal GPS'
    : trip.stale ? 'Sin señal GPS reciente: guíese por el mapa'
      : off ? active ? 'Fuera de ruta: siga el nuevo camino' : 'Fuera de ruta: vuelva a la línea marcada'
        : !route.snapped ? 'No se pudieron cargar las calles: siga las paradas, no la línea' : '';
  $('#warning').textContent = warning;
  $('#warning').hidden = !warning;
  if (off) say(`off-${Math.floor(Date.now() / 60000)}`, 'Fuera de ruta');

  const awayFromStop = at && next ? at.distanceTo([next.lat, next.lng]) : null;
  renderTurn(trip.stale ? null : active, next, awayFromStop);
  $('#stop').textContent = next
    ? `Parada ${next.seq} de ${trip.stops.length}: ${next.name}${awayFromStop === null ? '' : ` · a ${metres(awayFromStop)}`}` : '';
  drawRoutes(routeLayer, [route], [trip]);
  approachLine.setLatLngs(approach?.geometry ?? []);
  drawTrucks([trip]);
  if (at) map.setView(at, Math.max(map.getZoom(), 17));
}

async function update(data) {
  const changed = !ready || data?.id !== trip?.id;
  trip = data;
  if (!changed) {
    if (trip && route) renderGuide();
    return;
  }
  ready = true;
  route = null;
  routeLane = null;
  approach = null;
  approachAt = 0;
  spoken = new Set();
  $('#choose').hidden = Boolean(trip);
  $('#guide').hidden = !trip;
  if (!trip) phone.stop();
  else if (usesPhone) phone.start(trip.id);
  try {
    if (!trip) return await renderChoices();
    wasActive = true;
    route = await api(`/driver/routes/${trip.routeId}`);
    if (!trip) return;
    routeLane = lane(route);
    map.fitBounds(L.latLngBounds(route.geometry));
    renderGuide();
    navigator.wakeLock?.request('screen').catch(() => {});
  } catch (e) {
    ready = false;
    $('#error').textContent = e.message;
  }
}

async function open() {
  const truck = await api('/driver/me');
  usesPhone = truck.usesPhone;
  $('#phoneNote').hidden = !usesPhone;
  $('#truck').textContent = `${truck.code} · ${truck.name}`;
  $('#app').hidden = false;
  if (!map) {
    map = createMap(await api('/config'));
    routeLayer = L.layerGroup().addTo(map);
    approachLine = L.polyline([], { color: '#14201a', weight: 6, dashArray: '2 10' }).addTo(map);
    drawTrucks = createTruckLayer(map);
  }
  listen('/driver/stream', update, () => api('/driver/me').catch((e) => { if (e.status === 401) location.reload(); }));
}

$('#voice').addEventListener('click', () => {
  voice = !voice;
  if (!voice) speechSynthesis.cancel();
  $('#voice').textContent = voice ? 'Voz ✓' : 'Voz';
  $('#voice').setAttribute('aria-pressed', voice);
  spoken = new Set();
  if (trip && route) renderGuide();
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && trip) navigator.wakeLock?.request('screen').catch(() => {});
});

setupLogin('/driver/login', open);
async function resume() {
  try {
    await open();
  } catch (e) {
    if (e.status === 401) $('#login').hidden = false;
    else setTimeout(resume, 5000);
  }
}
resume();
