import type { PlungerStage } from './handTracker';

export type PipetteState = 'NO_TIP' | 'CLEAN_TIP' | 'LOADED' | 'USED_DIRTY';

export type ZoneType =
  | 'NONE'
  | 'TIP_BOX'
  | 'WASTE_BIN'
  | 'ABOVE_LIQUID'
  | 'OPTIMAL_ZONE'
  | 'TOO_DEEP';

export interface RGB {
  r: number;
  g: number;
  b: number;
}

export interface ContainerState {
  id: string;
  name: string;
  kind: 'reagent' | 'target';
  volume: number;
  maxVolume: number;
  r: number;
  g: number;
  b: number;
  contaminated: boolean;
}

export interface PipetteData {
  state: PipetteState;
  volume: number;
  maxVolume: number;
  r: number;
  g: number;
  b: number;
  sourceId: string | null;
  lastTouchedId: string | null;
  plungerPrimed: boolean;
  dispenseStage: 'NONE' | 'FIRST_CLICK_DONE';
}

export interface ProtocolStep {
  reagentId: string;
  label: string;
  requiredUnits: number;
  dispensedUnits: number;
}

export interface ProtocolChallenge {
  title: string;
  steps: ProtocolStep[];
  targetVolume: number;
  targetR: number;
  targetG: number;
  targetB: number;
  completed: boolean;
}

export const UNIT_VOLUME = 50; // Default 50 µL per aspiration
export type DialVolume = 20 | 50 | 100;

export const REAGENT_PRESETS: Record<string, { name: string; r: number; g: number; b: number }> = {
  blue: { name: 'Blue', r: 0, g: 102, b: 255 },
  yellow: { name: 'Yellow', r: 255, g: 215, b: 0 },
  clear: { name: 'Clear', r: 220, g: 240, b: 255 },
};

export interface ActionResult {
  type:
    | 'NONE'
    | 'TIP_ATTACHED'
    | 'PRIMED'
    | 'ASPIRATED'
    | 'DISPENSE_FIRST_CLICK'
    | 'DISPENSED'
    | 'EJECTED'
    | 'NO_TIP_ERROR'
    | 'DRAWING_AIR'
    | 'BLOW_BUBBLES_ERROR'
    | 'SECOND_CLICK_DAMAGE_ERROR'
    | 'CONTAMINATION'
    | 'TOO_DEEP_WARN'
    | 'EMPTY_CONTAINER'
    | 'CONTAINER_FULL'
    | 'CHALLENGE_COMPLETE';
  message?: string;
  scoreDelta: number;
  rgb?: RGB;
  accuracy?: number;
  stars?: 1 | 2 | 3;
  elapsedSec?: number;
}

export class LabSimulation {
  public containers: Map<string, ContainerState> = new Map();
  public pipette: PipetteData = {
    state: 'NO_TIP',
    volume: 0,
    maxVolume: UNIT_VOLUME,
    r: 220,
    g: 240,
    b: 255,
    sourceId: null,
    lastTouchedId: null,
    plungerPrimed: false,
    dispenseStage: 'NONE',
  };
  public score = 100;
  public selectedVolume: DialVolume = 50;
  public mistakes = 0;
  private protocolStartMs = performance.now();
  public protocol: ProtocolChallenge;
  private lastTooDeepWarnAt = 0;

  constructor() {
    this.resetContainers();
    this.protocol = this.generateProtocol();
  }

