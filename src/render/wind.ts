import * as THREE from 'three';

// One wind field shared by particles (and later vegetation and cloth): a gusting base breeze plus up to
// SLOTS expanding shockwave fronts. Shaders include windGLSL and bind wind.uniforms; CPU code calls sample().
// Time is the particle clock (wind.time), so Time Dilation slows gusts and fronts with everything else.

export const WIND_SLOTS = 8;
const IMPULSE_LIFE = 3; // seconds a front keeps pushing

export const windGLSL = /* glsl */ `
uniform vec4 uWindBase;              // xy direction, z speed (m/s), w gustiness
uniform vec4 uWindImpA[${WIND_SLOTS}]; // centre xyz, start time
uniform vec4 uWindImpB[${WIND_SLOTS}]; // peak air speed (m/s), front speed (m/s), 0, 0
float windGust(vec3 p, float t) { return 1.0 + uWindBase.w * sin(t * 0.37 + p.x * 0.05) * sin(t * 0.71 + 1.3 + p.x * 0.013); }
// Air velocity from shockwave fronts only: a gaussian shell expanding from each centre, decaying with age.
vec3 windImpulse(vec3 p, float t) {
  vec3 w = vec3(0.0);
  for (int i = 0; i < ${WIND_SLOTS}; i++) {
    vec4 a = uWindImpA[i]; vec4 b = uWindImpB[i];
    float age = t - a.w;
    if (b.x == 0.0 || age < 0.0 || age > ${IMPULSE_LIFE.toFixed(1)}) continue;
    vec3 d = p - a.xyz; float r = length(d) + 1e-3;
    float front = b.y * age, width = 0.8 + 0.25 * front;
    float x = (r - front) / width;
    w += d / r * b.x * exp(-x * x) * exp(-1.5 * age);
  }
  return w;
}
vec3 windAt(vec3 p, float t) { return vec3(uWindBase.xy * uWindBase.z * windGust(p, t), 0.0) + windImpulse(p, t); }
`;

export class Wind {
  readonly uniforms = {
    uWindBase: { value: new THREE.Vector4(1, 0.05, 0.45, 0.6) },
    uWindImpA: { value: Array.from({ length: WIND_SLOTS }, () => new THREE.Vector4()) },
    uWindImpB: { value: Array.from({ length: WIND_SLOTS }, () => new THREE.Vector4()) },
  };
  /** Clock the field is evaluated at; advanced by the particle system. */
  time = 0;
  private next = 0;

  /** Base breeze: direction in the XY plane, speed in m/s, gustiness 0..1. */
  setBase(dx: number, dy: number, speed: number, gust: number): void {
    const l = Math.hypot(dx, dy) || 1;
    this.uniforms.uWindBase.value.set(dx / l, dy / l, speed, gust);
  }

  /** A shockwave: an air front expanding from (x,y,z) at frontSpeed m/s, peaking at strength m/s. */
  impulse(x: number, y: number, z: number, strength: number, frontSpeed = 12): void {
    const i = this.next++ % WIND_SLOTS;
    this.uniforms.uWindImpA.value[i].set(x, y, z, this.time);
    this.uniforms.uWindImpB.value[i].set(strength, frontSpeed, 0, 0);
  }

  /** CPU mirror of windAt(), for cloth and vegetation. Writes into out. */
  sample(x: number, y: number, z: number, out: THREE.Vector3, t = this.time): THREE.Vector3 {
    const b = this.uniforms.uWindBase.value;
    const g = 1 + b.w * Math.sin(t * 0.37 + x * 0.05) * Math.sin(t * 0.71 + 1.3 + x * 0.013);
    out.set(b.x * b.z * g, b.y * b.z * g, 0);
    for (let i = 0; i < WIND_SLOTS; i++) {
      const a = this.uniforms.uWindImpA.value[i], c = this.uniforms.uWindImpB.value[i];
      const age = t - a.w;
      if (c.x === 0 || age < 0 || age > IMPULSE_LIFE) continue;
      const dx = x - a.x, dy = y - a.y, dz = z - a.z, r = Math.hypot(dx, dy, dz) + 1e-3;
      const front = c.y * age, k = (r - front) / (0.8 + 0.25 * front);
      const s = (c.x * Math.exp(-k * k) * Math.exp(-1.5 * age)) / r;
      out.x += dx * s; out.y += dy * s; out.z += dz * s;
    }
    return out;
  }
}

/** The shared field. */
export const wind = new Wind();
