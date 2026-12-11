import { FilesetResolver, HandLandmarker, NormalizedLandmark } from '@mediapipe/tasks-vision';

/**
 * 3-stage micropipette plunger thresholds (normalized MediaPipe coordinates).
 * FREE (thumb up) -> FIRST_STOP (thumb slightly pressed) -> SECOND_STOP (thumb tucked/hidden).
 */
export const FIRST_STOP_ENGAGE = 0.075;
export const FIRST_STOP_RELEASE = 0.092;
export const SECOND_STOP_ENGAGE = 0.024;
export const SECOND_STOP_RELEASE = 0.038;
export const THUMB_HIDDEN_PALM_THRESHOLD = 0.028;
/** Minimum time (ms) at FIRST_STOP before pushing through resistance to SECOND_STOP */
export const SECOND_STOP_RESISTANCE_MS = 180;

export const PINCH_ENGAGE_THRESHOLD = FIRST_STOP_ENGAGE;
export const PINCH_RELEASE_THRESHOLD = FIRST_STOP_RELEASE;
export const EJECT_PINCH_ENGAGE = 0.048;
export const EJECT_PINCH_RELEASE = 0.072;

export type PlungerStage = 'FREE' | 'FIRST_STOP' | 'SECOND_STOP';

/** Adaptive smoothing bounds: steady when slow, responsive when fast */
export const SMOOTHING_MIN_ALPHA = 0.16;
export const SMOOTHING_MAX_ALPHA = 0.62;

const MEDIAPIPE_WASM_URL =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.3.0/wasm';
const HAND_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

export type InputMode = 'webcam' | 'mouse';
export type CameraFacing = 'environment' | 'user';

export interface CameraOption {
  deviceId: string | null;
  facing: CameraFacing;
  label: string;
}

export interface InputSnapshot {
  mode: InputMode;
  trackingActive: boolean;
  delegateUsed: string;
  cameraLabel: string;
  mirrored: boolean;
  /** Normalized screen X in [0, 1] (0 = left, 1 = right) */
  normX: number;
  /** Normalized screen Y in [0, 1] (0 = top, 1 = bottom) */
  normY: number;
  /** Horizontal velocity for natural pipette inertia tilt */
  velX: number;
  /** Hand roll angle in radians (from wrist 0 -> middle MCP 9) */
  handRollRad: number;
  /** Current 3-stage plunger state */
  plungerStage: PlungerStage;
  /** Previous frame's plunger state */
  prevPlungerStage: PlungerStage;
  /** Primary pinch (true when plunger is at FIRST_STOP or SECOND_STOP) */
  pinched: boolean;
  /** True only on the frame pinch transitions from false -> true */
  pinchJustPressed: boolean;
  /** Secondary pinch (thumb tip 4 to middle tip 12, or 'E' key) */
  ejectPressed: boolean;
  /** True only on the frame eject transitions from false -> true */
  ejectJustPressed: boolean;
  /** Raw normalized distance between landmarks 4 and 8 */
  pinchDistance: number;
  /** Raw landmarks (21 points, mirrored if front cam) for debug overlay */
  landmarks: NormalizedLandmark[] | null;
}

export class HandTracker {
  private video: HTMLVideoElement;
  private landmarker: HandLandmarker | null = null;
  private stream: MediaStream | null = null;
  private mode: InputMode = 'webcam';
  private delegateUsed = 'NONE';
  private lastVideoTime = -1;

  // Camera selection state
  private cameras: CameraOption[] = [];
  private activeCameraIndex = 0;
  private activeFacing: CameraFacing = 'environment';
  private activeCameraLabel = 'Rear AR';

  // Smoothed cursor in normalized [0, 1] screen space
  private smoothX = 0.5;
  private smoothY = 0.42;
  private velX = 0;
  private smoothRollRad = -0.08;

