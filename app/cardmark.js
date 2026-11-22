// Card marking on the S24: the shooter's own photo, the black aiming area found automatically,
// holes tapped directly on the photo, numbered 1st..Nth or left as "?", scored with ISSF rules.
export const R_BLACK = 29.75;   // mm, radius of the black (rings 7-10) on the 10 m air pistol target
const PELLET_R = 2.25;          // mm, 4.5 mm pellet

// ISSF 10 m air pistol: ring n has radius 5.75 + 8 (10 - n) mm; a shot touching a line takes the higher value.
export function scoreFromDist(d) {
  const v = 11 - d / 8;
  return {
    score: Math.max(0, Math.min(10, Math.floor(v + 1e-9))),
    decimal: Math.max(0, Math.min(10.9, Math.floor(v * 10 + 1e-9) / 10)),
    isX: d <= 4.75,
  };
}

// Image pixel -> mm from the centre (x right, y up), correcting mild tilt with the fitted ellipse.
export function toMM(b, px, py) {
  const dx = px - b.cx, dy = py - b.cy, c = Math.cos(b.theta), s = Math.sin(b.theta);
  const u = (dx * c + dy * s) * R_BLACK / b.a, v = (-dx * s + dy * c) * R_BLACK / b.b;
  return { x: u * c - v * s, y: -(u * s + v * c) };
}

