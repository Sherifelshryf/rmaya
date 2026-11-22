#!/usr/bin/env python3
"""
Shooting Coach – clip analysis (v1).

For every raise clip of a session:
  1. find the exact shot moment from the clip's own sound (sharp click),
  2. track the pistol inside the raise zone frame by frame (optical flow, no stickers needed),
  3. compute RELEASE CLEANNESS: how far the aim moved at the moment the shot broke,
     compared with where it was during the last second / last 0.25 s before the shot.

Units: pixels in the camera image (px). Converting to mm at the target needs the card
holes (later). The ratio "release / normal hold movement" needs no conversion.

Usage:
  analyze.py --dir DIR           analyse clips already on disk (DIR has rNNN.mp4 + rNNN-meta*.json)
  analyze.py --session ID --list files.txt [--base URL]
                                 download a session from Supabase public storage first
Outputs go to analysis/out/<session>/: metrics.csv, report.md, report.json, traces/, metrics.sql
"""
import argparse, json, math, os, re, subprocess, sys, urllib.request
from pathlib import Path

import cv2
import numpy as np

VERSION = 'v1-2026-11-22'
ROOT = Path(__file__).resolve().parent
DEFAULT_BASE = 'https://yfmpokxzurztmjnstxnu.supabase.co/storage/v1/object/public/phase0/'


# ---------------------------------------------------------------- files
def download_session(session, list_file, base, work):
    names = [l.strip() for l in open(list_file) if l.strip().startswith(session + '/')]
    work.mkdir(parents=True, exist_ok=True)
    for n in names:
        dst = work / n.split('/', 1)[1]
        if dst.exists():
            continue
        print('download', n)
        urllib.request.urlretrieve(base + urllib.request.quote(n), dst)
    return work


def collect_raises(d):
    """Return {raise_id: {'video': path, 'meta': dict}} using the newest meta version."""
    out = {}
    for p in sorted(d.iterdir()):
        m = re.match(r'(r\d{3})\.(mp4|webm|mov)$', p.name)
        if m:
            out.setdefault(m.group(1), {})['video'] = p
    for p in sorted(d.iterdir()):
        m = re.match(r'(r\d{3})-meta-v(\d+)-(\d+)\.json$', p.name)
        if m and m.group(1) in out:
            key = (int(m.group(2)), int(m.group(3)))
            if key > out[m.group(1)].get('_mk', (0, 0)):
                out[m.group(1)]['meta'] = json.load(open(p))
                out[m.group(1)]['_mk'] = key
    return {k: v for k, v in sorted(out.items()) if 'video' in v}


# ---------------------------------------------------------------- media helpers
def ffprobe_streams(path):
    j = json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-show_streams', '-of', 'json', str(path)]))
    v = next((s for s in j['streams'] if s['codec_type'] == 'video'), None)
    a = next((s for s in j['streams'] if s['codec_type'] == 'audio'), None)
    return v, a


def frame_times(path):
    out = subprocess.check_output(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries',
                                   'frame=best_effort_timestamp_time', '-of', 'csv=p=0', str(path)]).decode()
    ts = [float(x.strip(',')) for x in out.split() if x.strip(',') not in ('', 'N/A')]
    return np.array(ts)


def load_audio(path, sr=48000):
    try:
        raw = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', str(path), '-vn', '-ac', '1', '-ar', str(sr),
                                       '-f', 'f32le', '-'])
    except subprocess.CalledProcessError:
        return None, sr
    return np.frombuffer(raw, dtype=np.float32), sr


