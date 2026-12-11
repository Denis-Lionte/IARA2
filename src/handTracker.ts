import { FilesetResolver, HandLandmarker, NormalizedLandmark } from '@mediapipe/tasks-vision';

/**
 * Pinch hysteresis thresholds (normalized MediaPipe coordinates).
 * Tune these values if lighting, camera distance, or hand size varies.
 */
export const PINCH_ENGAGE_THRESHOLD = 0.045;
export const PINCH_RELEASE_THRESHOLD = 0.065;
export const EJECT_PINCH_ENGAGE = 0.045;
export const EJECT_PINCH_RELEASE = 0.065;

/** Exponential smoothing factor (0 = frozen, 1 = no smoothing) */
export const HAND_SMOOTHING_ALPHA = 0.34;

const MEDIAPIPE_WASM_URL =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.3.0/wasm';
const HAND_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

export type InputMode = 'webcam' | 'mouse';

export interface InputSnapshot {
  mode: InputMode;
  trackingActive: boolean;
  delegateUsed: string;
  /** Mirrored normalized screen X in [0, 1] (0 = left, 1 = right) */
  normX: number;
  /** Normalized screen Y in [0, 1] (0 = top, 1 = bottom) */
  normY: number;
  /** Primary pinch (thumb tip 4 to index tip 8, or mouse/space) */
  pinched: boolean;
  /** True only on the frame pinch transitions from false -> true */
  pinchJustPressed: boolean;
  /** Secondary pinch (thumb tip 4 to middle tip 12, or 'E' key) */
  ejectPressed: boolean;
  /** True only on the frame eject transitions from false -> true */
  ejectJustPressed: boolean;
  /** Raw normalized distance between landmarks 4 and 8 */
  pinchDistance: number;
  /** Raw mirrored landmarks (21 points) for debug overlay */
  landmarks: NormalizedLandmark[] | null;
}

export class HandTracker {
  private video: HTMLVideoElement;
  private landmarker: HandLandmarker | null = null;
  private stream: MediaStream | null = null;
  private mode: InputMode = 'webcam';
  private delegateUsed = 'NONE';
  private lastVideoTime = -1;

  // Smoothed cursor in normalized [0, 1] screen space
  private smoothX = 0.5;
  private smoothY = 0.42;

  // Hysteresis states
  private isPinched = false;
  private isEjectPinched = false;
  private prevPinched = false;
  private prevEject = false;

  // Mouse/keyboard fallback state
  private mouseNormX = 0.5;
  private mouseNormY = 0.42;
  private mouseDown = false;
  private spaceDown = false;
  private eKeyDown = false;

  private lastLandmarks: NormalizedLandmark[] | null = null;
  private lastPinchDistance = 0;
  private handDetected = false;

  constructor(videoEl: HTMLVideoElement) {
    this.video = videoEl;
    this.bindMouseKeyboard();
  }

