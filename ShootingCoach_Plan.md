# Shooting Coach – Project Plan (v3)

## ⚠️ Instructions for Claude Code – read first

**Do not build anything yet.** Don't write code, install packages, create Supabase tables or deploy to Vercel until I explicitly say so.

Brainstorming is still going. Section 14 lists proposed ideas that are **not decided yet**. When I say go, the **first step is the camera test** (section 12, Phase 0), not the full app. If something here looks wrong or risky, say so before building.

---

## 1. The goal

I'm an ISSF 10m air pistol shooter (8 years), **right-handed**, open stance of about **30–40°**, shooting a **Steyr LP10**. My scores have plateaued. I see low-left and high-right flyers, which may be anticipation or a flinch at the shot.

I want an app that:
- records each raise automatically, keeping only what matters,
- measures raise, hold, wobble, pre-shot movement and follow-through,
- lets me mark where each shot landed on the card,
- links the two so Claude can coach me from real data.

I train Sunday, Tuesday and Thursday (sometimes I skip), always at the club (the pistol stays there). A session is **20–50 shots**, usually **5 shots per card**. I also dry-fire at the club.

**The core problem the app must explain:** sometimes the sight picture looks perfect at the shot, but the card shows an 8 or 9 (left, up, down, any direction). The main question for the data is: *what happened on the shots that looked perfect but weren't?*

The "looked perfect but 8/9" shots feel **random**, not tied to early or late in a session.

Equipment: **Steyr LP10** (gold air cylinder, black barrel shroud, silver rear section, wooden Steyr grip), **RWS R10 Match** flat-head pellets. No spotting scope or monitor: the target only comes back on the carrier, so calls are made before I see the result. Between shots the pistol is on the bench or held down at my side, usually still gripped.

I have a coach. I review my data first, then decide what to show them.

## 2. Devices and constraints

| Device | Role | Notes |
|---|---|---|
| **iPhone 11** | Camera, on a tripod next to my right shoulder | Safari, **iOS 27** (Wake Lock, 60 fps, good performance) |
| **Samsung S24 Ultra** | Control panel + live camera view during setup | Chrome. Provides the hotspot. |
| iPhone 6s | Spare | Possible later: wide second camera for body sway (section 14) |

- **Web apps (PWA)** on both phones. Hosting: Vercel (free, HTTPS). Backend: Supabase (free): Postgres, Storage, Realtime, Auth. Single user.
- **Home server:** fine for writing code, never needed at runtime.
- **Range has cellular.** The iPhone 11 joins the S24's hotspot (helps the live view, see section 5). Uploads queue locally if the connection drops.
- **Nothing that adds weight or changes the feel of the pistol.** No sensors, no clip-on trainers.
- **Nothing on or near the sights.** Stickers only if testing shows they're needed (right side of the pistol, out of the sight picture).
- **No phone near the targets.**
- Interaction between shots: a quick glance or single tap is fine.

## 3. The range (from photo)

- Indoor, **paper targets on motorized carriers**; each card comes back to the bench.
- **Fluorescent tube lighting** (flicker).
- Neighbours about **1–1.5 m** away on both sides; the lane to my right is usually occupied.

## 4. Camera placement – decided

**Next to my right shoulder, close to the pistol, looking forward along my arm.** On a tripod, never on my body.

- It sees the pistol and my hand, not my body or stance.
- Close distance (~0.5–0.8 m) gives about 4× more detail than a camera 2–3 m away.
- Looking along the arm it sees up/down fully and left/right at ~90%. The sights and pistol are seen from an angle; the analysis handles the geometry.
- The mic is right next to the pistol, so my shot is much louder than my neighbours' (better shot detection).
- Lost by this choice: why the pistol moved (body sway vs. shoulder vs. wrist). Optional fix later in section 14.
- Practical:
  - normal tripod at shoulder height; a **side arm / boom** keeps the legs out of my feet area,
  - I **bring the tripod each session**, so: **tape marks** on the floor for its position, tape on the leg extensions for height, and the ghost overlay (section 5) for fine alignment,
  - screen **black while recording** (no glow in my peripheral vision),
  - **focus and exposure locked** so it doesn't refocus mid-hold,
  - portrait may be better if the pistol leaves the top of the frame when I raise above the target.