// ---------- automatic detection of the black aiming area ----------
export function detectBull(src, W, H) {
  const k = 420 / Math.max(W, H), w = Math.round(W * k), h = Math.round(H * k);
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  cx.drawImage(src, 0, 0, w, h);
  const d = cx.getImageData(0, 0, w, h).data, n = w * h, g = new Uint8Array(n);
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) { const v = (d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114) | 0; g[i] = v; hist[v]++; }
  // Otsu threshold
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sB = 0, wB = 0, best = 0, t = 100;
  for (let i = 0; i < 256; i++) {
    wB += hist[i]; if (!wB) continue;
    const wF = n - wB; if (!wF) break;
    sB += i * hist[i];
    const mB = sB / wB, mF = (sum - sB) / wF, between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) { best = between; t = i; }
  }
  let dark = new Uint8Array(n);
  for (let i = 0; i < n; i++) dark[i] = g[i] <= t ? 1 : 0;
  // opening (erode then dilate, radius 2) removes ring lines and printed numbers
  const morph = (m, erode) => {
    const r = 2, tmp = new Uint8Array(n), out = new Uint8Array(n);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let v = erode ? 1 : 0;
      for (let j = -r; j <= r; j++) { const xx = x + j; const p = xx < 0 || xx >= w ? (erode ? 0 : 0) : m[y * w + xx]; if (erode ? !p : p) { v = erode ? 0 : 1; break; } }
      tmp[y * w + x] = v;
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let v = erode ? 1 : 0;
      for (let j = -r; j <= r; j++) { const yy = y + j; const p = yy < 0 || yy >= h ? 0 : tmp[yy * w + x]; if (erode ? !p : p) { v = erode ? 0 : 1; break; } }
      out[y * w + x] = v;
    }
    return out;
  };
  dark = morph(morph(dark, true), false);
  // dark regions touching the photo border are background (bench, wall), not the target: treat them as light
  {
    const seen = new Uint8Array(n), qq = new Int32Array(n);
    for (let s0 = 0; s0 < n; s0++) {
      if (!dark[s0] || seen[s0]) continue;
      let h0 = 0, t0 = 0, touches = false; qq[t0++] = s0; seen[s0] = 1;
      while (h0 < t0) {
        const i = qq[h0++], x = i % w, y = (i / w) | 0;
        if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touches = true;
        if (x > 0 && dark[i - 1] && !seen[i - 1]) { seen[i - 1] = 1; qq[t0++] = i - 1; }
        if (x < w - 1 && dark[i + 1] && !seen[i + 1]) { seen[i + 1] = 1; qq[t0++] = i + 1; }
        if (y > 0 && dark[i - w] && !seen[i - w]) { seen[i - w] = 1; qq[t0++] = i - w; }
        if (y < h - 1 && dark[i + w] && !seen[i + w]) { seen[i + w] = 1; qq[t0++] = i + w; }
      }
      if (touches) for (let j = 0; j < t0; j++) dark[qq[j]] = 0;
    }
  }
  // everything light that is reachable from the image border is "outside"; the rest is filled
  // (so the light pellet holes and white numbers inside the black count as black)
  const outside = new Uint8Array(n), q = new Int32Array(n);
  let qh = 0, qt = 0;
  const push = (i) => { if (!outside[i] && !dark[i]) { outside[i] = 1; q[qt++] = i; } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (qh < qt) {
    const i = q[qh++], x = i % w, y = (i / w) | 0;
    if (x > 0) push(i - 1); if (x < w - 1) push(i + 1); if (y > 0) push(i - w); if (y < h - 1) push(i + w);
  }
  // connected components of the filled area: keep the biggest round one not touching the border
  const lab = new Int32Array(n);
  let bestC = null, id = 0;
  for (let s0 = 0; s0 < n; s0++) {
    if (outside[s0] || lab[s0]) continue;
    id++; qh = 0; qt = 0; q[qt++] = s0; lab[s0] = id;
    let area = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, border = false;
    while (qh < qt) {
      const i = q[qh++], x = i % w, y = (i / w) | 0;
      area++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border = true;
      const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
      for (const j of nb) if (j >= 0 && !outside[j] && !lab[j]) { lab[j] = id; q[qt++] = j; }
    }
    if (border || area < 0.004 * n) continue;
    const mx = sx / area, my = sy / area;
    const cxx = sxx / area - mx * mx, cyy = syy / area - my * my, cxy = sxy / area - mx * my;
    const tr = (cxx + cyy) / 2, df = Math.sqrt(((cxx - cyy) / 2) ** 2 + cxy * cxy);
    const l1 = tr + df, l2 = Math.max(1e-6, tr - df);
    const a = 2 * Math.sqrt(l1), b = 2 * Math.sqrt(l2);
    const round = area / (Math.PI * a * b), ratio = a / b;
    if (round < 0.85 || round > 1.15 || ratio > 1.6) continue;
    if (!bestC || area > bestC.area) bestC = { area, cx: mx, cy: my, a, b, theta: 0.5 * Math.atan2(2 * cxy, cxx - cyy) };
  }
  if (!bestC) return null;
  return { cx: (bestC.cx + 0.5) / k, cy: (bestC.cy + 0.5) / k, a: bestC.a / k, b: bestC.b / k, theta: bestC.theta, method: 'auto' };
}

// Circle through tapped edge points (least squares), used when the automatic outline is off.
export function fitCircle(pts) {
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sz = 0, sxz = 0, syz = 0;
  const N = pts.length;
  for (const [x, y] of pts) { const z = x * x + y * y; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; sz += z; sxz += x * z; syz += y * z; }
  // solve [sxx sxy sx; sxy syy sy; sx sy N] [D E F]^T = -[sxz syz sz]
  const A = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, N]], B = [-sxz, -syz, -sz];
  const det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const D0 = det(A); if (Math.abs(D0) < 1e-9) return null;
  const sol = [0, 1, 2].map((c) => det(A.map((row, r) => row.map((v, j) => (j === c ? B[r] : v)))) / D0);
  const cx = -sol[0] / 2, cy = -sol[1] / 2, r = Math.sqrt(Math.max(0, cx * cx + cy * cy - sol[2]));
  return r > 0 ? { cx, cy, a: r, b: r, theta: 0, method: 'edge' } : null;
}

