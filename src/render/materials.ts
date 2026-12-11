import * as THREE from 'three';
import { noiseGLSL } from '../shaders/noise.glsl';

export const RELIT_SLOTS = 8;
/** Contact shadows where no shadow maps run (low tier): the hero and nearby foes. */
export const BLOB_SLOTS = 6; // the hero and the five nearest foes

// Uniforms shared by every procedural material, so the world can change as the player relights it.
export const worldUniforms = {
  uSeedOffset: { value: new THREE.Vector3() },
  uTime: { value: 0 },
  uWetness: { value: 0.6 },
  uSoot: { value: 0.85 },
  uGlow: { value: 1.0 },
  uFar: { value: 0.0 }, // the caverns' far sheets set this to 1 (depth fade into the dark); everything else is 0
  uEmberColor: { value: new THREE.Color(1.0, 0.28, 0.04).multiplyScalar(6) },
  /** Relit landmarks near the camera: xyz the fire, w its strength 0..1 (0: unused). See render/relight.ts. */
  uRelit: { value: Array.from({ length: RELIT_SLOTS }, () => new THREE.Vector4()) },
  /** Drowned city: share of windows lit (rises with Luminance), and the sodium colour of lamps and warm windows. */
  uWindows: { value: 0.05 },
  uSodium: { value: new THREE.Color(1.0, 0.42, 0.08) },
  /** Lit street lamps near the camera (xyz the lamp head, w its intensity; 0: unused), for fog and rain. The real
   * PointLights that light surfaces are a pool in world/city.ts; this mirrors them. */
  uLamps: { value: Array.from({ length: 4 }, () => new THREE.Vector4()) },
  /** Colour a relit landmark throws on its surroundings (fire; the caverns' crystals ring cyan). */
  uRelitColor: { value: new THREE.Color(1.0, 0.5, 0.2) },
  /** Crystal caverns: the player's light focused through the crystals. xyz the light, w strength (0: off). */
  uCaustic: { value: new THREE.Vector4() },
  uCausticColor: { value: new THREE.Color(1, 1, 1) },
  /** The core: height of the molten sea (basalt glows hotter toward it). */
  uLavaY: { value: -9 },
  /** Low tier: xyz a figure's feet on the ground, w the shadow's radius (0: unused). The fog composite darkens there. */
  /** The hero's light: xyz its position, w its strength (rock faces near it take a faint warm rim). */
  uHero: { value: new THREE.Vector4() },
  /** The ground the hero last stood on (held through a jump): where the cliff under the ledge begins. */
  uLip: { value: 0 },
  uBlobs: { value: Array.from({ length: BLOB_SLOTS }, () => new THREE.Vector4()) },
};

/** Set before building a biome's materials: every procedural surface (not creatures or crystals) then receives the
 * player's caustics. Only the caverns turn it on, so the other biomes' shaders are unchanged. */
export const materialFlags = { caustics: false };

export type SurfaceKind = 'bark' | 'ash' | 'rock' | 'char' | 'asphalt' | 'facade' | 'metal' | 'lampGlass' | 'cave' | 'crystal' | 'slate' | 'wood' | 'basalt';

