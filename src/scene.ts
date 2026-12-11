import * as THREE from 'three';
import type { PlungerStage } from './handTracker';
import { ContainerState, PipetteData, ProtocolChallenge, ZoneType } from './labState';

export type InstrumentId = 'microscope' | 'petri' | 'spectro';

export interface ZoneHit {
  containerId: string | null;
  zone: ZoneType;
}

interface BeakerVisual {
  id: string;
  x: number;
  baseY: number;
  radius: number;
  height: number;
  group: THREE.Group;
  liquidMesh: THREE.Mesh;
  liquidMat: THREE.MeshStandardMaterial;
  labelAnchorLocal: THREE.Vector3;
  // Debug wireframes
  aboveWire: THREE.Mesh;
  optimalWire: THREE.Mesh;
  deepWire: THREE.Mesh;
  // Target-specific visuals
  goalRingMat?: THREE.MeshBasicMaterial;
  ghostLine?: THREE.Mesh;
}

interface Particle {
  mesh: THREE.Mesh;
  vx: number;
  vy: number;
  vz: number;
  gravity: number;
  life: number;
  maxLife: number;
}

interface FallingTip {
  mesh: THREE.Mesh;
  vy: number;
  rotZ: number;
  life: number;
}

const LAB_FLOOR_Y = -1.65;
const BEAKER_HEIGHT = 1.85;
const BEAKER_RADIUS = 0.54;
const LIQUID_MAX_HEIGHT = 1.55;

export class LabScene {
  public scene: THREE.Scene;
  public camera: THREE.PerspectiveCamera;
  public renderer: THREE.WebGLRenderer;

  /** Root AR anchor group for placing/scaling/tilting the lab on a real-world surface */
  private labAnchor: THREE.Group = new THREE.Group();
  private placementGuide: THREE.Group = new THREE.Group();
  private placementMode = false;

  // Gyro 3D world-locked camera state
  private gyroActive = false;
  private baseDistance = 9.8;
  private anchorBaseQuat = new THREE.Quaternion();
  private anchorOffset = new THREE.Vector3(0, -0.25, 0);
  private anchorScale = 1;
  private anchorTiltDeg = 0;
  private raycaster = new THREE.Raycaster();

  private beakers: Map<string, BeakerVisual> = new Map();
  private debugGroup: THREE.Group = new THREE.Group();

  // Tip box & Waste bin
  private tipBoxX = -4.2;
  private wasteBinX = 4.2;
  private tipBoxWire!: THREE.Mesh;
  private wasteBinWire!: THREE.Mesh;

  // Pipette assembly (in world space, controlled by hand/mouse)
  private pipetteGroup: THREE.Group = new THREE.Group();
  private plungerMesh!: THREE.Mesh;
  private ejectorSleeveMesh!: THREE.Mesh;
  private tipGroup: THREE.Group = new THREE.Group();
  private tipConeMat!: THREE.MeshPhysicalMaterial;
  private tipLiquidMesh!: THREE.Mesh;
  private tipLiquidMat!: THREE.MeshStandardMaterial;
  private tipBottomLocalY = -1.42;

  // Target stirrer, pulsing cues, spectrophotometer readout, & next-step star
  private stirBarMesh: THREE.Mesh | null = null;
  private stirSpeed = 0;
  private tipBoxCueRing!: THREE.Mesh;
  private wasteCueRing!: THREE.Mesh;
  private nextStarMesh!: THREE.Mesh;
  private specCanvasCtx: CanvasRenderingContext2D | null = null;
  private specScreenTex: THREE.CanvasTexture | null = null;
  private lastSpecText = '';

  // Pipette stand & 360-degree interactable AR instruments
  private standX = -5.55;
  private standCueRing!: THREE.Mesh;
  private instrumentGroups: Map<InstrumentId, THREE.Group> = new Map();
  private pipetteDocked = false;

  // Dynamic effects (in labAnchor local space)
  private particles: Particle[] = [];
  private fallingTips: FallingTip[] = [];
  private particleGeo = new THREE.SphereGeometry(0.045, 8, 8);
  private smokeGeo = new THREE.SphereGeometry(0.11, 8, 8);

  // Projected label elements
  private labelElements: Map<string, HTMLDivElement> = new Map();
  private labelsLayer: HTMLElement;

  constructor(canvas: HTMLCanvasElement, labelsLayer: HTMLElement) {
    this.labelsLayer = labelsLayer;
    this.scene = new THREE.Scene();

    this.camera = new THREE.PerspectiveCamera(
      42,
      window.innerWidth / Math.max(1, window.innerHeight),
      0.1,
      50
    );
    this.updateCameraForAspect();

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setClearColor(0x000000, 0);

    this.scene.add(this.labAnchor);

    this.setupLighting();
    this.buildLabMat();
    this.buildPlacementGuide();
    this.buildPipetteStand();
    this.buildTipBox();
    this.buildGlassware();
    this.buildWasteBin();
    this.buildMicroscope();
    this.buildPetriDish();
    this.buildSpectrophotometer();
    this.buildNextStepStar();
    this.buildPipette();

    this.debugGroup.visible = false;
    this.labAnchor.add(this.debugGroup);

    window.addEventListener('resize', this.onResize);
  }

  private updateCameraForAspect(): void {
    const aspect = window.innerWidth / Math.max(1, window.innerHeight);
    const baseZ = aspect < 1.25 ? 11.4 / Math.max(0.62, aspect) : 9.8;
    this.baseDistance = Math.min(18.5, baseZ);
    if (!this.gyroActive) {
      this.camera.position.set(0, 0.35, this.baseDistance);
      this.camera.lookAt(0, -0.25, 0);
    }
  }

  private onResize = (): void => {
    this.camera.aspect = window.innerWidth / Math.max(1, window.innerHeight);
    this.camera.updateProjectionMatrix();
    this.updateCameraForAspect();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  };

