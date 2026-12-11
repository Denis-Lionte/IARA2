import * as THREE from 'three';

/**
 * Tracks phone DeviceOrientation (gyroscope + accelerometer) and converts
 * alpha/beta/gamma + screen orientation into a smooth Three.js camera quaternion.
 */
export class GyroTracker {
  private enabled = false;
  private supported = typeof window !== 'undefined' && 'DeviceOrientationEvent' in window;
  private hasData = false;
  private currentQuat = new THREE.Quaternion();
  private targetQuat = new THREE.Quaternion();

  // Reusable math objects to avoid per-frame allocations
  private zee = new THREE.Vector3(0, 0, 1);
  private euler = new THREE.Euler();
  private q0 = new THREE.Quaternion();
  private q1 = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5)); // -PI/2 around X

  private onOrientation = (e: DeviceOrientationEvent): void => {
    if (e.alpha === null || e.beta === null || e.gamma === null) return;

    const alpha = THREE.MathUtils.degToRad(e.alpha);
    const beta = THREE.MathUtils.degToRad(e.beta);
    const gamma = THREE.MathUtils.degToRad(e.gamma);
    const orientAngle = window.screen?.orientation?.angle ?? (window.orientation as number) ?? 0;
    const orient = THREE.MathUtils.degToRad(orientAngle);

    this.euler.set(beta, alpha, -gamma, 'YXZ');
    this.targetQuat.setFromEuler(this.euler);
    this.targetQuat.multiply(this.q1);
    this.targetQuat.multiply(this.q0.setFromAxisAngle(this.zee, -orient));

    if (!this.hasData) {
      this.currentQuat.copy(this.targetQuat);
      this.hasData = true;
    }
  };

  public isSupported(): boolean {
    return this.supported;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public hasOrientationData(): boolean {
    return this.hasData;
  }

  public async enable(): Promise<{ ok: boolean; reason?: string }> {
    if (!this.supported) {
      return { ok: false, reason: 'DeviceOrientation not supported on this device' };
    }

    // iOS 13+ requires explicit permission inside a user gesture
    const DevOrient = DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (typeof DevOrient.requestPermission === 'function') {
      try {
        const perm = await DevOrient.requestPermission();
        if (perm !== 'granted') {
          return { ok: false, reason: 'Motion sensor permission denied' };
        }
      } catch (err) {
        return {
          ok: false,
          reason: err instanceof Error ? err.message : 'Motion permission failed',
        };
      }
    }

    if (!this.enabled) {
      window.addEventListener('deviceorientation', this.onOrientation, true);
      this.enabled = true;
    }
    return { ok: true };
  }

  public disable(): void {
    if (this.enabled) {
      window.removeEventListener('deviceorientation', this.onOrientation, true);
      this.enabled = false;
      this.hasData = false;
    }
  }

  public getQuaternion(): THREE.Quaternion {
    this.currentQuat.slerp(this.targetQuat, 0.35);
    return this.currentQuat;
  }
}
