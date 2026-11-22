// Camera phone (iPhone 11): detects raises in the zone, records one clip per raise,
// guesses the shot from sound, stores clips locally and uploads them.
import { CFG, sb, $, pad3, rid, stamp, ls, makeLink, upload, keepAwake, clips, fitStage, requireLoginBanner, ICE } from './common.js';

const video = $('#v'), ov = $('#ov'), octx = ov.getContext('2d');
const fit = fitStage($('#stage'), () => video.videoWidth / video.videoHeight, 0.55);
video.addEventListener('loadedmetadata', fit);
video.addEventListener('resize', fit);  // phone rotated
const S = {
  code: ls.get('code', ''),
  session: ls.get('session', null),
  raise: ls.get('raise', 0),
  card: ls.get('card', 1),
  zone: ls.get('zone', { x: 0.2, y: 0.2, w: 0.6, h: 0.5 }),
  presOn: ls.get('presOn', 14),
  audThr: ls.get('audThr', -20),
  auto: true, upload: ls.get('upload', true), live: false, crop: ls.get('crop', false), phase: 'free',
  mode: 'off', // off | idle | rec | stopping
};
if (!S.session) newSession();

let stream = null, mime = '', settings = {}, link = null;
let audioCtx = null, analyser = null, abuf = null;
let R = null, recorder = null;
const pendingCalls = {};   // raise -> call that arrived before the clip was saved
let eventsSinceRaise = [];
const sessionLog = [];

function log(s) {
  const el = $('#log');
  const line = new Date().toLocaleTimeString() + '  ' + s;
  el.textContent = line + '\n' + el.textContent.slice(0, 4000);
  sessionLog.push({ at: Date.now(), msg: s });
}

function newSession(id) {
  S.session = id || `${stamp()}_${rid(5)}`;
  S.raise = 0; S.card = 1;
  ls.set('session', S.session); ls.set('raise', 0); ls.set('card', 1);
}

// ---------- pairing ----------
$('#code').value = S.code;
$('#btnPair').onclick = () => {
  S.code = $('#code').value.trim().toLowerCase();
  ls.set('code', S.code);
  connect();
};
function connect() {
  if (!S.code) { $('#pLink').textContent = 'link: no code'; return; }
  link = makeLink(S.code, onMsg, (st) => {
    const ok = st === 'SUBSCRIBED';
    $('#pLink').textContent = ok ? 'link ✓' : 'link: ' + st.toLowerCase();
    $('#pLink').className = 'pill ' + (ok ? 'ok' : 'bad');
    if (ok) sendStatus();
  });
}
requireLoginBanner().then(connect);

function send(m) { link && link.send(m); }

// ---------- camera start ----------
$('#btnStart').onclick = start;
async function start() {
  $('#btnStart').disabled = true;
  const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
  const tries = [
    { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60 } }, audio },
    { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } }, audio },
    { video: { facingMode: 'environment' }, audio: true },
  ];
  let err = null;
  for (const c of tries) {
    try { stream = await navigator.mediaDevices.getUserMedia(c); break; } catch (e) { err = e; }
  }
  if (!stream) { alert('Camera failed: ' + (err && err.message)); $('#btnStart').disabled = false; return; }
  video.srcObject = stream;
  await video.play().catch(() => {});
  settings = stream.getVideoTracks()[0].getSettings();

  for (const m of ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']) {
    if (window.MediaRecorder && MediaRecorder.isTypeSupported(m)) { mime = m; break; }
  }

  try {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    await audioCtx.resume();
    const src = audioCtx.createMediaStreamSource(stream);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 2048;
    abuf = new Float32Array(analyser.fftSize);
    src.connect(analyser);
  } catch (e) { log('audio failed: ' + e.message); }

  keepAwake();
  $('#btnStart').classList.add('hide');
  $('#main').classList.remove('hide');
  $('#pairBox').classList.add('hide');
  fit();
  S.mode = 'idle';
  log(`camera ${settings.width}x${settings.height} @ ${settings.frameRate}fps, ${mime || 'NO RECORDER'}`);
  frameLoop();
  setInterval(sendStatus, 300);
  setInterval(sendFrame, 350);
  setInterval(uploadLoop, 4000);
  refreshClips();
}

