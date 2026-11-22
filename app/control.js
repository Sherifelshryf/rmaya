// Control phone (S24): setup with live view, shot calls, card events, card photos.
import { sb, $, rid, stamp, ls, makeLink, upload, keepAwake, fitStage, requireLoginBanner, ICE } from './common.js';
import { openCardEditor } from './cardmark.js';

const liveImg = $('#live');
let liveAr = 0;
const fit = fitStage($('#stage'), () => liveAr, 0.45);
liveImg.addEventListener('load', () => {
  const ar = liveImg.naturalWidth / liveImg.naturalHeight;
  if (Math.abs(ar - liveAr) > 0.01) { liveAr = ar; fit(); }
  $('#ph').classList.add('hide');
});
const liveV = $('#liveV');
const vidAr = () => { if (liveV.videoWidth) { liveAr = liveV.videoWidth / liveV.videoHeight; fit(); } };
liveV.addEventListener('loadedmetadata', vidAr);
liveV.addEventListener('resize', vidAr);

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
    if (ok) { send({ t: 'ping' }); if (live && !$('#setup').classList.contains('hide')) startLive(); }
  });
}
function send(m) { link && link.send(m); }
requireLoginBanner().then(connect);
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
    if (!rtcOk) liveImg.src = m.img;
  } else if (m.t === 'rtc_offer') {
    onOffer(m.sdp);
  } else if (m.t === 'rtc_ice') {
    if (rtc && m.c) rtc.addIceCandidate(m.c).catch(() => {});
  } else if (m.t === 'raise_start') {
    darkDismissed = false;
    $('#cur').innerHTML = `<b>Raise ${m.raise}</b> · recording…`;
    renderDark();
  } else if (m.t === 'raise_end') {
    const r = { session: m.session, raise: m.raise, dur_s: m.dur_s, guess: m.guess, reason: m.reason, phase: m.phase || 'free', endedAt: Date.now(), call: null };
    raises = raises.filter((x) => !(x.session === r.session && x.raise === r.raise));
    raises.push(r); raises = raises.slice(-200); ls.set('raises', raises);
    selected = r;
    record({ type: 'raise_end', ...m });
    renderRaises();
    renderCardDue();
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
  $('#btnUpload').textContent = 'Auto-upload: ' + (s.upload ? 'ON' : 'OFF'); $('#btnUpload').className = s.upload ? 'on' : '';
  $('#btnRec').textContent = s.mode === 'rec' ? '■ Stop recording' : '● Manual record';
  $('#btnCrop').textContent = 'Record: ' + (s.crop ? 'crop around zone' : 'full frame'); $('#btnCrop').className = s.crop ? 'on' : '';
  drawZone(s.zone);
  renderDark();
  $('#btnStopTop').classList.toggle('hide', s.mode !== 'rec');
  $('#warnBg').classList.toggle('hide', !(s.needBg && s.mode !== 'rec'));
  const upOff = !s.upload && (s.onPhone || 0) > 0;
  $('#warnUp').classList.toggle('hide', !upOff);
  if (upOff) $('#wUpTxt').textContent = `${s.onPhone} videos are only on the iPhone.`;
  const cs = JSON.stringify(s.clips || []);
  if (cs !== lastClipState) { lastClipState = cs; renderRaises(); }
}
$('#wBg').onclick = () => { send({ t: 'bg' }); log('empty background requested'); };
$('#wUp').onclick = () => { send({ t: 'upload_all' }); log('uploading all clips'); };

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
  if (on) startLive(); else stopLive();
  $('#btnLive').textContent = 'Live view: ' + (live ? 'ON' : 'OFF');
  $('#btnLive').className = live ? 'on' : '';
}
$('#btnLive').onclick = () => { live = !live; setLive(live); };
$('#btnBg').onclick = () => { send({ t: 'bg' }); log('background reset sent'); };
$('#btnAuto').onclick = () => cam && send({ t: 'auto', on: !cam.auto });
$('#btnUpload').onclick = () => cam && send({ t: 'upload', on: !cam.upload });
$('#btnCrop').onclick = () => cam && send({ t: 'crop', on: !cam.crop });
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
  renderCardDue();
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
    const st = cam && cam.clips ? cam.clips.find((x) => x.s === r.session && x.r === r.raise) : null;
    d.innerHTML = `<span>#${r.raise} · ${r.dur_s}s · ${r.guess === 'shot' ? 'shot?' : 'no shot?'}</span><span>${callText(r.call)}</span>` +
      (st ? `<span class="clipBtns">${st.up ? '<span>☁️</span>' : `<button class="upBtn">☁️ ${st.mb} MB</button>`}<button class="delBtn danger">🗑</button></span>` : '');
    d.onclick = () => { selected = r; renderRaises(); };
    const ub = d.querySelector('.upBtn');
    const db = d.querySelector('.delBtn');
    if (db) db.onclick = (ev) => {
      ev.stopPropagation();
      if (!confirm(`Delete raise ${r.raise}'s video from the iPhone?${st.up ? ' (The uploaded copy stays in the cloud.)' : ' It has NOT been uploaded.'}`)) return;
      send({ t: 'delete_clip', session: r.session, raise: r.raise }); log(`deleting raise ${r.raise} video`);
    };
    if (ub) ub.onclick = (ev) => { ev.stopPropagation(); ub.disabled = true; ub.textContent = '…'; send({ t: 'upload_clip', session: r.session, raise: r.raise }); log(`uploading raise ${r.raise}`); };
    el.appendChild(d);
  }
}