  private setupLighting(): void {
    const ambient = new THREE.AmbientLight(0xdbeafe, 1.2);
    this.scene.add(ambient);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.8);
    keyLight.position.set(3.5, 6.5, 6.5);
    this.scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x7dd3fc, 0.75);
    rimLight.position.set(-5, 3.5, -3);
    this.scene.add(rimLight);
  }

  private buildLabMat(): void {
    const matGeo = new THREE.BoxGeometry(12.6, 0.08, 2.5);
    const matMat = new THREE.MeshPhysicalMaterial({
      color: 0x0f172a,
      transparent: true,
      opacity: 0.42,
      roughness: 0.45,
      metalness: 0.1,
    });
    const matMesh = new THREE.Mesh(matGeo, matMat);
    matMesh.position.set(-0.4, LAB_FLOOR_Y - 0.04, 0);
    this.labAnchor.add(matMesh);

    const borderGeo = new THREE.EdgesGeometry(matGeo);
    const borderMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.45,
    });
    const border = new THREE.LineSegments(borderGeo, borderMat);
    border.position.copy(matMesh.position);
    this.labAnchor.add(border);
  }

  private buildPipetteStand(): void {
    const group = new THREE.Group();
    group.position.set(this.standX, LAB_FLOOR_Y, 0);

    const base = new THREE.Mesh(
      new THREE.BoxGeometry(0.95, 0.1, 0.8),
      new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.35, metalness: 0.4 })
    );
    base.position.y = 0.05;
    group.add(base);

    const pillar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.05, 0.06, 1.55, 12),
      new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.3, metalness: 0.6 })
    );
    pillar.position.set(-0.22, 0.82, 0);
    group.add(pillar);

    const cradle = new THREE.Mesh(
      new THREE.BoxGeometry(0.55, 0.08, 0.24),
      new THREE.MeshStandardMaterial({ color: 0x0284c7, roughness: 0.3 })
    );
    cradle.position.set(0.04, 1.48, 0);
    group.add(cradle);

    this.standCueRing = new THREE.Mesh(
      new THREE.RingGeometry(0.55, 0.65, 24),
      new THREE.MeshBasicMaterial({
        color: 0x22c55e,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.65,
      })
    );
    this.standCueRing.rotation.x = -Math.PI / 2;
    this.standCueRing.position.set(this.standX, LAB_FLOOR_Y + 0.03, 0);
    this.labAnchor.add(this.standCueRing);

    this.labAnchor.add(group);
    this.createLabelElement('pipette_stand', 'Pipette Stand');
  }

  private buildPlacementGuide(): void {
    const grid = new THREE.GridHelper(11, 22, 0x38bdf8, 0x0284c7);
    grid.position.set(0, LAB_FLOOR_Y + 0.01, 0);
    grid.scale.z = 0.28;
    const gridMat = grid.material as THREE.Material;
    gridMat.transparent = true;
    gridMat.opacity = 0.75;
    this.placementGuide.add(grid);

    const reticle = new THREE.Mesh(
      new THREE.RingGeometry(0.45, 0.56, 32),
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.9,
      })
    );
    reticle.rotation.x = -Math.PI / 2;
    reticle.position.set(0, LAB_FLOOR_Y + 0.02, 0);
    this.placementGuide.add(reticle);

    this.placementGuide.visible = false;
    this.labAnchor.add(this.placementGuide);
  }

  public setPlacementMode(enabled: boolean): void {
    this.placementMode = enabled;
    this.placementGuide.visible = enabled;
  }

  public isPlacementMode(): boolean {
    return this.placementMode;
  }

  public setGyroMode(active: boolean, currentGyroQuat?: THREE.Quaternion): void {
    this.gyroActive = active;
    if (active) {
      this.camera.position.set(0, 0, 0);
      if (currentGyroQuat) {
        this.anchorBaseQuat.copy(currentGyroQuat);
        this.camera.quaternion.copy(currentGyroQuat);
      }
      this.applyAnchorPose();
    } else {
      this.camera.quaternion.identity();
      this.updateCameraForAspect();
      this.labAnchor.position.set(this.anchorOffset.x, this.anchorOffset.y, 0);
      this.labAnchor.quaternion.setFromEuler(
        new THREE.Euler(THREE.MathUtils.degToRad(this.anchorTiltDeg), 0, 0)
      );
      this.labAnchor.scale.setScalar(this.anchorScale);
    }
  }

  public updateGyroCamera(gyroQuat: THREE.Quaternion): void {
    if (!this.gyroActive) return;
    this.camera.quaternion.copy(gyroQuat);
  }

  public recenterInFrontOfCamera(gyroQuat?: THREE.Quaternion): void {
    if (this.gyroActive && gyroQuat) {
      this.anchorBaseQuat.copy(gyroQuat);
    }
    this.anchorOffset.set(0, -0.25, 0);
    this.anchorScale = 1;
    this.anchorTiltDeg = 0;
    this.applyAnchorPose();
  }

  private applyAnchorPose(): void {
    this.labAnchor.scale.setScalar(this.anchorScale);
    const tiltQuat = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(THREE.MathUtils.degToRad(this.anchorTiltDeg), 0, 0)
    );

    if (this.gyroActive) {
      const worldPos = new THREE.Vector3(
        this.anchorOffset.x,
        this.anchorOffset.y,
        -this.baseDistance
      ).applyQuaternion(this.anchorBaseQuat);
      this.labAnchor.position.copy(worldPos);
      this.labAnchor.quaternion.copy(this.anchorBaseQuat).multiply(tiltQuat);
    } else {
      this.labAnchor.position.set(this.anchorOffset.x, this.anchorOffset.y, 0);
      this.labAnchor.quaternion.copy(tiltQuat);
    }
  }

  public setARTransform(
    normX: number,
    normY: number,
    scale: number,
    tiltDeg: number,
    gyroQuat?: THREE.Quaternion
  ): void {
    this.anchorScale = scale;
    this.anchorTiltDeg = tiltDeg;

    if (this.gyroActive && gyroQuat) {
      this.anchorBaseQuat.copy(gyroQuat);
      // Map screen tap [-1..1] to offset in front of camera at baseDistance
      const vFovRad = THREE.MathUtils.degToRad(this.camera.fov);
      const halfH = Math.tan(vFovRad / 2) * this.baseDistance;
      const halfW = halfH * this.camera.aspect;
      const offX = (normX * 2 - 1) * halfW;
      const offY = -(normY * 2 - 1) * halfH - LAB_FLOOR_Y * scale;
      this.anchorOffset.set(offX, offY, 0);
      this.applyAnchorPose();
    } else {
      const worldPos = this.screenNormToPlaneZ0(normX, normY);
      this.anchorOffset.set(worldPos.x, worldPos.y - LAB_FLOOR_Y * scale, 0);
      this.applyAnchorPose();
    }
  }

  public setARScaleAndTilt(scale: number, tiltDeg: number): void {
    this.anchorScale = scale;
    this.anchorTiltDeg = tiltDeg;
    this.applyAnchorPose();
  }

  public resetARTransform(gyroQuat?: THREE.Quaternion): void {
    this.recenterInFrontOfCamera(gyroQuat);
  }

  private buildTipBox(): void {
    const group = new THREE.Group();
    group.position.set(this.tipBoxX, LAB_FLOOR_Y, 0);

    const base = new THREE.Mesh(
      new THREE.BoxGeometry(1.3, 0.72, 1.1),
      new THREE.MeshStandardMaterial({ color: 0x1e3a5f, roughness: 0.35, metalness: 0.15 })
    );
    base.position.y = 0.36;
    group.add(base);

    const rack = new THREE.Mesh(
      new THREE.BoxGeometry(1.22, 0.08, 1.02),
      new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.25 })
    );
    rack.position.y = 0.74;
    group.add(rack);

    const tipGeo = new THREE.ConeGeometry(0.055, 0.28, 10);
    const tipMat = new THREE.MeshPhysicalMaterial({
      color: 0xe0f2fe,
      transparent: true,
      opacity: 0.78,
      roughness: 0.2,
    });
    for (let ix = -2; ix <= 2; ix++) {
      for (let iz = -1; iz <= 1; iz++) {
        const t = new THREE.Mesh(tipGeo, tipMat);
        t.position.set(ix * 0.2, 0.9, iz * 0.26);
        group.add(t);
      }
    }

    this.labAnchor.add(group);
    this.createLabelElement('tip_box', 'Sterile Tips');

    this.tipBoxCueRing = new THREE.Mesh(
      new THREE.RingGeometry(0.72, 0.82, 28),
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.7,
      })
    );
    this.tipBoxCueRing.rotation.x = -Math.PI / 2;
    this.tipBoxCueRing.position.set(this.tipBoxX, LAB_FLOOR_Y + 0.03, 0);
    this.labAnchor.add(this.tipBoxCueRing);

    this.tipBoxWire = this.createWireBox(1.4, 1.1, 1.2, 0x38bdf8);
    this.tipBoxWire.position.set(this.tipBoxX, LAB_FLOOR_Y + 0.85, 0);
    this.debugGroup.add(this.tipBoxWire);
  }

  private buildGlassware(): void {
    const layout = [
      { id: 'blue', name: 'Blue Reagent', x: -2.25, isTarget: false },
      { id: 'yellow', name: 'Yellow Reagent', x: -0.8, isTarget: false },
      { id: 'clear', name: 'Clear / Diluent', x: 0.65, isTarget: false },
      { id: 'target', name: 'Target Flask', x: 2.35, isTarget: true },
    ];

    layout.forEach((item) => {
      const group = new THREE.Group();
      group.position.set(item.x, LAB_FLOOR_Y, 0);

      const glassGeo = item.isTarget
        ? new THREE.CylinderGeometry(
            BEAKER_RADIUS * 0.56,
            BEAKER_RADIUS * 1.08,
            BEAKER_HEIGHT,
            28,
            1,
            true
          )
        : new THREE.CylinderGeometry(
            BEAKER_RADIUS,
            BEAKER_RADIUS * 0.94,
            BEAKER_HEIGHT,
            28,
            1,
            true
          );
      const glassMat = new THREE.MeshPhysicalMaterial({
        color: 0xe0f2fe,
        transparent: true,
        opacity: 0.3,
        roughness: 0.08,
        metalness: 0.05,
        reflectivity: 0.9,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const glass = new THREE.Mesh(glassGeo, glassMat);
      glass.position.y = BEAKER_HEIGHT / 2;
      group.add(glass);

      // Graduated volume tick rings (100, 200, 300 µL)
      const tickMat = new THREE.MeshBasicMaterial({
        color: 0xe0f2fe,
        transparent: true,
        opacity: 0.32,
      });
      [0.33, 0.66, 0.98].forEach((frac) => {
        const tickR = item.isTarget
          ? THREE.MathUtils.lerp(BEAKER_RADIUS * 1.06, BEAKER_RADIUS * 0.6, frac)
          : BEAKER_RADIUS * 0.97;
        const tick = new THREE.Mesh(
          new THREE.TorusGeometry(tickR, 0.008, 6, 24),
          tickMat
        );
        tick.rotation.x = Math.PI / 2;
        tick.position.y = 0.03 + frac * LIQUID_MAX_HEIGHT;
        group.add(tick);
      });

      const bottom = new THREE.Mesh(
        new THREE.CircleGeometry(item.isTarget ? BEAKER_RADIUS * 1.08 : BEAKER_RADIUS * 0.94, 28),
        glassMat
      );
      bottom.rotation.x = -Math.PI / 2;
      bottom.position.y = 0.01;
      group.add(bottom);

      const rim = new THREE.Mesh(
        new THREE.TorusGeometry(item.isTarget ? BEAKER_RADIUS * 0.56 : BEAKER_RADIUS, 0.032, 12, 32),
        new THREE.MeshStandardMaterial({
          color: 0xbae6fd,
          transparent: true,
          opacity: 0.65,
          roughness: 0.15,
        })
      );
      rim.rotation.x = Math.PI / 2;
      rim.position.y = BEAKER_HEIGHT;
      group.add(rim);

      const liqGeo = item.isTarget
        ? new THREE.CylinderGeometry(
            BEAKER_RADIUS * 0.62,
            BEAKER_RADIUS * 0.98,
            1,
            24
          )
        : new THREE.CylinderGeometry(
            BEAKER_RADIUS * 0.87,
            BEAKER_RADIUS * 0.83,
            1,
            24
          );
      liqGeo.translate(0, 0.5, 0);
      const liquidMat = new THREE.MeshStandardMaterial({
        color: 0x0066ff,
        transparent: true,
        opacity: 0.8,
        roughness: 0.18,
      });
      const liquidMesh = new THREE.Mesh(liqGeo, liquidMat);
      liquidMesh.position.y = 0.03;
      liquidMesh.scale.y = 0.001;
      group.add(liquidMesh);

      let goalRingMat: THREE.MeshBasicMaterial | undefined;
      let ghostLine: THREE.Mesh | undefined;

      if (item.isTarget) {
        // Magnetic stirrer plate beneath target flask
        const stirrerBase = new THREE.Mesh(
          new THREE.CylinderGeometry(BEAKER_RADIUS * 1.25, BEAKER_RADIUS * 1.32, 0.14, 24),
          new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.35, metalness: 0.4 })
        );
        stirrerBase.position.y = -0.05;
        group.add(stirrerBase);

        // Spinning PTFE magnetic stir bar inside flask bottom
        this.stirBarMesh = new THREE.Mesh(
          new THREE.CapsuleGeometry(0.045, 0.28, 4, 8),
          new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.2 })
        );
        this.stirBarMesh.rotation.z = Math.PI / 2;
        this.stirBarMesh.position.y = 0.08;
        group.add(this.stirBarMesh);

        goalRingMat = new THREE.MeshBasicMaterial({ color: 0x22c55e });
        const goalRing = new THREE.Mesh(
          new THREE.TorusGeometry(BEAKER_RADIUS + 0.08, 0.04, 10, 32),
          goalRingMat
        );
        goalRing.rotation.x = Math.PI / 2;
        goalRing.position.y = 0.05;
        group.add(goalRing);

        ghostLine = new THREE.Mesh(
          new THREE.TorusGeometry(BEAKER_RADIUS + 0.02, 0.016, 8, 32),
          new THREE.MeshBasicMaterial({
            color: 0xffffff,
            transparent: true,
            opacity: 0.78,
          })
        );
        ghostLine.rotation.x = Math.PI / 2;
        ghostLine.position.y = 0.8;
        group.add(ghostLine);
      }

      this.labAnchor.add(group);
      this.createLabelElement(item.id, item.name);

      const aboveWire = this.createWireCylinder(BEAKER_RADIUS * 0.92, 0.65, 0x38bdf8);
      const optimalWire = this.createWireCylinder(BEAKER_RADIUS * 0.9, 0.6, 0x22c55e);
      const deepWire = this.createWireCylinder(BEAKER_RADIUS * 0.88, 0.45, 0xf59e0b);
      this.debugGroup.add(aboveWire, optimalWire, deepWire);

      this.beakers.set(item.id, {
        id: item.id,
        x: item.x,
        baseY: LAB_FLOOR_Y,
        radius: BEAKER_RADIUS,
        height: BEAKER_HEIGHT,
        group,
        liquidMesh,
        liquidMat,
        labelAnchorLocal: new THREE.Vector3(item.x, LAB_FLOOR_Y + BEAKER_HEIGHT + 0.28, 0),
        aboveWire,
        optimalWire,
        deepWire,
        goalRingMat,
        ghostLine,
      });
    });
  }

  private buildWasteBin(): void {
    const group = new THREE.Group();
    group.position.set(this.wasteBinX, LAB_FLOOR_Y, 0);

    const binGeo = new THREE.CylinderGeometry(0.62, 0.48, 1.45, 20, 1, true);
    const binMat = new THREE.MeshStandardMaterial({
      color: 0xdc2626,
      roughness: 0.42,
      side: THREE.DoubleSide,
    });
    const bin = new THREE.Mesh(binGeo, binMat);
    bin.position.y = 0.725;
    group.add(bin);

    const innerDark = new THREE.Mesh(
      new THREE.CircleGeometry(0.56, 20),
      new THREE.MeshBasicMaterial({ color: 0x1a0505 })
    );
    innerDark.rotation.x = -Math.PI / 2;
    innerDark.position.y = 0.1;
    group.add(innerDark);

    const rim = new THREE.Mesh(
      new THREE.TorusGeometry(0.62, 0.05, 10, 24),
      new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.3 })
    );
    rim.rotation.x = Math.PI / 2;
    rim.position.y = 1.45;
    group.add(rim);

    this.labAnchor.add(group);
    this.createLabelElement('waste_bin', 'Biohazard Waste');

    this.wasteCueRing = new THREE.Mesh(
      new THREE.RingGeometry(0.68, 0.78, 28),
      new THREE.MeshBasicMaterial({
        color: 0xf59e0b,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.7,
      })
    );
    this.wasteCueRing.rotation.x = -Math.PI / 2;
    this.wasteCueRing.position.set(this.wasteBinX, LAB_FLOOR_Y + 0.03, 0);
    this.wasteCueRing.visible = false;
    this.labAnchor.add(this.wasteCueRing);

    this.wasteBinWire = this.createWireCylinder(0.7, 1.0, 0xef4444);
    this.wasteBinWire.position.set(this.wasteBinX, LAB_FLOOR_Y + 1.55, 0);
    this.debugGroup.add(this.wasteBinWire);
  }

  private buildMicroscope(): void {
    const group = new THREE.Group();
    // Placed to the right of the user (~75 deg) so you turn the camera to inspect it
    group.position.set(7.8, LAB_FLOOR_Y, 6.2);
    group.rotation.y = -1.05;
    group.scale.setScalar(1.45);
    group.userData.instrumentId = 'microscope';

    const bodyMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.35, metalness: 0.2 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.4, metalness: 0.5 });

    // Base
    const base = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.12, 1.05), darkMat);
    base.position.y = 0.06;
    group.add(base);

    // Pillar & arm
    const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.85, 0.22), bodyMat);
    pillar.position.set(0, 0.52, -0.32);
    group.add(pillar);

    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.18, 0.55), bodyMat);
    arm.position.set(0, 0.95, -0.1);
    group.add(arm);

    // Stage + glass slide
    const stage = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.06, 0.62), darkMat);
    stage.position.set(0, 0.46, 0.08);
    group.add(stage);

    const slide = new THREE.Mesh(
      new THREE.BoxGeometry(0.36, 0.02, 0.14),
      new THREE.MeshPhysicalMaterial({ color: 0xbae6fd, transparent: true, opacity: 0.65 })
    );
    slide.position.set(0, 0.5, 0.08);
    group.add(slide);

    // Turret & objectives
    const turret = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.08, 12), darkMat);
    turret.position.set(0, 0.84, 0.12);
    group.add(turret);

    [-0.08, 0, 0.08].forEach((ox, idx) => {
      const obj = new THREE.Mesh(
        new THREE.CylinderGeometry(0.032, 0.025, 0.18 + idx * 0.03, 10),
        new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.7, roughness: 0.2 })
      );
      obj.position.set(ox, 0.72, 0.12 + (idx === 1 ? 0.06 : -0.02));
      group.add(obj);
    });

    // Eyepiece tube
    const eyepiece = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.065, 0.45, 12), darkMat);
    eyepiece.position.set(0, 1.18, 0.02);
    eyepiece.rotation.x = 0.45;
    group.add(eyepiece);

    this.labAnchor.add(group);
    this.instrumentGroups.set('microscope', group);
    this.createLabelElement('microscope', 'Microscope (Tap)');
  }

  private buildPetriDish(): void {
    const group = new THREE.Group();
    // Placed to the left of the user (~75 deg)
    group.position.set(-7.8, LAB_FLOOR_Y + 0.35, 6.2);
    group.rotation.y = 1.05;
    group.scale.setScalar(1.65);
    group.userData.instrumentId = 'petri';

    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0xe0f2fe,
      transparent: true,
      opacity: 0.35,
      roughness: 0.1,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    // Dish wall & base
    const wall = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.46, 0.14, 24, 1, true), glassMat);
    wall.position.y = 0.07;
    group.add(wall);

    const base = new THREE.Mesh(new THREE.CircleGeometry(0.46, 24), glassMat);
    base.rotation.x = -Math.PI / 2;
    base.position.y = 0.01;
    group.add(base);

    // Nutrient agar gel
    const agar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.43, 0.43, 0.06, 24),
      new THREE.MeshStandardMaterial({ color: 0xfef08a, transparent: true, opacity: 0.78, roughness: 0.2 })
    );
    agar.position.y = 0.04;
    group.add(agar);

    // Microbial colonies
    const colonyGeo = new THREE.SphereGeometry(0.028, 8, 8);
    const colonyMat = new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.3 });
    [
      [-0.14, 0.08],
      [0.12, -0.1],
      [0.05, 0.18],
      [-0.18, -0.14],
    ].forEach(([cx, cz]) => {
      const c = new THREE.Mesh(colonyGeo, colonyMat);
      c.scale.y = 0.45;
      c.position.set(cx, 0.072, cz);
      group.add(c);
    });

    this.labAnchor.add(group);
    this.instrumentGroups.set('petri', group);
    this.createLabelElement('petri', 'Petri Dish (Tap)');
  }

  private buildSpectrophotometer(): void {
    const group = new THREE.Group();
    // Placed behind the user (~180 deg) so you turn around to use it
    group.position.set(0, LAB_FLOOR_Y, 17.5);
    group.rotation.y = Math.PI;
    group.scale.setScalar(1.55);
    group.userData.instrumentId = 'spectro';

    const housingMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.35, metalness: 0.1 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.4 });

    // Main body
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.56, 0.92), housingMat);
    body.position.y = 0.28;
    group.add(body);

    // Slanted display bezel
    const bezel = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.36, 0.08), darkMat);
    bezel.position.set(-0.1, 0.46, 0.42);
    bezel.rotation.x = -0.42;
    group.add(bezel);

    // Live LCD canvas texture
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 128;
    this.specCanvasCtx = canvas.getContext('2d');
    this.specScreenTex = new THREE.CanvasTexture(canvas);
    this.updateSpectroDisplay(0, 0, 0, 0);

    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(0.68, 0.28),
      new THREE.MeshBasicMaterial({ map: this.specScreenTex })
    );
    screen.position.set(-0.1, 0.475, 0.465);
    screen.rotation.x = -0.42;
    group.add(screen);

    // Cuvette chamber + sample cuvette
    const well = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.08, 0.24), darkMat);
    well.position.set(0.34, 0.56, 0.05);
    group.add(well);

    const cuvette = new THREE.Mesh(
      new THREE.BoxGeometry(0.12, 0.34, 0.12),
      new THREE.MeshPhysicalMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.65 })
    );
    cuvette.position.set(0.34, 0.72, 0.05);
    group.add(cuvette);

    this.labAnchor.add(group);
    this.instrumentGroups.set('spectro', group);
    this.createLabelElement('spectro', 'Spectrophotometer (Tap)');
  }

  private updateSpectroDisplay(vol: number, r: number, g: number, b: number): void {
    if (!this.specCanvasCtx || !this.specScreenTex) return;
    const absorbance = vol > 0 ? ((255 - (r + g + b) / 3) / 255 * 1.4 + vol / 300 * 0.4).toFixed(2) : '0.00';
    const key = `${absorbance}-${vol}`;
    if (key === this.lastSpecText) return;
    this.lastSpecText = key;

    const ctx = this.specCanvasCtx;
    ctx.fillStyle = '#04131e';
    ctx.fillRect(0, 0, 256, 128);
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 4;
    ctx.strokeRect(4, 4, 248, 120);

    ctx.fillStyle = '#7dd3fc';
    ctx.font = 'bold 20px monospace';
    ctx.fillText('SPEC UV-VIS 595nm', 18, 34);

    ctx.fillStyle = '#4ade80';
    ctx.font = 'bold 42px monospace';
    ctx.fillText(`A = ${absorbance}`, 22, 92);

    this.specScreenTex.needsUpdate = true;
  }

  private buildNextStepStar(): void {
    const shape = new THREE.Shape();
    const spikes = 5;
    const outerR = 0.24;
    const innerR = 0.11;
    for (let i = 0; i < spikes * 2; i++) {
      const r = i % 2 === 0 ? outerR : innerR;
      const angle = (i / (spikes * 2)) * Math.PI * 2 - Math.PI / 2;
      const x = Math.cos(angle) * r;
      const y = Math.sin(angle) * r;
      if (i === 0) shape.moveTo(x, y);
      else shape.lineTo(x, y);
    }
    shape.closePath();

    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: 0.06,
      bevelEnabled: true,
      bevelThickness: 0.02,
      bevelSize: 0.02,
      bevelSegments: 2,
    });
    geo.center();

    this.nextStarMesh = new THREE.Mesh(
      geo,
      new THREE.MeshStandardMaterial({
        color: 0xfacc15,
        emissive: 0xca8a04,
        emissiveIntensity: 0.65,
        roughness: 0.2,
        metalness: 0.4,
      })
    );
    this.labAnchor.add(this.nextStarMesh);
  }

  private buildPipette(): void {
    const barrel = new THREE.Mesh(
      new THREE.CylinderGeometry(0.11, 0.095, 1.35, 16),
      new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.25, metalness: 0.15 })
    );
    barrel.position.y = 0.1;
    this.pipetteGroup.add(barrel);

    const collar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.145, 0.135, 0.22, 16),
      new THREE.MeshStandardMaterial({ color: 0x0284c7, roughness: 0.35 })
    );
    collar.position.y = 0.56;
    this.pipetteGroup.add(collar);

    // Finger hook on collar
    const hook = new THREE.Mesh(
      new THREE.BoxGeometry(0.24, 0.06, 0.08),
      new THREE.MeshStandardMaterial({ color: 0x0284c7, roughness: 0.3 })
    );
    hook.position.set(0.14, 0.56, 0);
    this.pipetteGroup.add(hook);

    // Ejector sleeve along nozzle
    this.ejectorSleeveMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(0.088, 0.068, 0.36, 14),
      new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.3, metalness: 0.25 })
    );
    this.ejectorSleeveMesh.position.y = -0.68;
    this.pipetteGroup.add(this.ejectorSleeveMesh);

    this.plungerMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(0.05, 0.05, 0.45, 12),
      new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.2 })
    );
    this.plungerMesh.position.y = 0.92;
    this.pipetteGroup.add(this.plungerMesh);

    const plungerCap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.09, 0.09, 0.06, 14),
      new THREE.MeshStandardMaterial({ color: 0x0ea5e9, roughness: 0.2 })
    );
    plungerCap.position.y = 0.24;
    this.plungerMesh.add(plungerCap);

    const nozzle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.075, 0.04, 0.45, 14),
      new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.4, metalness: 0.3 })
    );
    nozzle.position.y = -0.78;
    this.pipetteGroup.add(nozzle);

    this.tipConeMat = new THREE.MeshPhysicalMaterial({
      color: 0xe0f2fe,
      transparent: true,
      opacity: 0.55,
      roughness: 0.15,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const tipGeo = new THREE.ConeGeometry(0.055, 0.55, 14, 1, true);
    tipGeo.rotateX(Math.PI);
    const tipMesh = new THREE.Mesh(tipGeo, this.tipConeMat);
    tipMesh.position.y = -1.16;
    this.tipGroup.add(tipMesh);

    const tipLiqGeo = new THREE.CylinderGeometry(0.036, 0.012, 0.34, 12);
    tipLiqGeo.translate(0, 0.17, 0);
    this.tipLiquidMat = new THREE.MeshStandardMaterial({
      color: 0x0066ff,
      transparent: true,
      opacity: 0.9,
      roughness: 0.15,
    });
    this.tipLiquidMesh = new THREE.Mesh(tipLiqGeo, this.tipLiquidMat);
    this.tipLiquidMesh.position.y = -1.39;
    this.tipLiquidMesh.scale.y = 0.001;
    this.tipLiquidMesh.visible = false;
    this.tipGroup.add(this.tipLiquidMesh);

    this.tipGroup.visible = false;
    this.pipetteGroup.add(this.tipGroup);

    this.pipetteGroup.rotation.z = -0.08;
    this.pipetteGroup.position.set(0, 1.2, 0);
    this.scene.add(this.pipetteGroup);
  }

  private createWireBox(w: number, h: number, d: number, color: number): THREE.Mesh {
    return new THREE.Mesh(
      new THREE.BoxGeometry(w, h, d),
      new THREE.MeshBasicMaterial({ color, wireframe: true, transparent: true, opacity: 0.65 })
    );
  }

  private createWireCylinder(r: number, h: number, color: number): THREE.Mesh {
    return new THREE.Mesh(
      new THREE.CylinderGeometry(r, r, h, 14, 1, false),
      new THREE.MeshBasicMaterial({ color, wireframe: true, transparent: true, opacity: 0.65 })
    );
  }

  private createLabelElement(id: string, title: string): void {
    const div = document.createElement('div');
    div.className = 'world-label';
    div.innerHTML = `<div class="label-title">${title}</div><div class="label-vol"></div>`;
    this.labelsLayer.appendChild(div);
    this.labelElements.set(id, div);
  }

  public setDebugVisible(visible: boolean): void {
    this.debugGroup.visible = visible;
  }

  private screenNormToPlaneZ0(normX: number, normY: number): THREE.Vector3 {
    const ndcX = normX * 2 - 1;
    const ndcY = -(normY * 2 - 1);
    const vector = new THREE.Vector3(ndcX, ndcY, 0.5);
    vector.unproject(this.camera);
    const dir = vector.sub(this.camera.position).normalize();
    const dist = -this.camera.position.z / dir.z;
    return this.camera.position.clone().add(dir.multiplyScalar(dist));
  }

  public setPipetteDocked(docked: boolean): void {
    this.pipetteDocked = docked;
  }

  public isPipetteDocked(): boolean {
    return this.pipetteDocked;
  }

  public isHoveringStand(): boolean {
    const tip = this.getTipAnchorLocalPosition();
    return (
      Math.abs(tip.x - this.standX) < 0.72 &&
      tip.y >= LAB_FLOOR_Y - 0.1 &&
      tip.y <= LAB_FLOOR_Y + 1.8
    );
  }

  public hitTestInstrument(normX: number, normY: number): InstrumentId | null {
    const ndc = new THREE.Vector2(normX * 2 - 1, -(normY * 2 - 1));
    this.raycaster.setFromCamera(ndc, this.camera);
    const targets = Array.from(this.instrumentGroups.values());
    const hits = this.raycaster.intersectObjects(targets, true);
    if (hits.length === 0) return null;
    let obj: THREE.Object3D | null = hits[0].object;
    while (obj) {
      if (obj.userData?.instrumentId) {
        return obj.userData.instrumentId as InstrumentId;
      }
      obj = obj.parent;
    }
    return null;
  }

  public setPipetteFromNormalized(
    normX: number,
    normY: number,
    plungerStage: PlungerStage,
    velX = 0,
    handRollRad = -0.08
  ): void {
    this.labAnchor.updateMatrixWorld(true);

    if (this.pipetteDocked) {
      const standLocal = new THREE.Vector3(this.standX + 0.04, LAB_FLOOR_Y + 1.05, 0);
      const standWorld = this.labAnchor.localToWorld(standLocal);
      this.pipetteGroup.position.lerp(standWorld, 0.3);
      this.pipetteGroup.quaternion.copy(this.labAnchor.quaternion);
      this.pipetteGroup.scale.setScalar(this.labAnchor.scale.x);
      this.plungerMesh.position.y += (0.96 - this.plungerMesh.position.y) * 0.3;
      this.ejectorSleeveMesh.position.y += (-0.68 - this.ejectorSleeveMesh.position.y) * 0.2;
      return;
    }

    const dynamicTilt = Math.max(-0.35, Math.min(0.35, handRollRad - velX * 1.4));

    let worldPos: THREE.Vector3;
    if (this.gyroActive) {
      const ndc = new THREE.Vector2(normX * 2 - 1, -(normY * 2 - 1));
      this.raycaster.setFromCamera(ndc, this.camera);
      const labPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0).applyMatrix4(
        this.labAnchor.matrixWorld
      );
      const hit = new THREE.Vector3();
      if (this.raycaster.ray.intersectPlane(labPlane, hit)) {
        const localHit = this.labAnchor.worldToLocal(hit.clone());
        localHit.x = Math.max(-6.5, Math.min(6.5, localHit.x));
        localHit.y = Math.max(-2.5, Math.min(4.0, localHit.y));
        localHit.z = 0;
        worldPos = this.labAnchor.localToWorld(localHit);
      } else {
        worldPos = this.pipetteGroup.position.clone();
      }
      const tiltQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, dynamicTilt));
      this.pipetteGroup.quaternion.copy(this.labAnchor.quaternion).multiply(tiltQuat);
    } else {
      worldPos = this.screenNormToPlaneZ0(normX, normY);
      worldPos.x = Math.max(-7.5, Math.min(7.5, worldPos.x));
      worldPos.y = Math.max(-3.0, Math.min(4.2, worldPos.y));
      worldPos.z = 0;
      this.pipetteGroup.rotation.set(0, 0, dynamicTilt);
    }

    this.pipetteGroup.position.copy(worldPos);
    this.pipetteGroup.scale.setScalar(this.labAnchor.scale.x);

    const targetPlungerY =
      plungerStage === 'SECOND_STOP' ? 0.62 : plungerStage === 'FIRST_STOP' ? 0.78 : 0.96;
    this.plungerMesh.position.y += (targetPlungerY - this.plungerMesh.position.y) * 0.35;
    this.ejectorSleeveMesh.position.y += (-0.68 - this.ejectorSleeveMesh.position.y) * 0.2;
  }

  public triggerEjectorAnimation(): void {
    this.ejectorSleeveMesh.position.y = -0.88;
  }

  public spinStirrer(): void {
    this.stirSpeed = 16;
  }

  public getPipetteScreenPosition(): { x: number; y: number } {
    this.pipetteGroup.updateMatrixWorld(true);
    const v = new THREE.Vector3(0.32, 0.2, 0);
    v.applyMatrix4(this.pipetteGroup.matrixWorld);
    v.project(this.camera);
    return {
      x: (v.x * 0.5 + 0.5) * window.innerWidth,
      y: (-v.y * 0.5 + 0.5) * window.innerHeight,
    };
  }

  public getTipWorldPosition(): THREE.Vector3 {
    this.pipetteGroup.updateMatrixWorld(true);
    const localTip = new THREE.Vector3(0, this.tipBottomLocalY, 0);
    return localTip.applyMatrix4(this.pipetteGroup.matrixWorld);
  }

  private getTipAnchorLocalPosition(): THREE.Vector3 {
    this.labAnchor.updateMatrixWorld(true);
    return this.labAnchor.worldToLocal(this.getTipWorldPosition());
  }

  public getWasteBinScreenPosition(): { x: number; y: number } {
    this.labAnchor.updateMatrixWorld(true);
    const v = new THREE.Vector3(this.wasteBinX, LAB_FLOOR_Y + 1.9, 0);
    this.labAnchor.localToWorld(v);
    v.project(this.camera);
    return {
      x: (v.x * 0.5 + 0.5) * window.innerWidth,
      y: (-v.y * 0.5 + 0.5) * window.innerHeight,
    };
  }

  /**
   * Evaluates which trigger zone the pipette tip intersects in labAnchor local space.
   */
  public detectZone(containers: Map<string, ContainerState>): ZoneHit {
    const tip = this.getTipAnchorLocalPosition();

    if (
      Math.abs(tip.x - this.tipBoxX) < 0.72 &&
      tip.y >= LAB_FLOOR_Y + 0.3 &&
      tip.y <= LAB_FLOOR_Y + 1.45
    ) {
      return { containerId: 'tip_box', zone: 'TIP_BOX' };
    }

    if (
      Math.abs(tip.x - this.wasteBinX) < 0.72 &&
      tip.y >= LAB_FLOOR_Y + 0.8 &&
      tip.y <= LAB_FLOOR_Y + 2.2
    ) {
      return { containerId: 'waste_bin', zone: 'WASTE_BIN' };
    }

    for (const [id, beaker] of this.beakers.entries()) {
      if (Math.abs(tip.x - beaker.x) > beaker.radius * 0.96) continue;
      if (tip.y < beaker.baseY || tip.y > beaker.baseY + beaker.height + 0.35) continue;

      const state = containers.get(id);
      const fillRatio = state ? state.volume / state.maxVolume : 0;
      const meniscusY = beaker.baseY + 0.03 + fillRatio * LIQUID_MAX_HEIGHT;

      if (tip.y > meniscusY + 0.03) {
        return { containerId: id, zone: 'ABOVE_LIQUID' };
      }

      if (fillRatio > 0.05 && tip.y < beaker.baseY + 0.38) {
        return { containerId: id, zone: 'TOO_DEEP' };
      }

      return { containerId: id, zone: 'OPTIMAL_ZONE' };
    }

    return { containerId: null, zone: 'NONE' };
  }

  public syncVisuals(
    containers: Map<string, ContainerState>,
    pipette: PipetteData,
    protocol: ProtocolChallenge,
    activeHit: ZoneHit,
    nextTargetId: string | null = null
  ): void {
    this.tipGroup.visible = pipette.state !== 'NO_TIP';
    if (activeHit.zone === 'TOO_DEEP' && pipette.state !== 'NO_TIP') {
      this.tipConeMat.color.setHex(0xfacc15);
      this.tipConeMat.opacity = 0.85;
    } else {
      this.tipConeMat.color.setHex(0xe0f2fe);
      this.tipConeMat.opacity = 0.55;
    }

    if (pipette.volume > 0) {
      this.tipLiquidMesh.visible = true;
      this.tipLiquidMesh.scale.y = Math.max(0.15, pipette.volume / pipette.maxVolume);
      this.tipLiquidMat.color.setRGB(pipette.r / 255, pipette.g / 255, pipette.b / 255);
    } else {
      this.tipLiquidMesh.visible = false;
    }

    // Smooth liquid level & color transitions
    for (const [id, beaker] of this.beakers.entries()) {
      const state = containers.get(id);
      if (!state) continue;

      const fillRatio = Math.max(0, Math.min(1, state.volume / state.maxVolume));
      const targetScaleY = fillRatio * LIQUID_MAX_HEIGHT;
      if (fillRatio <= 0.001 && beaker.liquidMesh.scale.y < 0.01) {
        beaker.liquidMesh.visible = false;
      } else {
        beaker.liquidMesh.visible = true;
        beaker.liquidMesh.scale.y += (targetScaleY - beaker.liquidMesh.scale.y) * 0.22;
        const targetCol = new THREE.Color(state.r / 255, state.g / 255, state.b / 255);
        beaker.liquidMat.color.lerp(targetCol, 0.2);
      }

      if (beaker.goalRingMat) {
        beaker.goalRingMat.color.setRGB(
          protocol.targetR / 255,
          protocol.targetG / 255,
          protocol.targetB / 255
        );
      }
      if (beaker.ghostLine) {
        const targetRatio = Math.min(1, protocol.targetVolume / state.maxVolume);
        beaker.ghostLine.position.y = 0.03 + targetRatio * LIQUID_MAX_HEIGHT;
      }

      const meniscusY = beaker.baseY + 0.03 + fillRatio * LIQUID_MAX_HEIGHT;
      const topRimY = beaker.baseY + beaker.height + 0.15;
      const aboveH = Math.max(0.2, topRimY - meniscusY);
      beaker.aboveWire.position.set(beaker.x, meniscusY + aboveH / 2, 0);
      beaker.aboveWire.scale.y = aboveH / 0.65;

      const optTop = Math.max(beaker.baseY + 0.4, meniscusY);
      const optH = Math.max(0.15, optTop - (beaker.baseY + 0.38));
      beaker.optimalWire.position.set(beaker.x, beaker.baseY + 0.38 + optH / 2, 0);
      beaker.optimalWire.scale.y = optH / 0.6;
      beaker.optimalWire.visible = fillRatio > 0.02;

      beaker.deepWire.position.set(beaker.x, beaker.baseY + 0.2, 0);
      beaker.deepWire.visible = fillRatio > 0.05;
    }

    // Update spectrophotometer readout from target flask
    const targetState = containers.get('target');
    if (targetState) {
      this.updateSpectroDisplay(targetState.volume, targetState.r, targetState.g, targetState.b);
    }

    // Position & animate 3D Next-Step Star above the recommended station
    if (nextTargetId && this.nextStarMesh) {
      let starX = 0;
      let starY = LAB_FLOOR_Y + 2.55;
      if (nextTargetId === 'tip_box') {
        starX = this.tipBoxX;
        starY = LAB_FLOOR_Y + 1.7;
      } else if (nextTargetId === 'waste_bin') {
        starX = this.wasteBinX;
        starY = LAB_FLOOR_Y + 2.35;
      } else {
        const b = this.beakers.get(nextTargetId);
        if (b) starX = b.x;
      }
      const t = performance.now() * 0.003;
      this.nextStarMesh.visible = true;
      this.nextStarMesh.position.set(starX, starY + Math.sin(t * 1.4) * 0.12, 0);
      this.nextStarMesh.rotation.y = t;
    } else if (this.nextStarMesh) {
      this.nextStarMesh.visible = false;
    }

    // Pulsing cues on Tip Box (when NO_TIP) and Waste Bin (when USED_DIRTY)
    const pulse = 0.45 + 0.35 * Math.sin(performance.now() * 0.005);
    this.tipBoxCueRing.visible = pipette.state === 'NO_TIP';
    (this.tipBoxCueRing.material as THREE.MeshBasicMaterial).opacity = pulse;
    this.wasteCueRing.visible = pipette.state === 'USED_DIRTY';
    (this.wasteCueRing.material as THREE.MeshBasicMaterial).opacity = pulse;

    this.updateWorldLabels(containers, activeHit);
  }

  private updateWorldLabels(
    containers: Map<string, ContainerState>,
    activeHit: ZoneHit
  ): void {
    this.labAnchor.updateMatrixWorld(true);
    const projectLocal = (localPos: THREE.Vector3) => {
      const p = localPos.clone();
      this.labAnchor.localToWorld(p);
      // Hide labels that are behind the camera
      const camLocal = p.clone().applyMatrix4(this.camera.matrixWorldInverse);
      p.project(this.camera);
      return {
        visible: camLocal.z < -0.2,
        x: (p.x * 0.5 + 0.5) * window.innerWidth,
        y: (-p.y * 0.5 + 0.5) * window.innerHeight,
      };
    };

    const placeLabel = (id: string, pos: { visible: boolean; x: number; y: number }, active: boolean) => {
      const el = this.labelElements.get(id);
      if (!el) return;
      el.style.display = pos.visible ? '' : 'none';
      if (!pos.visible) return;
      el.style.left = `${pos.x}px`;
      el.style.top = `${pos.y}px`;
      el.classList.toggle('active-zone', active);
    };

    placeLabel(
      'pipette_stand',
      projectLocal(new THREE.Vector3(this.standX, LAB_FLOOR_Y + 1.75, 0)),
      this.pipetteDocked
    );
    placeLabel(
      'tip_box',
      projectLocal(new THREE.Vector3(this.tipBoxX, LAB_FLOOR_Y + 1.15, 0)),
      activeHit.containerId === 'tip_box'
    );
    placeLabel(
      'waste_bin',
      projectLocal(new THREE.Vector3(this.wasteBinX, LAB_FLOOR_Y + 1.75, 0)),
      activeHit.containerId === 'waste_bin'
    );
    placeLabel(
      'microscope',
      projectLocal(new THREE.Vector3(7.8, LAB_FLOOR_Y + 2.0, 6.2)),
      false
    );
    placeLabel(
      'petri',
      projectLocal(new THREE.Vector3(-7.8, LAB_FLOOR_Y + 1.2, 6.2)),
      false
    );
    placeLabel(
      'spectro',
      projectLocal(new THREE.Vector3(0, LAB_FLOOR_Y + 1.7, 17.5)),
      false
    );

    for (const [id, beaker] of this.beakers.entries()) {
      const el = this.labelElements.get(id);
      const state = containers.get(id);
      if (!el || !state) continue;

      const pos = projectLocal(beaker.labelAnchorLocal);
      el.style.display = pos.visible ? '' : 'none';
      if (!pos.visible) continue;
      el.style.left = `${pos.x}px`;
      el.style.top = `${pos.y}px`;
      el.classList.toggle('active-zone', activeHit.containerId === id);
      el.classList.toggle('contaminated', state.contaminated);

      const volEl = el.querySelector('.label-vol');
      if (volEl) {
        volEl.textContent = `${state.volume} / ${state.maxVolume} µL`;
      }

      let badge = el.querySelector('.contaminated-badge');
      if (state.contaminated && !badge) {
        badge = document.createElement('div');
        badge.className = 'contaminated-badge';
        badge.textContent = 'CONTAMINATED';
        el.appendChild(badge);
      } else if (!state.contaminated && badge) {
        badge.remove();
      }
    }
  }

  public spawnDroplets(r: number, g: number, b: number): void {
    const origin = this.getTipAnchorLocalPosition();
    const color = new THREE.Color(r / 255, g / 255, b / 255);
    for (let i = 0; i < 8; i++) {
      const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9 });
      const mesh = new THREE.Mesh(this.particleGeo, mat);
      mesh.position.copy(origin);
      this.labAnchor.add(mesh);
      this.particles.push({
        mesh,
        vx: (Math.random() - 0.5) * 0.9,
        vy: -0.6 - Math.random() * 0.8,
        vz: (Math.random() - 0.5) * 0.4,
        gravity: -4.5,
        life: 0,
        maxLife: 0.45 + Math.random() * 0.2,
      });
    }
  }

  public spawnAirBubbles(): void {
    const origin = this.getTipAnchorLocalPosition();
    for (let i = 0; i < 7; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xe0f2fe,
        transparent: true,
        opacity: 0.8,
      });
      const mesh = new THREE.Mesh(this.particleGeo, mat);
      mesh.position.set(
        origin.x + (Math.random() - 0.5) * 0.12,
        origin.y + Math.random() * 0.15,
        0
      );
      this.labAnchor.add(mesh);
      this.particles.push({
        mesh,
        vx: (Math.random() - 0.5) * 0.25,
        vy: 0.9 + Math.random() * 0.7,
        vz: 0,
        gravity: 0.3,
        life: 0,
        maxLife: 0.55 + Math.random() * 0.2,
      });
    }
  }

  public spawnContaminationSmoke(containerId: string): void {
    const beaker = this.beakers.get(containerId);
    const origin = beaker
      ? new THREE.Vector3(beaker.x, LAB_FLOOR_Y + 1.2, 0)
      : this.getTipAnchorLocalPosition();

    for (let i = 0; i < 12; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0x3b2f20,
        transparent: true,
        opacity: 0.75,
      });
      const mesh = new THREE.Mesh(this.smokeGeo, mat);
      mesh.position.set(
        origin.x + (Math.random() - 0.5) * 0.35,
        origin.y + Math.random() * 0.25,
        (Math.random() - 0.5) * 0.2
      );
      this.labAnchor.add(mesh);
      this.particles.push({
        mesh,
        vx: (Math.random() - 0.5) * 1.1,
        vy: 0.8 + Math.random() * 1.1,
        vz: (Math.random() - 0.5) * 0.5,
        gravity: 0.2,
        life: 0,
        maxLife: 0.75 + Math.random() * 0.3,
      });
    }
  }

  public spawnFallingTip(): void {
    const origin = this.getTipAnchorLocalPosition();
    const tipGeo = new THREE.ConeGeometry(0.055, 0.52, 12, 1, true);
    tipGeo.rotateX(Math.PI);
    const mat = new THREE.MeshPhysicalMaterial({
      color: 0xe0f2fe,
      transparent: true,
      opacity: 0.7,
    });
    const mesh = new THREE.Mesh(tipGeo, mat);
    mesh.position.set(origin.x, origin.y + 0.25, 0);
    this.labAnchor.add(mesh);

    this.fallingTips.push({
      mesh,
      vy: -0.5,
      rotZ: (Math.random() - 0.5) * 4.0,
      life: 0,
    });
  }

  public updateEffects(dt: number): void {
    if (this.stirBarMesh && this.stirSpeed > 0.05) {
      this.stirBarMesh.rotation.y += this.stirSpeed * dt;
      this.stirSpeed *= Math.max(0, 1 - 1.8 * dt);
    }
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        this.labAnchor.remove(p.mesh);
        (p.mesh.material as THREE.Material).dispose();
        this.particles.splice(i, 1);
        continue;
      }
      p.vy += p.gravity * dt;
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.y += p.vy * dt;
      p.mesh.position.z += p.vz * dt;
      const mat = p.mesh.material as THREE.MeshBasicMaterial;
      mat.opacity = Math.max(0, 1 - p.life / p.maxLife);
    }

    for (let i = this.fallingTips.length - 1; i >= 0; i--) {
      const ft = this.fallingTips[i];
      ft.life += dt;
      ft.vy -= 9.5 * dt;
      ft.mesh.position.y += ft.vy * dt;
      ft.mesh.rotation.z += ft.rotZ * dt;

      if (ft.mesh.position.y < LAB_FLOOR_Y + 0.1 || ft.life > 1.2) {
        this.labAnchor.remove(ft.mesh);
        ft.mesh.geometry.dispose();
        (ft.mesh.material as THREE.Material).dispose();
        this.fallingTips.splice(i, 1);
      }
    }
  }

  public render(): void {
    this.renderer.render(this.scene, this.camera);
  }
}