// ---------- per-frame analysis ----------
const PW = 48, PH = 36;
const pc = document.createElement('canvas'); pc.width = PW; pc.height = PH;
const pctx = pc.getContext('2d', { willReadFrequently: true });
let bg = null, prev = null, onCount = 0, offMs = 0, lastT = 0, lastShotT = -1e9;
// The empty-zone reference is only taken on request (camera start, or 'Set empty background'),
// never right after drawing the zone: the shooter usually draws it with the pistol up.
let bgRequest = true, needBg = true;
// After a recording ends, the zone must look empty again (pistol lowered) before a new recording can start.
let armed = true, calmMs = 0, unarmedMs = 0;
let cur = { p: 0, m: 0, a: -100 };

function measure() {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw) return null;
  const z = S.zone;
  pctx.drawImage(video, z.x * vw, z.y * vh, Math.max(2, z.w * vw), Math.max(2, z.h * vh), 0, 0, PW, PH);
  const d = pctx.getImageData(0, 0, PW, PH).data, n = PW * PH, g = new Float32Array(n);
  let mean = 0;
  for (let i = 0; i < n; i++) { const v = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]; g[i] = v; mean += v; }
  mean /= n;
  for (let i = 0; i < n; i++) g[i] -= mean;  // remove overall brightness (light flicker)
  if (!bg && bgRequest) { bg = g.slice(); bgRequest = false; needBg = false; log('empty background set'); }
  if (!bg) { prev = g; return { p: 0, m: 0, g, noBg: true }; }
  let p = 0, m = 0;
  for (let i = 0; i < n; i++) { p += Math.abs(g[i] - bg[i]); if (prev) m += Math.abs(g[i] - prev[i]); }
  prev = g;
  return { p: p / n, m: m / n, g };
}

function audioPeak() {
  if (!analyser) return -100;
  analyser.getFloatTimeDomainData(abuf);
  let pk = 0;
  for (let i = 0; i < abuf.length; i++) { const v = Math.abs(abuf[i]); if (v > pk) pk = v; }
  return pk > 0 ? 20 * Math.log10(pk) : -100;
}

function frameLoop() {
  const tick = () => {
    const now = performance.now();
    const dt = lastT ? now - lastT : 16; lastT = now;
    const r = measure();
    const a = audioPeak();
    if (r) {
      cur = { p: r.p, m: r.m, a };
      const presOff = S.presOn * 0.6;
      if (r.noBg) { /* waiting for 'Set empty background' */ }
      else if (S.mode === 'idle') {
        if (r.p < presOff) for (let i = 0; i < bg.length; i++) bg[i] = bg[i] * 0.97 + r.g[i] * 0.03;
        if (!armed) {
          onCount = 0;
          if (r.p < presOff) { calmMs += dt; unarmedMs = 0; if (calmMs > 400) armed = true; }
          else {
            calmMs = 0; unarmedMs += dt;
            if (unarmedMs > 10000) {   // never looks empty: the reference picture is wrong
              unarmedMs = 0; bg = null; needBg = true;
              log('zone never looks empty: lower the pistol and set the empty background again');
            }
          }
        } else {
          onCount = S.auto && r.p > S.presOn ? onCount + 1 : 0;
          if (onCount >= 4) startRaise('auto');
        }
      } else if (S.mode === 'rec' && R) {
        if (R.crop) drawCrop(R);
        const t = now - R.t0;
        R.tl.t.push(Math.round(t)); R.tl.p.push(+r.p.toFixed(2)); R.tl.m.push(+r.m.toFixed(2)); R.tl.a.push(+a.toFixed(1));
        if (a > S.audThr && now - lastShotT > 400) {
          lastShotT = now;
          R.shots.push({ t_ms: Math.round(t), db: +a.toFixed(1) });
          log(`sound spike ${a.toFixed(1)} dB at ${(t / 1000).toFixed(2)} s`);
        }
        if (R.trigger === 'auto') {
          offMs = r.p < presOff ? offMs + dt : 0;
          if (offMs > 600) stopRaise('lowered');
        }
        if (t > 45000) {
          stopRaise('timeout');
          // 45 s in the zone = the reference picture is wrong (stuck). Ask for a new one.
          bg = null; needBg = true; log('recording got stuck: lower the pistol and set the empty background again');
        }
      }
      drawOverlay();
      updateBars();
    }
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(tick); else requestAnimationFrame(tick);
  };
  if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(tick); else requestAnimationFrame(tick);
}