  // Hysteresis states
  private plungerStage: PlungerStage = 'FREE';
  private prevPlungerStage: PlungerStage = 'FREE';
  private firstStopEnteredAt = 0;
  private isEjectPinched = false;
  private prevPinched = false;
  private prevEject = false;

  // Mouse/keyboard fallback state
  private mouseNormX = 0.5;
  private mouseNormY = 0.42;
  private mouseDown = false;
  private rightMouseDown = false;
  private shiftDown = false;
  private spaceDown = false;
  private secondStopKeyDown = false;
  private eKeyDown = false;
  private inputBlockedByUI = false;

  private lastLandmarks: NormalizedLandmark[] | null = null;
  private lastPinchDistance = 0;
  private handDetected = false;

  constructor(videoEl: HTMLVideoElement) {
    this.video = videoEl;
    // Default to rear camera on touch/mobile devices, front camera on desktop
    const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    this.activeFacing = isMobile ? 'environment' : 'user';
    this.activeCameraLabel = isMobile ? 'Rear AR' : 'Front Cam';
    this.bindMouseKeyboard();
  }

  private bindMouseKeyboard(): void {
    window.addEventListener('pointermove', (e) => {
      if (this.inputBlockedByUI) return;
      this.mouseNormX = Math.min(1, Math.max(0, e.clientX / window.innerWidth));
      this.mouseNormY = Math.min(1, Math.max(0, e.clientY / window.innerHeight));
    });

    window.addEventListener('pointerdown', (e) => {
      if (this.inputBlockedByUI) return;
      if ((e.target as HTMLElement)?.closest('#hud-top, #ar-panel, #completion-banner, #btn-toggle-hud')) return;
      if (e.button === 0) this.mouseDown = true;
      if (e.button === 2) this.rightMouseDown = true;
    });

    window.addEventListener('pointerup', (e) => {
      if (e.button === 0) this.mouseDown = false;
      if (e.button === 2) this.rightMouseDown = false;
    });

    window.addEventListener('contextmenu', (e) => {
      if (!this.inputBlockedByUI) e.preventDefault();
    });

    window.addEventListener('keydown', (e) => {
      this.shiftDown = e.shiftKey;
      if (e.code === 'Space') {
        this.spaceDown = true;
      } else if (e.code === 'KeyF' || e.code === 'Digit2') {
        this.secondStopKeyDown = true;
      } else if (e.code === 'KeyE') {
        this.eKeyDown = true;
      }
    });

    window.addEventListener('keyup', (e) => {
      this.shiftDown = e.shiftKey;
      if (e.code === 'Space') {
        this.spaceDown = false;
      } else if (e.code === 'KeyF' || e.code === 'Digit2') {
        this.secondStopKeyDown = false;
      } else if (e.code === 'KeyE') {
        this.eKeyDown = false;
      }
    });
  }

  public setInputBlocked(blocked: boolean): void {
    this.inputBlockedByUI = blocked;
    if (blocked) {
      this.mouseDown = false;
    }
  }

  public getMode(): InputMode {
    return this.mode;
  }

  public isMirrored(): boolean {
    return this.activeFacing === 'user';
  }

  public getCameraLabel(): string {
    return this.activeCameraLabel;
  }

  public setMode(mode: InputMode): void {
    this.mode = mode;
    if (mode === 'mouse') {
      this.video.classList.add('webcam-off');
    } else {
      this.video.classList.remove('webcam-off');
    }
  }

  private applyVideoMirror(): void {
    this.video.classList.toggle('mirrored', this.isMirrored());
  }

