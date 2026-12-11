import './style.css';
import { labAudio } from './audio';
import { DebugOverlay } from './debugOverlay';
import { GyroTracker } from './gyro';
import { HandTracker, InputMode } from './handTracker';
import { ActionResult, LabSimulation } from './labState';
import { InstrumentId, LabScene } from './scene';

const DWELL_EJECT_SECONDS = 1.0;

class App {
  private sim: LabSimulation;
  private scene: LabScene;
  private tracker: HandTracker;
  private gyro: GyroTracker;
  private debugOverlay: DebugOverlay;

  // DOM elements
  private scoreEl: HTMLElement;
  private pipetteBadgeEl: HTMLElement;
  private handStatusEl: HTMLElement;
  private protocolGoalEl: HTMLElement;
  private protocolStepsEl: HTMLElement;
  private targetSwatchEl: HTMLElement;
  private currentSwatchEl: HTMLElement;
  private btnSwitchCam: HTMLButtonElement;
  private btnVolumeDial: HTMLButtonElement;
  private btnDockPipette: HTMLButtonElement;
  private btnGyro: HTMLButtonElement;
  private btnPlaceAr: HTMLButtonElement;
  private btnInputMode: HTMLButtonElement;
  private btnDebug: HTMLButtonElement;
  private btnToggleHud: HTMLButtonElement;
  private hudTop: HTMLElement;
  private controlsHint: HTMLElement;
  private instrumentModal: HTMLElement;
  private instBadge: HTMLElement;
  private instTitle: HTMLElement;
  private instBody: HTMLElement;
  private arPanel: HTMLElement;
  private arScaleInput: HTMLInputElement;
  private arTiltInput: HTMLInputElement;
  private toastContainer: HTMLElement;
  private completionBanner: HTMLElement;
  private completionDetails: HTMLElement;
  private dwellIndicator: HTMLElement;
  private dwellProgressCircle: SVGCircleElement;
  private pipetteMiniPill: HTMLElement;
  private hintTextEl: HTMLElement;

  // AR Placement state
  private arNormX = 0.5;
  private arNormY = 0.62;
  private arDragging = false;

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
    this.handStatusEl = document.getElementById('hand-status-badge')!;
    this.protocolGoalEl = document.getElementById('protocol-goal')!;
    this.protocolStepsEl = document.getElementById('protocol-steps')!;
    this.targetSwatchEl = document.getElementById('target-swatch')!;
    this.currentSwatchEl = document.getElementById('current-swatch')!;
    this.btnSwitchCam = document.getElementById('btn-switch-cam') as HTMLButtonElement;
    this.btnVolumeDial = document.getElementById('btn-volume-dial') as HTMLButtonElement;
    this.btnDockPipette = document.getElementById('btn-dock-pipette') as HTMLButtonElement;
    this.btnGyro = document.getElementById('btn-gyro') as HTMLButtonElement;
    this.btnPlaceAr = document.getElementById('btn-place-ar') as HTMLButtonElement;
    this.btnInputMode = document.getElementById('btn-input-mode') as HTMLButtonElement;
    this.btnDebug = document.getElementById('btn-debug') as HTMLButtonElement;
    this.btnToggleHud = document.getElementById('btn-toggle-hud') as HTMLButtonElement;
    this.hudTop = document.getElementById('hud-top')!;
    this.controlsHint = document.getElementById('controls-hint')!;
    this.instrumentModal = document.getElementById('instrument-modal')!;
    this.instBadge = document.getElementById('inst-badge')!;
    this.instTitle = document.getElementById('inst-title')!;
    this.instBody = document.getElementById('inst-body')!;
    this.arPanel = document.getElementById('ar-panel')!;
    this.arScaleInput = document.getElementById('ar-scale') as HTMLInputElement;
    this.arTiltInput = document.getElementById('ar-tilt') as HTMLInputElement;
    this.toastContainer = document.getElementById('toast-container')!;
    this.completionBanner = document.getElementById('completion-banner')!;
    this.completionDetails = document.getElementById('completion-details')!;
    this.dwellIndicator = document.getElementById('dwell-indicator')!;
    this.dwellProgressCircle = document.getElementById('dwell-progress') as unknown as SVGCircleElement;
    this.pipetteMiniPill = document.getElementById('pipette-mini-pill')!;
    this.hintTextEl = document.getElementById('hint-text')!;