function updateBars() {
  const pMax = Math.max(40, S.presOn * 2.5);
  $('#barP').style.width = Math.min(100, (cur.p / pMax) * 100) + '%';
  $('#thrP').style.left = (S.presOn / pMax) * 100 + '%';
  const aPct = (db) => Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
  $('#barA').style.width = aPct(cur.a) + '%';
  $('#thrA').style.left = aPct(S.audThr) + '%';
  $('#pMode').textContent = needBg && S.mode !== 'rec' ? 'set empty background!' : S.mode === 'rec' ? '● REC ' + ((performance.now() - R.t0) / 1000).toFixed(1) + 's' : S.mode;
  $('#pMode').className = 'pill ' + (S.mode === 'rec' ? 'rec' : '');
  $('#pRaise').textContent = `raise ${S.raise} · card ${S.card}`;
  const rec = S.mode === 'rec';
  $('#btnStop').classList.toggle('hide', !rec);
  $('#btnRec').textContent = rec ? '■ Stop recording' : '● Manual record';
}

// ---------- zone drawing ----------
function drawOverlay() {
  const w = ov.clientWidth, h = ov.clientHeight;
  if (ov.width !== w) ov.width = w;
  if (ov.height !== h) ov.height = h;
  octx.clearRect(0, 0, w, h);
  const z = S.zone;
  octx.lineWidth = 3;
  octx.strokeStyle = S.mode === 'rec' ? '#ff3b3b' : '#ffb020';
  octx.strokeRect(z.x * w, z.y * h, z.w * w, z.h * h);
}
let dragStart = null;
ov.addEventListener('pointerdown', (e) => { const b = ov.getBoundingClientRect(); dragStart = [(e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height]; });
ov.addEventListener('pointermove', (e) => {
  if (!dragStart) return;
  const b = ov.getBoundingClientRect();
  const x = (e.clientX - b.left) / b.width, y = (e.clientY - b.top) / b.height;
  setZone({ x: Math.min(x, dragStart[0]), y: Math.min(y, dragStart[1]), w: Math.abs(x - dragStart[0]), h: Math.abs(y - dragStart[1]) }, false);
});
ov.addEventListener('pointerup', () => { if (dragStart) setZone(S.zone, true); dragStart = null; });

function setZone(z, final) {
  const c = (v) => Math.max(0, Math.min(1, v));
  S.zone = { x: c(z.x), y: c(z.y), w: Math.max(0.03, c(z.w)), h: Math.max(0.03, c(z.h)) };
  if (final) { ls.set('zone', S.zone); bg = null; prev = null; needBg = true; log('zone set: lower the pistol, then Set empty background'); }
}

// ---------- recording ----------
function startRaise(trigger) {
  if (!mime || S.mode !== 'idle') return;
  S.raise++; ls.set('raise', S.raise);
  onCount = 0; offMs = 0;
  R = { idx: S.raise, phase: S.phase, trigger, t0: performance.now(), startedAt: Date.now(), shots: [], tl: { t: [], p: [], m: [], a: [] }, chunks: [], events: eventsSinceRaise };
  eventsSinceRaise = [];
  let recStream = stream;
  if (S.crop) {
    try {
      R.crop = cropFor(S.zone);
      R.cc = document.createElement('canvas'); R.cc.width = R.crop.w; R.cc.height = R.crop.h;
      R.cctx = R.cc.getContext('2d');
      drawCrop(R);
      R.cs = R.cc.captureStream(Math.round(settings.frameRate || 30));
      recStream = new MediaStream([...R.cs.getVideoTracks(), ...stream.getAudioTracks()]);
    } catch (e) { log('crop failed, recording full frame: ' + e.message); R.crop = null; recStream = stream; }
  }
  const rec = new MediaRecorder(recStream, { mimeType: mime, videoBitsPerSecond: CFG.videoBitsPerSecond || 5000000, audioBitsPerSecond: 128000 });
  const myR = R;
  rec.ondataavailable = (e) => { if (e.data && e.data.size) myR.chunks.push(e.data); };
  rec.onstart = () => { myR.recStartMs = Math.round(performance.now() - myR.t0); };
  rec.onstop = () => finalize(myR);
  rec.start(1000);
  recorder = rec;
  S.mode = 'rec';
  send({ t: 'raise_start', raise: R.idx, session: S.session });
  log(`raise ${R.idx} start (${trigger})`);
}

function stopRaise(reason) {
  if (S.mode !== 'rec' || !R) return;
  S.mode = 'stopping';
  R.reason = reason;
  R.durMs = Math.round(performance.now() - R.t0);
  try { recorder.stop(); } catch (e) { log('stop error ' + e.message); finalize(R); }
}

async function finalize(r) {
  const id = 'r' + pad3(r.idx);
  const blob = new Blob(r.chunks, { type: mime.split(';')[0] });
  const guess = r.shots.length ? 'shot' : 'no_shot';
  const meta = {
    v: 1, session: S.session, raise: r.idx, id, card: S.card, trigger: r.trigger, end_reason: r.reason,
    started_at: new Date(r.startedAt).toISOString(), duration_ms: r.durMs, rec_start_offset_ms: r.recStartMs ?? null,
    phase: r.phase, crop: r.crop || null,
    mime, bytes: blob.size, video: settings, zone: S.zone, thresholds: { presOn: S.presOn, presOff: S.presOn * 0.6, audThr: S.audThr },
    app_guess: guess, shots: r.shots, call: pendingCalls[r.idx] || null, events_before: r.events,
    timeline: r.tl, device: navigator.userAgent,
  };
  delete pendingCalls[r.idx];
  try {
    await clips.put({ key: `${S.session}/${id}`, session: S.session, id, blob, meta, metaVer: 1, metaUp: 0, vidUp: false, created: Date.now() });
  } catch (e) { log('SAVE FAILED: ' + e.message); }
  if (r.cs) r.cs.getTracks().forEach((t) => t.stop());
  send({ t: 'raise_end', raise: r.idx, phase: r.phase, session: S.session, dur_s: +(r.durMs / 1000).toFixed(1), guess, nshots: r.shots.length, reason: r.reason });
  log(`raise ${r.idx} saved: ${(r.durMs / 1000).toFixed(1)} s, ${(blob.size / 1e6).toFixed(1)} MB, guess ${guess}`);
  R = null; recorder = null;
  armed = false; calmMs = 0; unarmedMs = 0;
  S.mode = 'idle';
  refreshClips();
  setTimeout(uploadLoop, 500);
}

async function applyCall(m) {
  if (R && R.idx === m.raise || S.mode === 'stopping') { pendingCalls[m.raise] = m.call; }
  const c = await clips.get(`${S.session}/r${pad3(m.raise)}`).catch(() => null);
  if (!c) { pendingCalls[m.raise] = m.call; return; }
  c.meta.call = m.call;
  c.metaVer++;
  await clips.put(c);
  log(`raise ${m.raise} call: ${m.call.call}${m.call.dir ? ' ' + m.call.dir : ''}`);
  refreshClips();
  setTimeout(uploadLoop, 300);
}

// ---------- upload ----------
let uploading = false;
async function uploadLoop() {
  if (uploading || !sb || S.mode === 'rec' || S.mode === 'stopping') return;
  uploading = true;
  try {
    const all = (await clips.all()).sort((a, b) => a.created - b.created);
    for (const c of all) {
      if (S.mode === 'rec') break;
      const base = `${c.session}/${c.id}`;
      if (c.metaUp < c.metaVer) {
        await upload(`${base}-meta-v${c.metaVer}-${Date.now()}.json`, new Blob([JSON.stringify(c.meta)], { type: 'application/json' }), 'application/json');
        c.metaUp = c.metaVer; await clips.put(c);
      }
      if (S.upload && !c.vidUp) {
        const ext = c.meta.mime.includes('mp4') ? 'mp4' : 'webm';
        await upload(`${base}.${ext}`, c.blob, c.meta.mime.split(';')[0]);
        c.vidUp = true; await clips.put(c);
        log(`uploaded ${c.id}`);
      }
    }
    $('#pUp').className = 'pill ok';
  } catch (e) {
    log('upload error: ' + (e.message || e));
    $('#pUp').className = 'pill bad';
  }
  uploading = false;
  refreshClips();
}

// Manual upload of one clip (works whether "Upload videos" is ON or OFF)
let manualBusy = Promise.resolve();
function uploadClip(key) {
  manualBusy = manualBusy.then(async () => {
    const c = await clips.get(key).catch(() => null);
    if (!c || !sb) return;
    const base = `${c.session}/${c.id}`;
    try {
      if (c.metaUp < c.metaVer) {
        await upload(`${base}-meta-v${c.metaVer}-${Date.now()}.json`, new Blob([JSON.stringify(c.meta)], { type: 'application/json' }), 'application/json');
        c.metaUp = c.metaVer; await clips.put(c);
      }
      if (!c.vidUp) {
        log(`uploading ${c.id} (${(c.blob.size / 1e6).toFixed(1)} MB)…`);
        const ext = c.meta.mime.includes('mp4') ? 'mp4' : 'webm';
        await upload(`${base}.${ext}`, c.blob, c.meta.mime.split(';')[0]);
        c.vidUp = true; await clips.put(c);
        log(`uploaded ${c.id} ✓`);
      }
    } catch (e) { log(`upload of ${c.id} failed: ${e.message || e}`); }
    refreshClips();
  });
  return manualBusy;
}
async function uploadAllNow() {
  const all = (await clips.all()).filter((c) => !c.vidUp).sort((a, b) => a.created - b.created);
  log(`uploading ${all.length} clips…`);
  for (const c of all) await uploadClip(c.key);
}

async function uploadSessionLog(tag) {
  if (!sb) return;
  try {
    await upload(`${S.session}/camera-log-${tag}-${Date.now()}.json`, new Blob([JSON.stringify({ session: S.session, raise: S.raise, card: S.card, log: sessionLog })], { type: 'application/json' }), 'application/json');
  } catch (e) { log('log upload error: ' + e.message); }
}

// ---------- clips list ----------
let pendingCount = 0, onPhone = 0, clipStates = [];
async function refreshClips() {
  const all = (await clips.all().catch(() => [])).sort((a, b) => b.created - a.created);
  pendingCount = all.filter((c) => (!c.vidUp && S.upload) || c.metaUp < c.metaVer).length;
  onPhone = all.filter((c) => !c.vidUp).length;
  clipStates = all.slice(0, 40).map((c) => ({ s: c.session, r: c.meta.raise, up: !!c.vidUp, mb: +(c.blob.size / 1e6).toFixed(1) }));
  const mb = all.reduce((s, c) => s + (c.blob ? c.blob.size : 0), 0) / 1e6;
  $('#clipSum').textContent = `${all.length} clips, ${mb.toFixed(0)} MB on phone, ${onPhone} not uploaded`;
  $('#pUp').textContent = sb ? `upload: ${pendingCount} waiting` : 'upload: no backend';
  const list = $('#clipList'); list.innerHTML = '';
  for (const c of all.slice(0, 12)) {
    const d = document.createElement('div');
    const call = c.meta.call ? (c.meta.call.call + (c.meta.call.dir ? ' ' + c.meta.call.dir : '')) : '–';
    d.innerHTML = `<span>${c.session === S.session ? '' : '(old) '}${c.id} · ${(c.meta.duration_ms / 1000).toFixed(1)} s · ${(c.blob.size / 1e6).toFixed(1)} MB · call: ${call}</span>
      <span class="clipBtns"><button data-a="play">▶</button>${c.vidUp ? '<span title="uploaded">☁️</span>' : '<button data-a="up">☁️ Upload</button>'}<button data-a="save">⤴</button><button data-a="del" class="danger">🗑</button></span>`;
    d.querySelector('[data-a=play]').onclick = () => play(c);
    const ub = d.querySelector('[data-a=up]');
    if (ub) ub.onclick = () => { ub.disabled = true; ub.textContent = '…'; uploadClip(c.key); };
    d.querySelector('[data-a=save]').onclick = () => saveClip(c);
    d.querySelector('[data-a=del]').onclick = () => {
      if (confirm(`Delete ${c.id} from this phone?${c.vidUp ? ' (The uploaded copy stays in the cloud.)' : ' It has NOT been uploaded.'}`)) deleteClip(c.key);
    };
    list.appendChild(d);
  }
}
async function deleteClip(key) {
  const c = await clips.get(key).catch(() => null);
  if (!c) return;
  await clips.del(key);
  log(`deleted ${c.id} from phone${c.vidUp ? ' (cloud copy kept)' : ''}`);
  refreshClips();
}
async function saveClip(c) {
  const name = `${c.session}_${c.id}.${c.meta.mime.includes('mp4') ? 'mp4' : 'webm'}`;
  const file = new File([c.blob], name, { type: c.meta.mime.split(';')[0] });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file] }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; a.click();
}
function play(c) {
  const p = $('#player');
  p.src = URL.createObjectURL(c.blob);
  p.classList.remove('hide');
  p.play().catch(() => {});
  p.onclick = (e) => { if (e.target === p && p.paused) { p.classList.add('hide'); URL.revokeObjectURL(p.src); } };
  p.onended = () => { p.classList.add('hide'); };
}
$('#btnClean').onclick = async () => {
  const all = await clips.all();
  const done = all.filter((c) => c.vidUp && c.metaUp >= c.metaVer);
  if (!confirm(`Delete ${done.length} uploaded clips from this phone?`)) return;
  for (const c of done) await clips.del(c.key);
  refreshClips();
};

