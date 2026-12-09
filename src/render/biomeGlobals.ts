// State shared by every biome (module-level uniforms, flags, the wind field, text style): captured once as a fresh
// document has it, and put back before each biome is built, so no biome inherits another's (caverns' caustics,
// the Core's rising wind and radiance text). Any new biome-global goes in GLOBALS, nowhere else.
import * as THREE from 'three';
import { worldUniforms, materialFlags } from './materials';
import { flashUniforms } from './storm';
import { clearWaterMats, waterUniforms } from './water';
import { wind } from './wind';
import { textBiome } from '../ui/fireText';

type Uniforms = Record<string, { value: unknown }>;
const UNIFORMS: Uniforms[] = [worldUniforms as unknown as Uniforms, flashUniforms as unknown as Uniforms, waterUniforms as unknown as Uniforms, wind.uniforms as unknown as Uniforms];
const PLAIN: Record<string, unknown>[] = [materialFlags, textBiome];

const copy = (v: unknown): unknown => Array.isArray(v) ? v.map(copy) : v && typeof (v as { clone?: unknown }).clone === 'function' ? (v as THREE.Vector3).clone() : v;
const put = (into: { value: unknown }, from: unknown): void => {
  const cur = into.value;
  if (Array.isArray(cur) && Array.isArray(from)) from.forEach((f, i) => { if (cur[i]?.copy) cur[i].copy(f); else cur[i] = f; });
  else if (cur && typeof (cur as { copy?: unknown }).copy === 'function' && from && typeof from === 'object') (cur as THREE.Vector3).copy(from as THREE.Vector3);
  else into.value = from;
};
const fresh = { u: UNIFORMS.map((u) => Object.fromEntries(Object.entries(u).map(([k, x]) => [k, copy(x.value)]))), p: PLAIN.map((o) => ({ ...o })), windTime: wind.time };

export function resetBiomeGlobals(): void {
  UNIFORMS.forEach((u, i) => { for (const [k, v] of Object.entries(fresh.u[i])) if (u[k]) put(u[k], v); });
  PLAIN.forEach((o, i) => { for (const k of Object.keys(o)) delete o[k]; Object.assign(o, fresh.p[i]); });
  wind.time = fresh.windTime;
  clearWaterMats(); // module registries of per-biome objects
}
