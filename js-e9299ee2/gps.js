import { api } from './common.js';

const STORAGE = 'gps-pendiente';
const MIN_INTERVAL = 3000;
const FLUSH_INTERVAL = 5000;
const IDLE_INTERVAL = 20_000;
const MAX_ACCURACY = 50;
const MAX_QUEUE = 5000;
const BATCH = 500;

// Usa el móvil como GPS. Los puntos se guardan hasta que el servidor los confirma.
export function createPhoneGps(onChange) {
  const state = { fix: null, error: '', offline: false, pending: 0 };
  let tripId = null;
  let queue = [];
  let watch = null;
  let timer = null;
  let lastEvent = 0;
  let lastQueued = 0;
  let sending = null;

  const save = () => {
    state.pending = queue.length;
    try {
      localStorage.setItem(STORAGE, JSON.stringify({ tripId, queue }));
    } catch { /* sin almacenamiento se conserva en memoria */ }
  };

  const onFix = ({ coords, timestamp }) => {
    if (tripId === null) return;
    lastEvent = Date.now();
    if (coords.accuracy > MAX_ACCURACY) {
      state.error = `Señal GPS imprecisa (±${Math.round(coords.accuracy)} m)`;
      return onChange();
    }
    state.error = '';
    state.fix = {
      ts: Math.round(timestamp),
      lat: coords.latitude,
      lng: coords.longitude,
      speed: Math.max(0, (coords.speed || 0) * 3.6),
      heading: coords.heading || 0,
    };
    // La guía usa todas las lecturas; al servidor va una cada pocos segundos.
    if (timestamp - lastQueued >= MIN_INTERVAL) {
      lastQueued = timestamp;
      queue.push(state.fix);
      if (queue.length > MAX_QUEUE) queue.shift();
      save();
    }
    onChange();
  };

  const onError = (error) => {
    state.error = error.code === 1
      ? 'Permita el acceso a la ubicación en los ajustes del navegador'
      : 'Buscando señal GPS…';
    onChange();
  };

  const options = { enableHighAccuracy: true, maximumAge: 0, timeout: 15_000 };

  async function send() {
    while (queue.length) {
      const id = tripId;
      const batch = queue.slice(0, BATCH);
      try {
        await api('/driver/positions', 'POST', { tripId: id, sentAt: Date.now(), positions: batch });
        state.offline = false;
      } catch (error) {
        // Un lote rechazado por inválido no debe bloquear los siguientes.
        if (error.status !== 400) {
          state.offline = true;
          return onChange();
        }
      }
      if (id !== tripId) return;
      const sent = new Set(batch);
      queue = queue.filter((p) => !sent.has(p));
      save();
    }
    onChange();
  }
  const flush = () => (sending ??= send().finally(() => { sending = null; }));

  return {
    state,
    start(id) {
      if (tripId === id) return;
      this.stop();
      tripId = id;
      try {
        const stored = JSON.parse(localStorage.getItem(STORAGE));
        if (stored?.tripId === id) queue = stored.queue;
      } catch { /* datos ilegibles: se empieza de cero */ }
      state.pending = queue.length;
      if (!navigator.geolocation || !window.isSecureContext) {
        state.error = 'Este navegador no permite usar el GPS: abra la página con HTTPS';
        return onChange();
      }
      lastEvent = Date.now();
      watch = navigator.geolocation.watchPosition(onFix, onError, options);
      timer = setInterval(() => {
        // Con el camión parado algunos móviles dejan de avisar: se pide la posición.
        if (Date.now() - lastEvent > IDLE_INTERVAL) {
          lastEvent = Date.now();
          navigator.geolocation.getCurrentPosition(onFix, onError, options);
        }
        flush();
      }, FLUSH_INTERVAL);
    },
    stop() {
      if (watch !== null) navigator.geolocation.clearWatch(watch);
      clearInterval(timer);
      watch = null;
      tripId = null;
      queue = [];
      lastQueued = 0;
      Object.assign(state, { fix: null, error: '', offline: false, pending: 0 });
      localStorage.removeItem(STORAGE);
    },
  };
}
