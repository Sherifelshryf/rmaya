#!/usr/bin/env python3
"""Side-view analysis: track the LP10's gold cylinder and measure the muzzle's up/down angle per frame.

From the side, the cylinder's tilt in the image is the barrel's elevation. A change of d radians
moves the shot about d * 10 000 mm up/down at 10 m. Left/right cannot be seen from the side.

Usage: side_gold.py DIR      (DIR has rNNN.mp4 + rNNN-meta-v*.json; uses analyze.py for the shot time)
"""
import json, math, sys
from pathlib import Path
import cv2
import numpy as np
sys.path.insert(0, str(Path(__file__).parent))
import analyze as A

D = Path(sys.argv[1])
items = A.collect_raises(D)
rows, traces = [], {}
for rid, it in items.items():
    meta = it.get('meta') or {}
    vs, as_ = A.ffprobe_streams(it['video'])
    astart = float(as_.get('start_time', 0) or 0) if as_ else 0.0
    times = A.frame_times(it['video'])
    a, sr = A.load_audio(it['video'])
    cands = A.find_shot_audio(a, sr, astart)
    if not cands:
        rows.append({'id': rid, 'note': 'no shot sound'}); continue
    t_shot = max(cands, key=lambda c: (c[1], c[2]))[0]  # loudest click = own shot
    cap = cv2.VideoCapture(str(it['video']))
    W, H = int(cap.get(3)), int(cap.get(4))
    x0, y0, x1, y1 = A.roi_from_meta(meta, W, H)
    elev, cx, cy, area = [], [], [], []
    while True:
        ok, f = cap.read()
        if not ok:
            break
        roi = f[y0:y1, x0:x1]
        hsv = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV)
        m = cv2.inRange(hsv, (12, 70, 90), (38, 255, 255))           # gold / brass
        m = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
        nlab, lab, st, cen = cv2.connectedComponentsWithStats(m)
        if nlab < 2:
            elev.append(np.nan); cx.append(np.nan); cy.append(np.nan); area.append(0); continue
        k = 1 + int(np.argmax(st[1:, cv2.CC_STAT_AREA]))
        ys, xs = np.nonzero(lab == k)
        xs = xs.astype(float) + x0; ys = ys.astype(float) + y0
        mx, my = xs.mean(), ys.mean()
        cxx, cyy, cxy = ((xs - mx) ** 2).mean(), ((ys - my) ** 2).mean(), ((xs - mx) * (ys - my)).mean()
        phi = 0.5 * math.atan2(2 * cxy, cxx - cyy)                     # long axis direction
        dx, dy = math.cos(phi), math.sin(phi)
        if dx > 0:                                                      # point it at the muzzle (target side = image left)
            dx, dy = -dx, -dy
        elev.append(math.atan2(-dy, -dx))                              # + = muzzle up
        cx.append(mx); cy.append(my); area.append(len(xs))
    cap.release()
    n = min(len(times), len(elev))
    t = times[:n] - times[0]; e = np.array(elev[:n]); ar = np.array(area[:n])
    ts = t_shot - times[0]
    mmv = e * 10000.0                                                   # rad -> mm at 10 m (vertical)
    pre = np.where((t <= ts - 0.002) & ~np.isnan(mmv))[0]
    w1 = (t >= ts - 1.0) & (t <= ts - 0.02) & ~np.isnan(mmv)
    w25 = (t >= ts - 0.25) & (t <= ts - 0.02) & ~np.isnan(mmv)
    post = (t >= ts + 0.03) & (t <= ts + 0.5) & ~np.isnan(mmv)
    if not len(pre) or w1.sum() < 5:
        rows.append({'id': rid, 'note': 'cylinder not tracked before the shot'}); continue
    brk = mmv[pre[-1]]
    m1, m25 = mmv[w1].mean(), mmv[w25].mean() if w25.any() else np.nan
    spread = mmv[w1].std()
    row = {
        'id': rid, 'call': (meta.get('call') or {}).get('call'), 'call_dir': (meta.get('call') or {}).get('dir'),
        'shot_t_s': round(ts, 3), 'frames_tracked_pct': round(100 * np.mean(ar[:len(pre)] > 0), 0),
        'cyl_px': int(np.median(ar[w1])),
        'aim_elev_mm': round(m1, 1),                  # absolute barrel elevation (last 1 s), mm at 10 m
        'break_elev_mm': round(brk, 1),
        'release_vert_1s_mm': round(brk - m1, 1),      # + = muzzle went UP at the break
        'release_vert_250ms_mm': round(brk - m25, 1),
        'hold_spread_vert_mm': round(spread, 1),
        'release_ratio_vert': round(abs(brk - m1) / spread, 2) if spread > 0 else None,
        'after_shot_jump_mm': round(float(np.nanmax(np.abs(mmv[post] - brk))), 1) if post.any() else None,
    }
    rows.append(row)
    traces[rid] = {'t': [round(float(x), 4) for x in t], 'elev_mm': [None if np.isnan(x) else round(float(x), 1) for x in mmv]}
out = Path(__file__).parent / 'out' / D.name
out.mkdir(parents=True, exist_ok=True)
json.dump({'rows': rows, 'traces': traces}, open(out / 'side_gold.json', 'w'))
for r in rows:
    print(r)
