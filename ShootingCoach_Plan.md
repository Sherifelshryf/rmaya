# Shooting Coach – Project Plan (v2, after brainstorm)

## ⚠️ Instructions for Claude Code – read first

**Do not build anything yet.** Don't write code, install packages, create Supabase tables or deploy to Vercel until I explicitly say so.

The brainstorm is mostly done; the decisions are below. When I say go, the **first step is Phase 0** (the test page in section 12), not the full app. If something in this file looks wrong or risky, say so before building.

---

## 1. The goal

I'm an ISSF 10m air pistol shooter (8 years), **right-handed**, standing with an **open stance of about 30–40°**. My scores have plateaued. I see low-left and high-right flyers, which may be anticipation or a flinch at the shot.

I want an app that:
- films each raise automatically, keeping only what matters, without filling the phone's storage,
- measures raise, hold, wobble, pre-shot movement and follow-through for every raise,
- lets me mark where each shot landed on the card,
- links the two so Claude can coach me from real data.

I train Sunday, Tuesday and Thursday (sometimes I skip). I usually shoot **5 shots per card**, sometimes more.

## 2. Devices and constraints

| Device | Role | Notes |
|---|---|---|
| **iPhone 11** | Camera, on a standing tripod | Safari. iOS version to confirm (16.4+ gives Screen Wake Lock). |
| **Samsung S24 Ultra** | Control panel (hand / bench) | Chrome. Also the hotspot if needed. |
| iPhone 6s | Spare | Not used in the main design. |

- **Web app (PWA)**, no native app. Works in Safari on the iPhone 11 and Chrome on the S24.
- **Hosting:** Vercel (free, HTTPS). **Backend:** Supabase (free): Postgres, Storage, Realtime, Auth. Single user.
- **Home server:** fine for writing code, never needed at runtime.
- **Range has cellular**, so both phones reach Supabase. The camera phone still queues uploads locally if the signal drops.
- **Nothing that adds weight or changes the feel of the pistol.** No sensors, no clip-on trainers (e.g. SCATT). Training must feel exactly like competition.
- **Only flat, matte stickers**, on the right side of the pistol. **Never on or near the sights**, nothing in my sight picture.
- **No phone near the targets.**
- Interaction between shots: a quick glance or a single tap is fine.

## 3. The range (from photo)

- Indoor, **paper targets on motorized carriers**. Each card comes back to the bench.
- **Fluorescent tube lighting** overhead, which flickers. Tracking must tolerate brightness pulsing.
- Neighbours about **1–1.5 m** away on both sides. **The lane to my right is usually occupied.**
- Bench in front, green pillar near the lane, white back wall, wooden floor and ceiling.

## 4. Camera placement

The camera must stay in my own lane and must see both **up/down** and **left/right** pistol movement (my flyers are diagonal).

**Chosen: over the right shoulder.**
- Tripod **behind me**, about **0.3–0.5 m to the right** of my right shoulder and **0.8–1 m back**.
- Lens about **0.5 m above eye level**, tilted down to look along my arm toward the target.
- Sees left/right at ~90% and up/down at ~85–90%. Stays in my lane, clears my head.

| Position | Up/down | Left/right | Notes |
|---|---|---|---|
| Side-on, 90° (next to me at arm height) | 100% | ~0% | Fallback only: left/right then comes from hole positions |
| Behind-right, 45°, arm height | 100% | ~70% | Needs space in the right lane, which is usually occupied |
| **Over the right shoulder, raised** | **~85–90%** | **~90%** | **Chosen** |

- Final angles are tuned in Phase 0.
- Tripod: a standing tripod or light stand reaching ~2.2 m, phone clamp with a ball head, weighted base (sandbag). The app checks static background points (bench, pillar) to detect and correct camera shake.
- Phone plugged in (power bank on the stand). Ask the range officer that a tripod behind the shooter is OK.

## 5. How a session works

