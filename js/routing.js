import { cumulative, distance } from './geo.js';

const TURNS = {
  'left': 'doble a la izquierda',
  'right': 'doble a la derecha',
  'slight left': 'doble levemente a la izquierda',
  'slight right': 'doble levemente a la derecha',
  'sharp left': 'doble cerrado a la izquierda',
  'sharp right': 'doble cerrado a la derecha',
  'straight': 'siga recto',
  'uturn': 'cambie de sentido',
};

export function instruction(step) {
  const { type, modifier, exit } = step.maneuver;
  const street = step.name ? ` por ${step.name}` : '';
  if (type === 'arrive' || type === 'depart') return null;
  if (type === 'roundabout' || type === 'rotary') {
    return `En la rotonda, tome la salida ${exit ?? 1}${step.name ? ` hacia ${step.name}` : ''}`;
  }
  if (type.startsWith('exit ')) return null;
  if ((type === 'new name' || type === 'continue') && (!modifier || modifier === 'straight')) return null;
  const action = TURNS[modifier] ?? 'siga recto';
  return action[0].toUpperCase() + action.slice(1) + street;
}

function straight(points) {
  return { geometry: points, offsets: cumulative(points), steps: [], snapped: false };
}

function fromOsrm(route, points) {
  const geometry = [];
  const offsets = [0];
  const steps = [];
  let total = 0;
  const push = (point) => {
    if (geometry.length) {
      const d = distance(geometry.at(-1), point);
      if (d === 0) return;
      total += d;
    }
    geometry.push(point);
  };
  for (const leg of route.legs) {
    for (const step of leg.steps) {
      const line = step.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
      push(line[0]);
      const text = instruction(step);
      if (text) steps.push({ offset: total, text });
      line.slice(1).forEach(push);
    }
    offsets.push(total);
  }
  if (geometry.length < 2 || offsets.length !== points.length) throw new Error('Respuesta de OSRM incompleta');
  return { geometry, offsets, steps, snapped: true };
}

export function createRouter(osrmUrl, fetchFn = fetch) {
  const cache = new Map();
  return async function plan(points) {
    const path = points.map(([lat, lng]) => `${lng.toFixed(6)},${lat.toFixed(6)}`).join(';');
    if (cache.has(path)) return cache.get(path);
    try {
      const response = await fetchFn(
        `${osrmUrl}/route/v1/driving/${path}?steps=true&geometries=geojson&overview=false`,
        { signal: AbortSignal.timeout(10000) },
      );
      const body = await response.json();
      if (!response.ok || body.code !== 'Ok') throw new Error(body.message || body.code || response.status);
      const result = fromOsrm(body.routes[0], points);
      cache.set(path, result);
      if (cache.size > 100) cache.delete(cache.keys().next().value);
      return result;
    } catch (error) {
      console.warn(`OSRM no disponible, se usan líneas rectas: ${error.message}`);
      return straight(points);
    }
  };
}
