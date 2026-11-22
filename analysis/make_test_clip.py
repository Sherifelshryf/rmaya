#!/usr/bin/env python3
"""Make a synthetic raise clip with a KNOWN release movement, to check analyze.py.

The fake pistol settles, wobbles slightly, then in the last 150 ms before the shot drifts
by (RX, RY) px (default: 4 px left, 5 px down), the shot click sounds at T_SHOT, and the pistol
jolts upward. A quieter "neighbour" click is added earlier. analyze.py should report a release
movement of about 6 px towards about 7-8 o'clock, and pick the loud click.
"""
import json, subprocess, sys, wave
from pathlib import Path
import cv2
import numpy as np

FPS, W, H, DUR, T_SHOT = 60, 1280, 720, 6.0, 4.0
import os
RX, RY = float(os.environ.get("RX", -4.0)), float(os.environ.get("RY", 5.0))
out = Path(sys.argv[1] if len(sys.argv) > 1 else 'analysis/work/TEST')
out.mkdir(parents=True, exist_ok=True)
rng = np.random.default_rng(1)

bg = cv2.GaussianBlur((rng.random((H, W)) * 255).astype(np.uint8), (0, 0), 3)
bg = cv2.cvtColor(cv2.normalize(bg, None, 60, 200, cv2.NORM_MINMAX), cv2.COLOR_GRAY2BGR)
sprite = np.zeros((H, W, 3), np.uint8); smask = np.zeros((H, W), np.uint8)
tex = cv2.GaussianBlur((rng.random((90, 380)) * 255).astype(np.uint8), (0, 0), 1.5)
tex = cv2.cvtColor(cv2.normalize(tex, None, 0, 120, cv2.NORM_MINMAX), cv2.COLOR_GRAY2BGR)
tex[:, :, 2] = np.clip(tex[:, :, 2].astype(int) + 90, 0, 255)  # golden-ish
sprite[315:405, 450:830] = tex; smask[315:405, 450:830] = 255
cv2.circle(sprite, (800, 430), 45, (90, 120, 160), -1); cv2.circle(smask, (800, 430), 45, 255, -1)

def pos(t):
    if t < 1.0:                       # raise: comes in from below
        k = 1 - t / 1.0
        return 0.0, 180 * k * k
    x = 1.5 * np.sin(2 * np.pi * 0.9 * t) + 0.25 * rng.standard_normal()
    y = 1.2 * np.sin(2 * np.pi * 0.6 * t + 1) + 0.25 * rng.standard_normal()
    if T_SHOT - 0.15 <= t < T_SHOT:   # the release: drift down-left
        s = (t - (T_SHOT - 0.15)) / 0.15
        x += RX * s; y += RY * s
    elif t >= T_SHOT:                 # after the shot: release offset + upward jolt that decays
        x += RX; y += RY
        y -= 9 * np.exp(-(t - T_SHOT) / 0.12)
    return x, y

tmp = out / 'tmp.avi'
vw = cv2.VideoWriter(str(tmp), cv2.VideoWriter_fourcc(*'MJPG'), FPS, (W, H))
for i in range(int(DUR * FPS)):
    t = i / FPS
    x, y = pos(t)
    M = np.float32([[1, 0, x], [0, 1, y]])
    sp = cv2.warpAffine(sprite, M, (W, H), flags=cv2.INTER_LINEAR)
    mk = cv2.warpAffine(smask, M, (W, H), flags=cv2.INTER_LINEAR).astype(np.float32)[..., None] / 255
    frame = (bg * (1 - mk) + sp * mk).astype(np.uint8)
    vw.write(frame)
vw.release()

sr = 48000
a = (rng.standard_normal(int(DUR * sr)) * 0.001).astype(np.float32)
def click(t, amp):
    i = int(t * sr); n = int(0.004 * sr)
    a[i:i + n] += (rng.standard_normal(n) * amp * np.exp(-np.arange(n) / (0.001 * sr))).astype(np.float32)
click(2.5, 0.15)      # neighbour, quieter
click(T_SHOT, 0.6)    # my shot
wav = out / 'tmp.wav'
with wave.open(str(wav), 'wb') as w:
    w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr)
    w.writeframes((np.clip(a, -1, 1) * 32767).astype(np.int16).tobytes())
subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', str(tmp), '-i', str(wav), '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
                '-crf', '18', '-c:a', 'aac', '-shortest', str(out / 'r001.mp4')], check=True)
tmp.unlink(); wav.unlink()
meta = {'v': 1, 'raise': 1, 'id': 'r001', 'phase': 'match', 'app_guess': 'shot',
        'call': {'call': 'perfect', 'dir': None}, 'zone': {'x': 400 / W, 'y': 280 / H, 'w': 480 / W, 'h': 220 / H},
        'video': {'width': W, 'height': H, 'frameRate': FPS}}
json.dump(meta, open(out / 'r001-meta-v2-1.json', 'w'))
print('wrote', out / 'r001.mp4', 'expected release ~', round(float(np.hypot(RX, RY)), 1), 'px toward 7-8 o\'clock, shot at', T_SHOT, 's')