1. Open the app on both phones. Start a session on the S24; the iPhone 11 joins it as the camera (short code or QR).
2. On the camera preview, drag a box over the zone where the pistol is during the hold (the "raise zone").
3. Quick calibration: marker check (are both stickers tracked?) and sound threshold (a dry-fire or sighter).
4. For every raise:
   - Markers enter the raise zone → recording starts. Tracking runs **live on every frame** and keeps a rolling buffer, so the data has pre-roll even though the video doesn't.
   - Stops when: shot + ~1.5 s, OR the pistol leaves the zone (lowered without shooting), OR a ~30 s timeout.
   - Metrics are computed on the phone and sent to Supabase.
5. On the S24, a card appears per raise: *"Raise 7 – held 9.1 s – app thinks: Shot"*, with big **Shot / No shot** buttons. No tap → the app's guess is kept. Fixable later.
6. When I tap **"Card done"** (default after 5 shots, configurable), the S24 asks for a photo of the card. See section 8.
7. At the end, the S24 shows session stats. Later I ask Claude: *"analyze today's session"*.

Also supported: **dry-fire sessions** (tracking only, no card).

## 6. Camera mode (iPhone 11) – details

- **Camera:** rear, 720p. Try 60 fps in Phase 0; otherwise 30 fps.
- **Tracking:** two matte fluorescent vinyl dots (~8–10 mm) on the **right side** of the pistol:
  - **front:** right side of the gold cylinder, near its front end,
  - **rear:** right side of the dark frame, just above/in front of the hand.
  Two points give the pistol's **angle**, which is what moves the shot.
  *Alternative to test in Phase 0:* no stickers, tracking the straight edges of the gold cylinder directly.
- **Raise trigger:** "markers visible inside the raise zone", not frame differencing (more robust to neighbours and flicker).
- **Shot detection:** sound spike **and** a small jolt in the pistol trace at the same moment, then my tap on the S24. Mic opened with `echoCancellation`, `noiseSuppression` and `autoGainControl` **off**. Neighbours' shots make sound but don't move my pistol.
- **Recording:** MediaRecorder (MP4), only for rewatching. Keep the **last ~5 clips** in IndexedDB. Upload only clips I flag. Aborted raises: keep the numbers, delete the clip. No video pre-roll (not worth it).
- **No post-hoc video analysis and no S24 fallback.** All numbers come from live tracking.
- **Keep awake:** Screen Wake Lock (iOS 16.4+), plus Auto-Lock = Never and Guided Access to lock the phone to the app.
- **Flicker:** normalise brightness per frame; Phase 0 measures how bad it is.

## 7. What gets measured per raise

- **Raise time** – start of movement to settled.
- **Hold time** – settled to shot (or to lowering on aborts).
- **Wobble** – pistol movement in the last ~2 s before the shot: size and main direction.
- **Pre-shot movement** – movement in the last ~300 ms vs. the 2 s before it, size and direction (e.g. "down-left"). This replaces "flinch", because it is what a camera can actually see. The pellet leaves the barrel within milliseconds of the hammer falling, which no phone camera can capture.
- **Shot jolt** – the small disturbance at the shot (also used for timing).
- **Follow-through** – stillness for ~1 s after the shot.
- **Shot / aborted**, the app's guess vs. my confirmation.

**Units:** pistol angle converted to **mm at the target** (8 mm = one ring), first from geometry (sticker spacing, camera angle), then checked against where the holes actually land once there are a few dozen shots.

**Raw trace stored** for every raise (time + marker positions, ~10 KB), so metrics can be recomputed when the algorithm improves.

Results must be honest about frame rate and measurement noise.

## 8. Target marking and scoring (S24)

