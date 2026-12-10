// Tearing a biome down in place (a biome change without navigation): every GPU resource its scenes, passes and
// physics hold is released, so the next biome starts from the same memory a fresh load would.
import * as THREE from 'three';
import type { EffectComposer } from 'postprocessing';

function disposeMaterial(m: THREE.Material, seen: Set<object>): void {
  if (seen.has(m)) return; seen.add(m);
  for (const v of Object.values(m)) if (v instanceof THREE.Texture && !v.userData.keep) v.dispose();
  const u = (m as THREE.ShaderMaterial).uniforms;
  if (u) for (const { value } of Object.values(u)) {
    if (value instanceof THREE.Texture) { if (!value.userData.keep) value.dispose(); }
    else if (Array.isArray(value)) for (const x of value) if (x instanceof THREE.Texture) x.dispose();
  }
  m.dispose();
}

export function disposeScene(root: THREE.Object3D, seen = new Set<object>()): void {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.geometry && !seen.has(mesh.geometry)) { seen.add(mesh.geometry); mesh.geometry.dispose(); }
    const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (mat) for (const m of Array.isArray(mat) ? mat : [mat]) disposeMaterial(m, seen);
    const light = o as THREE.DirectionalLight;
    if (light.shadow?.map) { light.shadow.map.dispose(); light.shadow.map = null as never; }
    if ((o as THREE.InstancedMesh).isInstancedMesh) (o as THREE.InstancedMesh).dispose();
    if ((o as THREE.SkinnedMesh).isSkinnedMesh) (o as THREE.SkinnedMesh).skeleton.dispose(); // its bone texture
  });
  const sc = root as THREE.Scene;
  if (sc.background instanceof THREE.Texture) sc.background.dispose();
  if (sc.environment instanceof THREE.Texture) sc.environment.dispose();
  (sc.userData?.envRT as THREE.WebGLRenderTarget | undefined)?.dispose();
}

/** GPU resources a biome's objects hold outside any scene (simulation targets, pass buffers, lookup textures): found
 * by walking their fields. A shared one disposed by mistake is only re-uploaded on its next use. */
function disposeDeep(v: unknown, seen: Set<object>, depth: number): void {
  if (!v || typeof v !== 'object' || seen.has(v) || depth < 0) return;
  if (v instanceof THREE.WebGLRenderer || v instanceof Node || v instanceof AudioNode) return;
  seen.add(v);
  if (v instanceof THREE.Texture && v.userData.keep) return;
  if (v instanceof THREE.WebGLRenderTarget || v instanceof THREE.Texture || v instanceof THREE.BufferGeometry) { v.dispose(); return; }
  if (v instanceof THREE.Material) { disposeMaterial(v, seen); return; }
  if (v instanceof THREE.Object3D) { disposeScene(v, seen); return; }
  if (ArrayBuffer.isView(v)) return;
  for (const x of Array.isArray(v) ? v : v instanceof Map ? [...v.values()] : Object.values(v)) disposeDeep(x, seen, depth - 1);
}

export function disposeBiome(o: { gpu: boolean; scenes: THREE.Object3D[]; composer?: EffectComposer; phys?: { free(): void }; holders: unknown[] }): void {
  o.phys?.free();
  if (!o.gpu) return; // a lost context took every GPU object with it: deleting them now only logs errors
  const seen = new Set<object>();
  for (const s of o.scenes) disposeScene(s, seen);
  for (const h of [...o.holders, o.composer?.passes]) if (h) disposeDeep(h, seen, 5); // before the composer forgets its passes
  o.composer?.dispose(); // every pass, its materials and render targets (postprocessing disposes a pass's own disposables)
}

/** A tier step: every material reachable from these roots lets go of its compiled programs (the material object stays
 * and recompiles on its next draw, for the new tier only), so the programs held match a fresh load of the tier. */
export function releasePrograms(roots: unknown[]): void {
  const seen = new Set<object>();
  const walk = (v: unknown, depth: number): void => {
    if (!v || typeof v !== 'object' || seen.has(v) || depth < 0) return;
    if (v instanceof THREE.WebGLRenderer || v instanceof Node || v instanceof AudioNode || ArrayBuffer.isView(v) || v instanceof THREE.Texture || v instanceof THREE.BufferGeometry || v instanceof THREE.WebGLRenderTarget) return;
    seen.add(v);
    if (v instanceof THREE.Material) { v.dispose(); return; }
    if (v instanceof THREE.Object3D) { v.traverse((o) => { const m = (o as THREE.Mesh).material; if (m) for (const x of Array.isArray(m) ? m : [m]) walk(x, 0); }); }
    for (const x of Array.isArray(v) ? v : v instanceof Map ? [...v.values()] : Object.values(v)) walk(x, depth - 1);
  };
  for (const r of roots) walk(r, 5);
}

/** The renderer's own shadow materials (WebGLShadowMap keeps its base depth and distance materials private): caught as
 * they are made, so a tier step releases their programs too. Call before the renderer is created. */
let shadowMats: WeakRef<THREE.Material>[] = []; // weak: a material dropped with its biome is not kept alive here
export function trackShadowMaterials(): void {
  for (const [C, k] of [[THREE.MeshDepthMaterial, 'isMeshDepthMaterial'], [THREE.MeshDistanceMaterial, 'isMeshDistanceMaterial']] as const) {
    Object.defineProperty(C.prototype, k, { configurable: true, get() { return undefined; }, set(this: THREE.Material, v: boolean) { Object.defineProperty(this, k, { value: v, writable: true }); shadowMats.push(new WeakRef(this)); } });
  }
}
export const releaseShadowPrograms = (): void => { shadowMats = shadowMats.filter((r) => { const m = r.deref(); m?.dispose(); return !!m; }); };
