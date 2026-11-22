// Control phone (S24): setup with live view, shot calls, card events, card photos.
import { sb, $, rid, stamp, ls, makeLink, upload, keepAwake, fitStage } from './common.js';

const liveImg = $('#live');
let liveAr = 0;
const fit = fitStage($('#stage'), () => liveAr, 0.45);
liveImg.addEventListener('load', () => {
  const ar = liveImg.naturalWidth / liveImg.naturalHeight;
  if (Math.abs(ar - liveAr) > 0.01) { liveAr = ar; fit(); }
  $('#ph').classList.add('hide');
});

let code = ls.get('ccode', '');
if (!code) { code = rid(8); ls.set('ccode', code); }
$('#code').value = code;

let link = null, cam = null, lastStatus = 0, live = false, darkRaise = ls.get('darkRaise', true), darkDismissed = false;
let raises = ls.get('raises', []);  // [{session, raise, dur_s, guess, reason, call}]
let selected = null;
const ctlLog = ls.get('ctlLog', []);

function log(s) {
  const line = new Date().toLocaleTimeString() + '  ' + s;
  $('#log').textContent = line + '\n' + $('#log').textContent.slice(0, 4000);
}
function record(ev) { ev.at = new Date().toISOString(); ctlLog.push(ev); ls.set('ctlLog', ctlLog.slice(-2000)); }

function connect() {
  link = makeLink(code, onMsg, (st) => {
    const ok = st === 'SUBSCRIBED';
    $('#pLink').textContent = ok ? 'link ✓' : 'link: ' + String(st).toLowerCase();
    $('#pLink').className = 'pill ' + (ok ? 'ok' : 'bad');
    if (ok) { send({ t: 'ping' }); if (live) send({ t: 'live', on: true }); }
  });
}
function send(m) { link && link.send(m); }
connect();
keepAwake();

$('#btnNewCode').onclick = () => {
  if (!confirm('Make a new pairing code? You will need to type it on the camera phone again.')) return;
  code = rid(8); ls.set('ccode', code); $('#code').value = code; location.reload();
};

// ---------- tabs ----------
function tab(which) {
  $('#setup').classList.toggle('hide', which !== 'setup');
  $('#shoot').classList.toggle('hide', which !== 'shoot');
  $('#tabSetup').className = which === 'setup' ? 'primary' : '';
  $('#tabShoot').className = which === 'shoot' ? 'primary' : '';
  ls.set('tab', which);
  setLive(which === 'setup' && live);
}
$('#tabSetup').onclick = () => tab('setup');
$('#tabShoot').onclick = () => tab('shoot');

// ---------- status from camera ----------
function onMsg(m) {
  if (m.t === 'status') {
    cam = m; lastStatus = Date.now(); renderStatus();
  } else if (m.t === 'frame') {
    liveImg.src = m.img;
  } else if (m.t === 'raise_start') {
    darkDismissed = false;
    $('#cur').innerHTML = `<b>Raise ${m.raise}</b> · recording…`;
    renderDark();
  } else if (m.t === 'raise_end') {
    const r = { session: m.session, raise: m.raise, dur_s: m.dur_s, guess: m.guess, reason: m.reason, call: null };
    raises = raises.filter((x) => !(x.session === r.session && x.raise === r.raise));
    raises.push(r); raises = raises.slice(-200); ls.set('raises', raises);
    selected = r;
    record({ type: 'raise_end', ...m });
    renderRaises();
    renderDark();
    if (navigator.vibrate) navigator.vibrate(40);
  }
}

setInterval(() => {
  const online = Date.now() - lastStatus < 2500;
  $('#pCam').textContent = online ? 'camera ✓' : 'camera: offline';
  $('#pCam').className = 'pill ' + (online ? 'ok' : 'bad');
}, 500);

