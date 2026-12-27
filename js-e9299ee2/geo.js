const RAD = Math.PI / 180;
const EARTH = 6371008.8;

export function distance(a, b) {
  const dLat = (b[0] - a[0]) * RAD;
  const dLng = (b[1] - a[1]) * RAD;
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function validPoint(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng)
    && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
    && !(lat === 0 && lng === 0);
}

// Proyección plana local: suficiente para tramos urbanos.
export function toSegment(p, a, b) {
  const k = Math.cos(p[0] * RAD);
  const ax = (a[1] - p[1]) * k * RAD * EARTH;
  const ay = (a[0] - p[0]) * RAD * EARTH;
  const bx = (b[1] - p[1]) * k * RAD * EARTH;
  const by = (b[0] - p[0]) * RAD * EARTH;
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
  return { t, dist: Math.hypot(ax + t * dx, ay + t * dy) };
}

export function cumulative(line) {
  const out = [0];
  for (let i = 1; i < line.length; i++) out.push(out[i - 1] + distance(line[i - 1], line[i]));
  return out;
}

export function pointAt(line, offset) {
  const cum = cumulative(line);
  let i = 1;
  while (i < line.length - 1 && cum[i] < offset) i++;
  const t = Math.max(0, Math.min(1, (offset - cum[i - 1]) / (cum[i] - cum[i - 1] || 1)));
  return line[i - 1].map((v, k) => v + t * (line[i][k] - v));
}

// Busca solo entre `from` y `to`, y a igual distancia prefiere lo más cercano al avance
// previo: así una calle recorrida dos veces no hace saltar el avance.
export function project(line, cum, p, from, to, near) {
  let best = null;
  for (let i = 1; i < line.length; i++) {
    if (cum[i] < from || cum[i - 1] > to) continue;
    const { t, dist } = toSegment(p, line[i - 1], line[i]);
    const offset = Math.max(from, Math.min(to, cum[i - 1] + t * (cum[i] - cum[i - 1])));
    const cost = dist + 0.02 * Math.abs(offset - near);
    if (!best || cost < best.cost) best = { offset, dist, cost };
  }
  return best;
}