  private bindMouseKeyboard(): void {
    window.addEventListener('pointermove', (e) => {
      this.mouseNormX = Math.min(1, Math.max(0, e.clientX / window.innerWidth));
      this.mouseNormY = Math.min(1, Math.max(0, e.clientY / window.innerHeight));
    });

    window.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement)?.closest('#hud-top, #completion-banner')) return;
      if (e.button === 0) this.mouseDown = true;
    });

    window.addEventListener('pointerup', (e) => {
      if (e.button === 0) this.mouseDown = false;
    });

    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space') {
        this.spaceDown = true;
      } else if (e.code === 'KeyE') {
        this.eKeyDown = true;
      }
    });

    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        this.spaceDown = false;
      } else if (e.code === 'KeyE') {
        this.eKeyDown = false;
      }
    });
  }

  public getMode(): InputMode {
    return this.mode;
  }

  public setMode(mode: InputMode): void {
    this.mode = mode;
    if (mode === 'mouse') {
      this.video.classList.add('webcam-off');
    } else {
      this.video.classList.remove('webcam-off');
    }
  }

  /**
   * Initializes webcam + MediaPipe HandLandmarker (GPU with CPU fallback).
   * Returns { ok: true } or { ok: false, reason } if webcam/ML is unavailable.
   */
  public async initWebcamAndModel(): Promise<{ ok: boolean; reason?: string }> {
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        this.setMode('mouse');
        return { ok: false, reason: 'Camera API unavailable in this browser' };
      }

      this.stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });

      this.video.srcObject = this.stream;
      await this.video.play();

      const vision = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_URL);

      try {
        this.landmarker = await HandLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: HAND_MODEL_URL,
            delegate: 'GPU',
          },
          runningMode: 'VIDEO',
          numHands: 1,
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
        });
        this.delegateUsed = 'CPU';
      }

      this.setMode('webcam');
      return { ok: true };
    } catch (err) {
      this.setMode('mouse');
      const msg = err instanceof Error ? err.message : 'Webcam permission denied';
      return { ok: false, reason: msg };
    }
  }

  public update(nowMs: number): InputSnapshot {
    if (this.mode === 'mouse' || !this.landmarker || this.video.readyState < 2) {
      this.smoothX += (this.mouseNormX - this.smoothX) * 0.45;
      this.smoothY += (this.mouseNormY - this.smoothY) * 0.45;

      const pinched = this.mouseDown || this.spaceDown;
      const eject = this.eKeyDown;

      const snapshot: InputSnapshot = {
        mode: this.mode,
        trackingActive: this.mode === 'mouse',
        delegateUsed: this.mode === 'mouse' ? 'MOUSE' : this.delegateUsed,
        normX: this.smoothX,
        normY: this.smoothY,
        pinched,
        pinchJustPressed: pinched && !this.prevPinched,
        ejectPressed: eject,
        ejectJustPressed: eject && !this.prevEject,
        pinchDistance: pinched ? 0.02 : 0.12,
        landmarks: null,
      };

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
        // Mirror X coordinate so it matches the horizontally mirrored <video>
        const mirrored = result.landmarks[0].map((lm) => ({
          ...lm,
          x: 1 - lm.x,
        }));
        this.lastLandmarks = mirrored;

        // Anchor: midpoint between 0 (wrist) and 9 (middle MCP), offset slightly for clear tip visibility
        const wrist = mirrored[0];
        const middleMcp = mirrored[9];
        const anchorX = (wrist.x + middleMcp.x) * 0.5 - 0.03;
        const anchorY = (wrist.y + middleMcp.y) * 0.5 - 0.06;

        const clampedX = Math.min(0.98, Math.max(0.02, anchorX));
        const clampedY = Math.min(0.96, Math.max(0.04, anchorY));

        this.smoothX += (clampedX - this.smoothX) * HAND_SMOOTHING_ALPHA;
        this.smoothY += (clampedY - this.smoothY) * HAND_SMOOTHING_ALPHA;

        // Primary pinch: 4 (thumb tip) to 8 (index tip)
        const thumb = mirrored[4];
        const index = mirrored[8];
        const pinchDist = Math.hypot(thumb.x - index.x, thumb.y - index.y);
        this.lastPinchDistance = pinchDist;

        if (!this.isPinched && pinchDist < PINCH_ENGAGE_THRESHOLD) {
          this.isPinched = true;
        } else if (this.isPinched && pinchDist > PINCH_RELEASE_THRESHOLD) {
          this.isPinched = false;
        }

        // Secondary pinch: 4 (thumb tip) to 12 (middle tip)
        const middle = mirrored[12];
        const ejectDist = Math.hypot(thumb.x - middle.x, thumb.y - middle.y);
        if (!this.isEjectPinched && ejectDist < EJECT_PINCH_ENGAGE) {
          this.isEjectPinched = true;
        } else if (this.isEjectPinched && ejectDist > EJECT_PINCH_RELEASE) {
          this.isEjectPinched = false;
        }
      } else {
        this.handDetected = false;
        this.lastLandmarks = null;
        this.isPinched = false;
        this.isEjectPinched = false;
      }
    }

    const pinched = this.isPinched || this.spaceDown;
    const eject = this.isEjectPinched || this.eKeyDown;

    const snapshot: InputSnapshot = {
      mode: 'webcam',
      trackingActive: this.handDetected,
      delegateUsed: this.delegateUsed,
      normX: this.smoothX,
      normY: this.smoothY,
      pinched,
      pinchJustPressed: pinched && !this.prevPinched,
      ejectPressed: eject,
      ejectJustPressed: eject && !this.prevEject,
      pinchDistance: this.lastPinchDistance,
      landmarks: this.lastLandmarks,
    };

    this.prevPinched = pinched;
    this.prevEject = eject;
    return snapshot;
  }

  public dispose(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.landmarker?.close();
  }
}
