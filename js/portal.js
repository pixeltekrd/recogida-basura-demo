import { $, api, createMap, createTruckLayer, dot, drawRoutes, el, isToday, listen, schedule, time, tripCard } from './common.js';

const NEAR_METRES = 500;
const config = await api('/config');
document.title = `Recogida de basura · ${config.municipality}`;
$('#place').textContent = config.municipality;
const map = createMap(config);
const routeLayer = L.layerGroup().addTo(map);
const drawTrucks = createTruckLayer(map);
let routes = [];
let trips = [];
let signature = null;
let home = null;

function render() {
  drawRoutes(routeLayer, routes, trips);
  drawTrucks(trips);
  $('#trips').replaceChildren(...(trips.length
    ? trips.map((t) => tripCard(t, t.position && el('button', {
      onclick: () => map.setView([t.position.lat, t.position.lng], 16),
    }, 'Ver en el mapa')))
    : [el('p', { className: 'muted' }, 'Ahora mismo no hay camiones en ruta.')]));
  renderNear();
}

function renderRoutes() {
  $('#routes').replaceChildren(...(routes.length ? routes.map((r) => el('div', { className: 'card' },
    el('h3', {}, dot(r.color), r.name, isToday(r) && el('span', { className: 'badge' }, 'Hoy')),
    el('p', {}, r.wasteType),
    el('p', { className: 'muted' }, schedule(r)),
    r.lastEndedAt && el('p', { className: 'muted' },
      `Último recorrido: ${new Date(r.lastEndedAt).toLocaleDateString('es-DO')} ${time(r.lastEndedAt)}`),
    el('button', { onclick: () => map.fitBounds(L.latLngBounds(r.geometry), { padding: [30, 30] }) }, 'Ver ruta')))
    : [el('p', { className: 'muted' }, 'Todavía no hay rutas publicadas.')]));
}

function renderNear() {
  if (!home) return;
  const found = routes.map((route) => {
    const trip = trips.find((t) => t.routeId === route.id);
    const stops = (trip?.stops ?? route.stops).map((s) => ({ ...s, away: map.distance(home.getLatLng(), [s.lat, s.lng]) }));
    const stop = stops.sort((a, b) => a.away - b.away)[0];
    return { route, trip, stop };
  }).filter((f) => f.stop.away <= NEAR_METRES).sort((a, b) => a.stop.away - b.stop.away);
  $('#near').replaceChildren(...(found.length ? found.map(({ route, trip, stop }) => {
    let when = schedule(route);
    if (trip) {
      if (stop.status === 'done') when = `Ya pasó a las ${time(stop.resolvedAt)}`;
      else if (stop.status === 'skipped') when = 'Parada no atendida en este recorrido';
      else when = stop.eta ? `Llega aprox. a las ${time(stop.eta)}` : 'En ruta, sin estimación disponible';
    }
    return el('div', { className: 'card answer' }, el('h3', {}, dot(route.color), route.wasteType), el('strong', {}, when),
      el('p', { className: 'muted' }, `Parada «${stop.name}», a ${Math.round(stop.away)} m`));
  }) : [el('p', {}, `No hay paradas a menos de ${NEAR_METRES} m.`)]));
}

function setHome(latlng) {
  if (home) home.setLatLng(latlng);
  else home = L.marker(latlng, { icon: L.divIcon({ html: '🏠', className: '', iconSize: [24, 24] }) }).addTo(map);
  renderNear();
}

map.on('click', (event) => setHome(event.latlng));
$('#locate').addEventListener('click', () => {
  const fail = () => $('#near').replaceChildren(el('p', { className: 'error' }, 'No se pudo obtener su ubicación. Toque el mapa.'));
  if (!navigator.geolocation) return fail();
  navigator.geolocation.getCurrentPosition(({ coords }) => {
    const at = L.latLng(coords.latitude, coords.longitude);
    setHome(at);
    map.setView(at, 16);
  }, fail, { enableHighAccuracy: true, timeout: 10000 });
});

async function loadRoutes(fit) {
  routes = await api('/public/routes');
  renderRoutes();
  render();
  if (fit && routes.length) map.fitBounds(L.latLngBounds(routes.flatMap((r) => r.geometry)), { padding: [30, 30] });
}

listen('/public/stream', (data) => {
  trips = data;
  const current = trips.map((t) => t.id).join();
  if (current !== signature) {
    const first = signature === null;
    signature = current;
    loadRoutes(first).catch(() => { signature = first ? null : ''; });
  } else render();
});
setInterval(() => loadRoutes(false).catch(() => {}), 5 * 60_000);
