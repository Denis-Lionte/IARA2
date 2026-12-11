import './style.css';
import { labAudio } from './audio';
import { DebugOverlay } from './debugOverlay';
import { HandTracker, InputMode } from './handTracker';
import { ActionResult, LabSimulation } from './labState';
import { LabScene } from './scene';

const DWELL_EJECT_SECONDS = 1.0;

class App {
  private sim: LabSimulation;
  private scene: LabScene;
  private tracker: HandTracker;
  private debugOverlay: DebugOverlay;

  // DOM elements
  private scoreEl: HTMLElement;
  private pipetteBadgeEl: HTMLElement;
  private protocolGoalEl: HTMLElement;
  private protocolStepsEl: HTMLElement;
  private targetSwatchEl: HTMLElement;
  private currentSwatchEl: HTMLElement;
  private btnInputMode: HTMLButtonElement;
  private btnDebug: HTMLButtonElement;
  private toastContainer: HTMLElement;
  private completionBanner: HTMLElement;
  private completionDetails: HTMLElement;
  private dwellIndicator: HTMLElement;
  private dwellProgressCircle: SVGCircleElement;
  private hintTextEl: HTMLElement;

  // Loop timing & dwell tracking
  private lastFrameMs = performance.now();
  private fps = 60;
  private wasteDwellSec = 0;

  constructor() {
    const videoEl = document.getElementById('webcam') as HTMLVideoElement;
    const threeCanvas = document.getElementById('three-canvas') as HTMLCanvasElement;
    const debugCanvas = document.getElementById('debug-canvas') as HTMLCanvasElement;
    const labelsLayer = document.getElementById('labels-layer') as HTMLElement;
    const telemetryBox = document.getElementById('debug-telemetry') as HTMLElement;
    const telemetryContent = document.getElementById('telemetry-content') as HTMLElement;

    this.scoreEl = document.getElementById('score-value')!;
    this.pipetteBadgeEl = document.getElementById('pipette-badge')!;
    this.protocolGoalEl = document.getElementById('protocol-goal')!;
    this.protocolStepsEl = document.getElementById('protocol-steps')!;
    this.targetSwatchEl = document.getElementById('target-swatch')!;
    this.currentSwatchEl = document.getElementById('current-swatch')!;
    this.btnInputMode = document.getElementById('btn-input-mode') as HTMLButtonElement;
    this.btnDebug = document.getElementById('btn-debug') as HTMLButtonElement;
    this.toastContainer = document.getElementById('toast-container')!;
    this.completionBanner = document.getElementById('completion-banner')!;
    this.completionDetails = document.getElementById('completion-details')!;
    this.dwellIndicator = document.getElementById('dwell-indicator')!;
    this.dwellProgressCircle = document.getElementById('dwell-progress') as unknown as SVGCircleElement;
    this.hintTextEl = document.getElementById('hint-text')!;

    this.sim = new LabSimulation();
    this.scene = new LabScene(threeCanvas, labelsLayer);
    this.tracker = new HandTracker(videoEl);
    this.debugOverlay = new DebugOverlay(debugCanvas, telemetryBox, telemetryContent);

    this.bindUI();
    this.syncHUD();
    void this.initInput();
    requestAnimationFrame(this.loop);
  }

  private async initInput(): Promise<void> {
    this.showToast('Initializing camera & hand tracking...', 'warn');
    const res = await this.tracker.initWebcamAndModel();
    if (res.ok) {
      this.updateModeUI('webcam');
      this.showToast('Webcam hand tracking ready!', 'success');
    } else {
      this.updateModeUI('mouse');
      this.showToast(`Mouse fallback active (${res.reason ?? 'no camera'})`, 'warn');
    }
  }