  public resetContainers(): void {
    this.containers.set('blue', {
      id: 'blue',
      name: 'Blue Reagent',
      kind: 'reagent',
      volume: 250,
      maxVolume: 300,
      r: REAGENT_PRESETS.blue.r,
      g: REAGENT_PRESETS.blue.g,
      b: REAGENT_PRESETS.blue.b,
      contaminated: false,
    });
    this.containers.set('yellow', {
      id: 'yellow',
      name: 'Yellow Reagent',
      kind: 'reagent',
      volume: 250,
      maxVolume: 300,
      r: REAGENT_PRESETS.yellow.r,
      g: REAGENT_PRESETS.yellow.g,
      b: REAGENT_PRESETS.yellow.b,
      contaminated: false,
    });
    this.containers.set('clear', {
      id: 'clear',
      name: 'Clear / Diluent',
      kind: 'reagent',
      volume: 250,
      maxVolume: 300,
      r: REAGENT_PRESETS.clear.r,
      g: REAGENT_PRESETS.clear.g,
      b: REAGENT_PRESETS.clear.b,
      contaminated: false,
    });
    this.containers.set('target', {
      id: 'target',
      name: 'Target Flask',
      kind: 'target',
      volume: 0,
      maxVolume: 300,
      r: 220,
      g: 240,
      b: 255,
      contaminated: false,
    });

    this.pipette = {
      state: 'NO_TIP',
      volume: 0,
      maxVolume: UNIT_VOLUME,
      r: 220,
      g: 240,
      b: 255,
      sourceId: null,
      lastTouchedId: null,
      plungerPrimed: false,
      dispenseStage: 'NONE',
    };
  }

  public setSelectedVolume(vol: DialVolume): void {
    if (this.pipette.state === 'LOADED' && this.pipette.volume > 0) return;
    this.selectedVolume = vol;
    this.pipette.maxVolume = vol;
  }

  public cycleSelectedVolume(): DialVolume {
    const order: DialVolume[] = [20, 50, 100];
    const next = order[(order.indexOf(this.selectedVolume) + 1) % order.length];
    this.setSelectedVolume(next);
    return this.selectedVolume;
  }

  public resetLab(keepProtocol = true): void {
    this.resetContainers();
    this.score = 100;
    this.mistakes = 0;
    this.protocolStartMs = performance.now();
    if (keepProtocol) {
      this.protocol.completed = false;
      this.protocol.steps.forEach((s) => {
        s.dispensedUnits = 0;
      });
    } else {
      this.protocol = this.generateProtocol();
    }
  }

  public newChallenge(): void {
    this.resetContainers();
    this.mistakes = 0;
    this.protocolStartMs = performance.now();
    this.protocol = this.generateProtocol();
  }

  private generateProtocol(): ProtocolChallenge {
    const templates: Array<Array<{ id: string; units: number }>> = [
      [
        { id: 'blue', units: 2 },
        { id: 'yellow', units: 1 },
      ],
      [
        { id: 'blue', units: 1 },
        { id: 'yellow', units: 2 },
      ],
      [
        { id: 'blue', units: 1 },
        { id: 'yellow', units: 1 },
        { id: 'clear', units: 1 },
      ],
      [
        { id: 'blue', units: 2 },
        { id: 'clear', units: 1 },
      ],
      [
        { id: 'yellow', units: 2 },
        { id: 'clear', units: 1 },
      ],
      [
        { id: 'blue', units: 2 },
        { id: 'yellow', units: 2 },
      ],
    ];

    const chosen = templates[Math.floor(Math.random() * templates.length)];
    let totalVol = 0;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;

    const steps: ProtocolStep[] = chosen.map((item) => {
      const preset = REAGENT_PRESETS[item.id];
      const vol = item.units * UNIT_VOLUME;
      totalVol += vol;
      sumR += preset.r * vol;
      sumG += preset.g * vol;
      sumB += preset.b * vol;
      return {
        reagentId: item.id,
        label: `${item.units}× ${preset.name} (${vol} µL)`,
        requiredUnits: item.units,
        dispensedUnits: 0,
      };
    });

    return {
      title: steps.map((s) => s.label).join(' + '),
      steps,
      targetVolume: totalVol,
      targetR: Math.round(sumR / totalVol),
      targetG: Math.round(sumG / totalVol),
      targetB: Math.round(sumB / totalVol),
      completed: false,
    };
  }

