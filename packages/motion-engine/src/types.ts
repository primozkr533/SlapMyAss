export type Vec3 = readonly [number, number, number];

/**
 * One motion sample, normalised from DeviceMotionEvent.
 * - `t`   monotonic timestamp in ms (performance.now / event.timeStamp)
 * - `lin` linear acceleration (m/s^2, gravity removed by the OS) or null when not provided
 * - `acc` acceleration including gravity (m/s^2) or null
 * - `rot` rotation rate (deg/s: alpha, beta, gamma) or null
 */
export interface MotionSample {
  t: number;
  lin: Vec3 | null;
  acc: Vec3 | null;
  rot: Vec3 | null;
}

export type RejectReason =
  | 'too_weak'
  | 'shake'
  | 'repetitive'
  | 'handling'
  | 'rotation_only'
  | 'too_long'
  | 'false_start'
  | 'sensor_gap'
  | 'insufficient_data';

/** Bounded, deterministic features describing a single gesture. */
export interface GestureFeatures {
  peakAcc: number; // m/s^2, linear acceleration magnitude at peak
  timeToPeakMs: number;
  durationMs: number;
  posImpulse: number; // m/s, along principal axis
  negImpulse: number; // m/s
  decelRatio: number; // min/max of the two impulses, 0..1
  decelSharpness: number; // 0..1, how quickly the opposite lobe follows the peak
  zeroCrossings: number;
  extraPeaks: number;
  tvRatio: number; // >= 1, 1 = perfectly clean two-lobe profile
  offAxis: number; // perpendicular RMS / axial RMS
  roughness: number; // high-frequency residual of |a| relative to the peak
  settleRms: number; // m/s^2 residual after the gesture (normalised by nothing)
  settleRatio: number; // settleRms / peakAcc
  peakRot: number; // deg/s
  saturated: boolean;
  startT: number;
  peakT: number;
  endT: number;
  sampleRateHz: number;
}

export interface AnalysisResult {
  valid: boolean;
  reason?: RejectReason;
  features: GestureFeatures | null;
}

export interface DeviceProfile {
  /** Sensor noise floor while stationary (m/s^2 RMS of linear magnitude). */
  noiseFloor: number;
  /** Gravity vector estimate (device frame) when acceleration-including-gravity is available. */
  gravity: Vec3 | null;
  sampleRateHz: number;
  /** Bounded sensitivity factor in [SENSITIVITY_MIN, SENSITIVITY_MAX]. */
  sensitivity: number;
  hasLinear: boolean;
  hasGravity: boolean;
  hasRotation: boolean;
  practice: { durationMs: number; timeToPeakMs: number; decelRatio: number } | null;
}

export const SENSITIVITY_MIN = 0.94;
export const SENSITIVITY_MAX = 1.06;
