export const $ = (selector) => document.querySelector(selector);
export const DAYS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const WEEK = [1, 2, 3, 4, 5, 6, 0];

// Los textos van siempre como nodos de texto, nunca como HTML.
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

export function dot(color) {
  const node = el('span', { className: 'dot' });
  node.style.background = color;
  return node;
}

export async function api(path, method = 'GET', body) {
  let response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('Sin conexión con el servidor');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error || 'Error del servidor'), { status: response.status });
  return data;
}

export const time = (ts) => new Date(ts).toLocaleTimeString('es-DO', { hour: 'numeric', minute: '2-digit' });
export const metres = (m) => (m < 1000 ? `${Math.max(0, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1).replace('.', ',')} km`);
export const schedule = (route) => {
  const days = route.days.length === 7
    ? 'Todos los días'
    : WEEK.filter((d) => route.days.includes(d)).map((d) => DAYS[d]).join(', ');
  return `${days} · ${time(new Date(`2000-01-01T${route.startTime}`))}`;
};
export const isToday = (route) => route.days.includes(new Date().getDay());
export const nextStop = (trip) => trip.stops.find((s) => s.status === 'pending');

export function createMap(config) {
  const map = L.map('map').setView(config.center, 14);
  L.tileLayer(config.tileUrl, {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);
  new ResizeObserver(() => map.invalidateSize()).observe(map.getContainer());
  return map;
}

const TRUCK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 6h12v10H2zM15 9h4l3 4v3h-7z"/><circle cx="7" cy="17.5" r="2.5"/><circle cx="18" cy="17.5" r="2.5"/></svg>';

export function truckIcon(color, stale) {
  const node = el('div', { className: `truck${stale ? ' stale' : ''}`, innerHTML: TRUCK });
  node.style.cssText = `width:42px;height:42px;background:${color}`;
  return L.divIcon({ html: node, className: '', iconSize: [42, 42] });
}

export function stopMarker(stop, color) {
  const pending = stop.status === 'pending' || !stop.status;
  const state = { done: 'Recogida', skipped: 'No atendida' }[stop.status];
  const detail = state
    ? `${state}${stop.resolvedAt ? ` a las ${time(stop.resolvedAt)}` : ''}`
    : stop.eta ? `Llegada estimada: ${time(stop.eta)}` : 'Pendiente';
  return L.circleMarker([stop.lat, stop.lng], {
    radius: 7, color, weight: 3, fillOpacity: 1, fillColor: pending ? '#ffffff' : stop.status === 'done' ? color : '#999999',
  }).bindPopup(el('div', {}, el('strong', {}, `${stop.seq}. ${stop.name}`), el('br'), detail));
}

export function drawRoutes(layer, routes, trips) {
  const minute = (ts) => ts && Math.floor(ts / 60_000);
  const signature = JSON.stringify([
    routes.map((r) => [r.id, r.name, r.color, r.geometry, r.stops]),
    trips.map((t) => [t.id, t.stops.map((s) => [s.status, minute(s.eta)])]),
  ]);
  if (layer.signature === signature) return;
  layer.signature = signature;
  let opened = null;
  layer.eachLayer((l) => { if (l.stopKey && l.isPopupOpen()) opened = l.stopKey; });
  layer.clearLayers();
  for (const route of routes) {
    const trip = trips.find((t) => t.routeId === route.id);
    L.polyline(route.geometry, { color: route.color, weight: trip ? 6 : 4, opacity: trip ? 0.85 : 0.4 })
      .bindTooltip(el('span', {}, route.name), { sticky: true }).addTo(layer);
    for (const stop of trip?.stops ?? route.stops) {
      const marker = stopMarker(stop, route.color).addTo(layer);
      marker.stopKey = `${route.id}-${stop.seq}`;
      if (marker.stopKey === opened) {
        marker.getPopup().options.autoPan = false;
        marker.openPopup();
      }
    }
  }
}

export function createTruckLayer(map) {
  const markers = new Map();
  return (trips) => {
    for (const [id, marker] of markers) {
      if (!trips.some((t) => t.id === id && t.position)) {
        marker.remove();
        markers.delete(id);
      }
    }
    for (const trip of trips) {
      if (!trip.position) continue;
      const at = [trip.position.lat, trip.position.lng];
      let marker = markers.get(trip.id);
      if (!marker) {
        marker = L.marker(at, { zIndexOffset: 1000, title: trip.truckName }).addTo(map);
        marker.bindTooltip(el('span', {}, trip.truckName));
        markers.set(trip.id, marker);
      }
      marker.setLatLng(at).setIcon(truckIcon(trip.color, trip.stale));
    }
  };
}

export function tripCard(trip, ...extra) {
  const next = nextStop(trip);
  const done = trip.stops.filter((s) => s.status !== 'pending').length;
  const fill = el('i');
  fill.style.cssText = `width:${(done / trip.stops.length) * 100}%;background:${trip.color}`;
  return el('div', { className: 'card' },
    el('h3', {}, dot(trip.color), trip.routeName, next?.eta && el('span', { className: 'badge' }, `Próxima ${time(next.eta)}`)),
    el('p', {}, `${trip.truckName} · ${done} de ${trip.stops.length} paradas`),
    el('div', { className: 'track' }, fill),
    next && el('p', { className: 'muted' }, `Sigue: ${next.name}`),
    trip.stale && el('p', { className: 'error' }, 'Sin señal GPS reciente'),
    ...extra);
}

export function listen(path, onData, onLost) {
  const status = $('#conn');
  let source;
  let timer;
  const connect = () => {
    source = new EventSource(`/api${path}`);
    source.onopen = () => { status.textContent = '● En vivo'; status.classList.remove('lost'); };
    source.onmessage = (event) => onData(JSON.parse(event.data));
    source.onerror = () => {
      status.textContent = 'Reconectando…';
      status.classList.add('lost');
      // EventSource no reintenta tras una respuesta HTTP de error.
      if (source.readyState === EventSource.CLOSED) {
        timer = setTimeout(connect, 5000);
        onLost?.();
      }
    };
  };
  connect();
  return () => {
    clearTimeout(timer);
    source.close();
  };
}

export function setupLogin(path, onReady) {
  const form = $('#login');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const error = form.querySelector('.error');
    error.textContent = '';
    try {
      await api(path, 'POST', Object.fromEntries(new FormData(form)));
      form.reset();
      form.hidden = true;
      await onReady();
    } catch (e) {
      form.hidden = false;
      error.textContent = e.message;
    }
  });
  $('#logout').addEventListener('click', async () => {
    await api('/logout', 'POST').catch(() => {});
    location.reload();
  });
}