- 10m air pistol target: 10 ring **11.5 mm**, each ring adds **16 mm** in diameter (1 ring 155.5 mm). Black (rings 7–10) **59.5 mm**. Inner ten **5.0 mm**. Pellet **4.5 mm**.
- Scoring from the hole centre, distance `d` in mm, pellet radius 2.25 mm (a shot touching the line takes the higher ring):
  - integer score = `clamp(floor(11 − d/8), 0, 10)`
  - decimal score (electronic-target convention, 0.1 per 0.8 mm) = `clamp(floor((11 − d/8) × 10) / 10, 0, 10.9)`
  - inner ten (X) if `d ≤ 4.75`
- **Calibration:** tap **4–6 points on the edge of the black**; the app fits an ellipse. That gives centre, scale and mild tilt correction, and works even when the centre is shot out. Live level indicator while taking the photo.
- **Holes:** pinch-zoom, tap each hole **in order**. "Unsure order" flag for overlapping holes. Thumbnails of the card's raises shown so I can fix the order.
- Per shot: x/y in mm from centre, integer score, decimal score, X, direction (clock position + mm).
- Per card / session: total, average, mean point of impact, group size.

## 9. Data model (draft)

All tables have `user_id` with RLS (single user, Supabase Auth).

- **sessions** – id, started_at, location, type (live / dry-fire), notes (fatigue, conditions), settings (raise zone, sound threshold, camera position).
- **raises** – id, session_id, index, started_at, settled_at, shot_at, ended_at, app_guess, confirmed, is_shot (final), raise_s, hold_s, wobble_mm, wobble_dir_deg, preshot_move_mm, preshot_dir_deg, follow_through_mm, track_quality, extra_metrics (jsonb), trace (jsonb), thumbnail_path, clip_path (nullable).
- **cards** – id, session_id, index, photo_path, calibration (jsonb: ellipse, scale).
- **holes** – id, card_id, raise_id (nullable), order, unsure, x_mm, y_mm, score, decimal_score, is_x.
- **coach_notes** – id, created_at, session_id (nullable), note. Claude writes here; the app shows the latest before the next session.
- **Views:** `shots` (one row per shot: all raise metrics + hole position + score) and `session_summary` (one row per session).
- `COMMENT ON COLUMN` for every column, with units, so Claude can read what each one means.

## 10. Claude link

- No API key. Supabase is connected in the Claude app; I ask "analyze today's session" and Claude reads the tables/views directly and can write to `coach_notes`.
- Insights I want, e.g.:
  - "Shots where the muzzle dropped in the last 300 ms landed low-left."
  - "Holds over 10 s averaged 8.2, under 8 s averaged 9.3."
  - "You aborted 6 times in the last 20 raises, which looks like fatigue."
  - "Shots right after an abort scored lower."
  - Progress across sessions.
- Claude should say when a sample is too small to trust.

## 11. Operations

- **Supabase free tier pauses after ~7 days of inactivity.** A free daily Vercel cron job pings it (no home server).
- Sign in once on each phone (email + password); sessions persist.
- Storage stays small: metrics, traces and thumbnails only; clips only when flagged.

## 12. Build phases (later, not now)

0. **Phase 0 – feasibility test page** on the iPhone 11, at the range: actual fps (30/60), tracking cost per frame, stickers vs. gold-cylinder edges, flicker level, camera shake, audio spikes with neighbours shooting. Records raw clips + traces so the algorithms can be developed off-range. **Decides final camera position and marker method.**
1. Camera mode: preview, raise zone, live tracking, recording, shot detection.
2. Control mode + Supabase Realtime link, Shot/No shot cards.
3. Card photo, ellipse calibration, hole marking, scoring, matching.
4. Metrics (units, pre-shot movement, follow-through), raw traces.
5. Session stats screen, views, coach_notes, keep-alive ping.

## 13. Still open

- iPhone 11 iOS version.
- Pistol model (optional, helps sticker placement).
- Final camera position and stickers vs. markerless → decided by Phase 0.
- Range officer OK with a tripod behind the shooter.
- Electronic targets: not now, maybe later.
- UI language: English.
