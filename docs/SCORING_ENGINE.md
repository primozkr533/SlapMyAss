# Scoring engine (`packages/scoring-engine`)

The score is an **arcade entertainment value from 000 to 999**. It does not measure force,
energy or hand speed. It is deterministic: identical inputs always give the identical score.
All game scores are computed on the server from the submitted sensor window; the client never
sends a score.

## Model (v1)

```
Q     = 0.30·acceleration + 0.25·timing + 0.20·smoothness + 0.15·deceleration + 0.10·consistency
score = round(999 · Q²)
```

Each component is a bounded curve in [0, 1]:

| Component | Input | Shape |
| --- | --- | --- |
| acceleration | peak linear acceleration × device sensitivity (0.94–1.06) | rises from 9 m/s² to a sweet spot of **30–40 m/s²**, then *declines* (to a floor of 0.3) so wild swings lose points; sensor saturation caps it at 0.6 |
| timing | reaction after GO, gesture duration, window length | ideal reaction 150–1200 ms, ideal duration 260–360 ms |
| smoothness | roughness, extra peaks, axis consistency | penalises jerky, multi-peak, wobbly motion (roughness above 0.03) |
| deceleration | deceleration ratio and sharpness | rewards a clean, controlled stop |
| consistency | shape similarity to the practice swing and recent swings | duration, time-to-peak and deceleration ratio only (not strength); neutral 0.75 without references |

`GAMMA = 2` spreads the range so 900+ needs a genuinely clean, well-timed swing and 999 is rare.

Typical synthetic results (60 Hz fixtures): weak ≈ 445, medium ≈ 786, strong ≈ 764,
precise ≈ 950 (999 with a matching practice reference), uncontrolled ≈ 475.

Categories: Butterfly touch 0–199 · Rookie 200–399 · Nice slap 400–599 · Heavy hitter 600–799 ·
Slap master 800–949 · Legendary 950–999 · special label for 999.

## Touch fallback

`scoreTouch` scores a swipe on the touch pad from speed, straightness, smoothness, duration and
the end of the stroke (deceleration). It uses the same 0–999 scale; the host decides whether
touch players compete or are listed as unranked.

## Anti-abuse

* Score is server-side only; attempt ids are single-use and bound to the active player.
* False starts (gesture start before GO − 120 ms on the server clock) are rejected.
* Shaking, repeated swings, handling and rotation-only gestures are rejected by the analysis.
* Sensitivity from calibration is bounded to ±6 %.
* The acceleration curve declines above the sweet spot: maximum force is never optimal.

## Versioning

`SCORING_VERSION` (currently 1) identifies the curve set. It is not persisted yet; bump it
when curves change and store it with attempts if long-term leaderboards are added.
