# Shooting Coach (rmaya)

A two-phone web app and a Python analysis script for 10 m air pistol training. One phone films each raise of the pistol, the other phone is used to call shots and mark the target card, and the script measures how much the pistol moved when the shot broke.

Status: test build. The recording, shot calling and card marking work; the analysis is version 1 and some planned parts are not built yet (see [Status](#status)).

## Features

### Camera phone (`app/camera.html`)
- Live camera view with a raise zone you drag on the picture (or draw from the control phone).
- Automatic recording: starts when the pistol enters the zone (compared with an empty-zone reference picture) and stops when the pistol leaves the zone, or after 45 s. Manual record and stop buttons are also there.
- Guesses "shot" or "no shot" from sound spikes during the raise (adjustable threshold).
- Saves one clip per raise on the phone (IndexedDB), with a JSON file of metadata (timings, zone, thresholds, sound and motion timeline, shot call).
- Upload queue to Supabase Storage, with auto-upload on/off, upload one clip, upload all, save or share a clip, and delete uploaded clips from the phone.
- Optional cropped recording to the zone (off by default, marked as new and untested in the app).
- Dark screen while recording, and the screen is kept awake (Screen Wake Lock).

### Control phone (`app/control.html`)
- Pairing with the camera phone by a short code, over a Supabase Realtime channel.
- Setup tab: live view from the camera phone over WebRTC (falls back to snapshots), draw the raise zone, set the presence and sound thresholds, set the empty background, and remote buttons for the camera phone.
- Shoot tab: shot calling before seeing the target, with "Looked perfect", eight direction arrows, "Not sure" and "No shot". The screen goes dark while you aim.
- List of raises; tap one to change its call.
- "Card done" lights up when the card is full (1, 5 or 10 shots per card).
- "Refilled" button to log air cylinder refills.
- Match simulation: 15 minutes preparation, then 20, 30, 40 or 60 shots against a clock of 75 s per shot (electronic targets) or 90 s per shot (paper). 60 shots gives the ISSF 75 or 90 minutes.

### Card marking (`app/cardmark.js`)
- Take a photo of the card; the black aiming area is found automatically, or you fix it by tapping 4-6 points on its edge.
- Tap each hole on the photo (pinch to zoom). Each hole gets an ISSF 10 m air pistol score, decimal score and inner ten.
- Number holes 1st to Nth or leave them unnumbered, and mark overlapping holes.
- Saves the photo and a `card-N-marks-*.json` file (hole position in mm, scores, order) to storage.

### Clip analysis (`analysis/`)
- `analyze.py` finds the shot moment from the loudest, sharpest click in each clip, tracks the pistol in the zone with optical flow, and reports "release cleanness": how far the aim moved at the break compared with the last 1 s and 0.25 s before it.
- Outputs per session: `report.md`, `metrics.csv`, `report.json`, traces and `metrics.sql` (insert statements for a `raise_metrics` table).
- `side_gold.py` is a side-view variant that tracks the pistol's gold air cylinder and estimates up/down muzzle movement in mm at 10 m.
- `make_test_clip.py` makes a synthetic clip with a known movement, to check the analysis.

See [analysis/README.md](analysis/README.md) for how the measurement works and its limits.

## Tech stack

- Web app: plain HTML, CSS and JavaScript (ES modules), no build step. Installable as a PWA (`manifest.webmanifest`).
- Browser APIs: MediaRecorder, Web Audio, WebRTC, Screen Wake Lock, IndexedDB.
- Backend: Supabase (Auth, Storage, Realtime). The Supabase JS client is vendored in `app/vendor/`.
- Analysis: Python 3 with OpenCV (`cv2`) and NumPy, plus `ffmpeg` and `ffprobe` on the PATH.

## Getting started

### 1. Supabase
You need your own Supabase project with:
- email and password sign-in enabled,
- a Storage bucket for clips and card files,
- Realtime enabled (the phones talk over private broadcast channels when login is required).

The repo does not include SQL for tables or access policies, so you have to set these up yourself.

### 2. Configure the web app
Edit `app/config.js` and set:
- `url`: your Supabase project URL,
- `key`: your project's publishable (anon) key, never a service key,
- `bucket`: the Storage bucket name,
- `requireLogin`: `true` to require sign-in before linking and uploads,
- `videoBitsPerSecond`: recording bitrate.

### 3. Serve the app
The `app/` folder is static files. Host it on any static host with HTTPS (camera and microphone need HTTPS, or `localhost` for local testing). For a quick local test:

```bash
cd app
python3 -m http.server 8000
```

Then open the app on both phones, sign in with the same account, pick "Camera" on one and "Control" on the other, and type the control phone's pairing code into the camera phone.

### 4. Run the analysis
Install Python 3, `opencv-python`, `numpy` and `ffmpeg`. Then either analyse clips already on disk:

```bash
python3 analysis/analyze.py --dir path/to/clips
```

or download a session from storage first (list the session's file paths in `files.txt`):

```bash
python3 analysis/analyze.py --session <session-id> --list files.txt --base <public-storage-url>/
```

Self-test with a synthetic clip:

```bash
python3 analysis/make_test_clip.py analysis/work/TEST
python3 analysis/analyze.py --dir analysis/work/TEST
```

## Project structure

```
app/                  web app (camera, control, card marking)
  config.js           Supabase settings
  vendor/             bundled Supabase JS client
analysis/             Python clip analysis and self-test
ShootingCoach_Plan.md project plan, decisions and ideas
```

## Status

Built:
- Camera recording per raise, shot guess, upload queue, live view to the control phone.
- Shot calling, match simulation, card photo marking and ISSF scoring.
- Analysis v1 (release cleanness in camera pixels) and the side-view cylinder tracker.

Not built yet or planned (see `ShootingCoach_Plan.md`):
- Database tables for sessions, raises, cards and holes. Today the app stores files in Storage; only the analysis writes rows (`raise_metrics`), and the repo does not include that table's schema.
- Matching card holes to shots automatically, and converting the main analysis from pixels to mm at the target.
- Ideas still under discussion: heart rate from a watch, a second camera for body sway, clip review with the trace drawn on the video, automatic hole detection, and a report to share with a coach.

## License

MIT, Sherif Mohamed Samir. See [LICENSE](LICENSE).