// ---------- shoot: events ----------
$('#btnCard').onclick = () => {
  send({ t: 'event', kind: 'card_done' }); record({ type: 'card_done', session: cam ? cam.session : null }); log('card done');
  lastCardAt = Date.now(); ls.set('lastCardAt', lastCardAt); renderCardDue(); uploadCtlLog();
};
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

// card photo: open the marking screen on the photo, then upload photo + marked holes
function cardTimes(sess) { return ctlLog.filter((x) => x.type === 'card_done' && x.session === sess).map((x) => Date.parse(x.at)); }
const pendingCards = [];
async function uploadCard(item) {
  await upload(`${item.sess}/card-${item.card}-${item.ts}.jpg`, item.blob, 'image/jpeg');
  await upload(`${item.sess}/card-${item.card}-marks-${item.ts}.json`, new Blob([JSON.stringify(item.marks)], { type: 'application/json' }), 'application/json');
}
setInterval(async () => {
  while (pendingCards.length) {
    try { await uploadCard(pendingCards[0]); pendingCards.shift(); log('card upload retried ✓'); } catch { break; }
  }
}, 15000);
$('#photo').onchange = async (e) => {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f) return;
  const sess = cam ? cam.session : (raises.length ? raises[raises.length - 1].session : 'unknown');
  const times = cardTimes(sess);
  // the card that was just finished (if "Card done" was tapped), else the one in progress
  const defCard = times.length ? times.length : (cam ? cam.card : 1);
  const res = await openCardEditor(f, { card: defCard, maxOrder: perCard || 5 });
  if (!res) return;
  const k = res.marks.card;
  const from = times[k - 2] || 0, to = times[k - 1] || Date.now();
  res.marks.session = sess;
  res.marks.raises_hint = raises.filter((r) => r.session === sess && (r.endedAt || 0) > from && (r.endedAt || 0) <= to && isShot(r)).map((r) => r.raise);
  const item = { sess, card: k, ts: Date.now(), blob: res.blob, marks: res.marks };
  record({ type: 'card_marked', session: sess, card: k, holes: res.marks.holes.length, total: res.marks.total });
  log(`card ${k}: ${res.marks.holes.length} holes, total ${res.marks.total} – uploading…`);
  try { await uploadCard(item); log(`card ${k} saved ✓`); }
  catch (err) { pendingCards.push(item); log('card upload failed, will retry: ' + (err.message || err)); alert('Saved on this phone, upload will retry automatically. Keep this page open.'); }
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