// ---------- buttons ----------
$('#btnBg').onclick = () => { bg = null; prev = null; bgRequest = true; };
function setAuto(on) { S.auto = on; $('#btnAuto').textContent = 'Auto: ' + (on ? 'ON' : 'OFF'); $('#btnAuto').className = on ? 'on' : ''; }
$('#btnAuto').onclick = () => setAuto(!S.auto);
function manualRec(on) {
  if (on && S.mode === 'idle') startRaise('manual');
  else if (!on && S.mode === 'rec') stopRaise('manual');
}
$('#btnRec').onclick = () => manualRec(S.mode !== 'rec');
function setDark(on) { $('#dark').classList.toggle('show', on); }
$('#btnDark').onclick = () => setDark(true);
$('#dark').onclick = () => setDark(false);
function setUpload(on) { S.upload = on; ls.set('upload', on); $('#btnUpload').textContent = 'Auto-upload: ' + (on ? 'ON' : 'OFF'); $('#btnUpload').className = on ? 'on' : ''; refreshClips(); }
$('#btnUpload').onclick = () => setUpload(!S.upload);
setUpload(S.upload);

// ---------- messages from control ----------
function onMsg(m) {
  switch (m.t) {
    case 'ping': sendStatus(); break;
    case 'session':
      if (S.mode === 'rec') stopRaise('session');
      uploadSessionLog('end');
      newSession(m.id); log('new session ' + S.session); refreshClips(); break;
    case 'zone': setZone(m.zone, true); break;
    case 'thr':
      if (m.presOn != null) { S.presOn = m.presOn; ls.set('presOn', m.presOn); }
      if (m.audThr != null) { S.audThr = m.audThr; ls.set('audThr', m.audThr); }
      break;
    case 'bg': bg = null; prev = null; bgRequest = true; break;
    case 'auto': setAuto(!!m.on); break;
    case 'rec': manualRec(!!m.on); break;
    case 'dark': setDark(!!m.on); break;
    case 'live': S.live = !!m.on; break;
    case 'upload': setUpload(!!m.on); break;
    case 'upload_clip': clips.all().then((all) => { const c = all.find((x) => x.session === m.session && x.meta.raise === m.raise); if (c) uploadClip(c.key); }); break;
    case 'upload_all': uploadAllNow(); break;
    case 'stop': if (S.mode === 'rec') stopRaise('stopped'); break;
    case 'delete_clip': clips.all().then((all) => { const c = all.find((x) => x.session === m.session && x.meta.raise === m.raise); if (c) deleteClip(c.key); }); break;
    case 'call': applyCall(m); break;
    case 'phase': S.phase = m.phase || 'free'; log('phase: ' + S.phase); break;
    case 'crop': setCrop(!!m.on); break;
    case 'rtc_req': startRtc(); break;
    case 'rtc_answer': if (rtc) rtc.setRemoteDescription(m.sdp).catch((e) => log('rtc answer: ' + e.message)); break;
    case 'rtc_ice': if (rtc && m.c) rtc.addIceCandidate(m.c).catch(() => {}); break;
    case 'rtc_stop': stopRtc(); break;
    case 'event': {
      const ev = { kind: m.kind, at: new Date().toISOString(), card: S.card };
      eventsSinceRaise.push(ev);
      if (m.kind === 'card_done') { S.card++; ls.set('card', S.card); uploadSessionLog('card'); }
      log('event ' + m.kind);
      break;
    }
    case 'end': if (S.mode === 'rec') stopRaise('end'); uploadSessionLog('end'); log('session ended'); break;
  }
}