function renderStatus() {
  const s = cam;
  $('#pMode').textContent = s.mode === 'rec' ? `● REC ${s.recS}s` : s.mode;
  $('#pMode').className = 'pill ' + (s.mode === 'rec' ? 'rec' : '');
  $('#pInfo').textContent = `${s.cam} · ↑${s.pending}`;
  $('#sess').textContent = `session ${s.session} · raise ${s.raise} · card ${s.card}`;
  const pMax = Math.max(40, s.presOn * 2.5);
  $('#barP').style.width = Math.min(100, (s.p / pMax) * 100) + '%';
  $('#thrP').style.left = (s.presOn / pMax) * 100 + '%';
  const aPct = (db) => Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
  $('#barA').style.width = aPct(s.a) + '%';
  $('#thrA').style.left = aPct(s.audThr) + '%';
  if (!sliding) { $('#sP').value = s.presOn; $('#sA').value = s.audThr; }
  $('#vP').textContent = s.presOn; $('#vA').textContent = s.audThr;
  $('#btnAuto').textContent = 'Auto trigger: ' + (s.auto ? 'ON' : 'OFF'); $('#btnAuto').className = s.auto ? 'on' : '';
  $('#btnUpload').textContent = 'Upload videos: ' + (s.upload ? 'ON' : 'OFF'); $('#btnUpload').className = s.upload ? 'on' : '';
  $('#btnRec').textContent = s.mode === 'rec' ? '■ Stop recording' : '● Manual record';
  drawZone(s.zone);
  renderDark();
}

function renderDark() {
  const aiming = cam && cam.mode === 'rec';
  $('#dark').classList.toggle('show', !!(darkRaise && aiming && !darkDismissed && !$('#shoot').classList.contains('hide')));
}
$('#dark').onclick = () => { darkDismissed = true; renderDark(); };

// ---------- setup controls ----------
let sliding = false;
for (const id of ['#sP', '#sA']) {
  $(id).addEventListener('input', () => { sliding = true; });
  $(id).addEventListener('change', () => {
    sliding = false;
    send({ t: 'thr', presOn: +$('#sP').value, audThr: +$('#sA').value });
  });
}
function setLive(on) {
  send({ t: 'live', on });
  if (!on) { $('#ph').classList.remove('hide'); $('#ph').textContent = 'Live view is off'; }
  $('#btnLive').textContent = 'Live view: ' + (live ? 'ON' : 'OFF');
  $('#btnLive').className = live ? 'on' : '';
}
$('#btnLive').onclick = () => { live = !live; setLive(live); };
$('#btnBg').onclick = () => { send({ t: 'bg' }); log('background reset sent'); };
$('#btnAuto').onclick = () => cam && send({ t: 'auto', on: !cam.auto });
$('#btnUpload').onclick = () => cam && send({ t: 'upload', on: !cam.upload });
$('#btnRec').onclick = () => cam && send({ t: 'rec', on: cam.mode !== 'rec' });
let camDark = false;
$('#btnCamDark').onclick = () => { camDark = !camDark; send({ t: 'dark', on: camDark }); $('#btnCamDark').className = camDark ? 'on' : ''; };
$('#btnNewSession').onclick = () => {
  if (!confirm('Start a new session?')) return;
  const id = `${stamp()}_${rid(5)}`;
  send({ t: 'session', id }); record({ type: 'new_session', id }); log('new session ' + id);
  uploadCtlLog();
};

// zone drawing on the live picture
const ov = $('#ov'), octx = ov.getContext('2d');
let drag = null, dragZone = null;
function drawZone(z) {
  const w = ov.clientWidth, h = ov.clientHeight;
  if (!w || !h) return;
  if (ov.width !== w) ov.width = w;
  if (ov.height !== h) ov.height = h;
  octx.clearRect(0, 0, w, h);
  const zz = dragZone || z;
  if (!zz) return;
  octx.lineWidth = 3; octx.strokeStyle = cam && cam.mode === 'rec' ? '#ff3b3b' : '#ffb020';
  octx.strokeRect(zz.x * w, zz.y * h, zz.w * w, zz.h * h);
}
const pos = (e) => { const b = ov.getBoundingClientRect(); return [(e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height]; };
ov.addEventListener('pointerdown', (e) => { drag = pos(e); });
ov.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const [x, y] = pos(e);
  dragZone = { x: Math.min(x, drag[0]), y: Math.min(y, drag[1]), w: Math.abs(x - drag[0]), h: Math.abs(y - drag[1]) };
  drawZone();
});
ov.addEventListener('pointerup', () => {
  if (dragZone && dragZone.w > 0.03 && dragZone.h > 0.03) { send({ t: 'zone', zone: dragZone }); log('zone sent'); }
  drag = null; dragZone = null;
});