  private bindUI(): void {
    const unlockAudio = () => labAudio.unlock();
    window.addEventListener('pointerdown', unlockAudio, { once: true });
    window.addEventListener('keydown', unlockAudio, { once: true });

    document.getElementById('btn-new-challenge')!.addEventListener('click', () => {
      this.sim.newChallenge();
      this.completionBanner.classList.add('hidden');
      this.syncHUD();
      this.showToast('New protocol generated', 'success');
    });

    document.getElementById('btn-next-challenge')!.addEventListener('click', () => {
      this.sim.newChallenge();
      this.completionBanner.classList.add('hidden');
      this.syncHUD();
    });

    document.getElementById('btn-reset')!.addEventListener('click', () => {
      this.sim.resetLab(true);
      this.completionBanner.classList.add('hidden');
      this.syncHUD();
      this.showToast('Lab glassware reset', 'warn');
    });

    this.btnInputMode.addEventListener('click', async () => {
      const next: InputMode = this.tracker.getMode() === 'webcam' ? 'mouse' : 'webcam';
      if (next === 'webcam') {
        const res = await this.tracker.initWebcamAndModel();
        if (!res.ok) {
          this.showToast(`Cannot start webcam: ${res.reason ?? 'unavailable'}`, 'error');
          this.updateModeUI('mouse');
          return;
        }
      } else {
        this.tracker.setMode('mouse');
      }
      this.updateModeUI(next);
    });

    const toggleDebug = () => {
      const next = !this.debugOverlay.isEnabled();
      this.debugOverlay.setEnabled(next);
      this.scene.setDebugVisible(next);
      this.btnDebug.classList.toggle('active-toggle', next);
    };

    this.btnDebug.addEventListener('click', toggleDebug);

    window.addEventListener('keydown', (e) => {
      if (e.code === 'KeyD') {
        toggleDebug();
      }
    });
  }

  private updateModeUI(mode: InputMode): void {
    this.btnInputMode.textContent = mode === 'webcam' ? 'Mode: Webcam' : 'Mode: Mouse';
    this.hintTextEl.textContent =
      mode === 'webcam'
        ? 'Pinch thumb & index to aspirate/dispense · Thumb & middle (or hold over Waste) to eject tip'
        : 'Move mouse to position pipette · Left Click / Space to pinch · E (or hold over Waste) to eject tip';
  }

  private showToast(message: string, level: 'success' | 'warn' | 'error' = 'success'): void {
    const toast = document.createElement('div');
    toast.className = `toast toast-${level}`;
    toast.textContent = message;
    this.toastContainer.appendChild(toast);
    setTimeout(() => {
      toast.remove();
    }, 2600);
  }

  private handleActionResult(res: ActionResult, containerId: string | null): void {
    if (res.type === 'NONE') return;

    switch (res.type) {
      case 'TIP_ATTACHED':
        labAudio.playTipAttach();
        if (res.message) this.showToast(res.message, 'success');
        break;
      case 'ASPIRATED':
        labAudio.playAspirate();
        if (res.message) this.showToast(res.message, 'success');
        break;
      case 'DISPENSED':
        labAudio.playDispense();
        if (res.rgb) this.scene.spawnDroplets(res.rgb.r, res.rgb.g, res.rgb.b);
        if (res.message) this.showToast(res.message, 'success');
        break;
      case 'EJECTED':
        labAudio.playEject();
        this.scene.spawnFallingTip();
        if (res.message) this.showToast(res.message, 'warn');
        break;
      case 'NO_TIP_ERROR':
        labAudio.playError();
        if (res.message) this.showToast(res.message, 'error');
        break;
      case 'DRAWING_AIR':
        labAudio.playError();
        this.scene.spawnAirBubbles();
        if (res.message) this.showToast(res.message, 'error');
        break;
      case 'CONTAMINATION':
        labAudio.playError();
        if (containerId) this.scene.spawnContaminationSmoke(containerId);
        if (res.message) this.showToast(res.message, 'error');
        break;
      case 'TOO_DEEP_WARN':
        labAudio.playWarning();
        if (res.message) this.showToast(res.message, 'warn');
        break;
      case 'EMPTY_CONTAINER':
      case 'CONTAINER_FULL':
        labAudio.playWarning();
        if (res.message) this.showToast(res.message, 'warn');
        break;
      case 'CHALLENGE_COMPLETE':
        labAudio.playDispense();
        labAudio.playSuccess();
        this.scene.spawnDroplets(
          this.sim.protocol.targetR,
          this.sim.protocol.targetG,
          this.sim.protocol.targetB
        );
        this.completionDetails.textContent = `Accuracy: ${res.accuracy ?? 100}% · +50 Bonus Points`;
        this.completionBanner.classList.remove('hidden');
        break;
    }

    this.syncHUD();
  }