function sendStatus() {
  if (!link) return;
  send({
    t: 'status', session: S.session, mode: S.mode, raise: S.raise, card: S.card,
    recS: S.mode === 'rec' && R ? +((performance.now() - R.t0) / 1000).toFixed(1) : 0,
    p: +cur.p.toFixed(1), a: +cur.a.toFixed(1), presOn: S.presOn, audThr: S.audThr, zone: S.zone,
    auto: S.auto, upload: S.upload, pending: pendingCount, live: S.live, crop: S.crop, phase: S.phase, needBg, onPhone, clips: clipStates,
    cam: settings.width ? `${settings.width}x${settings.height}@${Math.round(settings.frameRate || 0)}` : 'off',
  });
}

const fc = document.createElement('canvas');
function sendFrame() {
  if (!S.live || !link || !link.ok() || !video.videoWidth) return;
  const w = 360, h = Math.round((video.videoHeight / video.videoWidth) * w);
  fc.width = w; fc.height = h;
  fc.getContext('2d').drawImage(video, 0, 0, w, h);
  send({ t: 'frame', img: fc.toDataURL('image/jpeg', 0.5) });
}

$('#info').textContent = sb ? '' : 'No backend configured: recording works, linking/upload disabled.';

// ---------- crop recording (optional): record only the area around the raise zone ----------
function cropFor(z) {
  const vw = video.videoWidth, vh = video.videoHeight;
  let x = (z.x - z.w * 0.6) * vw, y = (z.y - z.h * 0.6) * vh, w = z.w * 2.2 * vw, h = z.h * 2.2 * vh;
  x = Math.max(0, x); y = Math.max(0, y);
  w = Math.min(vw - x, w); h = Math.min(vh - y, h);
  return { x: Math.round(x), y: Math.round(y), w: Math.floor(w / 2) * 2, h: Math.floor(h / 2) * 2 };
}
function drawCrop(r) { const c = r.crop; r.cctx.drawImage(video, c.x, c.y, c.w, c.h, 0, 0, c.w, c.h); }
function setCrop(on) {
  S.crop = on; ls.set('crop', on);
  $('#btnCrop').textContent = 'Record: ' + (on ? 'crop around zone' : 'full frame');
  $('#btnCrop').className = on ? 'on' : '';
}
$('#btnCrop').onclick = () => setCrop(!S.crop);
setCrop(S.crop);