// Each surface writes height (for bump), albedo, roughness multiplier and emission from world position P and normal N.
const SURFACES: Record<SurfaceKind, string> = {
  // Wet asphalt and broken paving: cracked, patched, with standing puddles in the low spots (near mirrors) that rain
  // rings ripple. Vertical faces read as stained concrete kerbs.
  asphalt: /* glsl */ `
    float big = fbm(P * 0.16, 3);
    float mid = fbm(P * 1.3, 3);
    float fine = snoise(P * 13.0);
    float crack = pow(max(0.0, 1.0 - abs(snoise(P * 0.7 + 3.0))), 28.0) + pow(max(0.0, 1.0 - abs(snoise(P * 2.3 + 9.0))), 40.0) * 0.6;
    float patchy = smoothstep(0.25, 0.3, fbm(P * 0.35 + 17.0, 2));
    float up = smoothstep(0.55, 0.95, N.y);
    vec3 asph = mix(vec3(0.032, 0.034, 0.037), vec3(0.05, 0.05, 0.048), patchy) * (0.75 + 0.5 * mid) + 0.008 * fine;
    vec3 kerb = vec3(0.1, 0.1, 0.095) * (0.7 + 0.4 * mid) * (0.75 + 0.25 * fbm(vec3(P.x * 4.0, P.y * 0.3, P.z * 4.0), 2));
    vec3 base = mix(kerb, asph, up);
    float pud = smoothstep(0.02, 0.09, 0.08 * uWetness - big * 0.55 - mid * 0.12) * up;
    // Rain rings in the puddles: one drop per 0.35 m cell, each on its own clock.
    vec2 rc = P.xz * 2.8; vec2 ci = floor(rc); vec2 cf = fract(rc) - 0.5;
    float rh = fract(sin(dot(ci, vec2(127.1, 311.7))) * 43758.5453);
    float ph = fract(uTime * 0.9 + rh);
    float rr = length(cf - (vec2(fract(rh * 7.3), fract(rh * 3.1)) - 0.5) * 0.5);
    float ring = sin(rr * 70.0 - ph * 22.0) * exp(-rr * 9.0) * (1.0 - ph) * smoothstep(0.0, 0.05, ph);
    lH = (mid * 0.3 + fine * 0.05 - crack * 0.6) * (1.0 - pud) + ring * 0.25 * pud;
    lAlbedo = mix(base * (1.0 - 0.35 * uWetness), base * 0.25, pud) * (1.0 - 0.6 * crack);
    lRough = mix(mix(0.85, 0.32, uWetness * up), 0.035, pud);
  `,
  // Facades: stained, rain-streaked concrete and render on axis-aligned buildings whose x and z are on a 2.4 m grid,
  // floors 3.2 m. Recessed dark glass windows; a few lit (sodium or cold fluorescent), more as Luminance rises and
  // every window near a relit lamp. A waterline of grime and algae low down.
  facade: /* glsl */ `
    float n = fbm(P * 0.35, 4);
    float fine = snoise(P * 8.0);
    float streak = fbm(vec3(P.x * 2.6, P.y * 0.12, P.z * 2.6), 3);
    // Each block of the district has its own finish: grey concrete, soot-dark brick, pale render.
    float which = fbm(vec3(floor(vLWorld.x / 9.6), 3.0, floor(vLWorld.z / 7.2)) * 0.7, 2) * 0.5 + 0.5;
    vec3 tone = which < 0.4 ? vec3(0.11, 0.11, 0.105) : which < 0.62 ? vec3(0.1, 0.055, 0.04) : vec3(0.19, 0.18, 0.16);
    vec3 render = tone * (0.55 + 0.6 * smoothstep(-0.6, 0.7, n));
    render *= 0.65 + 0.35 * smoothstep(-0.6, 0.6, streak);
    render = mix(render, vec3(0.025, 0.04, 0.032), (1.0 - smoothstep(-1.4, 0.4, vLWorld.y)) * 0.85); // flood line and algae
    vec3 an = abs(N);
    float side = an.x > an.z ? 1.0 : 0.0;
    float u = side > 0.5 ? vLWorld.z : vLWorld.x;
    vec2 cell = vec2(u / 2.4, vLWorld.y / 3.2);
    vec2 cf = fract(cell), ci = floor(cell);
    vec2 fw = fwidth(cell) * 1.5;
    float facing = (1.0 - an.y) * step(0.5, vLWorld.y);
    vec2 lo = vec2(0.24, 0.26), hi = vec2(0.76, 0.8);
    vec2 inside = smoothstep(lo, lo + fw, cf) * (1.0 - smoothstep(hi - fw, hi, cf));
    float win = inside.x * inside.y * facing;
    vec2 lo2 = lo + vec2(0.035, 0.03), hi2 = hi - vec2(0.035, 0.03);
    vec2 in2 = smoothstep(lo2, lo2 + fw, cf) * (1.0 - smoothstep(hi2 - fw, hi2, cf));
    float pane = in2.x * in2.y * facing;
    float frame = win - pane;
    // Glazing bars wide enough to survive the depth of field: a centre mullion, a transom, a sash bar below it.
    float mull = pane * max(max(1.0 - smoothstep(0.022, 0.022 + fw.x, abs(cf.x - 0.5)), 1.0 - smoothstep(0.018, 0.018 + fw.y, abs(cf.y - 0.6))), 1.0 - smoothstep(0.012, 0.012 + fw.y, abs(cf.y - 0.42)));
    // Storey bands and pilasters in relief; grime running down from each sill.
    float band = (1.0 - smoothstep(0.0, 0.05 + fw.y, cf.y)) * facing;
    float pil = (1.0 - smoothstep(0.06, 0.06 + fw.x, min(cf.x, 1.0 - cf.x))) * facing;
    float grime = facing * step(lo.x, cf.x) * step(cf.x, hi.x) * (1.0 - smoothstep(lo.y - 0.25, lo.y, cf.y)) * (0.5 + 0.5 * streak);
    float h = fract(sin(dot(ci + vec2(floor(vLWorld.z / 7.0) * 3.1 + side * 17.0, 0.0), vec2(12.9898, 78.233))) * 43758.5453);
    float h2 = fract(h * 91.7), h3 = fract(h * 53.1);
    float broken = step(0.72, h3); // smashed panes: black holes into dead rooms
    vec3 toL; float rlw = relitAt(vLWorld, toL);
    float lit = step(h, uWindows) + step(h, 0.55) * smoothstep(0.2, 0.6, rlw);
    lit = min(lit, 1.0) * (0.85 + 0.15 * sin(uTime * (h2 > 0.93 ? 30.0 : 0.5) + h * 50.0)) * (1.0 - mull);
    vec3 lamp = h2 < 0.55 ? uSodium * vec3(1.0, 1.15, 1.4) * 0.8 : vec3(0.16, 0.3, 0.28);
    float roomDepth = 0.45 + 0.55 * smoothstep(0.25, 0.8, cf.y) * (0.6 + 0.4 * snoise(vec3(ci * 3.0, 1.0)));
    float blind = step(0.6, fract(h2 * 3.0)) * (1.0 - smoothstep(0.6, 0.62, cf.y - h * 0.3));
    // Recesses deeper and sills, cornice bands and pilasters in more relief: the windows sit in the wall, not painted on it.
    lH = n * 0.25 + fine * 0.04 - win * 1.6 + frame * 0.9 + mull * 0.6 + band * 0.9 + pil * 0.6 + grime * 0.12;
    vec3 wall = render * (1.0 - 0.45 * grime) * (1.0 + 0.25 * band);
    // Teal ambient fill in the shadowed facade: the lamps warm the lit faces, the sky and water cool the rest.
    wall += vec3(0.008, 0.024, 0.026) * (1.0 - smoothstep(0.1, 0.5, n)) * (1.0 - facing * 0.5);
    vec3 glassC = mix(vec3(0.012, 0.014, 0.016), vec3(0.002), broken);
    lAlbedo = mix(wall, mix(glassC, render * 0.7, frame + mull), win);
    lRough = mix(mix(0.9, 0.45, uWetness * smoothstep(-0.2, 0.6, streak)), mix(mix(0.05, 1.0, broken), 0.6, frame + mull), win);
    // A room behind the glass: lit brightest low (the lamp on a table), and in some a shelf or a cupboard in silhouette.
    float sy0 = (cf.y - lo.y) / max(hi.y - lo.y, 1e-3), sx0 = (cf.x - lo.x) / max(hi.x - lo.x, 1e-3);
    float shelf = step(0.45, fract(h * 7.0)) * max(1.0 - smoothstep(0.0, 0.03, abs(sy0 - 0.55)), 1.0 - smoothstep(0.0, 0.03, abs(sy0 - 0.3))) * step(0.15, sx0) * step(sx0, 0.55);
    float cupboard = step(0.7, fract(h * 13.0)) * step(0.62, sx0) * step(sy0, 0.7);
    float room = (1.25 - 0.6 * sy0) * (1.0 - 0.85 * max(shelf, cupboard));
    lEmit = lamp * lit * pane * (1.0 - broken * 0.6) * roomDepth * room * (1.0 - 0.75 * blind) * 1.1;
    lEmit += vec3(0.004, 0.016, 0.017) * pane * (1.0 - min(lit, 1.0)) * (1.0 - broken) * smoothstep(0.3, 0.8, cf.y); // dead glass holds the teal sky
    // Sills, lintels and hoods (the relief's horizontal faces): pale wet stone against the wall, so they catch the lamps'
    // and the hero's light as ledges; their undersides hold a little street-lamp warmth, their tops the teal sky.
    float ledge = smoothstep(0.6, 0.9, an.y) * step(0.5, vLWorld.y);
    lAlbedo = mix(lAlbedo, vec3(0.45, 0.42, 0.38) * (0.8 + 0.3 * n), ledge);
    lRough = mix(lRough, mix(0.6, 0.18, uWetness), ledge);
    lEmit += ledge * (N.y < 0.0 ? uSodium * 0.035 : vec3(0.01, 0.03, 0.032));
  `,
  // Rusted, rain-wet iron: lamp posts, cables, rails.
  metal: /* glsl */ `
    float n = fbm(P * 2.2, 3);
    float rust = smoothstep(0.05, 0.6, fbm(P * 0.8 + 5.0, 3) + 0.2 * n);
    lH = n * 0.25 + rust * 0.35;
    lAlbedo = mix(vec3(0.03, 0.033, 0.036), vec3(0.11, 0.048, 0.022), rust * 0.75);
    lRough = mix(0.32, 0.82, rust) * mix(1.0, 0.65, uWetness);
  `,
  // Street-lamp lens: dark glass until its lamp is relit, then sodium glow.
  lampGlass: /* glsl */ `
    vec3 toL; float rl = relitAt(vLWorld, toL);
    lAlbedo = vec3(0.02);
    lRough = 0.1;
    lEmit = uSodium * 14.0 * smoothstep(0.05, 0.5, rl) * (1.0 - smoothstep(0.2, 0.9, length(toL)));
  `,
  ash: /* glsl */ `
    float big = fbm(P * 0.18, 3);
    float mid = fbm(P * 1.4, 3); // solid 3D noise: no seams on a heightfield, a third of triplanar's cost
    float fine = snoise(P * 11.0);
    float chunks = smoothstep(0.55, 0.75, snoise(P * 4.0 + 5.0));
    lH = big * 0.5 + mid * 0.35 + chunks * 0.08;
    float up = smoothstep(0.35, 0.9, N.y);
    float cover = smoothstep(0.1, 0.55, mid + big * 0.6) * up;
    vec3 charcoal = vec3(0.028, 0.024, 0.021);
    vec3 ashC = vec3(0.13, 0.116, 0.1) * (0.8 + 0.2 * fine);
    lAlbedo = mix(charcoal * (0.7 + 0.6 * mid), ashC, cover * (1.0 - chunks));
    float wet = uWetness * (1.0 - smoothstep(-0.45, -0.1, big)) * (1.0 - cover);
    lAlbedo *= 1.0 - 0.55 * wet;
    lRough = mix(0.97, 0.22, wet);
    float e = smoothstep(0.9, 0.97, snoise(P * 1.7 + 13.0) * 0.5 + 0.5) * (1.0 - cover) * smoothstep(0.2, 0.6, fine * 0.5 + 0.5);
    lEmit = uEmberColor * e * uGlow * 0.35 * (1.0 - smoothstep(0.5, 3.0, vLWorld.z)); // no ember bokeh in the lower foreground
  `,
  bark: /* glsl */ `
    float n = fbm(P * vec3(5.0, 0.7, 5.0), 4);
    float c = 1.0 - abs(snoise(P * vec3(3.2, 0.45, 3.2)));
    float c2 = 1.0 - abs(snoise(P * vec3(1.3, 4.0, 1.3) + 7.0));
    float cracks = max(pow(c, 10.0), pow(c2, 14.0) * smoothstep(0.0, 0.5, n + 0.3));
    lH = n * 0.45 - cracks * 0.7 + triFbm(P * 9.0, N, 2) * 0.08;
    vec3 charred = vec3(0.022, 0.019, 0.017);
    vec3 grey = vec3(0.1, 0.09, 0.08);
    lAlbedo = mix(grey * (0.6 + 0.4 * n), charred, clamp(uSoot + 0.35 * n + 0.15, 0.0, 1.0));
    lAlbedo *= 1.0 - 0.6 * cracks;
    lRough = 0.9 - 0.35 * smoothstep(0.2, 0.7, n);
    float low = (1.0 - smoothstep(-0.5, 2.2, vLWorld.y));
    float patchy = smoothstep(0.4, 0.75, fbm(P * 0.35 + 3.0, 2));
    lEmit = uEmberColor * cracks * low * patchy * uGlow * (0.6 + 0.4 * snoise(P * 2.0));
  `,
  // Creature hide of ash and char: plates of soot-black with grey ash in the hollows, faint ember seams between
  // plates (uHeat), and a crumbling dissolve with hot edges (uDissolve). Sampled in rest space so it does not swim.
  char: /* glsl */ `
    float plates = fbm(P * 2.6, 3);
    float seam = pow(max(0.0, 1.0 - abs(snoise(P * vec3(5.0, 3.6, 5.0) + 3.0))), 60.0) * smoothstep(0.0, 0.6, snoise(P * 1.6 + 7.0)) * (0.4 + 0.6 * smoothstep(-0.3, 0.6, snoise(P * 9.0)));
    float fine = snoise(P * 14.0);
    lH = plates * 0.45 - seam * 0.7 + fine * 0.05;
    vec3 soot = vec3(0.018, 0.016, 0.015) * (0.8 + 0.4 * plates);
    vec3 ashC = vec3(0.11, 0.1, 0.09) * (0.8 + 0.2 * fine);
    lAlbedo = mix(soot, ashC, smoothstep(0.15, 0.6, -plates) * 0.7);
    lRough = 0.9 - 0.25 * smoothstep(0.2, 0.7, plates);
    float pulse = 0.65 + 0.35 * snoise(P * 1.5 + vec3(0.0, uTime * 0.6, 0.0));
    lEmit = uEmberColor * seam * uHeat * pulse;
    // A boss's rim: its edges catch a cold light (the silhouette reads against the dark without lifting the scene), and
    // the broad seams between its plates glow faintly in the same colour.
    // In view space: a moving body's vLWorld is its own local position (objectSpace), never comparable with the camera.
    float NoVr = abs(dot(normalize((viewMatrix * vec4(N, 0.0)).xyz), normalize(vViewPosition)));
    lEmit += uRim * (pow(1.0 - NoVr, 3.0) * 1.4 + 0.5 * (1.0 - smoothstep(0.0, 0.25, abs(plates))) * smoothstep(0.3, 0.8, 1.0 - NoVr));
    if (uDissolve > 0.0) {
      float dn = fbm(P * 4.0 + 11.0, 2) * 0.5 + 0.5 + (uDissolveY - P.y) * 0.8; // the top crumbles first
      if (dn < uDissolve) discard;
      lEmit += uEmberColor * 1.6 * (1.0 - smoothstep(uDissolve, uDissolve + 0.12, dn));
    }
  `,
  // Cave limestone: dark violet-grey, flowstone streaks running down the faces, strata, wet sheen, dust on what faces
  // up, and thin veins of crystal that glow faintly (more as the world relights).
  cave: /* glsl */ `
    float n = fbm(P * 0.45, 4);
    float d = snoise(P * 2.6);
    float flow = fbm(vec3(P.x * 1.8, P.y * 0.15, P.z * 1.8), 2);
    float strata = sin(P.y * 3.1 + n * 4.0) * 0.5 + 0.5;
    float side = 1.0 - abs(N.y);
    lH = n * 0.7 + d * 0.12 + flow * 0.3 * side + strata * 0.1;
    vec3 base = mix(vec3(0.022, 0.019, 0.032), vec3(0.11, 0.1, 0.125), smoothstep(-0.55, 0.7, n + 0.35 * flow));
    base *= 0.8 + 0.3 * strata * side;
    base = mix(base, vec3(0.15, 0.14, 0.16), smoothstep(0.6, 0.95, N.y) * smoothstep(-0.1, 0.5, d) * 0.6);
    float wet = uWetness * smoothstep(0.0, 0.5, flow + side * 0.45 - 0.2);
    lAlbedo = base * (1.0 - 0.45 * wet);
    lRough = mix(0.88, 0.12, wet);
    float vein = pow(max(0.0, 1.0 - abs(snoise(P * 2.1 + 31.0))), 90.0) * smoothstep(0.35, 0.75, snoise(P * 0.22 + 5.0));
    vec3 vc = mix(vec3(0.5, 0.22, 1.0), vec3(0.15, 0.8, 1.0), smoothstep(-0.3, 0.3, snoise(P * 0.07)));
    lAlbedo = mix(lAlbedo, vc * 0.25, vein * 0.6);
    lRough = mix(lRough, 0.1, vein);
    lEmit = vc * vein * uGlow * 0.12;
    lAlbedo = mix(lAlbedo, vec3(0.012, 0.01, 0.024), uFar * smoothstep(90.0, 340.0, length(vLWorld - cameraPosition)) * 0.5); // far rock falls into the cave's dark
  `,
  // Crystal: refraction of this frame's opaque copy through the facet (bent by the facet normal, absorbed with the
  // thickness behind it), split per channel (dispersion), a Fresnel rim, and internal glow: a cloudy core and veins.
  // Dormant crystals (uDormant 1) stay nearly dark until relit; a relit one rings: bright bands travel out from it.
  crystal: /* glsl */ `
    vec3 V = normalize(cameraPosition - vLWorld);
    float NoV = clamp(abs(dot(N, V)), 0.0, 1.0);
    float zone = fbm(vec3(vLWorld.x * 0.045, 1.0, vLWorld.z * 0.045), 2) * 0.5 + 0.5;
    vec3 tint = mix(vec3(0.62, 0.3, 1.0), vec3(0.22, 0.85, 1.0), smoothstep(0.35, 0.65, zone));
    vec3 nv = normalize((viewMatrix * vec4(N, 0.0)).xyz);
    vec4 sc = uProj * vec4(-vViewPosition, 1.0);
    vec2 suv = sc.xy / sc.w * 0.5 + 0.5;
    float thick = clamp(texture2D(tScene, suv).a - vViewPosition.z, 0.0, 4.0);
    vec2 off = nv.xy * (0.35 + 0.25 * thick) / max(vViewPosition.z, 1.0);
    vec3 refr = vec3(
      texture2D(tScene, clamp(suv + off * 0.8, vec2(0.001), vec2(0.999))).r,
      texture2D(tScene, clamp(suv + off, vec2(0.001), vec2(0.999))).g,
      texture2D(tScene, clamp(suv + off * 1.22, vec2(0.001), vec2(0.999))).b);
    vec3 absorb = mix(vec3(1.0), tint, 0.55) * exp(-thick * 0.35 * (1.0 - tint));
    float cloud = fbm(P * 1.4 + vec3(0.0, uTime * 0.04, 0.0), 3) * 0.5 + 0.5;
    float veins = pow(max(0.0, 1.0 - abs(snoise(P * vec3(2.2, 0.7, 2.2)))), 7.0);
    vec3 toL; float rl = relitAt(vLWorld, toL);
    float dl = length(toL);
    float ring = rl * (0.55 + 0.45 * sin(dl * 7.0 - uTime * 6.0)) ;
    float core = cloud * cloud * cloud * 2.5;
    float glow = mix(0.015 + 0.09 * uGlow, 0.003, uDormant) * (0.15 + core) + veins * mix(0.08 * uGlow, 0.008, uDormant);
    glow += rl * (1.6 * (0.4 + cloud) + 2.5 * veins) + ring * 1.2;
    // The hero's light caught inside: the crystal glows from within near the figure, through its body (face-on, not at
    // the rim), brightest in its cloudy core and veins. Dormant ones wake a little too.
    float hd = length(vLWorld - (uHero.xyz - vec3(0.0, 0.3, 0.0)));
    glow += exp(-hd * hd / 22.0) * NoV * (0.3 + 2.2 * core + 1.6 * veins) * mix(1.0, 0.45, uDormant);
    float F = 0.04 + 0.96 * pow(1.0 - NoV, 5.0);
    lAlbedo = tint * 0.02;
    lRough = 0.05;
    lH = 0.0;
    // Each facet its own brightness (hashed from its flat normal), lit a little from above: a crystal reads as a cut
    // prism at any distance, not a flat card of refracted haze.
    float facet = 0.45 + 0.9 * fract(sin(dot(floor(N * 3.0 + 0.5), vec3(12.9898, 78.233, 37.719))) * 43758.5453) + 0.35 * max(N.y, 0.0);
    lEmit = (refr * absorb * (1.0 - F) + tint * glow * (0.35 + 0.65 * pow(1.0 - NoV, 1.5))) * facet;
  `,
  // Storm-peak slate: dark blue-grey, layered and split along its bedding, wind-scoured streaks, with snow lying on
  // whatever faces up enough (drifted thicker in hollows, thinner on the windward lips) and rime on the steep faces.
  // Lightning (uFlash) briefly lifts the snow's sparkle.
  slate: /* glsl */ `
    float n = fbm(P * 0.5, 4);
    float bed = sin(P.y * 4.2 + n * 3.0 + P.x * 0.35) * 0.5 + 0.5;
    float d = snoise(P * 3.1);
    float side = 1.0 - abs(N.y);
    float scour = fbm(vec3(P.x * 0.25, P.y * 2.4, P.z * 0.25), 2);
    lH = n * 0.6 + bed * 0.22 * side + d * 0.1;
    vec3 rockC = mix(vec3(0.028, 0.032, 0.04), vec3(0.085, 0.09, 0.1), smoothstep(-0.5, 0.7, n + 0.3 * scour));
    rockC *= 0.8 + 0.3 * bed * side;
    float drift = fbm(P * 0.9 + 9.0, 3);
    float bands = fbm(vec3(P.x * 0.02, P.y * 0.06, P.z * 0.02), 3); // rock ribs and bands on the big faces
    float snow = smoothstep(0.45, 0.75, N.y + 0.22 * drift + 0.1 * d - 0.35 * smoothstep(0.0, 0.5, bands) * (1.0 - N.y));
    float rime = side * smoothstep(0.35, 0.8, scour + 0.3 * d) * 0.35;
    vec3 snowC = vec3(0.4, 0.43, 0.48) * (0.85 + 0.15 * snoise(P * 7.0));
    // Steep faces (the cliff under the play ledge): strata in lighter and darker beds, and snow caught along the shelves
    // where a bed juts, so the face reads as layered rock instead of one dark slab.
    float face = smoothstep(0.55, 0.9, side);
    // Cold bounce off the cloud sea below: the key light is behind the ledge, so without it the face is unlit black.
    float below = smoothstep(0.05, 0.6, uLip - vLWorld.y); // the cliff under the ledge (from just under the lip), not rocks standing on it
    // The bounce reaches any slope, not only the steep beds: the cliff's top metres lean back toward the ledge (side ~0.3).
    float wall = smoothstep(0.12, 0.45, side) * below;
    if (uHero.w > 0.0) { // uHero.w is 0 on the low tier: the beds and the hero's rim are skipped there, the bounce kept flat
      float strata = sin(P.y * 3.2 + n * 2.4 + P.x * 0.07);
      rockC = mix(rockC, vec3(0.075, 0.08, 0.095) * (0.55 + 0.9 * smoothstep(-0.4, 0.9, strata)) * (0.85 + 0.3 * d), max(face, wall)); // the cliff under the lip is bare banded rock at any slope
      float shelf = max(face, wall) * smoothstep(0.84, 0.96, strata) * smoothstep(-0.3, 0.4, drift + 0.2);
      snow = mix(max(max(snow, rime), shelf), shelf, wall); // snow only on the shelves under the lip: the ledge above stays the brightest ground
      // The hero's light grazing the face below it (a faint warm rim on the beds and shelves nearest the figure).
      float heroD = length(vLWorld - uHero.xyz);
      lEmit += vec3(1.0, 0.72, 0.45) * uHero.w * face * (0.25 + 0.75 * shelf + 0.4 * smoothstep(0.3, 0.9, strata)) * 0.5 * exp(-heroD * heroD / 40.0);
      lEmit += vec3(0.06, 0.08, 0.11) * wall * (0.25 + 0.75 * smoothstep(-0.3, 0.5, strata)) * (1.0 - 0.6 * snow); // a dim cool ambient, darker between the beds: the lit ledge stays the brightest ground
    } else {
      snow = max(snow, rime) * (1.0 - 0.8 * wall);
      lEmit += vec3(0.06, 0.08, 0.11) * wall * 0.6;
    }
    lAlbedo = mix(rockC, snowC, snow);
    float sparkle = pow(max(0.0, snoise(P * 38.0)), 12.0) * snow;
    lRough = mix(mix(0.8, 0.45, uWetness * side), 0.6 - 0.3 * sparkle, snow);
    lH += snow * (drift * 0.3 - 0.2);
    lEmit += vec3(0.7, 0.8, 1.0) * sparkle * 0.04;
  `,
  // The core's basalt and obsidian: black cooled rock in columns and flows, glassy obsidian patches (mirror-smooth,
  // so the molten light below shows in them), a crust cracked over still-hot rock: the cracks glow orange low down and
  // toward white-gold where they are hottest, more the nearer the molten sea (uLavaY) and with the world's glow.
  basalt: /* glsl */ `
    float n = fbm(P * 0.45, 4);
    float d = snoise(P * 2.7);
    float side = 1.0 - abs(N.y);
    // Columnar jointing on steep faces: vertical bands.
    float cols = abs(sin(P.x * 2.3 + n * 2.0) * sin(P.z * 2.3 + 1.3 + n * 2.0));
    lH = n * 0.6 + d * 0.12 + (1.0 - smoothstep(0.0, 0.12, cols)) * 0.25 * side;
    vec3 rockC = mix(vec3(0.008, 0.0075, 0.0075), vec3(0.03, 0.027, 0.025), smoothstep(-0.5, 0.7, n + 0.25 * d));
    float glass = smoothstep(0.25, 0.55, fbm(P * 0.3 + 21.0, 3)); // obsidian
    lAlbedo = mix(rockC, vec3(0.006, 0.0055, 0.006), glass);
    lRough = mix(0.82, 0.06, glass);
    // Cracks: the edges of a Voronoi tiling (cooling joints), warped a little, plus fine hairline splits.
    vec3 vp = P * vec3(0.8, 1.1, 0.8) + 0.35 * vec3(snoise(P * 0.7), snoise(P * 0.7 + 5.0), snoise(P * 0.7 + 9.0));
    vec3 vi = floor(vp), vf = fract(vp); float v1 = 8.0, v2 = 8.0;
    for (int a = -1; a <= 1; a++) for (int b = -1; b <= 1; b++) for (int c = -1; c <= 1; c++) {
      vec3 g = vec3(float(a), float(b), float(c));
      vec3 o = fract(sin(vec3(dot(vi + g, vec3(127.1, 311.7, 74.7)), dot(vi + g, vec3(269.5, 183.3, 246.1)), dot(vi + g, vec3(113.5, 271.9, 124.6)))) * 43758.5453);
      vec3 r = g + o - vf; float dd = dot(r, r);
      if (dd < v1) { v2 = v1; v1 = dd; } else if (dd < v2) v2 = dd;
    }
    float edge = sqrt(v2) - sqrt(v1);
    float crack = (1.0 - smoothstep(0.0, 0.07, edge)) * smoothstep(-0.4, 0.2, snoise(P * 0.35 + 2.0));
    crack = max(crack, pow(max(0.0, 1.0 - abs(snoise(P * 3.1 + 11.0))), 40.0) * 0.4) * (1.0 - glass * 0.7);
    float heat = exp(-max(0.0, P.y - uSeedOffset.y - uLavaY) * 0.22) + 0.1;
    float pulse = 0.75 + 0.25 * sin(uTime * 0.9 + n * 6.0);
    float t = clamp(heat * pulse * (0.7 + 0.6 * fbm(P * 0.2 + 3.0, 2)), 0.0, 1.4);
    vec3 hot = mix(vec3(1.0, 0.18, 0.02), vec3(1.0, 0.72, 0.32), smoothstep(0.6, 1.2, t));
    lH -= crack * 0.5;
    lAlbedo *= 1.0 - 0.7 * crack;
    lEmit = hot * crack * t * t * (0.6 + 0.8 * uGlow) * 1.4;
  `,
  // Weathered timber and rope: grey, split along the grain, frost in the cracks.
  wood: /* glsl */ `
    vec3 an = abs(N);
    float along = an.y > 0.6 ? P.z : P.x;
    float grain = fbm(vec3(along * 0.5, P.y * 9.0 + P.x * 9.0, P.z * 9.0), 3);
    float split = pow(max(0.0, 1.0 - abs(snoise(vec3(along * 0.8, P.y * 14.0, P.x * 14.0)))), 18.0);
    lH = grain * 0.3 - split * 0.5;
    lAlbedo = vec3(0.07, 0.062, 0.055) * (0.7 + 0.5 * grain) * (1.0 - 0.6 * split);
    lAlbedo = mix(lAlbedo, vec3(0.5, 0.54, 0.6), smoothstep(0.7, 0.95, N.y) * 0.6 + split * 0.3);
    lRough = 0.85;
  `,
  rock: /* glsl */ `
    float n = fbm(P * 0.55, 5);
    float d = triFbm(P * 3.2, N, 3);
    lH = n * 0.7 + d * 0.3;
    vec3 base = mix(vec3(0.045, 0.045, 0.05), vec3(0.13, 0.125, 0.12), smoothstep(-0.45, 0.6, n));
    float dust = smoothstep(0.55, 0.95, N.y) * smoothstep(-0.1, 0.4, d);
    base = mix(base, vec3(0.15, 0.145, 0.14), dust);
    float wet = uWetness * smoothstep(-0.15, 0.45, d + (1.0 - abs(N.y)) * 0.35) * (1.0 - dust);
    lAlbedo = base * (1.0 - 0.5 * wet);
    lRough = mix(0.85, 0.1, wet);
  `,
};

