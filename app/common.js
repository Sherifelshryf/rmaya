// Shared helpers: Supabase link between the phones, storage, wake lock, IndexedDB.
export const CFG = window.SC_CONFIG || {};
export const sb = CFG.url && CFG.key && window.supabase
  ? window.supabase.createClient(CFG.url, CFG.key, {
      auth: { persistSession: true, autoRefreshToken: true, storageKey: 'sc-auth' },
      realtime: { params: { eventsPerSecond: 30 } },
    })
  : null;

export const $ = (s) => document.querySelector(s);
export const pad3 = (n) => String(n).padStart(3, '0');

export function rid(n = 6) {
  const a = 'abcdefghjkmnpqrstuvwxyz23456789';
  const r = crypto.getRandomValues(new Uint8Array(n));
  return Array.from(r, (x) => a[x % a.length]).join('');
}

export function stamp(d = new Date()) {
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}

export const ls = {
  get(k, d) { try { const v = localStorage.getItem('sc_' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('sc_' + k, JSON.stringify(v)); } catch {} },
};

// Who is signed in (null if nobody).
export async function getUser() {
  if (!sb) return null;
  const { data } = await sb.auth.getSession();
  return data.session ? data.session.user : null;
}

// Show a red banner with a sign-in link when login is required but nobody is signed in.
export async function requireLoginBanner() {
  if (!sb || !CFG.requireLogin) return true;
  const u = await getUser();
  if (u) return true;
  const b = document.createElement('a');
  b.href = 'index.html';
  b.className = 'panel';
  b.style.cssText = 'display:block;border-color:#ff5a5a;color:#ff5a5a;text-decoration:none;font-weight:600';
  b.textContent = 'Not signed in: linking and uploads are off. Tap here to sign in.';
  document.body.insertBefore(b, document.body.children[1] || null);
  return false;
}

// Realtime link: both phones join the same broadcast channel named after the pairing code.
// With login required, the channel is private (only your signed-in account can use it).
export function makeLink(code, onMsg, onState) {
  if (!sb) { onState('no-backend'); return { send() {}, ok: () => false }; }
  let ok = false, ch = null;
  (async () => {
    const priv = !!CFG.requireLogin;
    if (priv) {
      const { data } = await sb.auth.getSession();
      if (!data.session) { onState('NOT SIGNED IN'); return; }
      sb.realtime.setAuth(data.session.access_token);
    }
    ch = sb.channel('sc-' + code, { config: { private: priv, broadcast: { self: false, ack: false } } });
    ch.on('broadcast', { event: 'm' }, ({ payload }) => onMsg(payload));
    ch.subscribe((status) => { ok = status === 'SUBSCRIBED'; onState(status); });
  })();
  return {
    send(msg) { if (ok && ch) ch.send({ type: 'broadcast', event: 'm', payload: msg }).catch(() => {}); },
    ok: () => ok,
  };
}

export const ICE = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }];

export async function upload(path, blob, type) {
  if (!sb) throw new Error('no backend');
  const { error } = await sb.storage.from(CFG.bucket).upload(path, blob, { contentType: type, upsert: false });
  if (error && !/exist|duplicate/i.test(error.message || '')) throw error;
}

// Keep the screen on (Screen Wake Lock), re-acquired when the page becomes visible again.
export function keepAwake() {
  let lock = null;
  const get = async () => {
    try { if ('wakeLock' in navigator && document.visibilityState === 'visible') lock = await navigator.wakeLock.request('screen'); } catch {}
  };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') get(); });
  get();
  return () => lock;
}

// Minimal IndexedDB key-value store for clips.
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open('shooting-coach', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('clips', { keyPath: 'key' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction('clips', mode);
    const out = fn(t.objectStore('clips'));
    t.oncomplete = () => res(out && 'result' in out ? out.result : undefined);
    t.onerror = () => rej(t.error);
  });
}
export const clips = {
  put: (v) => tx('readwrite', (s) => s.put(v)),
  get: (k) => tx('readonly', (s) => s.get(k)),
  all: () => tx('readonly', (s) => s.getAll()),
  del: (k) => tx('readwrite', (s) => s.delete(k)),
};

// Size a picture box so the whole camera image fits on screen (portrait or landscape),
// keeping its exact aspect ratio so zone coordinates stay correct.
export function fitStage(stage, getAspect, portraitFrac = 0.5) {
  const fit = () => {
    const ar = getAspect();
    if (!ar || !isFinite(ar)) return;
    const W = stage.parentElement.clientWidth;
    const land = innerWidth > innerHeight;
    const maxH = innerHeight * (land ? 0.8 : portraitFrac);
    let w = W, h = W / ar;
    if (h > maxH) { h = maxH; w = h * ar; }
    stage.style.width = Math.round(w) + 'px';
    stage.style.height = Math.round(h) + 'px';
  };
  addEventListener('resize', fit);
  addEventListener('orientationchange', () => setTimeout(fit, 300));
  return fit;
}
