# Motion engine (`packages/motion-engine`)

The phone turns a short swing through the air into features the server can score. The same
analysis code runs on the phone (for instant feedback) and on the server (authoritative).

## Input

`MotionSample { t, lin, acc, rot }` from `DeviceMotionEvent`:
`acceleration` (OS linear acceleration, may be null), `accelerationIncludingGravity`,
`rotationRate`. Timestamps use the performance clock (`timeOrigin + event.timeStamp`), the same
clock the phone uses for its server clock offset. Typical rates: iOS 60 Hz, Android 50–200 Hz.

## Pipeline (`analyzeTrace`)

1. **Linear acceleration**: OS linear acceleration when present; otherwise acceleration
   including gravity minus a low-pass gravity estimate that is frozen while the phone moves.
2. **Resampling** to a 100 Hz grid (linear interpolation; gaps > 130 ms reject as `sensor_gap`).
3. **Smoothing**: 3-tap filter on the magnitude.
4. **Peak & active region**: peak must be ≥ 9 m/s²; the active region is where the magnitude
   exceeds max(2.4 m/s², 12 % of peak), bridging dips < 70 ms. Longer than 900 ms → `too_long`.
5. **Principal axis**: the dominant swing direction; the signal projected on it shows an
   acceleration lobe followed by a deceleration lobe (the "stop").
6. **Features**: peak acceleration, duration, time to peak, deceleration ratio and sharpness
   (separation of the opposite-lobe extreme), roughness (second-difference RMS / peak), axis
   consistency, rotation share, zero crossings / extra peaks, pre-gesture handling, settle.
7. **Rejection reasons**: `too_weak`, `shake` (≥ 5 axis crossings or ≥ 4 extra peaks),
   `repetitive`, `handling` (phone was moving before the gesture), `rotation_only`
   (twist without translation), `too_long`, `false_start` (starts before GO), `sensor_gap`,
   `insufficient_data`.

## Live detector (`MotionDetector`)

State machine: `DISABLED → PERMISSION_REQUIRED → CALIBRATING → READY → WAITING_FOR_TURN →
ARMED → MOVEMENT_DETECTED → ANALYZING → VALID_ATTEMPT | INVALID_ATTEMPT → RESULT → COOLDOWN`,
plus `DISCONNECTED` when samples stall for 1.2 s.

* Trigger: smoothed magnitude ≥ 6.5 m/s². End: < 2.6 m/s² for 110 ms, then 270 ms settle.
* **Impact event**: emitted as soon as the running peak is ≥ 9 m/s² and the magnitude has fallen
  below 70 % of it, before the gesture ends (low-latency TV reaction).
* Invalid gestures re-arm automatically inside the same GO window.
* A 3.2 s ring buffer provides the pre-window used for the `handling` check.

## Calibration

1. **Stillness** (`StillnessCalibrator`): 1.2 s of continuous stillness (σ < 0.45 m/s²) measures
   noise floor, gravity vector and sample rate.
2. **Practice swing**: one comfortable swing; its peak yields a device sensitivity factor
   `(26 / peak)^0.25`, clamped to **[0.94, 1.06]** so calibration can never be used to inflate
   scores by more than ±6 %. Its shape (duration, time to peak, deceleration ratio) is the
   reference for the consistency component.

## Safety

The UI tells players to grip the phone, keep space and use a short controlled swing; the
scoring curve rewards control and declines above the sweet spot, so swinging harder does not
pay. Touch controls are always available.

## Test fixtures

`generateFixture(kind, opts)` produces deterministic synthetic traces (minimum-jerk swings with
noise, gravity, rotation): `stationary`, `handling`, `walking`, `weak`, `medium`, `strong`,
`precise`, `uncontrolled`, `shaking`, `rotation`, `interrupted`. `randomSwing(rand, skill)` is
used by bots and the load test. The same generator drives `?sim=1` phones.

## Known gaps (needs real devices)

Thresholds were tuned on synthetic data only. Before launch, record real swings on several
iPhones and Android phones with `/dev/motion` (set `DIAGNOSTIC_RECORDING=true` on a test
server) and re-tune `ANALYSIS` / `DEFAULT_DETECTOR_CONFIG`. Particular risks: Android devices
reporting `acceleration` as null, low (≤ 50 Hz) sample rates, and iOS permission prompts inside
in-app browsers (QR scanners), which may block DeviceMotion entirely (touch fallback covers it).