## 5. Live camera view on the S24 (setup)

I want to see the iPhone 11's camera feed on the S24 while I stand in my stance, so I can check the framing.

- **WebRTC** peer-to-peer video from the iPhone 11 to the S24, with **Supabase Realtime** used to connect the two phones (signalling).
- Works best with the iPhone on the **S24's hotspot** (same local network, direct connection, no relay server needed).
- Preview at low resolution to save battery and heat. Recording stays full quality.
- Setup screen on the S24:
  - live feed, with **raise zone drawn on the S24** (the camera phone is hard to reach at the shoulder),
  - **ghost overlay** of the last session's frame, to put the camera back in the same spot,
  - **"pistol visible" check** during a dry raise: the app confirms the pistol stays in frame through the whole raise and hold,
  - remote buttons: lock focus/exposure, start/stop, switch preview off,
  - live **sound meter** to set the shot threshold (dry-fire or sighter).
- During shooting the live view is **off by default** (battery, heat, distraction); it can be switched on for a glance.

## 6. How a session works

1. Open the app on both phones. Start a session on the S24; the iPhone 11 joins it (code or QR).
2. Setup on the S24 with the live view (section 5).
3. For every raise, the iPhone 11:
   - starts recording when the pistol enters the raise zone,
   - stops at shot + ~1.5 s, OR when the pistol leaves the zone (aborted), OR after a ~30 s timeout,
   - guesses shot / no shot from sound + motion,
   - saves **one clip per raise** and uploads it.