    this.sim = new LabSimulation();
    this.scene = new LabScene(threeCanvas, labelsLayer);
    this.tracker = new HandTracker(videoEl);
    this.gyro = new GyroTracker();
    this.debugOverlay = new DebugOverlay(debugCanvas, telemetryBox, telemetryContent);

    this.bindUI();
    this.syncHUD();
    void this.initInput();
    requestAnimationFrame(this.loop);
  }

  private async initInput(): Promise<void> {
    const res = await this.tracker.initWebcamAndModel();
    this.updateCameraButtonLabel();
    if (res.ok) {
      this.updateModeUI('webcam');
    } else {
      this.updateModeUI('mouse');
    }
  }

  private updateCameraButtonLabel(): void {
    const label = this.tracker.getCameraLabel();
    const short = label.length > 12 ? `${label.slice(0, 12)}…` : label;
    this.btnSwitchCam.textContent = `Cam: ${short}`;
  }

  private bindUI(): void {
    const unlockAudio = () => labAudio.unlock();
    window.addEventListener('pointerdown', unlockAudio, { once: true });
    window.addEventListener('keydown', unlockAudio, { once: true });

    const toggleHud = () => {
      const hidden = this.hudTop.classList.toggle('hidden');
      this.controlsHint.classList.toggle('hidden', hidden);
      this.btnToggleHud.textContent = hidden ? '☰ Menu' : '✕ Hide';
    };

    this.btnToggleHud.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleHud();
    });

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

    this.btnVolumeDial.addEventListener('click', () => {
      const nextVol = this.sim.cycleSelectedVolume();
      this.btnVolumeDial.textContent = `Dial: ${nextVol} µL`;
      this.showToast(`Pipette dialed to ${nextVol} µL`, 'success');
    });

    const toggleDock = (dock: boolean) => {
      this.scene.setPipetteDocked(dock);
      this.btnDockPipette.textContent = dock ? 'Pick Up Pipette' : 'Dock Pipette';
      this.btnDockPipette.classList.toggle('active-toggle', dock);
      labAudio.playTipAttach();
      this.showToast(
        dock
          ? 'Pipette docked — turn around & tap Microscope, Petri Dish, or Spectrophotometer!'
          : 'Pipette picked up!',
        'success'
      );
    };

    this.btnDockPipette.addEventListener('click', () => {
      toggleDock(!this.scene.isPipetteDocked());
    });

    document.getElementById('btn-close-inst')!.addEventListener('click', () => {
      this.instrumentModal.classList.add('hidden');
      this.tracker.setInputBlocked(false);
    });

    // Tap / click directly on 3D instruments when pipette is docked (or remind to dock first)
    window.addEventListener('pointerdown', (e) => {
      if (this.scene.isPlacementMode() || !this.instrumentModal.classList.contains('hidden')) return;
      if ((e.target as HTMLElement)?.closest('#hud-top, #ar-panel, #completion-banner, #btn-toggle-hud')) return;
      const nx = e.clientX / window.innerWidth;
      const ny = e.clientY / window.innerHeight;
      const hitInst = this.scene.hitTestInstrument(nx, ny);
      if (!hitInst) return;
      if (!this.scene.isPipetteDocked()) {
        labAudio.playWarning();
        this.showToast('Put the pipette back on the stand first!', 'warn');
        return;
      }
      this.openInstrumentUI(hitInst);
    });

    this.btnSwitchCam.addEventListener('click', async () => {
      this.showToast('Switching camera...', 'warn');
      const res = await this.tracker.switchCamera();
      this.updateCameraButtonLabel();
      if (res.ok) {
        this.updateModeUI('webcam');
        this.showToast(`Switched to ${res.label}`, 'success');
      } else {
        this.showToast(res.reason ?? 'Failed to switch camera', 'error');
      }
    });

    const toggleGyro = async (forceOn?: boolean) => {
      const wantOn = forceOn !== undefined ? forceOn : !this.gyro.isEnabled();
      if (wantOn) {
        const res = await this.gyro.enable();
        if (!res.ok) {
          this.showToast(res.reason ?? 'Gyro unavailable', 'warn');
          return;
        }
        // Give sensor a brief moment to emit first reading, or use current quat
        setTimeout(() => {
          this.scene.setGyroMode(true, this.gyro.getQuaternion());
        }, 80);
        this.btnGyro.textContent = 'Gyro 3D: On';
        this.btnGyro.classList.add('active-toggle');
        this.showToast('3D Gyroscope active — turn your phone to look around!', 'success');
      } else {
        this.gyro.disable();
        this.scene.setGyroMode(false);
        this.btnGyro.textContent = 'Gyro 3D: Off';
        this.btnGyro.classList.remove('active-toggle');
        this.showToast('Gyro 3D off (flat view)', 'warn');
      }
    };

    this.btnGyro.addEventListener('click', (e) => {
      e.stopPropagation();
      void toggleGyro();
    });

    const setPlacementMode = (on: boolean) => {
      this.scene.setPlacementMode(on);
      this.tracker.setInputBlocked(on);
      this.arDragging = false;
      this.btnPlaceAr.classList.toggle('active-toggle', on);
      this.btnPlaceAr.textContent = on ? 'Lock AR' : 'Place AR';
      this.arPanel.classList.toggle('hidden', !on);
      if (on) {
        if (!this.gyro.isEnabled() && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) {
          void toggleGyro(true);
        }
        this.showToast('Tap or drag to place lab on your desk/object', 'success');
      } else {
        this.showToast('AR Lab locked in place!', 'success');
      }
    };

    this.btnPlaceAr.addEventListener('click', (e) => {
      e.stopPropagation();
      setPlacementMode(!this.scene.isPlacementMode());
    });

    document.getElementById('btn-ar-lock')!.addEventListener('click', (e) => {
      e.stopPropagation();
      setPlacementMode(false);
    });

    document.getElementById('btn-ar-reset')!.addEventListener('click', () => {
      this.arNormX = 0.5;
      this.arNormY = 0.62;
      this.arScaleInput.value = '1';
      this.arTiltInput.value = '0';
      this.scene.resetARTransform(
        this.gyro.isEnabled() ? this.gyro.getQuaternion() : undefined
      );
    });

    const applyARSliders = () => {
      this.scene.setARScaleAndTilt(
        parseFloat(this.arScaleInput.value),
        parseFloat(this.arTiltInput.value)
      );
    };
    this.arScaleInput.addEventListener('input', applyARSliders);
    this.arTiltInput.addEventListener('input', applyARSliders);

    window.addEventListener('pointerdown', (e) => {
      if (!this.scene.isPlacementMode()) return;
      if ((e.target as HTMLElement)?.closest('#hud-top, #ar-panel, #completion-banner')) return;
      this.arDragging = true;
      this.arNormX = e.clientX / window.innerWidth;
      this.arNormY = e.clientY / window.innerHeight;
      this.scene.setARTransform(
        this.arNormX,
        this.arNormY,
        parseFloat(this.arScaleInput.value),
        parseFloat(this.arTiltInput.value),
        this.gyro.isEnabled() ? this.gyro.getQuaternion() : undefined
      );
    });

    window.addEventListener('pointermove', (e) => {
      if (!this.arDragging || !this.scene.isPlacementMode()) return;
      this.arNormX = e.clientX / window.innerWidth;
      this.arNormY = e.clientY / window.innerHeight;
      this.scene.setARTransform(
        this.arNormX,
        this.arNormY,
        parseFloat(this.arScaleInput.value),
        parseFloat(this.arTiltInput.value),
        this.gyro.isEnabled() ? this.gyro.getQuaternion() : undefined
      );
    });

    window.addEventListener('pointerup', () => {
      this.arDragging = false;
    });

    window.addEventListener('pointercancel', () => {
      this.arDragging = false;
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
      } else if (e.code === 'KeyH') {
        toggleHud();
      } else if (e.code === 'ArrowLeft' || e.code === 'KeyQ') {
        this.scene.camera.rotation.y += 0.14;
      } else if (e.code === 'ArrowRight' || e.code === 'KeyR') {
        this.scene.camera.rotation.y -= 0.14;
      }
    });
  }

  private updateModeUI(mode: InputMode): void {
    this.btnInputMode.textContent = mode === 'webcam' ? 'Mode: Webcam' : 'Mode: Mouse';
    this.hintTextEl.textContent =
      mode === 'webcam'
        ? 'Aspirate: 1st click outside liquid → dip → raise thumb | Dispense: 1st click → 2nd click'
        : 'Left Click/Space = 1st click · Right Click/F = 2nd click · E = eject · H = menu';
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
      case 'PRIMED':
        labAudio.playWarning();
        if (res.message) this.showToast(res.message, 'success');
        break;
      case 'ASPIRATED':
        labAudio.playAspirate();
        if (res.message) this.showToast(res.message, 'success');
        break;
      case 'DISPENSE_FIRST_CLICK':
        labAudio.playDispense();
        if (containerId === 'target') this.scene.spinStirrer();
        if (res.rgb) this.scene.spawnDroplets(res.rgb.r, res.rgb.g, res.rgb.b);
        if (res.message) this.showToast(res.message, 'warn');
        break;
      case 'DISPENSED':
        labAudio.playDispense();
        if (containerId === 'target') this.scene.spinStirrer();
        if (res.rgb) this.scene.spawnDroplets(res.rgb.r, res.rgb.g, res.rgb.b);
        if (res.message) this.showToast(res.message, 'success');
        break;
      case 'EJECTED':
        labAudio.playEject();
        this.scene.triggerEjectorAnimation();
        this.scene.spawnFallingTip();
        if (res.message) this.showToast(res.message, 'warn');
        break;
      case 'NO_TIP_ERROR':
      case 'SECOND_CLICK_DAMAGE_ERROR':
        labAudio.playError();
        if (res.message) this.showToast(res.message, 'error');
        break;
      case 'BLOW_BUBBLES_ERROR':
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
        this.scene.spinStirrer();
        this.scene.spawnDroplets(
          this.sim.protocol.targetR,
          this.sim.protocol.targetG,
          this.sim.protocol.targetB
        );
        {
          const stars = '★'.repeat(res.stars ?? 3) + '☆'.repeat(3 - (res.stars ?? 3));
          this.completionDetails.textContent = `${stars} · Accuracy: ${res.accuracy ?? 100}% · ${res.elapsedSec ?? 0}s · +50 Bonus`;
        }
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

  private openInstrumentUI(id: InstrumentId): void {
    this.tracker.setInputBlocked(true);
    this.instrumentModal.classList.remove('hidden');
    labAudio.playTipAttach();

    const target = this.sim.containers.get('target');
    const vol = target?.volume ?? 0;
    const r = target?.r ?? 220;
    const g = target?.g ?? 240;
    const b = target?.b ?? 255;

    if (id === 'spectro') {
      this.instBadge.textContent = 'UV-VIS SPECTROPHOTOMETER';
      this.instTitle.textContent = 'Absorbance Analyzer';
      let wavelength = 595;
      let blankOffset = 0;

      const calcAbs = () => {
        if (vol <= 0) return 0;
        const darkness = (255 - (r + g + b) / 3) / 255;
        const wlFactor = wavelength === 595 ? 1.0 : wavelength === 450 ? 0.78 : 0.62;
        return Math.max(0, darkness * 1.45 * wlFactor + (vol / 300) * 0.35 - blankOffset);
      };

      const renderSpec = () => {
        const abs = calcAbs();
        const trans = Math.pow(10, -abs) * 100;
        this.instBody.innerHTML = `
          <div class="inst-screen">
            <div>λ = ${wavelength} nm · Sample: ${vol} µL</div>
            <div class="big-readout">A = ${abs.toFixed(3)}</div>
            <div>Transmittance: ${trans.toFixed(1)} %T</div>
          </div>
          <div class="inst-row">
            <button id="sp-450" class="btn ${wavelength === 450 ? 'active-toggle' : ''}">450 nm</button>
            <button id="sp-595" class="btn ${wavelength === 595 ? 'active-toggle' : ''}">595 nm</button>
            <button id="sp-660" class="btn ${wavelength === 660 ? 'active-toggle' : ''}">660 nm</button>
            <button id="sp-blank" class="btn btn-primary">Blank (0.00)</button>
          </div>
        `;
        document.getElementById('sp-450')!.onclick = () => { wavelength = 450; renderSpec(); };
        document.getElementById('sp-595')!.onclick = () => { wavelength = 595; renderSpec(); };
        document.getElementById('sp-660')!.onclick = () => { wavelength = 660; renderSpec(); };
        document.getElementById('sp-blank')!.onclick = () => { blankOffset += abs; renderSpec(); };
      };
      renderSpec();
      return;
    }

    if (id === 'microscope') {
      this.instBadge.textContent = 'COMPOUND MICROSCOPE';
      this.instTitle.textContent = 'Live Eyepiece View';
      this.instBody.innerHTML = `
        <canvas id="micro-canvas" class="inst-canvas" width="220" height="220"></canvas>
        <div class="inst-row">
          <label>Focus <input id="micro-focus" type="range" min="0" max="100" value="50" /></label>
          <select id="micro-mag" class="btn">
            <option value="40">40×</option>
            <option value="100" selected>100×</option>
            <option value="400">400×</option>
          </select>
        </div>
      `;
      const canvas = document.getElementById('micro-canvas') as HTMLCanvasElement;
      const ctx = canvas.getContext('2d')!;
      const focusEl = document.getElementById('micro-focus') as HTMLInputElement;
      const magEl = document.getElementById('micro-mag') as HTMLSelectElement;

      const drawMicro = () => {
        const blur = Math.abs(parseInt(focusEl.value, 10) - 68) * 0.12;
        const mag = parseInt(magEl.value, 10) / 100;
        ctx.clearRect(0, 0, 220, 220);
        ctx.filter = `blur(${blur.toFixed(1)}px)`;
        ctx.fillStyle = vol > 0 ? `rgba(${r}, ${g}, ${b}, 0.22)` : 'rgba(186, 230, 253, 0.14)';
        ctx.fillRect(0, 0, 220, 220);
        for (let i = 0; i < 14; i++) {
          const x = ((i * 53) % 170) + 25;
          const y = ((i * 89) % 170) + 25;
          ctx.beginPath();
          ctx.ellipse(x, y, 7 * mag, 4 * mag, i * 0.7, 0, Math.PI * 2);
          ctx.fillStyle = vol > 0 ? `rgb(${r}, ${g}, ${b})` : '#38bdf8';
          ctx.fill();
        }
        ctx.filter = 'none';
      };
      focusEl.oninput = drawMicro;
      magEl.onchange = drawMicro;
      drawMicro();
      return;
    }

    // Petri Dish UI
    this.instBadge.textContent = 'PETRI DISH CULTURE';
    this.instTitle.textContent = 'Agar Plate & Colony Counter';
    let colonies = 4;
    let inoculated = false;
    const renderPetri = () => {
      this.instBody.innerHTML = `
        <canvas id="petri-canvas" class="inst-canvas" width="220" height="220"></canvas>
        <div class="inst-row">
          <span>Colonies: <strong>${colonies}</strong> · Est. ${(colonies * 2.5).toFixed(1)} × 10⁴ CFU/mL</span>
          <button id="petri-inoc" class="btn btn-primary">${inoculated ? 'Streak Again' : 'Inoculate Sample'}</button>
        </div>
      `;
      const canvas = document.getElementById('petri-canvas') as HTMLCanvasElement;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = inoculated && vol > 0 ? `rgba(${r}, ${g}, ${b}, 0.45)` : '#fef08a';
      ctx.fillRect(0, 0, 220, 220);
      for (let i = 0; i < colonies; i++) {
        const cx = ((i * 67 + 40) % 150) + 35;
        const cy = ((i * 97 + 30) % 150) + 35;
        ctx.beginPath();
        ctx.arc(cx, cy, 5, 0, Math.PI * 2);
        ctx.fillStyle = '#f97316';
        ctx.fill();
      }
      document.getElementById('petri-inoc')!.onclick = () => {
        inoculated = true;
        colonies += 5;
        labAudio.playDispense();
        renderPetri();
      };
    };
    renderPetri();
  }

  private updateHandBadge(mode: InputMode, trackingActive: boolean): void {
    this.handStatusEl.className = 'pipette-badge';
    if (mode === 'mouse') {
      this.handStatusEl.textContent = 'MOUSE';
      this.handStatusEl.classList.add('state-clean');
    } else if (trackingActive) {
      this.handStatusEl.textContent = 'TRACKING';
      this.handStatusEl.classList.add('state-loaded');
    } else {
      this.handStatusEl.textContent = 'NO HAND';
      this.handStatusEl.classList.add('state-dirty');
    }
  }

  private loop = (nowMs: number): void => {
    const dt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000));
    this.lastFrameMs = nowMs;
    const instantFps = 1 / dt;
    this.fps = this.fps * 0.9 + instantFps * 0.1;

    const input = this.tracker.update(nowMs);
    this.updateHandBadge(input.mode, input.trackingActive);

    if (this.gyro.isEnabled() && this.gyro.hasOrientationData()) {
      this.scene.updateGyroCamera(this.gyro.getQuaternion());
    }

    this.scene.setPipetteFromNormalized(
      input.normX,
      input.normY,
      input.plungerStage,
      input.velX,
      input.handRollRad
    );

    const zoneHit = this.scene.detectZone(this.sim.containers);

    // 1. Hovering over Pipette Stand docks/undocks on first click
    if (this.scene.isHoveringStand() && input.pinchJustPressed && !this.scene.isPipetteDocked()) {
      this.scene.setPipetteDocked(true);
      this.btnDockPipette.textContent = 'Pick Up Pipette';
      this.btnDockPipette.classList.add('active-toggle');
      labAudio.playTipAttach();
      this.showToast('Pipette docked on stand — turn around & interact with instruments!', 'success');
    }

    // If docked and user pinches with hand, check if aiming at an instrument (or stand to pick up)
    if (this.scene.isPipetteDocked()) {
      if (input.pinchJustPressed) {
        const hitInst = this.scene.hitTestInstrument(input.normX, input.normY);
        if (hitInst) {
          this.openInstrumentUI(hitInst);
        } else if (this.scene.isHoveringStand()) {
          this.scene.setPipetteDocked(false);
          this.btnDockPipette.textContent = 'Dock Pipette';
          this.btnDockPipette.classList.remove('active-toggle');
          labAudio.playTipAttach();
          this.showToast('Pipette picked up!', 'success');
        }
      }
    } else {
      // 1b. Hovering over Sterile Tip Box automatically snaps on a fresh tip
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

      // 3. 3-stage plunger transitions (FREE <-> FIRST_STOP <-> SECOND_STOP)
      if (input.plungerStage !== input.prevPlungerStage) {
        const res = this.sim.handlePlungerTransition(
          input.prevPlungerStage,
          input.plungerStage,
          zoneHit.containerId,
          zoneHit.zone
        );
        this.handleActionResult(res, zoneHit.containerId);
      }
    }

    // 4. Eject tip: ONLY allowed when over the Biohazard Waste Bin (pinch/E or 1.0s dwell)
    if (zoneHit.zone === 'WASTE_BIN' && this.sim.pipette.state !== 'NO_TIP') {
      if (input.ejectJustPressed) {
        const res = this.sim.ejectTip();
        this.handleActionResult(res, 'waste_bin');
        this.wasteDwellSec = 0;
        this.dwellIndicator.classList.add('hidden');
      } else {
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
      }
    } else {
      if (input.ejectJustPressed && this.sim.pipette.state !== 'NO_TIP') {
        this.showToast('Move over Biohazard Waste to eject tip', 'warn');
      }
      this.wasteDwellSec = 0;
      this.dwellIndicator.classList.add('hidden');
    }

    // 5. Update floating mini pipette pill (compact feedback even when menu is hidden)
    const pState = this.sim.pipette.state;
    if (pState !== 'NO_TIP' || zoneHit.zone !== 'NONE') {
      const pipPos = this.scene.getPipetteScreenPosition();
      this.pipetteMiniPill.style.left = `${pipPos.x}px`;
      this.pipetteMiniPill.style.top = `${pipPos.y}px`;
      let pillText = '';
      if (pState === 'NO_TIP') pillText = 'Need Tip';
      else if (this.sim.pipette.dispenseStage === 'FIRST_CLICK_DONE') pillText = '2nd Click: Blow-out';
      else if (pState === 'LOADED') pillText = `${this.sim.pipette.volume} µL · 1st Click`;
      else if (this.sim.pipette.plungerPrimed) pillText = `Primed (${this.sim.selectedVolume} µL)`;
      else pillText = `${this.sim.selectedVolume} µL · ${pState === 'CLEAN_TIP' ? 'Clean' : 'Dirty'}`;
      this.pipetteMiniPill.textContent = pillText;
      this.pipetteMiniPill.classList.remove('hidden');
    } else {
      this.pipetteMiniPill.classList.add('hidden');
    }

    // 6. Update 3D visuals, particles, debug overlay, and render
    this.scene.syncVisuals(
      this.sim.containers,
      this.sim.pipette,
      this.sim.protocol,
      zoneHit,
      this.sim.getNextTargetId()
    );
    this.scene.updateEffects(dt);
    this.scene.render();
    this.debugOverlay.update(this.fps, input, this.sim.pipette, zoneHit);

    requestAnimationFrame(this.loop);
  };
}

new App();