// ---------- live view: real video (WebRTC), snapshots as fallback ----------
var rtc = null, rtcOk = false, rtcTimer = null, lastClipState = '';  // var: used by code that runs before this line
function showVideo(on) {
  liveV.classList.toggle('hide', !on);
  liveImg.classList.toggle('hide', on);
  if (on) $('#ph').classList.add('hide');
}
function closeRtc() {
  clearTimeout(rtcTimer);
  if (rtc) { try { rtc.close(); } catch {} rtc = null; }
  rtcOk = false;
}
function startLive() {
  closeRtc();
  $('#ph').textContent = 'Connecting…';
  send({ t: 'live', on: true });          // snapshots until the video connects
  try {
    rtc = new RTCPeerConnection({ iceServers: ICE });
    rtc.ontrack = (e) => { liveV.srcObject = e.streams[0] || new MediaStream([e.track]); liveV.play().catch(() => {}); };
    rtc.onicecandidate = (e) => { if (e.candidate) send({ t: 'rtc_ice', c: e.candidate.toJSON() }); };
    rtc.onconnectionstatechange = () => {
      const st = rtc && rtc.connectionState;
      if (st === 'connected') {
        rtcOk = true; clearTimeout(rtcTimer); showVideo(true);
        send({ t: 'live', on: false });   // stop snapshots, video is running
        log('live view: real video');
      } else if (st === 'failed') fallbackSnap();
    };
    send({ t: 'rtc_req' });
    rtcTimer = setTimeout(() => { if (!rtcOk) { log('video link did not connect, using snapshots'); fallbackSnap(); } }, 9000);
  } catch (e) { log('video link error: ' + e.message); fallbackSnap(); }
}
async function onOffer(sdp) {
  if (!rtc) return;
  try {
    await rtc.setRemoteDescription(sdp);
    const a = await rtc.createAnswer();
    await rtc.setLocalDescription(a);
    send({ t: 'rtc_answer', sdp: rtc.localDescription.toJSON() });
  } catch (e) { log('video link error: ' + e.message); fallbackSnap(); }
}
function fallbackSnap() {
  closeRtc(); send({ t: 'rtc_stop' }); showVideo(false);
  send({ t: 'live', on: true });
}
function stopLive() {
  closeRtc(); send({ t: 'rtc_stop' }); send({ t: 'live', on: false });
  liveV.srcObject = null; showVideo(false);
  $('#ph').classList.remove('hide'); $('#ph').textContent = 'Live view is off';
}