const HEADER = /* glsl */ `
${noiseGLSL}
uniform vec3 uSeedOffset;
uniform float uTime, uWetness, uSoot, uGlow, uBump, uFar;
uniform vec3 uEmberColor, uSodium;
uniform float uWindows;
uniform vec4 uRelit[${RELIT_SLOTS}];
uniform vec4 uHero;
uniform float uLip;
uniform vec3 uRelitColor;
uniform vec4 uCaustic;
uniform vec3 uCausticColor;
uniform float uLavaY;
varying vec3 vLWorld;
varying vec3 vLNormal;
// Triplanar FBM: three axis-aligned slices of the 3D noise blended by the normal.
float triFbm(vec3 p, vec3 n, int oct) {
  vec3 w = pow(abs(n), vec3(4.0)); w /= (w.x + w.y + w.z);
  return w.x * fbm(vec3(p.yz, 17.3), oct) + w.y * fbm(vec3(p.zx, 41.7), oct) + w.z * fbm(vec3(p.xy, 73.1), oct);
}
// The strongest relit fire reaching p (0..1) and the vector to it.
float relitAt(vec3 p, out vec3 toL) {
  float k = 0.0; toL = vec3(0.0, 1.0, 0.0);
  for (int i = 0; i < ${RELIT_SLOTS}; i++) {
    vec4 r = uRelit[i];
    if (r.w <= 0.0) continue;
    vec3 d = r.xyz - p;
    float f = r.w * (1.0 - smoothstep(1.5, 8.0, length(d)));
    if (f > k) { k = f; toL = d; }
  }
  return k;
}
`;