// ---------- the editor ----------
export function openCardEditor(file, { card = 1, maxOrder = 5 } = {}) {
  return new Promise(async (resolve) => {
    let bmp;
    try { bmp = await createImageBitmap(file); } catch (e) { alert('Could not open the photo.'); resolve(null); return; }
    // working copy, max 2400 px (also what gets uploaded)
    const k0 = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
    const W = Math.round(bmp.width * k0), H = Math.round(bmp.height * k0);
    const photo = document.createElement('canvas'); photo.width = W; photo.height = H;
    photo.getContext('2d').drawImage(bmp, 0, 0, W, H);

    const root = document.createElement('div');
    root.className = 'cardEd';
    root.innerHTML = `
      <div class="ceTop">
        <button data-a="cancel">Cancel</button>
        <div class="ceCard"><button data-a="cm">−</button><span>Card <b data-v="card"></b></span><button data-a="cp">+</button></div>
        <button data-a="save" class="primary">Save</button>
      </div>
      <div class="ceHint" data-v="hint"></div>
      <canvas class="ceCanvas"></canvas>
      <div class="cePick hide" data-v="pick"></div>
      <div class="ceBottom">
        <div class="ceSum" data-v="sum"></div>
        <div class="row">
          <button data-a="edge">Fix black edge</button>
          <button data-a="rings" class="on">Rings</button>
          <button data-a="undo">Undo</button>
        </div>
      </div>`;
    document.body.appendChild(root);
    const $e = (s) => root.querySelector(s);
    const canvas = $e('.ceCanvas'), ctx = canvas.getContext('2d');

    let bull = detectBull(photo, W, H);
    const autoBull = bull;
    let mode = 'holes', showRings = true, edgePts = [];
    const holes = [];      // {x, y, order}
    const history = [];
    let cardNo = card;

    // view transform: screen = img * sc + (ox, oy)
    let sc = 1, ox = 0, oy = 0, dpr = window.devicePixelRatio || 1;
    function fitView() {
      const r = canvas.getBoundingClientRect();
      canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
      sc = Math.min(r.width / W, r.height / H);
      // start zoomed onto the black if found
      if (bull) { const want = Math.min(r.width, r.height) / (bull.a * 2 * 1.6); sc = Math.max(sc, want); ox = r.width / 2 - bull.cx * sc; oy = r.height / 2 - bull.cy * sc; }
      else { ox = (r.width - W * sc) / 2; oy = (r.height - H * sc) / 2; }
      draw();
    }
    const pxPerMM = () => (bull ? (bull.a + bull.b) / 2 / R_BLACK : W / 170);

    function holeInfo(hh) {
      if (!bull) return null;
      const m = toMM(bull, hh.x, hh.y), dist = Math.hypot(m.x, m.y);
      return { ...m, d: dist, ...scoreFromDist(dist) };
    }

    function draw() {
      const r = canvas.getBoundingClientRect();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#000'; ctx.fillRect(0, 0, r.width, r.height);
      ctx.save(); ctx.translate(ox, oy); ctx.scale(sc, sc);
      ctx.drawImage(photo, 0, 0);
      const lw = 1.5 / sc;
      if (bull) {
        ctx.lineWidth = 2.5 / sc; ctx.strokeStyle = bull.method === 'edge' ? '#3fa7ff' : '#3ccf7a';
        ctx.beginPath(); ctx.ellipse(bull.cx, bull.cy, bull.a, bull.b, bull.theta, 0, Math.PI * 2); ctx.stroke();
        if (showRings) {
          ctx.lineWidth = lw; ctx.strokeStyle = 'rgba(255,176,32,0.75)';
          for (let ring = 10; ring >= 1; ring--) {
            const rm = 5.75 + 8 * (10 - ring);
            ctx.beginPath(); ctx.ellipse(bull.cx, bull.cy, rm * bull.a / R_BLACK, rm * bull.b / R_BLACK, bull.theta, 0, Math.PI * 2); ctx.stroke();
          }
          ctx.beginPath(); ctx.moveTo(bull.cx - 4 / sc, bull.cy); ctx.lineTo(bull.cx + 4 / sc, bull.cy);
          ctx.moveTo(bull.cx, bull.cy - 4 / sc); ctx.lineTo(bull.cx, bull.cy + 4 / sc); ctx.stroke();
        }
      }
      for (const [x, y] of edgePts) { ctx.fillStyle = '#3fa7ff'; ctx.beginPath(); ctx.arc(x, y, 5 / sc, 0, Math.PI * 2); ctx.fill(); }
      const pr = PELLET_R * pxPerMM();
      holes.forEach((hh) => {
        ctx.lineWidth = 2.5 / sc; ctx.strokeStyle = hh.order ? '#ff3b3b' : '#ffb020';
        ctx.beginPath(); ctx.arc(hh.x, hh.y, pr, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.arc(hh.x, hh.y, 1.5 / sc, 0, Math.PI * 2); ctx.fillStyle = ctx.strokeStyle; ctx.fill();
      });
      ctx.restore();
      // labels in screen space so they stay readable at any zoom
      ctx.font = '600 14px -apple-system, system-ui, sans-serif'; ctx.textBaseline = 'middle';
      holes.forEach((hh) => {
        const sx = hh.x * sc + ox, sy = hh.y * sc + oy, inf = holeInfo(hh);
        const txt = `${hh.order ? hh.order : '?'}${inf ? ' · ' + inf.decimal.toFixed(1) : ''}`;
        const tw = ctx.measureText(txt).width, bx = sx + PELLET_R * pxPerMM() * sc + 6, by = sy - 11;
        ctx.fillStyle = 'rgba(0,0,0,0.75)'; ctx.fillRect(bx - 4, by, tw + 8, 22);
        ctx.fillStyle = hh.order ? '#ff8080' : '#ffd080'; ctx.fillText(txt, bx, by + 11);
      });
      renderInfo();
    }

    function renderInfo() {
      $e('[data-v=card]').textContent = cardNo;
      const hint = $e('[data-v=hint]');
      if (mode === 'edge') hint.textContent = `Tap 4–6 points on the edge of the black (${edgePts.length} so far). Then tap "Done".`;
      else if (!bull) hint.textContent = 'Could not find the black automatically: tap "Fix black edge" first.';
      else hint.textContent = 'Tap each hole (pinch to zoom for close holes). Drag a marker to adjust it. Tap a marker to number it.';
      const infos = holes.map(holeInfo).filter(Boolean);
      const total = infos.reduce((s, i) => s + i.score, 0), totalD = infos.reduce((s, i) => s + i.decimal, 0);
      const noNum = holes.filter((hh) => !hh.order).length;
      $e('[data-v=sum]').innerHTML = holes.length
        ? `<b>${holes.length} holes</b> · total <b>${total}</b> (${totalD.toFixed(1)})${noNum ? ` · ${noNum} without number` : ''}`
        : 'No holes marked yet';
      $e('[data-a=edge]').textContent = mode === 'edge' ? 'Done' : 'Fix black edge';
      $e('[data-a=edge]').className = mode === 'edge' ? 'on' : '';
    }

    // ---------- touch: pinch / pan / tap / drag marker ----------
    const pts = new Map();
    let gesture = null;   // {type:'pan'|'pinch'|'drag', ...}
    const toImg = (sx, sy) => [(sx - ox) / sc, (sy - oy) / sc];
    function hitHole(sx, sy) {
      const pr = Math.max(12, PELLET_R * pxPerMM() * sc + 6);
      let bi = -1, bd = 1e9;
      holes.forEach((hh, i) => { const d = Math.hypot(hh.x * sc + ox - sx, hh.y * sc + oy - sy); if (d < pr && d < bd) { bd = d; bi = i; } });
      return bi;
    }
    canvas.addEventListener('pointerdown', (e) => {
      canvas.setPointerCapture(e.pointerId);
      const r = canvas.getBoundingClientRect(), p = { x: e.clientX - r.left, y: e.clientY - r.top };
      pts.set(e.pointerId, p);
      closePick();
      if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        gesture = { type: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y), sc0: sc, mid0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, ox0: ox, oy0: oy };
      } else if (pts.size === 1) {
        const hi = mode === 'holes' ? hitHole(p.x, p.y) : -1;
        gesture = { type: hi >= 0 ? 'drag' : 'pan', start: p, t0: Date.now(), moved: false, hi, ox0: ox, oy0: oy, orig: hi >= 0 ? { ...holes[hi] } : null };
      }
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!pts.has(e.pointerId) || !gesture) return;
      const r = canvas.getBoundingClientRect(), p = { x: e.clientX - r.left, y: e.clientY - r.top };
      pts.set(e.pointerId, p);
      if (gesture.type === 'pinch' && pts.size === 2) {
        const [a, b] = [...pts.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y), mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const ns = Math.max(0.05, Math.min(40, gesture.sc0 * d / gesture.d0));
        const ix = (gesture.mid0.x - gesture.ox0) / gesture.sc0, iy = (gesture.mid0.y - gesture.oy0) / gesture.sc0;
        sc = ns; ox = mid.x - ix * sc; oy = mid.y - iy * sc; draw();
      } else if (gesture.type !== 'pinch') {
        const dx = p.x - gesture.start.x, dy = p.y - gesture.start.y;
        if (Math.hypot(dx, dy) > 7) gesture.moved = true;
        if (!gesture.moved) return;
        if (gesture.type === 'pan') { ox = gesture.ox0 + dx; oy = gesture.oy0 + dy; }
        else { const hh = holes[gesture.hi]; hh.x = gesture.orig.x + dx / sc; hh.y = gesture.orig.y + dy / sc; }
        draw();
      }
    });
    const end = (e) => {
      if (!pts.has(e.pointerId)) return;
      const g = gesture;
      pts.delete(e.pointerId);
      if (g && g.type === 'pinch') { if (pts.size === 0) gesture = null; return; }
      gesture = null;
      if (!g) return;
      if (g.type === 'drag' && g.moved) { history.push({ type: 'move', i: g.hi, from: g.orig }); draw(); return; }
      if (g.moved) return;
      // a tap
      if (g.type === 'drag') { openPick(g.hi); return; }
      const [ix, iy] = toImg(g.start.x, g.start.y);
      if (ix < 0 || iy < 0 || ix > W || iy > H) return;
      if (mode === 'edge') {
        edgePts.push([ix, iy]);
        if (edgePts.length >= 3) { const c = fitCircle(edgePts); if (c) bull = c; }
        history.push({ type: 'edge' });
      } else {
        holes.push({ x: ix, y: iy, order: null });
        history.push({ type: 'add' });
        if (navigator.vibrate) navigator.vibrate(15);
      }
      draw();
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);

    // ---------- number picker ----------
    function openPick(i) {
      const pick = $e('[data-v=pick]');
      const maxN = Math.max(maxOrder, holes.length);
      let html = `<div class="small" style="margin-bottom:6px">Which shot was this hole?</div><div class="cePickGrid">`;
      for (let n = 1; n <= maxN; n++) {
        const used = holes.some((hh, j) => j !== i && hh.order === n);
        html += `<button data-n="${n}" class="${holes[i].order === n ? 'on' : ''}${used ? ' used' : ''}">${n}${['st', 'nd', 'rd'][n - 1] || 'th'}</button>`;
      }
      html += `</div><div class="row" style="margin-top:8px"><button data-n="0">? Not sure</button><button data-n="-1" class="danger">Delete hole</button></div>`;
      html += `<div class="row" style="margin-top:8px"><button data-n="-2">+ Add another hole here</button></div>`;
      pick.innerHTML = html; pick.classList.remove('hide');
      pick.querySelectorAll('button').forEach((b) => b.onclick = () => {
        const n = +b.dataset.n;
        if (n === -1) { history.push({ type: 'del', hole: holes[i], i }); holes.splice(i, 1); }
        else if (n === -2) { holes.push({ x: holes[i].x + 0.6 * PELLET_R * pxPerMM(), y: holes[i].y, order: null }); history.push({ type: 'add' }); }
        else {
          history.push({ type: 'order', i, from: holes[i].order, swaps: holes.map((hh) => hh.order) });
          if (n > 0) holes.forEach((hh, j) => { if (j !== i && hh.order === n) hh.order = null; });
          holes[i].order = n > 0 ? n : null;
        }
        closePick(); draw();
      });
    }
    function closePick() { $e('[data-v=pick]').classList.add('hide'); }

    // ---------- buttons ----------
    root.querySelector('[data-a=cancel]').onclick = () => {
      if (holes.length && !confirm('Discard the marked holes?')) return;
      done(null);
    };
    root.querySelector('[data-a=cm]').onclick = () => { cardNo = Math.max(1, cardNo - 1); renderInfo(); };
    root.querySelector('[data-a=cp]').onclick = () => { cardNo++; renderInfo(); };
    root.querySelector('[data-a=rings]').onclick = (e) => { showRings = !showRings; e.target.className = showRings ? 'on' : ''; draw(); };
    root.querySelector('[data-a=edge]').onclick = () => {
      if (mode === 'edge') { mode = 'holes'; }
      else { mode = 'edge'; edgePts = []; }
      closePick(); draw();
    };
    root.querySelector('[data-a=undo]').onclick = () => {
      const h = history.pop(); if (!h) return;
      if (h.type === 'add') holes.pop();
      else if (h.type === 'move') { holes[h.i].x = h.from.x; holes[h.i].y = h.from.y; }
      else if (h.type === 'del') holes.splice(h.i, 0, h.hole);
      else if (h.type === 'order') holes.forEach((hh, j) => { hh.order = h.swaps[j]; });
      else if (h.type === 'edge') { edgePts.pop(); bull = edgePts.length >= 3 ? fitCircle(edgePts) : autoBull; }
      draw();
    };
    root.querySelector('[data-a=save]').onclick = async () => {
      if (!bull) { alert('The black is not set yet: tap "Fix black edge" and tap its edge.'); return; }
      const blob = await new Promise((res) => photo.toBlob(res, 'image/jpeg', 0.9));
      const marks = {
        v: 1, card: cardNo, image: { w: W, h: H }, bull: { ...bull, edge_points: edgePts.length || undefined },
        holes: holes.map((hh, i) => { const inf = holeInfo(hh); return {
          i: i + 1, order: hh.order, x_px: +hh.x.toFixed(1), y_px: +hh.y.toFixed(1),
          x_mm: +inf.x.toFixed(2), y_mm: +inf.y.toFixed(2), dist_mm: +inf.d.toFixed(2),
          score: inf.score, decimal: inf.decimal, is_x: inf.isX,
          clock: clockOf(inf.x, inf.y) }; }),
        total: holes.reduce((s, hh) => s + holeInfo(hh).score, 0),
        created: new Date().toISOString(),
      };
      done({ blob, marks });
    };

    // test hook (read-only view of the editor state)
    window.__cardEd = { view: () => ({ sc, ox, oy, W, H }), bull: () => bull, holes: () => holes.map((hh) => ({ ...hh, ...holeInfo(hh) })) };
    function done(v) { window.removeEventListener('resize', fitView); root.remove(); resolve(v); }
    window.addEventListener('resize', fitView);
    requestAnimationFrame(fitView);
  });
}

function clockOf(x, y) {
  const ang = (Math.atan2(x, y) * 180 / Math.PI + 360) % 360, h = Math.round(ang / 30) % 12;
  return `${h === 0 ? 12 : h} o'clock`;
}