// ---------- match simulation ----------
var match = ls.get("match", null);
var perCard = ls.get("perCard", 5), lastCardAt = ls.get("lastCardAt", 0);
$('#perCard').value = String(perCard);
$('#perCard').onchange = () => { perCard = +$('#perCard').value; ls.set('perCard', perCard); renderCardDue(); };
function isShot(r) { return r.call ? r.call.call !== 'no_shot' : r.guess === 'shot'; }
function curSession() { return cam ? cam.session : null; }
function renderCardDue() {
  const n = raises.filter((r) => r.session === curSession() && (r.endedAt || 0) > lastCardAt && isShot(r)).length;
  $('#btnCard').classList.toggle('due', n >= perCard);
  $('#btnCard').textContent = n >= perCard ? `Card done (${n})` : 'Card done';
}
function saveMatch() { ls.set('match', match); }
function matchShots() { return match ? raises.filter((r) => r.session === match.session && r.phase === 'match' && isShot(r)).length : 0; }
function setPhase(p) { send({ t: 'phase', phase: p }); }
$('#mStart').onclick = () => {
  if (!cam) { alert('Camera is not connected.'); return; }
  match = { phase: 'prep', n: +$('#mN').value, per: +$('#mT').value, prepEnd: Date.now() + 15 * 60e3, session: cam.session, warned: {} };
  saveMatch(); setPhase('prep'); record({ type: 'match_prep', n: match.n, per: match.per }); log('match: preparation started');
  tab('shoot'); tickMatch();
};
function goMatch() {
  if (!cam) { alert('Camera is not connected.'); return; }
  if (!match || match.phase === 'done') match = { n: +$('#mN').value, per: +$('#mT').value, session: cam.session, warned: {} };
  match.phase = 'match'; match.matchStart = Date.now(); match.matchEnd = Date.now() + match.n * match.per * 1000;
  saveMatch(); setPhase('match'); record({ type: 'match_start', n: match.n, per: match.per }); log('match started');
  if (navigator.vibrate) navigator.vibrate([300, 100, 300]);
  tab('shoot'); tickMatch();
}
$('#mGo').onclick = goMatch;
$('#mStop').onclick = () => { if (match && match.phase !== 'done' && confirm('Stop the match?')) endMatch('stopped'); };
function endMatch(why) {
  match.phase = 'done'; match.why = why; match.doneAt = Date.now(); match.final = matchShots();
  saveMatch(); setPhase('free'); record({ type: 'match_end', why, shots: match.final }); log('match ended: ' + why);
  if (navigator.vibrate) navigator.vibrate([500, 150, 500]);
}
function mmss(ms) { const t = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; }
function tickMatch() {
  const bar = $('#matchBar');
  document.body.classList.toggle('matching', !!match);
  if (!match) { bar.classList.add('hide'); return; }
  bar.classList.remove('hide', 'warn', 'over');
  const now = Date.now();
  if (match.phase === 'prep') {
    $('#mPhase').textContent = 'PREP · SIGHTERS';
    $('#mClock').textContent = mmss(match.prepEnd - now);
    $('#mShots').textContent = '';
    $('#mHint').textContent = 'Unlimited sighters. The match starts automatically at 0:00.';
    if (now >= match.prepEnd) goMatch();
  } else if (match.phase === 'match') {
    const left = match.matchEnd - now, k = matchShots(), rem = match.n - k;
    $('#mPhase').textContent = 'MATCH';
    $('#mClock').textContent = mmss(left);
    $('#mShots').textContent = `${k} / ${match.n}`;
    $('#mHint').textContent = rem > 0 ? `${Math.round(left / 1000 / rem)} s per remaining shot (ISSF pace: ${match.per} s)` : '';
    if (left < 10 * 60e3) bar.classList.add('warn');
    for (const m of [10, 5]) {
      if (left < m * 60e3 && !match.warned[m]) { match.warned[m] = true; saveMatch(); log(`${m} minutes left`); if (navigator.vibrate) navigator.vibrate([200, 100, 200, 100, 200]); }
    }
    if (k >= match.n) endMatch('complete');
    else if (left <= 0) { bar.classList.add('over'); endMatch('time'); }
  } else {
    $('#mPhase').textContent = 'DONE';
    $('#mClock').textContent = match.why === 'time' ? 'TIME' : mmss((match.doneAt || now) - (match.matchStart || now));
    $('#mShots').textContent = `${match.final ?? matchShots()} / ${match.n}`;
    $('#mHint').textContent = 'Match finished (' + match.why + '). Tap here to hide.';
  }
}
$('#matchBar').onclick = () => { if (match && match.phase === 'done') { match = null; saveMatch(); tickMatch(); } };
setInterval(tickMatch, 500);
tickMatch();
renderCardDue();

function stopRec(ev) { if (ev) ev.stopPropagation(); send({ t: 'stop' }); log('stop recording sent'); }
$('#btnStopTop').onclick = stopRec;
$('#btnStopDark').onclick = stopRec;