def find_shot_audio(a, sr, start):
    """Candidate shots = sharp onsets. Returns list of (time_s, peak_dbfs, sharpness)."""
    if a is None or len(a) < sr // 10:
        return []
    hp = np.diff(a, prepend=a[0])                      # crude high-pass: clicks are broadband
    win = max(1, sr // 1000)                           # 1 ms energy windows
    n = len(hp) // win
    e = np.sqrt((hp[:n * win].reshape(n, win) ** 2).mean(axis=1) + 1e-12)
    floor = np.median(e) + 1e-9
    cands = []
    i = 5
    while i < n:
        if e[i] > 12 * floor and e[i] >= e[max(0, i - 5):i + 5].max():
            pk = e[i]
            j = i
            while j > 0 and e[j - 1] > 0.5 * pk:        # walk back to the onset
                j -= 1
            seg = a[j * win:(j + 5) * win]
            peak_db = 20 * math.log10(max(1e-9, float(np.abs(seg).max()) if len(seg) else 1e-9))
            cands.append((start + j * win / sr, peak_db, float(pk / floor)))
            i += 300                                     # 300 ms refractory
        else:
            i += 1
    return cands


# ---------------------------------------------------------------- tracking
def roi_from_meta(meta, w, h):
    z = (meta or {}).get('zone') or {'x': 0.2, 'y': 0.2, 'w': 0.6, 'h': 0.6}
    crop = (meta or {}).get('crop')
    vid = (meta or {}).get('video') or {}
    if crop:   # clip shows only the crop; map zone (full-frame coords) into it
        fw, fh = vid.get('width') or w, vid.get('height') or h
        x0, y0 = z['x'] * fw - crop['x'], z['y'] * fh - crop['y']
        x0, y0, zw, zh = x0 * w / crop['w'], y0 * h / crop['h'], z['w'] * fw * w / crop['w'], z['h'] * fh * h / crop['h']
    else:
        x0, y0, zw, zh = z['x'] * w, z['y'] * h, z['w'] * w, z['h'] * h
    # grow 15 % so the pistol never leaves the box
    gx, gy = zw * 0.15, zh * 0.15
    x0, y0 = max(0, x0 - gx), max(0, y0 - gy)
    x1, y1 = min(w, x0 + zw + 2 * gx), min(h, y0 + zh + 2 * gy)
    return int(x0), int(y0), int(x1), int(y1)


def track(path, meta, ref_time=None, times=None):
    """Track the moving object in the zone. Returns per-frame dx, dy (px), rot (deg), quality (0..1)."""
    cap = cv2.VideoCapture(str(path))
    frames = []
    while True:
        ok, f = cap.read()
        if not ok:
            break
        frames.append(cv2.cvtColor(f, cv2.COLOR_BGR2GRAY))
    cap.release()
    if not frames:
        return None
    h, w = frames[0].shape
    x0, y0, x1, y1 = roi_from_meta(meta, w, h)
    n = len(frames)
    if times is None or len(times) != n:
        fps = cap.get(cv2.CAP_PROP_FPS) or 30
        times = np.arange(n) / fps
    # reference frame: about 1.2 s before the shot (pistol settled), else the middle of the clip
    ri = int(np.argmin(np.abs(times - ref_time))) if ref_time is not None else n // 2
    ref = frames[ri]
    mask = np.zeros_like(ref); mask[y0:y1, x0:x1] = 255
    p0 = cv2.goodFeaturesToTrack(ref, maxCorners=300, qualityLevel=0.01, minDistance=4, mask=mask, blockSize=7)
    if p0 is None or len(p0) < 8:
        return {'times': times, 'dx': np.full(n, np.nan), 'dy': np.full(n, np.nan), 'rot': np.full(n, np.nan),
                'q': np.zeros(n), 'roi': (x0, y0, x1, y1), 'ref_index': ri, 'npts': 0}
    lk = dict(winSize=(21, 21), maxLevel=3, criteria=(cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 30, 0.01))
    dx = np.full(n, np.nan); dy = np.full(n, np.nan); rot = np.full(n, np.nan); q = np.zeros(n)
    dx[ri] = dy[ri] = rot[ri] = 0.0; q[ri] = 1.0
    # walk forward and backward from the reference frame, always matching against the reference
    for order in (range(ri + 1, n), range(ri - 1, -1, -1)):
        guess = p0.copy()
        for i in order:
            p1, st, err = cv2.calcOpticalFlowPyrLK(ref, frames[i], p0, guess.copy(), flags=cv2.OPTFLOW_USE_INITIAL_FLOW, **lk)
            good = st.reshape(-1) == 1
            if good.sum() < 6:
                break
            M, inl = cv2.estimateAffinePartial2D(p0[good], p1[good], method=cv2.RANSAC, ransacReprojThreshold=1.5)
            if M is None:
                break
            # displacement of the ROI centre under the fitted motion = "aim proxy"
            cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
            nx, ny = M @ np.array([cx, cy, 1.0])
            dx[i], dy[i] = nx - cx, ny - cy
            rot[i] = math.degrees(math.atan2(M[1, 0], M[0, 0]))
            q[i] = float(inl.sum()) / len(p0) if inl is not None else 0
            guess = cv2.transform(p0, M)                 # next frame starts from this estimate
    return {'times': times, 'dx': dx, 'dy': dy, 'rot': rot, 'q': q, 'roi': (x0, y0, x1, y1), 'ref_index': ri, 'npts': int(len(p0))}


# ---------------------------------------------------------------- metrics
def clock_of(dx, dy):
    """Image direction -> clock position (12 = up). Image y grows downward."""
    ang = (math.degrees(math.atan2(dx, -dy)) + 360) % 360
    hour = round(ang / 30) % 12
    return ang, f'{12 if hour == 0 else hour} o\'clock'


def window_mean(t, x, a, b):
    m = (t >= a) & (t <= b) & ~np.isnan(x)
    return float(np.mean(x[m])) if m.any() else float('nan'), int(m.sum())


def interp_at(t, x, at):
    m = ~np.isnan(x)
    if m.sum() < 2:
        return float('nan')
    return float(np.interp(at, t[m], x[m]))


def jolt_offset(tr, t_audio):
    """The shot jolts the pistol just after the sound. Return (time of the jolt peak − sound time) in s,
    used only at session level to correct a constant audio/video offset. None if no clear jolt."""
    t, dx, dy = tr['times'], tr['dx'], tr['dy']
    v = np.hypot(np.gradient(np.nan_to_num(dx), t), np.gradient(np.nan_to_num(dy), t))
    w = (t > t_audio - 0.05) & (t < t_audio + 0.15)
    pre = (t > t_audio - 1.0) & (t < t_audio - 0.3)
    if not w.any() or not pre.any():
        return None
    i = np.where(w)[0][np.argmax(v[w])]
    return float(t[i] - t_audio) if v[i] > 8 * max(np.median(v[pre]), 1e-6) else None


def metrics_for(raise_id, item, av_shift=0.0):
    meta = item.get('meta') or {}
    path = item['video']
    vs, as_ = ffprobe_streams(path)
    vstart = float(vs.get('start_time', 0) or 0) if vs else 0.0
    astart = float(as_.get('start_time', 0) or 0) if as_ else 0.0
    times = frame_times(path)
    a, sr = load_audio(path)
    cands = find_shot_audio(a, sr, astart)
    out = {'raise': int(raise_id[1:]), 'id': raise_id, 'phase': meta.get('phase', 'free'), 'app_guess': meta.get('app_guess'),
           'call': (meta.get('call') or {}).get('call'), 'call_dir': (meta.get('call') or {}).get('dir'),
           'duration_s': round(float(times[-1] - times[0]), 2) if len(times) else None,
           'fps': round(len(times) / max(1e-6, times[-1] - times[0]), 1) if len(times) > 1 else None,
           'analysis_version': VERSION, 'shot_found': False}
    if not cands:
        tr = track(path, meta, None, times)
        out['note'] = 'no shot sound found (aborted raise or quiet shot)'
        return out, tr
    # strongest, sharpest click; ties -> later one (follow-through comes after)
    t_audio, peak_db, sharp = max(cands, key=lambda c: (c[1], c[2]))  # loudest = own shot (mic is next to the shooter)
    out.update({'shot_sound_db': round(peak_db, 1), 'shot_candidates': len(cands)})
    tr = track(path, meta, t_audio - 1.2, times)
    if tr is None:
        out['note'] = 'video could not be read'
        return out, None
    t_shot = t_audio + av_shift          # sound marks the shot; shift = session-level audio/video correction
    jo = jolt_offset(tr, t_audio)
    t0 = float(times[0])
    t = tr['times']
    out.update({'shot_found': True, 'shot_t_s': round(t_shot - t0, 3), 'av_shift_ms': round(av_shift * 1000, 1),
                'av_offset_ms': None if jo is None else round(jo * 1000, 1), 'track_quality': round(float(np.nanmean(tr['q'][(t > t_shot - 1.2) & (t <= t_shot)])) if ((t > t_shot - 1.2) & (t <= t_shot)).any() else 0, 2),
                'tracked_points': tr['npts']})
    gap = 0.02  # ignore the last 20 ms before the break when averaging the aim (that's the release itself)
    mx1, n1 = window_mean(t, tr['dx'], t_shot - 1.0, t_shot - gap)
    my1, _ = window_mean(t, tr['dy'], t_shot - 1.0, t_shot - gap)
    mx25, n25 = window_mean(t, tr['dx'], t_shot - 0.25, t_shot - gap)
    my25, _ = window_mean(t, tr['dy'], t_shot - 0.25, t_shot - gap)
    # aim at the break = last frame BEFORE the shot (frames after it already contain the shot's jolt)
    pre = np.where((t <= t_shot - 0.002) & ~np.isnan(tr['dx']))[0]
    if not len(pre):
        out['note'] = 'no tracked frame before the shot'
        return out, tr
    bx, by = float(tr['dx'][pre[-1]]), float(tr['dy'][pre[-1]])
    r1x, r1y = bx - mx1, by - my1
    r25x, r25y = bx - mx25, by - my25
    # normal hold movement: spread of the aim around its mean in the last second
    m = (t >= t_shot - 1.0) & (t <= t_shot - gap) & ~np.isnan(tr['dx'])
    spread = float(np.sqrt(np.mean((tr['dx'][m] - mx1) ** 2 + (tr['dy'][m] - my1) ** 2))) if m.sum() > 3 else float('nan')
    # speed in the last 250 ms vs the 750 ms before it (anticipation shows as speed-up)
    # backward differences: a frame's speed never "sees" the frame after it (which may contain the shot)
    dt = np.diff(t, prepend=t[0] - 1 / 60.0); dt[dt <= 0] = 1 / 60.0
    sp = np.hypot(np.diff(np.nan_to_num(tr['dx']), prepend=0.0), np.diff(np.nan_to_num(tr['dy']), prepend=0.0)) / dt
    late = sp[(t >= t_shot - 0.25) & (t <= t_shot - 0.002)]
    early = sp[(t >= t_shot - 1.0) & (t < t_shot - 0.25)]
    ang, clock = clock_of(r1x, r1y)
    # follow-through: how much the aim wanders in the second after the shot (excluding the first 60 ms jolt)
    fm = (t >= t_shot + 0.06) & (t <= t_shot + 1.0) & ~np.isnan(tr['dx'])
    ft = float(np.max(np.hypot(tr['dx'][fm] - bx, tr['dy'][fm] - by))) if fm.sum() > 3 else float('nan')
    # hold time: walk back from the shot while the aim stays near its final aiming area
    radius = max(4 * spread if spread == spread else 0, 3.0)
    dist = np.hypot(tr['dx'] - mx1, tr['dy'] - my1)
    k = pre[-1]
    j = k
    while j > 0 and not np.isnan(dist[j - 1]) and dist[j - 1] <= radius:
        j -= 1
    out.update({
        'release_move_1s_px': round(math.hypot(r1x, r1y), 2),
        'release_move_250ms_px': round(math.hypot(r25x, r25y), 2),
        'release_dir_deg': round(ang, 0), 'release_clock': clock,
        'hold_spread_1s_px': round(spread, 2),
        'release_ratio': round(math.hypot(r1x, r1y) / spread, 2) if spread and spread > 0 else None,
        'speedup_last_250ms': round(float(np.mean(late) / max(1e-6, np.mean(early))), 2) if len(late) and len(early) else None,
        'follow_through_px': round(ft, 2),
        'hold_s': round(float(t_shot - t[j]), 2),
        'frames_last_1s': n1, 'frames_last_250ms': n25,
    })
    return out, tr


# ---------------------------------------------------------------- reports
COLS = ['raise', 'phase', 'call', 'call_dir', 'app_guess', 'shot_found', 'shot_t_s', 'hold_s', 'release_move_1s_px',
        'release_move_250ms_px', 'release_clock', 'release_dir_deg', 'hold_spread_1s_px', 'release_ratio',
        'speedup_last_250ms', 'follow_through_px', 'track_quality', 'fps', 'av_offset_ms', 'av_shift_ms', 'note']


def write_reports(session, rows, traces, out):
    out.mkdir(parents=True, exist_ok=True)
    (out / 'traces').mkdir(exist_ok=True)
    with open(out / 'metrics.csv', 'w') as f:
        f.write(','.join(COLS) + '\n')
        for r in rows:
            f.write(','.join('' if r.get(c) is None else str(r.get(c)).replace(',', ';') for c in COLS) + '\n')
    json.dump({'session': session, 'version': VERSION, 'raises': rows}, open(out / 'report.json', 'w'), indent=1)
    for rid, tr in traces.items():
        if tr is None:
            continue
        json.dump({'t': [round(float(x), 4) for x in tr['times']],
                   'dx': [None if np.isnan(x) else round(float(x), 2) for x in tr['dx']],
                   'dy': [None if np.isnan(x) else round(float(x), 2) for x in tr['dy']],
                   'rot': [None if np.isnan(x) else round(float(x), 3) for x in tr['rot']],
                   'q': [round(float(x), 2) for x in tr['q']], 'roi': tr['roi']}, open(out / 'traces' / f'{rid}.json', 'w'))
    shots = [r for r in rows if r.get('shot_found')]
    lines = [f'# Session {session}', '', f'Analysis {VERSION}. Units: px in the camera image (not yet mm at the target).', '',
             f'{len(rows)} raises, {len(shots)} with a shot found.', '',
             '| Raise | Phase | Call | Hold s | Release 1 s px | Release 0.25 s px | Direction | Normal hold px | Ratio | Speed-up | Track q |',
             '|---|---|---|---|---|---|---|---|---|---|---|']
    for r in shots:
        call = (r.get('call') or '–') + (f" {r['call_dir']}" if r.get('call_dir') else '')
        lines.append(f"| {r['raise']} | {r.get('phase')} | {call} | {r.get('hold_s')} | {r.get('release_move_1s_px')} | "
                     f"{r.get('release_move_250ms_px')} | {r.get('release_clock')} | {r.get('hold_spread_1s_px')} | "
                     f"{r.get('release_ratio')} | {r.get('speedup_last_250ms')} | {r.get('track_quality')} |")
    groups = {}
    for r in shots:
        groups.setdefault(r.get('call') or 'no call', []).append(r)
    if groups:
        lines += ['', '## By your call', '', '| Call | Shots | Median release 1 s px | Median ratio |', '|---|---|---|---|']
        for g, rs in groups.items():
            rel = [x['release_move_1s_px'] for x in rs if x.get('release_move_1s_px') is not None]
            rat = [x['release_ratio'] for x in rs if x.get('release_ratio') is not None]
            lines.append(f"| {g} | {len(rs)} | {round(float(np.median(rel)), 2) if rel else '–'} | {round(float(np.median(rat)), 2) if rat else '–'} |")
    lines += ['', 'Ratio = release movement ÷ normal hold movement in the last second. Above ~1.5: the pistol moved more at the break than while aiming.']
    open(out / 'report.md', 'w').write('\n'.join(lines) + '\n')
    # SQL for the raise_metrics table
    def lit(v):
        if v is None or (isinstance(v, float) and math.isnan(v)):
            return 'null'
        if isinstance(v, bool):
            return 'true' if v else 'false'
        if isinstance(v, (int, float)):
            return str(v)
        return "'" + str(v).replace("'", "''") + "'"
    cols = ['session', 'raise', 'phase', 'call', 'call_dir', 'app_guess', 'shot_found', 'shot_t_s', 'hold_s', 'release_move_1s_px',
            'release_move_250ms_px', 'release_dir_deg', 'release_clock', 'hold_spread_1s_px', 'release_ratio', 'speedup_last_250ms',
            'follow_through_px', 'track_quality', 'fps', 'av_offset_ms', 'note', 'analysis_version']
    vals = []
    for r in rows:
        rr = dict(r, session=session)
        vals.append('(' + ','.join(lit(rr.get(c)) for c in cols) + ', now())')
    if vals:
        upd = ','.join(f'{c}=excluded.{c}' for c in cols[2:]) + ', analysed_at=excluded.analysed_at'
        sql = (f"insert into raise_metrics ({','.join(cols)}, analysed_at) values\n" + ',\n'.join(vals) +
               f"\non conflict (session, raise) do update set {upd};\n")
        open(out / 'metrics.sql', 'w').write(sql)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dir')
    ap.add_argument('--session')
    ap.add_argument('--list')
    ap.add_argument('--base', default=DEFAULT_BASE)
    args = ap.parse_args()
    if args.dir:
        d = Path(args.dir)
        session = args.session or d.name
    else:
        if not (args.session and args.list):
            ap.error('give --dir, or --session and --list')
        session = args.session
        d = download_session(session, args.list, args.base, ROOT / 'work' / session)
    items = collect_raises(d)
    def run(shift):
        rows, traces = [], {}
        for rid, item in items.items():
            try:
                row, tr = metrics_for(rid, item, shift)
            except Exception as e:  # keep going: one bad clip must not stop the session
                row, tr = {'raise': int(rid[1:]), 'id': rid, 'note': f'error: {e}', 'analysis_version': VERSION}, None
            rows.append(row); traces[rid] = tr
        return rows, traces
    rows, traces = run(0.0)
    # If the shot jolt shows up at a consistent delay from the sound across >= 5 shots, the phone's
    # audio and video are offset: correct for it and run again (only if the delay is clearly not physical).
    offs = [r['av_offset_ms'] for r in rows if r.get('av_offset_ms') is not None]
    if len(offs) >= 5:
        med, mad = float(np.median(offs)), float(np.median(np.abs(np.array(offs) - np.median(offs))))
        if mad < 12 and (med < -10 or med > 60):
            print(f'audio/video offset detected: {med:.0f} ms, re-running')
            rows, traces = run((med - 20) / 1000.0)
        print(rid, {k: row.get(k) for k in ('shot_found', 'hold_s', 'release_move_1s_px', 'release_clock', 'release_ratio', 'note') if k in row})
    write_reports(session, rows, traces, ROOT / 'out' / session)
    print('wrote', ROOT / 'out' / session)


if __name__ == '__main__':
    main()