  private syncHUD(): void {
    this.scoreEl.textContent = String(this.sim.score);

    const pState = this.sim.pipette.state;
    this.pipetteBadgeEl.textContent = pState.replace('_', ' ');
    this.pipetteBadgeEl.className = 'pipette-badge';
    if (pState === 'NO_TIP') this.pipetteBadgeEl.classList.add('state-no-tip');
    else if (pState === 'CLEAN_TIP') this.pipetteBadgeEl.classList.add('state-clean');
    else if (pState === 'LOADED') this.pipetteBadgeEl.classList.add('state-loaded');
    else this.pipetteBadgeEl.classList.add('state-dirty');

    // Protocol panel
    const proto = this.sim.protocol;
    this.protocolGoalEl.textContent = `Goal: ${proto.title}`;
    this.targetSwatchEl.style.backgroundColor = `rgb(${proto.targetR}, ${proto.targetG}, ${proto.targetB})`;

    const targetContainer = this.sim.containers.get('target');
    if (targetContainer && targetContainer.volume > 0) {
      this.currentSwatchEl.style.backgroundColor = `rgb(${targetContainer.r}, ${targetContainer.g}, ${targetContainer.b})`;
    } else {
      this.currentSwatchEl.style.backgroundColor = 'rgba(255,255,255,0.08)';
    }

    this.protocolStepsEl.innerHTML = '';
    proto.steps.forEach((step) => {
      const chip = document.createElement('span');
      const done = step.dispensedUnits >= step.requiredUnits;
      chip.className = `step-chip${done ? ' done' : ''}`;
      chip.textContent = `${step.label} (${step.dispensedUnits}/${step.requiredUnits})`;
      this.protocolStepsEl.appendChild(chip);
    });
  }

  private loop = (nowMs: number): void => {
    const dt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000));
    this.lastFrameMs = nowMs;
    const instantFps = 1 / dt;
    this.fps = this.fps * 0.9 + instantFps * 0.1;

    const input = this.tracker.update(nowMs);
    this.scene.setPipetteFromNormalized(input.normX, input.normY, input.pinched);

    const zoneHit = this.scene.detectZone(this.sim.containers);

    // 1. Hovering over Sterile Tip Box automatically snaps on a fresh tip
    if (zoneHit.zone === 'TIP_BOX' && this.sim.pipette.state === 'NO_TIP') {
      const res = this.sim.attachTip();
      this.handleActionResult(res, 'tip_box');
    }

    // 2. Continuous hazard checks (contamination & too deep)
    if (
      zoneHit.containerId &&
      (zoneHit.zone === 'OPTIMAL_ZONE' || zoneHit.zone === 'TOO_DEEP')
    ) {
      const hazard = this.sim.checkImmersionHazards(zoneHit.containerId, zoneHit.zone, nowMs);
      if (hazard.type !== 'NONE') {
        this.handleActionResult(hazard, zoneHit.containerId);
      }
    }

    // 3. Primary pinch inside container zone
    if (
      input.pinchJustPressed &&
      zoneHit.containerId &&
      (zoneHit.zone === 'ABOVE_LIQUID' ||
        zoneHit.zone === 'OPTIMAL_ZONE' ||
        zoneHit.zone === 'TOO_DEEP')
    ) {
      const res = this.sim.handlePinchInContainer(zoneHit.containerId, zoneHit.zone);
      this.handleActionResult(res, zoneHit.containerId);
    }

    // 4. Eject tip: secondary pinch anywhere OR dwell 1.0s over Waste Bin
    if (input.ejectJustPressed && this.sim.pipette.state !== 'NO_TIP') {
      const res = this.sim.ejectTip();
      this.handleActionResult(res, 'waste_bin');
      this.wasteDwellSec = 0;
    } else if (zoneHit.zone === 'WASTE_BIN' && this.sim.pipette.state !== 'NO_TIP') {
      this.wasteDwellSec += dt;
      const ratio = Math.min(1, this.wasteDwellSec / DWELL_EJECT_SECONDS);
      const binPos = this.scene.getWasteBinScreenPosition();
      this.dwellIndicator.style.left = `${binPos.x}px`;
      this.dwellIndicator.style.top = `${binPos.y}px`;
      this.dwellIndicator.classList.remove('hidden');
      this.dwellProgressCircle.style.strokeDashoffset = String(113.1 * (1 - ratio));

      if (this.wasteDwellSec >= DWELL_EJECT_SECONDS) {
        const res = this.sim.ejectTip();
        this.handleActionResult(res, 'waste_bin');
        this.wasteDwellSec = 0;
        this.dwellIndicator.classList.add('hidden');
      }
    } else {
      this.wasteDwellSec = 0;
      this.dwellIndicator.classList.add('hidden');
    }

    // 5. Update 3D visuals, particles, debug overlay, and render
    this.scene.syncVisuals(this.sim.containers, this.sim.pipette, this.sim.protocol, zoneHit);
    this.scene.updateEffects(dt);
    this.scene.render();
    this.debugOverlay.update(this.fps, input, this.sim.pipette, zoneHit);

    requestAnimationFrame(this.loop);
  };
}

new App();