  public attachTip(): ActionResult {
    if (this.pipette.state !== 'NO_TIP') {
      return { type: 'NONE', scoreDelta: 0 };
    }
    this.pipette.state = 'CLEAN_TIP';
    this.pipette.volume = 0;
    this.pipette.sourceId = null;
    this.pipette.lastTouchedId = null;
    this.pipette.plungerPrimed = false;
    this.pipette.dispenseStage = 'NONE';
    return {
      type: 'TIP_ATTACHED',
      message: 'Sterile tip attached',
      scoreDelta: 0,
    };
  }

  public ejectTip(): ActionResult {
    if (this.pipette.state === 'NO_TIP') {
      return { type: 'NONE', scoreDelta: 0 };
    }
    this.pipette.state = 'NO_TIP';
    this.pipette.volume = 0;
    this.pipette.sourceId = null;
    this.pipette.lastTouchedId = null;
    this.pipette.plungerPrimed = false;
    this.pipette.dispenseStage = 'NONE';
    return {
      type: 'EJECTED',
      message: 'Used tip ejected',
      scoreDelta: 0,
    };
  }

  /**
   * Called continuously while pipette tip is inside a container zone.
   * Checks for cross-contamination and TOO_DEEP warnings.
   */
  public checkImmersionHazards(containerId: string, zone: ZoneType, nowMs: number): ActionResult {
    const container = this.containers.get(containerId);
    if (!container) return { type: 'NONE', scoreDelta: 0 };

    const isSubmerged = zone === 'OPTIMAL_ZONE' || zone === 'TOO_DEEP';
    if (!isSubmerged) return { type: 'NONE', scoreDelta: 0 };

    // Cross-contamination: dipping a USED_DIRTY or LOADED tip from Reagent A into Reagent B
    if (
      container.kind === 'reagent' &&
      (this.pipette.state === 'USED_DIRTY' || this.pipette.state === 'LOADED') &&
      this.pipette.lastTouchedId !== null &&
      this.pipette.lastTouchedId !== containerId &&
      !container.contaminated
    ) {
      container.contaminated = true;
      container.r = 92;
      container.g = 74;
      container.b = 48;
      this.mistakes += 1;
      this.score = Math.max(0, this.score - 25);
      return {
        type: 'CONTAMINATION',
        message: `${container.name} CONTAMINATED! (-25 pts)`,
        scoreDelta: -25,
      };
    }

    if (zone === 'TOO_DEEP' && nowMs - this.lastTooDeepWarnAt > 2200) {
      this.lastTooDeepWarnAt = nowMs;
      return {
        type: 'TOO_DEEP_WARN',
        message: 'Too deep — wipe tip risk',
        scoreDelta: 0,
      };
    }

    return { type: 'NONE', scoreDelta: 0 };
  }

