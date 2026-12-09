import * as THREE from 'three';
import type { Caps } from './caps';
import type { Tier } from './particles';

// Quality tiers, as the brief's table. Shadow "lights": the moon (directional, mapSize) and the player's light (cube,
// 1024 per face on high); the player's small 4 m leak light keeps its 512 px cube on high only.
export interface Quality {
  /** Volumetric march resolution divisor; 0 = analytic fog only (no march). */
  vol: 0 | 2 | 4;
  /** Moon shadow map size; 0 = no shadow maps (blob shadows). */
  moonShadow: number;
  playerShadow: boolean;
  ssr: boolean;
  motionBlur: boolean;
  dof: boolean;
  ssao: boolean;
}
export const QUALITY: Record<Tier, Quality> = {
  high: { vol: 2, moonShadow: 2048, playerShadow: true, ssr: true, motionBlur: true, dof: true, ssao: true },
  medium: { vol: 4, moonShadow: 1024, playerShadow: false, ssr: false, motionBlur: false, dof: true, ssao: true },
  low: { vol: 0, moonShadow: 0, playerShadow: false, ssr: false, motionBlur: false, dof: false, ssao: false },
};

const KEY = 'lumen.tier';
export const TIERS: Tier[] = ['high', 'medium', 'low'];
/** The player's choice from settings: a tier, or 'auto' (the load benchmark's pick). */
export function tierSetting(): Tier | 'auto' {
  try { const v = localStorage.getItem(KEY); return v && (TIERS as string[]).includes(v) ? v as Tier : 'auto'; } catch { return 'auto'; }
}
export function setTierSetting(v: Tier | 'auto'): void { try { localStorage.setItem(KEY, v); } catch { /* storage blocked */ } }
/** The tier the load benchmark picked on this device, if it has run. */
export function autoTier(): Tier | null {
  try { const v = localStorage.getItem(KEY + '.auto'); return v && (TIERS as string[]).includes(v) ? v as Tier : null; } catch { return null; }
}
export function setAutoTier(v: Tier): void { try { localStorage.setItem(KEY + '.auto', v); } catch { /* storage blocked */ } }

/** Phones and tablets aim for 30 fps, desktops for 60. */
export const TARGET_MS = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches ? 1000 / 30 : 1000 / 60;

/**
 * Dynamic resolution: holds the frame-rate target by scaling the render resolution in 0.1 steps (0.5 to 1). Under vsync
 * a frame interval cannot show headroom, so it steps down when frames are missed (interval mean > 1.2x target for
 * 0.5 s) and probes up after a calm spell; a probe that misses doubles the next calm spell (up to 60 s): hysteresis.
 */
/** A miss is a mean interval past target x this. At 30 fps under 60 Hz vsync frames come at 33 or 50 ms, so a mean of
 * 36 ms already means one frame in eight is late; at 60 fps the target sits at the refresh and jitters more. */
export class DynamicResolution {
  scale = 1;
  /** The window's mean frame interval (its longest left out), ms. */
  ms = 0;
  private readonly win: number[] = [];
  private winSum = 0;
  private miss = 0;
  private calm = 0;
  private wait = 4;
  private sinceUp = Infinity;
  private floorT = 0;
  private calmNow = 0;
  /** Called when the lowest scale still misses the target for 6 s without a break: the tier is too high here. */
  onFloor?: () => void;
  /** The last half second ran within budget: a slow spell has passed. */
  get recovered(): boolean { return this.calmNow > 0.5; }
  enabled = true;
  min = 0.5;
  private apply: (scale: number) => void;
  private readonly target: number;
  constructor(apply: (scale: number) => void, target = TARGET_MS) { this.apply = apply; this.target = target; }
  /** One rule: the mean frame interval over the last 2 s against the target (+3%), with the single longest interval
   * of the window left out (a lone hitch is not the frame rate). Any steady cadence whose mean rate is under the target
   * misses, whatever its shape (33/33/33/50, six 33s and a 50, alternating 28/38); any at or over it does not. */
  update(dtMs: number): void {
    if (dtMs <= 0) return;
    dtMs = Math.min(dtMs, 1000);
    this.win.push(dtMs); this.winSum += dtMs;
    while (this.winSum - this.win[0] >= 2000) this.winSum -= this.win.shift()!;
    const budget = this.target * 1.03;
    const longest = Math.max(...this.win), n = this.win.length;
    this.ms = n > 1 ? (this.winSum - longest) / (n - 1) : dtMs;
    // The last quarter second alone says whether play is calm now (the window still holds the slow spell behind).
    const recent = this.win.slice(-8), nowMean = recent.reduce((a, b) => a + b, 0) / recent.length;
    if (nowMean <= budget) { if ((this.calmNow += dtMs / 1000) > 0.5) this.floorT = 0; } else this.calmNow = 0;
    this.sinceUp += dtMs / 1000;
    if (!this.enabled || this.winSum < 1500) return; // judge on at least 1.5 s of evidence
    if (this.ms > budget) {
      this.calm = 0;
      if ((this.miss += dtMs / 1000) > 0.5 && this.scale > this.min + 1e-3) {
        if (this.sinceUp < 3) this.wait = Math.min(60, this.wait * 2); // the last probe up did not hold
        this.set(this.scale - 0.1);
      } else if (this.scale <= this.min + 1e-3 && (this.floorT += dtMs / 1000) > 6) { this.floorT = 0; this.onFloor?.(); }
    } else {
      this.miss = Math.max(0, this.miss - dtMs / 1000); // a window edge dipping under the line does not wipe the evidence
      this.calm += dtMs / 1000;
      if (this.calm > this.wait && this.scale < 1 - 1e-3) { this.set(this.scale + 0.1); this.sinceUp = 0; }
    }
  }
  /** After a tier step: fresh evidence at the same scale (going back to full size would quadruple the pixels first). */
  reset(): void { this.win.length = 0; this.winSum = 0; this.floorT = 0; this.miss = this.calm = 0; this.wait = 4; }
  private set(s: number): void {
    this.scale = Math.round(Math.min(1, Math.max(this.min, s)) * 10) / 10;
    this.miss = this.calm = 0;
    this.win.length = 0; this.winSum = 0; // fresh evidence at the new size
    this.apply(this.scale);
  }
}

/** The tier this page is running (settings shows it beside the choice). */
export const runtime = { tier: 'high' as Tier, caps: { float32: true, half: true } as Caps };
/** Type for HDR render targets: half float where the GPU can render it, else 8-bit (banded, but a picture). */
export const hdrType = (): THREE.TextureDataType => (runtime.caps.half ? THREE.HalfFloatType : THREE.UnsignedByteType);
