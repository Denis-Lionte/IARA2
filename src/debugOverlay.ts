import {
  EJECT_PINCH_ENGAGE,
  InputSnapshot,
  PINCH_ENGAGE_THRESHOLD,
  PINCH_RELEASE_THRESHOLD,
} from './handTracker';
import { PipetteData } from './labState';
import { ZoneHit } from './scene';

// Standard MediaPipe 21-landmark hand skeleton connections
const HAND_CONNECTIONS: Array<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],       // Thumb
  [0, 5], [5, 6], [6, 7], [7, 8],       // Index
  [0, 9], [9, 10], [10, 11], [11, 12],  // Middle
  [0, 13], [13, 14], [14, 15], [15, 16],// Ring
  [0, 17], [17, 18], [18, 19], [19, 20],// Pinky
  [5, 9], [9, 13], [13, 17],            // Palm
];

export class DebugOverlay {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private telemetryBox: HTMLElement;
  private telemetryContent: HTMLElement;
  private enabled = false;

  constructor(
    canvas: HTMLCanvasElement,
    telemetryBox: HTMLElement,
    telemetryContent: HTMLElement
  ) {
    this.canvas = canvas;
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('Could not initialize 2D context for debug overlay');
    }
    this.ctx = context;
    this.telemetryBox = telemetryBox;
    this.telemetryContent = telemetryContent;
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  public resize(): void {
    this.canvas.width = window.innerWidth;
    this.canvas.height = window.innerHeight;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(on: boolean): void {
    this.enabled = on;
    this.canvas.classList.toggle('hidden', !on);
    this.telemetryBox.classList.toggle('hidden', !on);
    if (!on) {
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
  }

  public update(
    fps: number,
    input: InputSnapshot,
    pipette: PipetteData,
    zoneHit: ZoneHit
  ): void {
    if (!this.enabled) return;

    this.drawLandmarks(input);
    this.updateTelemetry(fps, input, pipette, zoneHit);
  }

  private drawLandmarks(input: InputSnapshot): void {
    const w = this.canvas.width;
    const h = this.canvas.height;
    this.ctx.clearRect(0, 0, w, h);

    const lms = input.landmarks;
    if (!lms || lms.length < 21) return;

    // Draw bone connections
    this.ctx.lineWidth = 2;
    this.ctx.strokeStyle = 'rgba(56, 189, 248, 0.75)';
    for (const [a, b] of HAND_CONNECTIONS) {
      const p1 = lms[a];
      const p2 = lms[b];
      this.ctx.beginPath();
      this.ctx.moveTo(p1.x * w, p1.y * h);
      this.ctx.lineTo(p2.x * w, p2.y * h);
      this.ctx.stroke();
    }

    // Highlight pinch line between thumb tip (4) and index tip (8)
    const thumb = lms[4];
    const index = lms[8];
    this.ctx.lineWidth = 3.5;
    this.ctx.strokeStyle =
      input.plungerStage === 'SECOND_STOP'
        ? '#22c55e'
        : input.plungerStage === 'FIRST_STOP'
          ? '#38bdf8'
          : '#f59e0b';
    this.ctx.beginPath();
    this.ctx.moveTo(thumb.x * w, thumb.y * h);
    this.ctx.lineTo(index.x * w, index.y * h);
    this.ctx.stroke();

    // Draw 21 landmark joints
    for (let i = 0; i < lms.length; i++) {
      const pt = lms[i];
      const isKey = i === 0 || i === 4 || i === 8 || i === 9 || i === 12;
      this.ctx.beginPath();
      this.ctx.arc(pt.x * w, pt.y * h, isKey ? 5.5 : 3.5, 0, Math.PI * 2);
      this.ctx.fillStyle = i === 4 || i === 8 ? (input.pinched ? '#22c55e' : '#facc15') : '#e0f2fe';
      this.ctx.fill();
    }
  }

  private updateTelemetry(
    fps: number,
    input: InputSnapshot,
    pipette: PipetteData,
    zoneHit: ZoneHit
  ): void {
    const trackLabel =
      input.mode === 'mouse'
        ? 'MOUSE FALLBACK'
        : input.trackingActive
          ? `HAND LOCKED (${input.delegateUsed})`
          : `SEARCHING (${input.delegateUsed})`;

    const lines = [
      `VERSION:   v1.4.1`,
      `FPS:       ${fps.toFixed(0)}`,
      `TRACKING:  ${trackLabel}`,
      `PINCH D:   ${input.pinchDistance.toFixed(3)} (<${PINCH_ENGAGE_THRESHOLD} / >${PINCH_RELEASE_THRESHOLD})`,
      `PLUNGER:   ${input.plungerStage}  | EJECT (<${EJECT_PINCH_ENGAGE}): ${input.ejectPressed ? 'YES' : 'NO'}`,
      `PIPETTE:   ${pipette.state} (primed=${pipette.plungerPrimed})`,
      `LOADED:    ${pipette.volume} µL RGB(${pipette.r}, ${pipette.g}, ${pipette.b})`,
      `ZONE HIT:  ${zoneHit.zone} [${zoneHit.containerId ?? 'none'}]`,
    ];
    this.telemetryContent.textContent = lines.join('\n');
  }
}
