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

export const UNIT_VOLUME = 50; // 50 µL per aspiration

export const REAGENT_PRESETS: Record<string, { name: string; r: number; g: number; b: number }> = {
  blue: { name: 'Blue', r: 0, g: 102, b: 255 },
  yellow: { name: 'Yellow', r: 255, g: 215, b: 0 },
  clear: { name: 'Clear', r: 220, g: 240, b: 255 },
};

export interface ActionResult {
  type:
    | 'NONE'
    | 'TIP_ATTACHED'
    | 'ASPIRATED'
    | 'DISPENSED'
    | 'EJECTED'
    | 'NO_TIP_ERROR'
    | 'DRAWING_AIR'
    | 'CONTAMINATION'
    | 'TOO_DEEP_WARN'
    | 'EMPTY_CONTAINER'
    | 'CONTAINER_FULL'
    | 'CHALLENGE_COMPLETE';
  message?: string;
  scoreDelta: number;
  rgb?: RGB;
  accuracy?: number;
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
  };
  public score = 100;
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
    };
  }

  public resetLab(keepProtocol = true): void {
    this.resetContainers();
    this.score = 100;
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
   * Handles primary pinch action inside/above a container.
   */
  public handlePinchInContainer(containerId: string, zone: ZoneType): ActionResult {
    const container = this.containers.get(containerId);
    if (!container) return { type: 'NONE', scoreDelta: 0 };

    if (this.pipette.state === 'NO_TIP') {
      this.score = Math.max(0, this.score - 10);
      return {
        type: 'NO_TIP_ERROR',
        message: 'Attach a sterile tip first! (-10 pts)',
        scoreDelta: -10,
      };
    }

    // Dispense if pipette is LOADED
    if (this.pipette.state === 'LOADED' && this.pipette.volume > 0) {
      if (container.volume + this.pipette.volume > container.maxVolume) {
        return {
          type: 'CONTAINER_FULL',
          message: `${container.name} is full!`,
          scoreDelta: 0,
        };
      }

      const addedVol = this.pipette.volume;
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

      const dispensedRgb = { r: this.pipette.r, g: this.pipette.g, b: this.pipette.b };
      const sourceId = this.pipette.sourceId;

      this.pipette.volume = 0;
      this.pipette.state = 'USED_DIRTY';
      // Keep lastTouchedId so dipping back into a different reagent still triggers contamination

      // Update protocol checklist if dispensed into target
      if (container.kind === 'target' && sourceId) {
        const step = this.protocol.steps.find((s) => s.reagentId === sourceId);
        if (step && step.dispensedUnits < step.requiredUnits) {
          step.dispensedUnits += 1;
        }
        const completion = this.checkChallengeComplete();
        if (completion) {
          return completion;
        }
      }

      return {
        type: 'DISPENSED',
        message: `Dispensed ${addedVol} µL into ${container.name}`,
        scoreDelta: 0,
        rgb: dispensedRgb,
      };
    }

    // Otherwise aspirate (when CLEAN_TIP or USED_DIRTY in same reagent)
    if (zone === 'ABOVE_LIQUID') {
      this.score = Math.max(0, this.score - 10);
      return {
        type: 'DRAWING_AIR',
        message: 'Drawing air! Submerge tip below meniscus (-10 pts)',
        scoreDelta: -10,
      };
    }

    if (zone === 'OPTIMAL_ZONE' || zone === 'TOO_DEEP') {
      if (container.volume < UNIT_VOLUME) {
        return {
          type: 'EMPTY_CONTAINER',
          message: `${container.name} is empty!`,
          scoreDelta: 0,
        };
      }

      container.volume -= UNIT_VOLUME;
      this.pipette.state = 'LOADED';
      this.pipette.volume = UNIT_VOLUME;
      this.pipette.r = container.r;
      this.pipette.g = container.g;
      this.pipette.b = container.b;
      this.pipette.sourceId = container.id;
      this.pipette.lastTouchedId = container.id;

      return {
        type: 'ASPIRATED',
        message: `Aspirated ${UNIT_VOLUME} µL from ${container.name}`,
        scoreDelta: 0,
        rgb: { r: container.r, g: container.g, b: container.b },
      };
    }

    return { type: 'NONE', scoreDelta: 0 };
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
      this.score += 50;
      return {
        type: 'CHALLENGE_COMPLETE',
        message: `Protocol Complete! Accuracy: ${accuracy}% (+50 pts)`,
        scoreDelta: 50,
        accuracy,
      };
    }

    return null;
  }
}