// After a relight the soot lifts, warm colour returns, moss and grass come back on surfaces that face up, and the
// fire lights its surroundings: a diffuse term from the fire point as emission (no real light per prop).
const RELIT = /* glsl */ `
  {
    vec3 toL; float rl = relitAt(vLWorld, toL);
    if (rl > 0.001) {
      vec3 lifted = lAlbedo * vec3(2.4, 1.9, 1.45) + vec3(0.035, 0.024, 0.014);
      float grow = smoothstep(0.5, 0.85, N.y) * smoothstep(-0.05, 0.35, fbm(P * 0.9 + 21.0, 2) + 0.25 * snoise(P * 6.0));
      vec3 green = vec3(0.05, 0.11, 0.025) * (0.75 + 0.5 * snoise(P * 9.0));
      lAlbedo = mix(lAlbedo, mix(lifted, green, grow * smoothstep(0.3, 0.9, rl)), rl);
      float dist = max(length(toL), 1.1); // the bowl itself is not lit white
      float face = 0.35 + 0.65 * max(0.0, dot(N, toL / max(dist, 1e-3)));
      lEmit += lAlbedo * uRelitColor * (7.0 * rl * face / (1.0 + dist * dist));
    }
  }
`;

// Caustics (the caverns): the player's light focused through the crystals, as a dispersed network of bright lines
// projected from the light. The pattern is a function of the direction from the light, so it sweeps across surfaces
// as the figure moves and grows as Luminance raises uCaustic.w.
const CAUSTIC = /* glsl */ `
  {
    vec3 cd = vLWorld - uCaustic.xyz;
    float cdist = length(cd);
    if (uCaustic.w > 0.0 && cdist < 11.0) {
      vec3 dir = cd / max(cdist, 1e-3);
      float facing = max(0.0, -dot(N, dir)) * 0.8 + 0.2;
      vec3 q = dir * 6.5 + vec3(0.0, uTime * 0.06, uTime * 0.045);
      // One value for all three channels: a per-channel split, through pow(.., 16), turned into rainbow stripes on
      // dark stone up close. The light's colour comes from uCausticColor.
      float a = max(0.0, 1.0 - abs(snoise(q))), b = max(0.0, 1.0 - abs(snoise(q * 1.9 + 4.1)));
      vec3 cc = vec3(pow(a, 16.0) * 1.8 + pow(b, 22.0) * 1.2);
      float fall = uCaustic.w * facing / (1.0 + cdist * cdist * 0.3) * (1.0 - smoothstep(3.5, 11.0, cdist));
      lEmit += (lAlbedo * 3.0 + 0.01) * cc * uCausticColor * fall;
    }
  }
`;

