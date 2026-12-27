import { createPhoneGps } from './gps.js';
import { $, api, createMap, createTruckLayer, dot, drawRoutes, el, isToday, listen, metres, nextStop, schedule, setupLogin } from './common.js';

let map;
let routeLayer;
let drawTrucks;
let trip = null;
let route = null;
let voice = false;
let spoken = new Set();
let wasActive = false;
let ready = false;
let usesPhone = false;

const phone = createPhoneGps(() => { if (trip && route) renderGuide(); });

function say(key, message) {
  if (!voice || spoken.has(key)) return;
  spoken.add(key);
  const utterance = new SpeechSynthesisUtterance(message);
  utterance.lang = 'es-ES';
  speechSynthesis.speak(utterance);
}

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
      el('button', { className: 'primary big', onclick: run(() => api('/driver/trip', 'POST', { routeId: r.id })) }, 'Iniciar ruta')))
      : [el('p', {}, 'No hay rutas creadas.')]));
}

function renderGuide() {
  if (phone.state.fix) trip = { ...trip, position: phone.state.fix, stale: false };
  const { error: gpsError, offline, pending } = phone.state;
  const next = nextStop(trip);
  const started = trip.stops.some((s) => s.status !== 'pending');
  const at = trip.position && L.latLng(trip.position.lat, trip.position.lng);
  const warning = offline ? `Sin conexión: ${pending} posiciones guardadas para enviar`
    : gpsError ? gpsError
    : !trip.position ? 'Esperando señal GPS'
    : trip.stale ? 'Sin señal GPS reciente: guíese por el mapa'
      : trip.offRoute ? 'Fuera de ruta: vuelva a la línea marcada'
        : !route.snapped ? 'Ruta sin calles calculadas: siga las paradas, no la línea' : '';
  $('#warning').textContent = warning;
  $('#warning').hidden = !warning;
  if (trip.offRoute) say(`off-${Math.floor(Date.now() / 60000)}`, 'Fuera de ruta');

  const step = started && !offline && !trip.offRoute && !trip.stale ? route.steps.find((s) => s.offset > trip.progress + 5) : null;
  if (!started) $('#turn').textContent = 'Diríjase a la primera parada';
  else if (step) {
    const away = step.offset - trip.progress;
    $('#turn').textContent = `En ${metres(away)}: ${step.text}`;
    if (away < 150) say(`step-${step.offset}`, `En ${metres(away)}, ${step.text}`);
  } else $('#turn').textContent = offline ? 'Siga la línea marcada en el mapa' : 'Siga hasta la próxima parada';

  if (next) {
    const away = at ? ` · a ${metres(at.distanceTo([next.lat, next.lng]))}` : '';
    $('#stop').textContent = `Parada ${next.seq} de ${trip.stops.length}: ${next.name}${away}`;
    say(`stop-${next.seq}`, `Próxima parada: ${next.name}`);
  }
  $('#undo').disabled = !started;
  drawRoutes(routeLayer, [route], [trip]);
  drawTrucks([trip]);
  if (at) map.setView(at, Math.max(map.getZoom(), 16));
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
    drawTrucks = createTruckLayer(map);
  }
  listen('/driver/stream', update, () => api('/driver/me').catch((e) => { if (e.status === 401) location.reload(); }));
}

const mark = (status, pick) => run(async () => {
  const stop = pick();
  if (stop) await api(`/driver/stops/${stop.seq}`, 'POST', { status });
});
$('#done').addEventListener('click', mark('done', () => nextStop(trip)));
$('#skip').addEventListener('click', mark('skipped', () => nextStop(trip)));
$('#undo').addEventListener('click', mark('pending', () => trip.stops
  .filter((s) => s.status !== 'pending').sort((a, b) => b.resolvedAt - a.resolvedAt || b.seq - a.seq)[0]));
$('#end').addEventListener('click', run(async () => {
  if (confirm('¿Finalizar el recorrido? Quedan paradas pendientes.')) {
    await phone.flush();
    await api('/driver/trip/end', 'POST');
  }
}));
$('#voice').addEventListener('click', () => {
  voice = !voice;
  $('#voice').textContent = voice ? 'Voz activada' : 'Activar voz';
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