  /**
   * Handles 3-stage micropipette plunger transitions:
   * - Aspirate: Press FIRST_STOP outside liquid -> dip into liquid -> raise thumb to FREE.
   * - Dispense: Press FIRST_STOP in container -> press SECOND_STOP to blow out.
   */
  public handlePlungerTransition(
    prevStage: PlungerStage,
    currStage: PlungerStage,
    containerId: string | null,
    zone: ZoneType
  ): ActionResult {
    if (prevStage === currStage) return { type: 'NONE', scoreDelta: 0 };

    const inContainerZone =
      containerId !== null &&
      (zone === 'ABOVE_LIQUID' || zone === 'OPTIMAL_ZONE' || zone === 'TOO_DEEP');
    const isSubmerged = zone === 'OPTIMAL_ZONE' || zone === 'TOO_DEEP';
    const container = containerId ? this.containers.get(containerId) : undefined;

    // 1. Pressing down when NO_TIP inside a container
    if (this.pipette.state === 'NO_TIP') {
      if (inContainerZone && prevStage === 'FREE' && currStage !== 'FREE') {
        this.mistakes += 1;
        this.score = Math.max(0, this.score - 10);
        return {
          type: 'NO_TIP_ERROR',
          message: 'Attach a sterile tip first! (-10 pts)',
          scoreDelta: -10,
        };
      }
      return { type: 'NONE', scoreDelta: 0 };
    }

    // 2. Dispense flow when LOADED
    if (this.pipette.state === 'LOADED' && this.pipette.volume > 0) {
      if (!inContainerZone || !container) return { type: 'NONE', scoreDelta: 0 };

      if (container.volume + this.pipette.volume > container.maxVolume && this.pipette.dispenseStage === 'NONE') {
        return {
          type: 'CONTAINER_FULL',
          message: `${container.name} is full!`,
          scoreDelta: 0,
        };
      }

      // First click: dispense main volume (leaving 5 µL for blow-out)
      if (currStage === 'FIRST_STOP' && this.pipette.dispenseStage === 'NONE') {
        const mainVol = Math.max(1, this.pipette.volume - 5);
        this.mixIntoContainer(container, mainVol);
        this.pipette.volume -= mainVol;
        this.pipette.dispenseStage = 'FIRST_CLICK_DONE';
        return {
          type: 'DISPENSE_FIRST_CLICK',
          message: 'First click — press Second Click to blow out!',
          scoreDelta: 0,
          rgb: { r: this.pipette.r, g: this.pipette.g, b: this.pipette.b },
        };
      }

      // Second click: blow out remaining volume
      if (currStage === 'SECOND_STOP') {
        const remaining = this.pipette.volume;
        const totalDispensed = this.pipette.maxVolume;
        if (remaining > 0) {
          this.mixIntoContainer(container, remaining);
        }
        const dispensedRgb = { r: this.pipette.r, g: this.pipette.g, b: this.pipette.b };
        const sourceId = this.pipette.sourceId;

        this.pipette.volume = 0;
        this.pipette.state = 'USED_DIRTY';
        this.pipette.dispenseStage = 'NONE';

        if (container.kind === 'target' && sourceId) {
          const step = this.protocol.steps.find((s) => s.reagentId === sourceId);
          if (step && step.dispensedUnits < step.requiredUnits) {
            step.dispensedUnits += Math.max(1, Math.round(totalDispensed / UNIT_VOLUME));
          }
          const completion = this.checkChallengeComplete();
          if (completion) return completion;
        }

        return {
          type: 'DISPENSED',
          message: `Blow-out complete (${totalDispensed} µL into ${container.name})`,
          scoreDelta: 0,
          rgb: dispensedRgb,
        };
      }

      return { type: 'NONE', scoreDelta: 0 };
    }

    // 3. Aspirate flow when tip is empty (CLEAN_TIP or USED_DIRTY)
    // Pressing SECOND_STOP while empty/priming risks damaging the pipette!
    if (currStage === 'SECOND_STOP') {
      this.pipette.plungerPrimed = false;
      this.mistakes += 1;
      this.score = Math.max(0, this.score - 15);
      return {
        type: 'SECOND_CLICK_DAMAGE_ERROR',
        message: 'Never use 2nd Click to take liquid — can damage pipette! (-15 pts)',
        scoreDelta: -15,
      };
    }

    if (prevStage === 'FREE' && currStage === 'FIRST_STOP') {
      if (isSubmerged) {
        this.pipette.plungerPrimed = false;
        this.mistakes += 1;
        this.score = Math.max(0, this.score - 5);
        return {
          type: 'BLOW_BUBBLES_ERROR',
          message: 'Press First Click BEFORE entering liquid! (-5 pts)',
          scoreDelta: -5,
        };
      }
      this.pipette.plungerPrimed = true;
      return {
        type: 'PRIMED',
        message: `First click primed (${this.selectedVolume} µL) — enter liquid & raise thumb`,
        scoreDelta: 0,
      };
    }

    // Releasing back to FREE: suck in liquid ONLY from FIRST_STOP when primed & submerged
    if (currStage === 'FREE' && prevStage === 'FIRST_STOP') {
      if (!this.pipette.plungerPrimed) return { type: 'NONE', scoreDelta: 0 };
      this.pipette.plungerPrimed = false;

      if (zone === 'ABOVE_LIQUID') {
        this.mistakes += 1;
        this.score = Math.max(0, this.score - 10);
        return {
          type: 'DRAWING_AIR',
          message: 'Drawing air! Submerge tip before raising thumb (-10 pts)',
          scoreDelta: -10,
        };
      }

      if (isSubmerged && container) {
        const pullVol = this.selectedVolume;
        if (container.volume < pullVol) {
          return {
            type: 'EMPTY_CONTAINER',
            message: `${container.name} has < ${pullVol} µL!`,
            scoreDelta: 0,
          };
        }

        container.volume -= pullVol;
        this.pipette.state = 'LOADED';
        this.pipette.volume = pullVol;
        this.pipette.maxVolume = pullVol;
        this.pipette.r = container.r;
        this.pipette.g = container.g;
        this.pipette.b = container.b;
        this.pipette.sourceId = container.id;
        this.pipette.lastTouchedId = container.id;
        this.pipette.dispenseStage = 'NONE';

        return {
          type: 'ASPIRATED',
          message: `Aspirated ${pullVol} µL from ${container.name}`,
          scoreDelta: 0,
          rgb: { r: container.r, g: container.g, b: container.b },
        };
      }
    }

    return { type: 'NONE', scoreDelta: 0 };
  }

