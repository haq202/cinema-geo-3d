import * as THREE from "three";
import type { CameraKeyframe } from "@/lib/types";

export type CatmullRomCurveType = "centripetal" | "chordal" | "catmullrom";

export interface AnimationRigOptions {
  loop?: boolean;
  curveType?: CatmullRomCurveType;
  tension?: number;
}

interface NormalizedKeyframe {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  timestampSec: number;
  fov: number | null;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  if (value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 1;
  }
  return value;
}

function isPerspectiveCamera(camera: THREE.Camera): camera is THREE.PerspectiveCamera {
  return (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true;
}

function normalizeQuaternionTuple(tuple: readonly [number, number, number, number]): THREE.Quaternion {
  const q = new THREE.Quaternion(tuple[0], tuple[1], tuple[2], tuple[3]);
  if (q.lengthSq() <= 1e-12 || !Number.isFinite(q.lengthSq())) {
    return q.identity();
  }
  return q.normalize();
}

/**
 * Pure Three.js camera spline animation rig (CatmullRomCurve3 + Quaternion slerp).
 * Pre-allocates scratch math objects to avoid per-frame GC allocations.
 */
export class AnimationRig {
  private keyframes: NormalizedKeyframe[] = [];
  private curve: THREE.CatmullRomCurve3 | null = null;
  private curveType: CatmullRomCurveType;
  private tension: number;
  private loop: boolean;

  private durationSec = 0;
  private startTimeSec = 0;
  private currentTimeSec = 0;
  private progress = 0;
  private playing = false;
  private disposed = false;

  // Pre-allocated scratch buffers reused on every frame
  private readonly scratchPosition = new THREE.Vector3();
  private readonly scratchQuaternion = new THREE.Quaternion();

  constructor(keyframes: readonly CameraKeyframe[] = [], options: AnimationRigOptions = {}) {
    this.loop = options.loop ?? false;
    this.curveType = options.curveType ?? "centripetal";
    this.tension = options.tension ?? 0.5;
    this.setKeyframes(keyframes);
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  get keyframeCount(): number {
    return this.keyframes.length;
  }

  setLoop(loop: boolean): void {
    this.loop = Boolean(loop);
  }

  setKeyframes(keyframes: readonly CameraKeyframe[]): void {
    if (this.disposed) {
      return;
    }

    const valid = keyframes.filter(
      (kf) =>
        kf !== null &&
        kf !== undefined &&
        Number.isFinite(kf.timestamp_sec) &&
        kf.position.every(Number.isFinite) &&
        kf.quaternion.every(Number.isFinite),
    );

    const sorted = [...valid].sort((a, b) => a.timestamp_sec - b.timestamp_sec);

    this.keyframes = sorted.map((kf) => ({
      position: new THREE.Vector3(kf.position[0], kf.position[1], kf.position[2]),
      quaternion: normalizeQuaternionTuple(kf.quaternion),
      timestampSec: kf.timestamp_sec,
      fov: typeof kf.fov === "number" && Number.isFinite(kf.fov) && kf.fov > 0 ? kf.fov : null,
    }));

    this.playing = false;
    this.currentTimeSec = 0;
    this.progress = 0;

    if (this.keyframes.length >= 2) {
      const first = this.keyframes[0];
      const last = this.keyframes[this.keyframes.length - 1];
      this.startTimeSec = first ? first.timestampSec : 0;
      const endTimeSec = last ? last.timestampSec : this.startTimeSec;
      this.durationSec = Math.max(0, endTimeSec - this.startTimeSec);

      const points = this.keyframes.map((kf) => kf.position);
      this.curve = new THREE.CatmullRomCurve3(points, false, this.curveType, this.tension);
    } else {
      const first = this.keyframes[0];
      this.startTimeSec = first ? first.timestampSec : 0;
      this.durationSec = 0;
      this.curve = null;
    }
  }

  play(): void {
    if (this.disposed) {
      return;
    }
    if (this.durationSec <= 0 || this.keyframes.length < 2) {
      this.playing = false;
      return;
    }
    if (this.progress >= 1 && !this.loop) {
      this.currentTimeSec = 0;
      this.progress = 0;
    }
    this.playing = true;
  }

  pause(): void {
    this.playing = false;
  }

  seek(normalizedT: number): void {
    if (this.disposed) {
      return;
    }
    const clamped = clamp01(normalizedT);
    if (this.durationSec <= 0) {
      this.progress = 0;
      this.currentTimeSec = 0;
      return;
    }
    this.progress = clamped;
    this.currentTimeSec = clamped * this.durationSec;
  }

  getDurationSec(): number {
    return this.durationSec;
  }

  getProgress(): number {
    return this.progress;
  }

  update(deltaSec: number, camera: THREE.Camera): void {
    if (this.disposed || this.keyframes.length === 0) {
      return;
    }

    if (this.playing && this.durationSec > 0 && Number.isFinite(deltaSec) && deltaSec > 0) {
      this.currentTimeSec += deltaSec;
      if (this.currentTimeSec >= this.durationSec) {
        if (this.loop) {
          this.currentTimeSec %= this.durationSec;
        } else {
          this.currentTimeSec = this.durationSec;
          this.playing = false;
        }
      }
      this.progress = clamp01(this.currentTimeSec / this.durationSec);
    }

    this.applyPoseToCamera(camera);
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.playing = false;
    this.keyframes = [];
    this.curve = null;
    this.durationSec = 0;
    this.startTimeSec = 0;
    this.currentTimeSec = 0;
    this.progress = 0;
  }

  private applyPoseToCamera(camera: THREE.Camera): void {
    const count = this.keyframes.length;
    if (count === 0) {
      return;
    }

    if (count === 1 || !this.curve || this.durationSec <= 0) {
      const single = this.keyframes[0];
      if (!single) {
        return;
      }
      camera.position.copy(single.position);
      this.scratchQuaternion.copy(single.quaternion).normalize();
      camera.quaternion.copy(this.scratchQuaternion);
      if (single.fov !== null && isPerspectiveCamera(camera) && camera.fov !== single.fov) {
        camera.fov = single.fov;
        camera.updateProjectionMatrix();
      }
      return;
    }

    const absoluteTime = this.startTimeSec + this.progress * this.durationSec;
    const segmentIndex = this.findSegmentIndex(absoluteTime);
    const k0 = this.keyframes[segmentIndex];
    const k1 = this.keyframes[segmentIndex + 1];
    if (!k0 || !k1) {
      return;
    }

    const segDuration = k1.timestampSec - k0.timestampSec;
    const segAlpha =
      segDuration > 0 ? clamp01((absoluteTime - k0.timestampSec) / segDuration) : 0;

    // Map piecewise segment progress onto uniform CatmullRomCurve3 parameter [0, 1]
    const curveU = clamp01((segmentIndex + segAlpha) / (count - 1));
    this.curve.getPoint(curveU, this.scratchPosition);
    camera.position.copy(this.scratchPosition);

    this.scratchQuaternion.slerpQuaternions(k0.quaternion, k1.quaternion, segAlpha).normalize();
    camera.quaternion.copy(this.scratchQuaternion);

    const nextFov = interpolateFov(k0.fov, k1.fov, segAlpha);
    if (nextFov !== null && isPerspectiveCamera(camera) && camera.fov !== nextFov) {
      camera.fov = nextFov;
      camera.updateProjectionMatrix();
    }
  }

  private findSegmentIndex(absoluteTime: number): number {
    const lastSegment = this.keyframes.length - 2;
    if (lastSegment <= 0) {
      return 0;
    }
    for (let i = 0; i < lastSegment; i += 1) {
      const next = this.keyframes[i + 1];
      if (next && absoluteTime <= next.timestampSec) {
        return i;
      }
    }
    return lastSegment;
  }
}

function interpolateFov(fov0: number | null, fov1: number | null, alpha: number): number | null {
  if (fov0 !== null && fov1 !== null) {
    return fov0 + (fov1 - fov0) * alpha;
  }
  if (fov0 !== null) {
    return fov0;
  }
  return fov1;
}