  private async refreshCameraList(): Promise<void> {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = devices.filter((d) => d.kind === 'videoinput');
      if (videoInputs.length > 0) {
        this.cameras = videoInputs.map((d, idx) => {
          const lower = (d.label || '').toLowerCase();
          const isFront =
            lower.includes('front') || lower.includes('user') || lower.includes('facetime');
          const isBack =
            lower.includes('back') || lower.includes('rear') || lower.includes('environment');
          const facing: CameraFacing = isFront
            ? 'user'
            : isBack
              ? 'environment'
              : idx === 0
                ? this.activeFacing
                : 'user';
          return {
            deviceId: d.deviceId,
            facing,
            label: d.label || `Camera ${idx + 1}`,
          };
        });
      }
    } catch {
      // Ignore enumerateDevices errors
    }
  }

  private async startStream(option?: CameraOption): Promise<void> {
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }

    const facing = option ? option.facing : this.activeFacing;
    this.activeFacing = facing;
    this.activeCameraLabel = option?.label ?? (facing === 'environment' ? 'Rear AR' : 'Front Cam');

    const constraints: MediaStreamConstraints = {
      video: option?.deviceId
        ? {
            deviceId: { exact: option.deviceId },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          }
        : {
            facingMode: { ideal: facing },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
      audio: false,
    };

    this.stream = await navigator.mediaDevices.getUserMedia(constraints);
    this.video.srcObject = this.stream;
    this.applyVideoMirror();
    await this.video.play();

    // Update actual facingMode from active track if reported by browser
    const track = this.stream.getVideoTracks()[0];
    const settings = track?.getSettings?.();
    if (settings?.facingMode === 'user' || settings?.facingMode === 'environment') {
      this.activeFacing = settings.facingMode;
      this.applyVideoMirror();
    }
    this.lastVideoTime = -1;
  }

  private async ensureLandmarker(): Promise<void> {
    if (this.landmarker) return;
    const vision = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_URL);

    try {
      this.landmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: HAND_MODEL_URL,
          delegate: 'GPU',
        },
        runningMode: 'VIDEO',
        numHands: 1,
        minHandDetectionConfidence: 0.35,
        minHandPresenceConfidence: 0.35,
        minTrackingConfidence: 0.35,
      });
      this.delegateUsed = 'GPU';
    } catch {
      this.landmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: HAND_MODEL_URL,
          delegate: 'CPU',
        },
        runningMode: 'VIDEO',
        numHands: 1,
        minHandDetectionConfidence: 0.35,
        minHandPresenceConfidence: 0.35,
        minTrackingConfidence: 0.35,
      });
      this.delegateUsed = 'CPU';
    }
  }

  /**
   * Initializes webcam + MediaPipe HandLandmarker (GPU with CPU fallback).
   */
  public async initWebcamAndModel(): Promise<{ ok: boolean; reason?: string }> {
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        this.setMode('mouse');
        return { ok: false, reason: 'Camera API unavailable in this browser' };
      }

      await this.startStream();
      await this.refreshCameraList();
      await this.ensureLandmarker();

      this.setMode('webcam');
      return { ok: true };
    } catch (err) {
      this.setMode('mouse');
      const msg = err instanceof Error ? err.message : 'Webcam permission denied';
      return { ok: false, reason: msg };
    }
  }

  /**
   * Switches between available cameras (or toggles Rear AR <-> Front Selfie).
   */
  public async switchCamera(): Promise<{ ok: boolean; label: string; reason?: string }> {
    try {
      await this.refreshCameraList();
      if (this.cameras.length > 1) {
        this.activeCameraIndex = (this.activeCameraIndex + 1) % this.cameras.length;
        await this.startStream(this.cameras[this.activeCameraIndex]);
      } else {
        const nextFacing: CameraFacing =
          this.activeFacing === 'environment' ? 'user' : 'environment';
        await this.startStream({
          deviceId: null,
          facing: nextFacing,
          label: nextFacing === 'environment' ? 'Rear AR' : 'Front Cam',
        });
      }
      await this.ensureLandmarker();
      this.setMode('webcam');
      return { ok: true, label: this.activeCameraLabel };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not switch camera';
      return { ok: false, label: this.activeCameraLabel, reason: msg };
    }
  }

  public update(nowMs: number): InputSnapshot {
    if (
      this.mode === 'mouse' ||
      !this.landmarker ||
      this.video.readyState < 2 ||
      this.video.videoWidth === 0
    ) {
      const prevX = this.smoothX;
      this.smoothX += (this.mouseNormX - this.smoothX) * 0.45;
      this.smoothY += (this.mouseNormY - this.smoothY) * 0.45;
      this.velX = this.smoothX - prevX;
      this.smoothRollRad += (-0.08 - this.smoothRollRad) * 0.25;

      const stage: PlungerStage =
        this.rightMouseDown || this.secondStopKeyDown || (this.mouseDown && this.shiftDown)
          ? 'SECOND_STOP'
          : this.mouseDown || this.spaceDown
            ? 'FIRST_STOP'
            : 'FREE';
      const pinched = stage !== 'FREE';
      const eject = this.eKeyDown;

      const snapshot: InputSnapshot = {
        mode: this.mode,
        trackingActive: this.mode === 'mouse',
        delegateUsed: this.mode === 'mouse' ? 'MOUSE' : this.delegateUsed,
        cameraLabel: this.activeCameraLabel,
        mirrored: this.isMirrored(),
        normX: this.smoothX,
        normY: this.smoothY,
        velX: this.velX,
        handRollRad: this.smoothRollRad,
        plungerStage: stage,
        prevPlungerStage: this.prevPlungerStage,
        pinched,
        pinchJustPressed: pinched && !this.prevPinched,
        ejectPressed: eject,
        ejectJustPressed: eject && !this.prevEject,
        pinchDistance: stage === 'SECOND_STOP' ? 0.02 : stage === 'FIRST_STOP' ? 0.055 : 0.12,
        landmarks: null,
      };

      this.prevPlungerStage = stage;
      this.prevPinched = pinched;
      this.prevEject = eject;
      return snapshot;
    }

    // Webcam + MediaPipe mode
    if (this.video.currentTime !== this.lastVideoTime) {
      this.lastVideoTime = this.video.currentTime;
      const result = this.landmarker.detectForVideo(this.video, nowMs);

      if (result.landmarks && result.landmarks.length > 0) {
        this.handDetected = true;
        const mirrorX = this.isMirrored();
        const mapped = result.landmarks[0].map((lm) => ({
          ...lm,
          x: mirrorX ? 1 - lm.x : lm.x,
        }));
        this.lastLandmarks = mapped;

        // Anchor: midpoint between 0 (wrist) and 9 (middle MCP), offset slightly for tip visibility
        const wrist = mapped[0];
        const middleMcp = mapped[9];
        const anchorX = (wrist.x + middleMcp.x) * 0.5 - 0.03;
        const anchorY = (wrist.y + middleMcp.y) * 0.5 - 0.06;

        const clampedX = Math.min(0.98, Math.max(0.02, anchorX));
        const clampedY = Math.min(0.96, Math.max(0.04, anchorY));

        // Velocity-adaptive smoothing: steady when holding still, fast when moving
        const speed = Math.hypot(clampedX - this.smoothX, clampedY - this.smoothY);
        const alpha = Math.min(
          SMOOTHING_MAX_ALPHA,
          Math.max(SMOOTHING_MIN_ALPHA, SMOOTHING_MIN_ALPHA + speed * 4.2)
        );
        const prevX = this.smoothX;
        this.smoothX += (clampedX - this.smoothX) * alpha;
        this.smoothY += (clampedY - this.smoothY) * alpha;
        this.velX = this.smoothX - prevX;

        // Subtle hand roll from wrist (0) -> middle MCP (9)
        const rawAngle = Math.atan2(middleMcp.x - wrist.x, wrist.y - middleMcp.y);
        const clampedRoll = Math.max(-0.35, Math.min(0.35, -rawAngle * 0.45 - 0.06));
        this.smoothRollRad += (clampedRoll - this.smoothRollRad) * 0.22;

        // 3-stage plunger: FREE (thumb up) -> FIRST_STOP (slightly pressed) -> SECOND_STOP (thumb tucked/hidden)
        const thumb = mapped[4];
        const index = mapped[8];
        const indexMcp = mapped[5];
        const pinchDist = Math.hypot(thumb.x - index.x, thumb.y - index.y);
        const thumbToPalm = Math.hypot(thumb.x - indexMcp.x, thumb.y - indexMcp.y);
        this.lastPinchDistance = pinchDist;

        const isSecondRaw =
          pinchDist < SECOND_STOP_ENGAGE || thumbToPalm < THUMB_HIDDEN_PALM_THRESHOLD;
        const isSecondHold =
          pinchDist < SECOND_STOP_RELEASE || thumbToPalm < THUMB_HIDDEN_PALM_THRESHOLD + 0.008;

        if (this.plungerStage === 'SECOND_STOP') {
          if (!isSecondHold) {
            this.plungerStage = pinchDist > FIRST_STOP_RELEASE ? 'FREE' : 'FIRST_STOP';
            this.firstStopEnteredAt = nowMs;
          }
        } else if (this.plungerStage === 'FIRST_STOP') {
          if (pinchDist > FIRST_STOP_RELEASE) {
            this.plungerStage = 'FREE';
          } else if (isSecondRaw && nowMs - this.firstStopEnteredAt >= SECOND_STOP_RESISTANCE_MS) {
            this.plungerStage = 'SECOND_STOP';
          }
        } else {
          // From FREE, always stop at FIRST_STOP first (never skip directly to SECOND_STOP)
          if (pinchDist < FIRST_STOP_ENGAGE || thumbToPalm < THUMB_HIDDEN_PALM_THRESHOLD) {
            this.plungerStage = 'FIRST_STOP';
            this.firstStopEnteredAt = nowMs;
          }
        }

        // Secondary pinch: 4 (thumb tip) to 12 (middle tip)
        const middle = mapped[12];
        const ejectDist = Math.hypot(thumb.x - middle.x, thumb.y - middle.y);
        if (!this.isEjectPinched && ejectDist < EJECT_PINCH_ENGAGE) {
          this.isEjectPinched = true;
        } else if (this.isEjectPinched && ejectDist > EJECT_PINCH_RELEASE) {
          this.isEjectPinched = false;
        }
      } else {
        this.handDetected = false;
        this.lastLandmarks = null;
        this.plungerStage = 'FREE';
        this.isEjectPinched = false;
      }
    }

    const effectiveStage: PlungerStage =
      this.secondStopKeyDown || (this.mouseDown && this.shiftDown)
        ? 'SECOND_STOP'
        : this.spaceDown
          ? 'FIRST_STOP'
          : this.plungerStage;
    const pinched = effectiveStage !== 'FREE';
    const eject = this.isEjectPinched || this.eKeyDown;

    const snapshot: InputSnapshot = {
      mode: 'webcam',
      trackingActive: this.handDetected,
      delegateUsed: this.delegateUsed,
      cameraLabel: this.activeCameraLabel,
      mirrored: this.isMirrored(),
      normX: this.smoothX,
      normY: this.smoothY,
      velX: this.velX,
      handRollRad: this.smoothRollRad,
      plungerStage: effectiveStage,
      prevPlungerStage: this.prevPlungerStage,
      pinched,
      pinchJustPressed: pinched && !this.prevPinched,
      ejectPressed: eject,
      ejectJustPressed: eject && !this.prevEject,
      pinchDistance: this.lastPinchDistance,
      landmarks: this.lastLandmarks,
    };

    this.prevPlungerStage = effectiveStage;
    this.prevPinched = pinched;
    this.prevEject = eject;
    return snapshot;
  }

  public dispose(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.landmarker?.close();
  }
}