  private mixIntoContainer(container: ContainerState, addedVol: number): void {
    const oldVol = container.volume;
    const totalVol = oldVol + addedVol;
    if (oldVol === 0) {
      container.r = this.pipette.r;
      container.g = this.pipette.g;
      container.b = this.pipette.b;
    } else {
      container.r = Math.round((container.r * oldVol + this.pipette.r * addedVol) / totalVol);
      container.g = Math.round((container.g * oldVol + this.pipette.g * addedVol) / totalVol);
      container.b = Math.round((container.b * oldVol + this.pipette.b * addedVol) / totalVol);
    }
    container.volume = totalVol;
  }

  /**
   * Returns the station ID where the next-step Star should float.
   */
  public getNextTargetId(): string | null {
    if (this.protocol.completed) return null;
    if (this.pipette.state === 'NO_TIP') return 'tip_box';
    if (this.pipette.state === 'USED_DIRTY') return 'waste_bin';
    if (this.pipette.state === 'LOADED') return 'target';
    const nextStep = this.protocol.steps.find((s) => s.dispensedUnits < s.requiredUnits);
    return nextStep ? nextStep.reagentId : 'target';
  }

  private checkChallengeComplete(): ActionResult | null {
    if (this.protocol.completed) return null;
    const target = this.containers.get('target');
    if (!target || target.contaminated) return null;

    if (Math.abs(target.volume - this.protocol.targetVolume) > 1) {
      return null;
    }

    const rgbDist = Math.hypot(
      target.r - this.protocol.targetR,
      target.g - this.protocol.targetG,
      target.b - this.protocol.targetB
    );

    if (rgbDist <= 28) {
      this.protocol.completed = true;
      const accuracy = Math.max(0, Math.min(100, Math.round(100 - (rgbDist / 255) * 100)));
      const elapsedSec = Math.round((performance.now() - this.protocolStartMs) / 1000);
      const stars: 1 | 2 | 3 =
        this.mistakes === 0 && accuracy >= 95 ? 3 : this.mistakes <= 1 && accuracy >= 85 ? 2 : 1;
      this.score += 50;
      return {
        type: 'CHALLENGE_COMPLETE',
        message: `Protocol Complete! Accuracy: ${accuracy}% (+50 pts)`,
        scoreDelta: 50,
        accuracy,
        stars,
        elapsedSec,
      };
    }

    return null;
  }
}