// ---------- real video live view to the control phone (WebRTC) ----------
let rtc = null;
async function startRtc() {
  stopRtc();
  if (!stream) return;
  try {
    rtc = new RTCPeerConnection({ iceServers: ICE });
    const vt = stream.getVideoTracks()[0];
    const ms = new MediaStream([vt]);
    try {
      rtc.addTransceiver(vt, { direction: 'sendonly', streams: [ms], sendEncodings: [{ maxBitrate: 1200000, maxFramerate: 30, scaleResolutionDownBy: Math.max(1, Math.min(video.videoWidth, video.videoHeight) / 540) }] });
    } catch { rtc.addTrack(vt, ms); }
    rtc.onicecandidate = (e) => { if (e.candidate) send({ t: 'rtc_ice', c: e.candidate.toJSON() }); };
    rtc.onconnectionstatechange = () => log('video link: ' + rtc.connectionState);
    const offer = await rtc.createOffer();
    await rtc.setLocalDescription(offer);
    send({ t: 'rtc_offer', sdp: rtc.localDescription.toJSON() });
  } catch (e) { log('video link failed: ' + e.message); }
}
function stopRtc() { if (rtc) { try { rtc.close(); } catch {} rtc = null; } }

$('#btnUpAll').onclick = () => uploadAllNow();
$('#btnStop').onclick = () => { if (S.mode === 'rec') stopRaise('stopped'); };
