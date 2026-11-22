# Clip analysis (run by Claude Code)

`analyze.py` turns a session's clips into per-shot numbers, with **release cleanness** as the headline.

## Release cleanness: what it measures
For each shot:
1. **Shot moment** = the sharp click in the clip's own sound (the loudest, sharpest one, so a neighbour's quieter shot is ignored).
2. **Aim trace** = the pistol's movement inside the raise zone, tracked frame by frame (optical flow, no stickers).
3. **Aim before the shot** = the average aim position over the last 1 s (and the last 0.25 s) before the shot.
4. **Aim at the break** = the aim in the last frame before the shot.
5. **Release movement** = distance between 3 and 4, plus its direction (clock position).
6. **Release ratio** = release movement ÷ normal hold movement in the last second.
   About 1 = the break was as calm as the hold. Above ~1.5 = the pistol moved more at the break than while aiming.

Based on Mon-López et al. 2022 (PLoS One): the distance between the aim over the last second and the shot was the strongest predictor of score (8s ≈ 14.5 mm, 9s ≈ 8.2 mm, 10s ≈ 5.6 mm).

Other numbers per shot: hold time, speed-up in the last 0.25 s (anticipation), follow-through, tracking quality.

## Units and limits (v1)
- Pixels in the camera image. Converting to mm at the target needs card holes matched to shots (later).
- The ratio needs no conversion, so it is the number to compare shots with for now.
- 60 fps = one frame every 17 ms: the break is measured to within one frame.
- v1 tracks the whole zone; after the first real clips it will be tuned to the sights/pistol.

## Workflow
1. List the session's files (SQL on `storage.objects`, bucket `phase0`) into `files.txt`.
2. `.venv/bin/python analysis/analyze.py --session <id> --list files.txt` (downloads from public storage).
3. Outputs in `analysis/out/<id>/`: `report.md`, `metrics.csv`, `report.json`, `traces/`, `metrics.sql`.
4. Run `metrics.sql` against Supabase → table `raise_metrics` (Claude chat reads it; column comments explain units).
5. Clips are **never deleted** unless the shooter says which ones.

## Self-test
`make_test_clip.py` makes a synthetic clip with a known release movement (`RX`, `RY` env vars).
Current result: built-in release ≈ 5.3 px toward 7–8 o'clock → measured 5.27 px at 8 o'clock, ratio 3.5;
clean release (RX=RY=0) → ratio 1.1.