/** Per-material uniforms for 'char' (creatures): seam heat, dissolve amount and the height it starts from, spine bend. */
export interface CharUniforms { uHeat: { value: number }; uDissolve: { value: number }; uDissolveY: { value: number }; uBend: { value: number }; /** A boss's own rim (cold edge light; zero for every other char body). */ uRim?: { value: THREE.Color } }

/**
 * objectSpace: noise follows the mesh (moving creatures) instead of the world. char: this material's creature uniforms;
 * uBend bends the mesh's local x axis into an arc (a spine) in the vertex shader.
 */
export function proceduralMaterial(kind: SurfaceKind, bump = 0.02, params: THREE.MeshStandardMaterialParameters = {}, objectSpace = false, char?: CharUniforms, extra?: Record<string, { value: unknown }>): THREE.MeshStandardMaterial {
  const caustic = materialFlags.caustics && kind !== 'char' && kind !== 'crystal';
  const m = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0, ...params });
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, worldUniforms, { uBump: { value: bump } }, kind === 'char' ? { uRim: { value: new THREE.Color(0, 0, 0) } } : {}, char ?? {}, extra ?? {});
    if (char) shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uBend;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed.y -= uBend * transformed.x * transformed.x;');
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vLWorld;\nvarying vec3 vLNormal;`)
      .replace('#include <project_vertex>', /* glsl */ `#include <project_vertex>
        vec4 lw = vec4(transformed, 1.0);
        vec3 ln = objectNormal;
        #ifdef USE_INSTANCING
          lw = instanceMatrix * lw;
          ln = mat3(instanceMatrix) * ln;
        #endif
        vLWorld = ${objectSpace ? 'lw.xyz' : '(modelMatrix * lw).xyz'};
        vLNormal = normalize(mat3(modelMatrix) * ln);`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${HEADER}${kind === 'char' ? 'uniform float uHeat, uDissolve, uDissolveY;\nuniform vec3 uRim;' : ''}${kind === 'crystal' ? 'uniform sampler2D tScene;\nuniform mat4 uProj;\nuniform float uDormant;' : ''}`)
      .replace('#include <map_fragment>', /* glsl */ `
        vec3 P = vLWorld + uSeedOffset; vec3 N = normalize(vLNormal);
        float lH = 0.0; vec3 lAlbedo = vec3(0.5); float lRough = 1.0; vec3 lEmit = vec3(0.0);
        ${SURFACES[kind]}
        ${kind === 'char' || kind === 'crystal' ? '' : RELIT}
        ${caustic ? CAUSTIC : ''}
        diffuseColor.rgb *= lAlbedo;`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = roughness * lRough;')
      .replace('#include <normal_fragment_maps>', /* glsl */ `#include <normal_fragment_maps>
        {
          // Bump from the procedural height via screen derivatives (Mikkelsen surface gradient).
          vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition);
          float hx = dFdx(lH) * uBump, hy = dFdy(lH) * uBump;
          vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
          float det = dot(sx, r1) * faceDirection;
          vec3 grad = sign(det) * (hx * r1 + hy * r2);
          normal = normalize(abs(det) * normal - grad);
        }`)
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += lEmit;');
  };
  m.customProgramCacheKey = () => `lumen-${kind}-${objectSpace}-${!!char}-${caustic}`;
  return m;
}