// ---------- shoot: calls ----------
function sendCall(call, dir) {
  if (!selected) { log('no raise to call yet'); return; }
  const c = { call, dir: dir || null, at: new Date().toISOString() };
  selected.call = c; ls.set('raises', raises);
  send({ t: 'call', raise: selected.raise, call: c });
  record({ type: 'call', session: selected.session, raise: selected.raise, ...c });
  log(`raise ${selected.raise}: ${call}${dir ? ' ' + dir : ''}`);
  if (navigator.vibrate) navigator.vibrate(25);
  renderRaises();
}
document.querySelectorAll('#grid button').forEach((b) => {
  b.onclick = () => b.dataset.call ? sendCall(b.dataset.call) : sendCall('direction', b.dataset.dir);
});
$('#btnUnsure').onclick = () => sendCall('unsure');
$('#btnNoShot').onclick = () => sendCall('no_shot');

const ARROW = { high: '↑', 'high-right': '↗', right: '→', 'low-right': '↘', low: '↓', 'low-left': '↙', left: '←', 'high-left': '↖' };
function callText(c) {
  if (!c) return '<span class="small">no call</span>';
  if (c.call === 'perfect') return '✅ perfect';
  if (c.call === 'direction') return ARROW[c.dir] + ' ' + c.dir;
  if (c.call === 'unsure') return '❔ not sure';
  if (c.call === 'no_shot') return '✖ no shot';
  return c.call;
}
function renderRaises() {
  const sess = cam ? cam.session : (raises.length ? raises[raises.length - 1].session : null);
  const mine = raises.filter((r) => r.session === sess).slice().reverse();
  if (selected) {
    $('#cur').innerHTML = `<b>Raise ${selected.raise}</b> · ${selected.dur_s} s · app thinks: <b>${selected.guess === 'shot' ? 'shot' : 'no shot'}</b><br>your call: ${callText(selected.call)}`;
  }
  const el = $('#raises'); el.innerHTML = '';
  for (const r of mine.slice(0, 15)) {
    const d = document.createElement('div');
    if (selected && r.raise === selected.raise && r.session === selected.session) d.className = 'sel';
    d.innerHTML = `<span>#${r.raise} · ${r.dur_s}s · ${r.guess === 'shot' ? 'shot?' : 'no shot?'}</span><span>${callText(r.call)}</span>`;
    d.onclick = () => { selected = r; renderRaises(); };
    el.appendChild(d);
  }
}

// ---------- shoot: events ----------
$('#btnCard').onclick = () => { send({ t: 'event', kind: 'card_done' }); record({ type: 'card_done' }); log('card done'); uploadCtlLog(); };
$('#btnRefill').onclick = () => { if (!confirm('Cylinder refilled?')) return; send({ t: 'event', kind: 'refill' }); record({ type: 'refill' }); log('refill'); };
$('#btnDarkRaise').onclick = () => {
  darkRaise = !darkRaise; ls.set('darkRaise', darkRaise);
  $('#btnDarkRaise').textContent = 'Dark while aiming: ' + (darkRaise ? 'ON' : 'OFF');
  $('#btnDarkRaise').className = darkRaise ? 'on' : '';
};
$('#btnDarkRaise').textContent = 'Dark while aiming: ' + (darkRaise ? 'ON' : 'OFF');
$('#btnDarkRaise').className = darkRaise ? 'on' : '';
$('#btnEnd').onclick = () => {
  if (!confirm('End this session?')) return;
  send({ t: 'end' }); record({ type: 'end_session' }); log('session ended'); uploadCtlLog();
};

// card photo: downscale to max 3000 px, upload
$('#photo').onchange = async (e) => {
  const f = e.target.files && e.target.files[0];
  if (!f) return;
  const sess = cam ? cam.session : 'unknown';
  const card = cam ? cam.card : 0;
  log('uploading card photo…');
  try {
    const img = await createImageBitmap(f);
    const k = Math.min(1, 3000 / Math.max(img.width, img.height));
    const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.92));
    await upload(`${sess}/card-${card}-${Date.now()}.jpg`, blob, 'image/jpeg');
    record({ type: 'card_photo', session: sess, card });
    log('card photo uploaded ✓');
  } catch (err) { log('card photo FAILED: ' + (err.message || err)); alert('Card photo upload failed. Take it with the normal camera as backup.'); }
  e.target.value = '';
};

async function uploadCtlLog() {
  if (!sb || !cam) return;
  try {
    const mine = ctlLog.filter((x) => !x.session || x.session === cam.session);
    await upload(`${cam.session}/control-log-${Date.now()}.json`, new Blob([JSON.stringify({ session: cam.session, raises: raises.filter((r) => r.session === cam.session), log: mine })], { type: 'application/json' }), 'application/json');
  } catch (e) { log('log upload failed: ' + e.message); }
}

tab(ls.get('tab', 'setup'));
renderRaises();
if (!sb) log('No backend configured.');