4. **Shot calling on the S24 – decided.** The S24 lies on the bench in front of me; I tap it with my **left hand** while the pistol stays gripped in my right (I keep the same grip for 10–20 shots and don't put the pistol down between shots).
   - After each raise, big buttons: **"Looked perfect"**, a **direction** (8 arrows) if I noticed one, **"Not sure"**, and **"No shot"**. Any call also means "Shot".
   - Call **before** seeing where the shot went, so the call is honest.
   - No tap → the app's shot/no-shot guess is kept, call = none.
   - The S24 screen **goes dark while I'm raised** (the camera phone tells it) and lights up after the shot, so it doesn't distract during the hold.
   - Buttons sized and placed for the left hand.
   - One-tap **"Refilled"** button (rarely used) so the app counts shots since the last cylinder fill automatically.
   - The camera trigger zone sits at hold height, so loading a pellet at bench height doesn't start a recording.
5. On **"Card done"** (default after 5 shots, configurable): photo of the card, marking (section 9).
6. **After the session, Claude Code analyses the clips** (section 7), writes the metrics to Supabase and deletes the clips.
7. In a normal Claude chat: *"analyze today's session"*.

Also supported: **dry-fire sessions** (no card).

## 7. Processing split – decided

| Piece | Job |
|---|---|
| **iPhone 11 web app** | Records only: raise detection, one clip per raise, sound-based shot guess, upload queue. Light on-device numbers only (raise/hold time). |
| **S24 web app** | Live view, Shot / No shot, card photo, hole marking, scoring, session stats. |
| **Claude Code** | After the session (by request, or automatically each night as a scheduled task): video analysis in Python (OpenCV / MediaPipe / ffmpeg), writes metrics + raw traces to Supabase, deletes the clips. Can re-analyse old sessions when methods improve (if clips are kept). |
| **Claude chat** | Coaching from the tables (Supabase connector). Can write `coach_notes`. |

- Claude chat **cannot process video**; Claude Code can.
- Clip storage: roughly 300–600 MB per session. Supabase free tier (1 GB storage, limited egress) is tight over a month. Options, decide later: process and delete the same day, crop clips to the pistol area, or use Cloudflare R2 (free storage, free egress).

## 8. What gets measured per raise (Claude Code)

- **Tracking:** first try **without stickers**, using natural features: front sight, rear sight, top line of the pistol, edges of the gold cylinder. Stickers only if the test shows tracking is too noisy.
- **Raise time** – from when the pistol enters the frame to settled (the full raise from the bench may be out of frame).
- **Hold time** – settled to shot (or to lowering on aborts).
- **Wobble** – movement in the last ~2 s before the shot: size and main direction.
- **Pre-shot movement** – the last ~300 ms vs. the 2 s before it (replaces "flinch": the pellet leaves the barrel within milliseconds, which no phone camera can see).
- **Shot jolt** – disturbance at the shot (also used to refine shot timing).
- **Follow-through** – stillness for ~1 s after the shot.
- **Shot / aborted**, the app's guess vs. my confirmation.
- **Units:** pistol angle converted to **mm at the target** (8 mm = one ring), checked against where the holes land.
- **Raw trace** stored for every raise, so metrics can be recomputed.
- Results must be honest about frame rate and measurement noise.

**Explaining "looked perfect, landed 8/9" shots** (hypotheses, to be tested with data and discussed with the coach):

| What the data shows on those shots | Points to |
|---|---|
| Pistol moved in the last ~300 ms or at the break | Anticipation / trigger / flinch the eye didn't register |
| Pistol steady, but the whole hold sat away from my usual hold | Sight alignment or sight-picture error the eye accepted |
| Pistol steady and centred, shot still off | Pellet / equipment (or measurement noise) |
| Mostly on long holds | Eye fatigue: the picture "looks perfect" but isn't |
| Mostly late in the session or near the end of the cylinder | Fatigue, or air pressure dropping |

To place a shot relative to where the pistol pointed, the analysis learns the mapping from pistol angle to hole position over many shots (the camera must stay in the same place during a session).

## 9. Target marking and scoring (S24)

- 10 ring **11.5 mm**, each ring adds **16 mm** in diameter (1 ring 155.5 mm). Black **59.5 mm**. Inner ten **5.0 mm**. Pellet **4.5 mm**.
- Scoring from the hole centre, distance `d` in mm (a shot touching the line takes the higher ring):
  - integer = `clamp(floor(11 − d/8), 0, 10)`
  - decimal (0.1 per 0.8 mm) = `clamp(floor((11 − d/8) × 10) / 10, 0, 10.9)`
  - inner ten (X) if `d ≤ 4.75`
- **Calibration:** tap 4–6 points on the edge of the black; the app fits an ellipse (centre, scale, mild tilt). Works when the centre is shot out.
- **Holes:** pinch-zoom, tap in order, "unsure order" flag, thumbnails of the card's raises to fix the order.
- Per shot: x/y mm, integer, decimal, X, direction. Per card / session: total, average, mean point of impact, group size.

## 10. Data model (draft)

All tables have `user_id` with RLS.

- **sessions** – id, started_at, location, type (live / dry-fire), notes, settings (raise zone, sound threshold, camera setup), pellet (brand / lot), shots_since_fill at start.
- **raises** – id, session_id, index, started_at, settled_at, shot_at, ended_at, app_guess, confirmed, is_shot, call (perfect / direction / unsure / none), call_dir_deg (nullable), raise_s, hold_s, wobble_mm, wobble_dir_deg, preshot_move_mm, preshot_dir_deg, follow_through_mm, track_quality, extra_metrics (jsonb), trace (jsonb), clip_path (nullable), analysed_at.
- **cards** – id, session_id, index, photo_path, calibration (jsonb).
- **holes** – id, card_id, raise_id (nullable), order, unsure, x_mm, y_mm, score, decimal_score, is_x.
- **events** – id, session_id, at, type (refill / regrip / note), detail. Used to compute shots since fill and shots since regrip.
- **coach_notes** – id, created_at, session_id (nullable), note.
- **Views:** `shots` (one row per shot: metrics + hole + score) and `session_summary`.
- `COMMENT ON COLUMN` everywhere, with units.

## 11. Operations

- Supabase free tier pauses after ~7 days of inactivity → free daily Vercel cron ping.
- Sign in once per phone.

## 12. Build phases (later, not now)

0. **Camera test, no app needed.** At the range with the normal Camera app (1080p, 60 fps, sound on), a few raises with live shots:
   - **1 (main):** next to the right shoulder,
   - **2:** table behind me (comparison / possible body camera),
   - **3 (optional):** shoulder spot with two small stickers on the right side.
   Note shot order + scores. Send the clips to Claude Code, which measures what each setup can actually see.
1. Camera app: recording per raise, shot guess, upload queue; live view to the S24.
2. Control app: session link, Shot / No shot, setup screen.
3. Card photo, calibration, hole marking, scoring, matching.
4. Claude Code analysis pipeline (tracking, metrics, traces).
5. Session stats, views, coach_notes, keep-alive ping.

## 13. Still open

- Stickers or not → decided by the Phase 0 test.
- Where clips are stored (Supabase vs. R2) and whether to keep them after analysis.
- Range officer OK with a tripod next to the shooter.
- Electronic targets: not now.
- UI language: English.

## 14. Proposed ideas (not decided)

- **Grip blocks.** I keep one grip for 10–20 shots. The shoulder camera sees my hand, so Claude Code may detect regrips automatically (no tap). Then check: do flyers or a drifting group appear late in a grip block (hand fatigue, grip pressure creeping) or right after a regrip?
- **Rested group test (no app needed).** Shoot 10–20 R10 pellets with the pistol supported (two hands, rested on a sandbag or bag on the bench). If "random" 8/9 flyers still appear when the hold is supported, suspect pellets/equipment; if the rested group is tight, the cause is in the hold or release. Repeat with pellets taken straight from the tin vs. from the match box (damaged skirts cause random flyers).
- **Pellet details** recorded per session: R10 Match weight (pistol 7.0 gr / rifle 8.2 gr), head size (e.g. 4.49 / 4.50) and lot number from the tin (shots since fill comes from the "Refilled" button). Cylinder: in matches I refill after ~50 shots; in training (20–50 shots) I usually don't refill during the session.
- **Share with coach** later: a read-only report page or export, only after I've reviewed the data.
- **Dry-fire vs. live-fire comparison.** If pre-shot movement appears in live fire but not in dry fire, that points to anticipation of the shot.
- **Quick session context**: 3 taps before (sleep, energy, caffeine/stress) and 1 after (how it felt).
- **Galaxy Watch 8** (connected to the S24). Worn on the **left wrist only** (nothing on the shooting arm).
  - **Heart rate per shot:** a heart-rate broadcast app on the watch sends live HR over Bluetooth; the S24 web app reads it (Web Bluetooth) and stores bpm with timestamps. Test first whether it works.
  - Beat-by-beat timing vs. the shot would need a native Wear OS app (Samsung Health Sensor SDK) and is less reliable (wrist pulse lags the heart). Only if bpm per shot proves useful.
  - The camera trace may show the pulse in the pistol itself; the watch can confirm it.
  - **Passive only:** I wear it but never touch it during shooting. No watch buttons, no watch interaction. At most, the broadcast is started once during setup.
  - Sleep/stress from the watch as session context: later; web apps can't read Samsung Health directly.
- **Second camera**: the spare iPhone 6s on the table behind me, wide view, for body sway and posture.
- **Clip review** on the S24 with the pistol trace drawn over the video.
- **Auto hole detection** on the card photo by Claude Code, with me only confirming.
- **Match simulation**: 60 shots / 75 min with timing and sighters.
- **Hold timer cue** (optional, off by default): gentle signal if a hold goes past my chosen limit.

## 15. Research notes (Nov 2026)

**ISSF Pistol Rules, Edition 2025, effective 1 Jan 2026 (10m Air Pistol):**
- 8.7.1 Stand free, pistol held and fired with one hand, wrist visibly free of support.
- 8.4.1.1 Grip may not touch beyond the hand; no glue/resin (chalk/talc/magnesium OK); no compressible materials; **no bracelets, wristwatches or wristbands on the pistol hand/arm** (Galaxy Watch stays on the left wrist).
- 8.4.1.2 Open sights only; no fibre-optic/reflective sights; **no device that signals the athlete when to fire** (any app cue is training-only); corrective/tinted glasses allowed but nothing attached to the pistol.
- 8.12 Max 1500 g, trigger min 500 g (tested barrel vertical, weight lifted clear, max 3 attempts; random checks right after the last qualification series), measuring box 420 × 200 × 50 mm, one pellet only, ported barrels allowed.
- 8.11 Qualification 60 shots: **75 min with electronic targets, 90 min on paper**; 15 min preparation + sighting with unlimited sighters; on paper 1 shot per competition target, 4 sighting targets.
- 8.4.4 Lead/soft pellets only; the jury may sample ammunition. 8.5 Low shoes below the ankle bone, sole flexibility standard.
- Not in this document (General Technical Rules, section 6): finals procedure, electronic devices/coaching on the line. Not verified yet.

**Research (Mon-López et al., PLoS One 2022, one elite shooter, 360 SCATT shots):**
- Strongest score predictor: **cleanness of triggering** = distance between the aim point over the last second and the shot (r ≈ −0.42). Mean 14.5 mm for 8s, 8.2 mm for 9s, 5.6 mm for 10s.
- Aim accuracy in the last second mattered moderately (r ≈ 0.27); hold stability weakly (r ≈ 0.13); **time on target (mean 8.6 s) did not correlate with score**.
- Implication for this app: the main metric is **movement in the last ~0.25–1 s and at the break** (pre-shot movement / shot jolt), not general wobble or hold time.

**Coaching articles (NRA Shooting Sports USA):** jerk, buck, heel and flinch are all forms of anticipation; warning signs appear early, so abort instead of forcing the shot; write down the shot process and check it every shot; follow-through = keep all fundamentals through and after the break, finger stays on the trigger as it resets.

**Changes this suggests:**
- Make "release cleanness" the headline metric in analysis.
- Match-simulation mode: 60 shots in 75 or 90 min, 15 min prep with unlimited sighters, 1 shot per card option.
- Track aborted raises carefully (aborting on warning signs is good, not bad).

## 16. Decisions (22 Nov 2026, later)

- **Clips are never deleted automatically.** I decide when and which clips to delete, and tell Claude.
- Built (on the test link, not yet on rmaya.vercel.app): match simulation (15 min prep + 60 shots in 75/90 min, custom 20/30/40), "Card done" lights up when the card is full (1/5/10 per card), real-video live view (WebRTC, falls back to snapshots), optional cropped recording (default off, test first), sign-in with private phone link.
- rmaya.vercel.app only switches to a new version when I say so.
- **Release cleanness is the headline metric (decided).** Built in `analysis/analyze.py`, results go to the `raise_metrics` table. See `analysis/README.md`.
- **Locked to my account (22 Nov 2026):** only my signed-in account can upload to storage or use the phone-link channels (restrictive policies on `storage.objects` and `realtime.messages`). Anonymous uploads are refused. Clips stay readable by their exact long link (needed for analysis).

## 17. Card marking (built 22 Nov 2026)
- After "Card photo", the photo opens full screen. The black aiming area is found automatically (green outline + scoring rings drawn on the photo); if it's off, "Fix black edge" and tap 4–6 points on the edge.
- Tap each hole on the photo (pinch to zoom, drag to adjust). Each marker shows its decimal score.
- Tap a marker to number it 1st–Nth, leave it "?", delete it, or add a second hole on the same spot (overlapping pellets).
- Save uploads the photo and `card-N-marks-*.json` (hole x/y in mm, score, decimal, X, clock, order or null, plus the raises of that card). Unnumbered holes are matched to shots later by the analysis using camera data + calls.
- Tested on a synthetic tilted card photo: black found within ~5 px, holes within ~1 mm, scores 10 10 8 8 9 = 45 as expected.
