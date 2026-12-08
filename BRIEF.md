# Lumen: build brief

Source of truth for every session working on this repo. Read fully before starting.

## Goal and visual target

Build Lumen, a browser sidescroller whose selling point is how it looks: you start as a faint spark in a dead, dark world and end as a walking supernova. Every asset is generated in code. No image, model or audio files are loaded.

"Photorealistic" here means physically plausible light, not photographic assets. The frame should read like footage from a film camera:

- Light behaves correctly: HDR, energy-conserving materials, real shadows, light scattering in fog.
- The camera behaves like a camera: depth of field, motion blur, lens bloom, film grain, exposure adaptation.
- Motion has weight: nothing moves linearly, everything has inertia, overshoot and secondary motion.
- Nothing looks flat or vector-drawn. No outlines, no flat fills, no cartoon shapes.

The player character is a figure made of light inside a dark, cloth-like silhouette. This is deliberate: a procedural human would look uncanny, while an energy being can look real.

Priority order when trade-offs appear: visual quality, then feel of movement, then progression, then content volume.

## Stack

Use Three.js on WebGL2, with gameplay locked to a 2D plane (2.5D). PixiJS cannot hit the visual target. Do not write a custom engine or renderer.

| Concern | Choice |
|---|---|
| Renderer | Three.js WebGLRenderer (WebGL2), HDR render targets |
| Post-processing | pmndrs `postprocessing` library, plus custom passes where needed |
| Physics | Rapier 2D (WASM) for player, enemies and debris |
| Language and build | TypeScript, Vite, static output |
| Audio | Web Audio API, fully synthesised |
| Noise | Simplex and FBM in GLSL, shared shader chunk |
| State | Plain TypeScript classes, a small ECS only if it earns its place |

Pin the latest stable version of each dependency at project start and check its current docs before using an API. Do not rely on remembered API shapes.

## Rendering pipeline

Parallax comes from real depth, not from scrolling flat layers at different speeds. A perspective camera with a long focal length looks at geometry placed at 10 to 12 depth bands along Z.

| Band | Distance | Content |
|---|---|---|
| Foreground | In front of the player | Out-of-focus branches, cables, drifting ash |
| Play plane | Z = 0 | Player, enemies, collidable terrain |
| Near background | 5 to 30 m | Detailed props, lit by the player |
| Mid background | 30 to 300 m | Structures, cliffs, tree lines in fog |
| Far background | 300 m to 5 km | Mountains, megastructures, storm cells |
| Sky | Infinity | Procedural atmosphere, clouds, stars, aurora |

### Lighting

- Linear HDR workflow end to end, ACES or AgX tone mapping, auto exposure.
- The player is the main light source: a point light whose intensity, radius and colour temperature grow with power level.
- Shadow maps from the player light and one directional light (moon or sun).
- Volumetric fog with light shafts: ray-marched in a half-resolution pass, depth-aware upsample.
- Emissive particles contribute to bloom. Large effects (Nova, lightning) spawn short-lived real lights.
- Screen-space ambient occlusion and screen-space reflections on wet ground and water.

### Materials

- MeshStandardMaterial or MeshPhysicalMaterial extended via onBeforeCompile.
- Albedo, normal, roughness and height generated in shaders from FBM noise, triplanar mapped. Bake to textures at load if per-pixel cost is too high.
- Material set: wet rock, ash, rusted metal, bark, glass, crystal (transmission and dispersion), water.
- Wetness, soot and glow are parameters, so the world can change as the player relights it.

### Post-processing chain, in order

1. SSAO
2. Volumetric light composite
3. Depth of field, focused on the play plane
4. Per-object and camera motion blur
5. Heat distortion and shockwave refraction
6. Bloom with lens dirt
7. Tone mapping and colour grade per biome (LUT generated in code)
8. Chromatic aberration on impacts only, vignette, film grain

## Procedural content

Every level is generated from a seed, in chunks that stream in ahead of the camera and are disposed behind it. The same seed always gives the same level.

- Terrain: a 1D height function plus overhangs and caves on the play plane, extruded into a displaced mesh. Collision comes from the same function.
- Props: trees and roots from space colonisation or L-systems, rocks from displaced icospheres, ruins from a small grammar of beams, arches and slabs. Instanced.
- Vegetation and cloth: vertex-shader wind, reacting to the player and to shockwaves.
- Sky: analytic atmospheric scattering, ray-marched volumetric clouds at low resolution, stars, moon.
- Weather: rain with ground splashes and wet surfaces, ash fall, snow, lightning that lights every depth band.
- Water: Gerstner waves, reflections, refraction, foam where it meets terrain.

| Biome | Palette | Signature |
|---|---|---|
| Ash forest | Charcoal, ember orange | Falling ash, burnt trunks, embers that reignite |
| Drowned city | Teal, sodium yellow | Rain, flooded streets, reflections |
| Crystal caverns | Violet, cyan | Refraction, dispersion, caustics from the player's light |
| Storm peaks | Slate, electric white | Wind, snow, constant distant lightning |
| The core | Black, white-gold | Molten flows, heat haze, gravity distortions |

## Player, animation and powers

Animation is procedural, with no keyframe clips. The aim is motion with visible weight.

- A 2D skeleton driven by inverse kinematics: feet plant on the terrain, the spine leans into acceleration, arms counter-swing.
- Spring-damper dynamics on every joint for overshoot and settle. A simulated cloak and trailing ribbons (verlet) for secondary motion.
- Squash, anticipation and follow-through on jump, land, dash and hit.
- Enemies use the same system with different rigs: crawlers, flyers, and large multi-limb bosses.
- Controls: run, variable-height jump, wall slide, with coyote time and input buffering. Keyboard, gamepad and touch.

| Power | Unlock | Effect | Evolutions |
|---|---|---|---|
| Flare Dash | Biome 1 boss | Invulnerable streak of light, ignites what it passes | Longer, then chains 3 dashes |
| Arc | Biome 2 boss | Chain lightning between enemies | 3 jumps, 8 jumps, then forks |
| Gravity Well | Biome 3 boss | Pulls enemies and debris in, then detonates | Larger radius, then orbiting debris shield |
| Time Dilation | Biome 4 boss | World slows, player does not | Longer, then leaves damaging afterimages |
| Nova | Biome 5 midpoint | Full-screen burst | Faster charge, then leaves a burning field |

Power-ups (dropped in levels, last until the end of the level):

- Overcharge: double light radius and damage.
- Swarm: orbiting motes that auto-attack.
- Prism: every attack splits into three.
- Magnet: pickups fly to the player from across the screen.
- Phoenix: one free revive, with a shockwave.

Powers must combine: enemies held in a Gravity Well take Arc from each other, and Time Dilation freezes particles mid-air.

## Progression

Power level is one number, Luminance, and the whole renderer reads it. Getting stronger must be visible on screen without looking at a HUD.

- Collect: enemies and relit objects drop light motes. Motes raise Luminance and act as currency.
- Spend: at shrines between levels, on a small upgrade tree: damage, light radius, energy, cooldowns and the power evolutions above.
- See it: Luminance drives the player light's intensity and radius, trail length, particle emission rate, bloom strength and ambient colour saturation.
- Change the world: lit areas stay lit. Braziers, crystals and lamps reignite, plants regrow, colour returns. Backtracking shows the difference.
- Feel it: early enemies return later in swarms of 20 or more and die in one hit. New enemy types scale to the current tier.
- Finish: the last level is a power fantasy with everything unlocked, ending in a boss that is beaten by out-shining it.

A run through all 5 biomes should take 60 to 90 minutes. Progress saves to localStorage. New Game Plus keeps upgrades and raises enemy density.

## Particles and effects

Particles are simulated on the GPU, with state in float textures or transform feedback, and drawn instanced. Budget on the high tier: 200,000 live particles.

- Soft particles (depth fade), lit by scene lights, with motion-stretched sprites.
- Collision against the depth buffer so sparks bounce and embers settle on the ground.
- Curl-noise turbulence and a shared wind field that shockwaves push.
- Emitter types: embers, sparks, ash, smoke (lit, volumetric look), rain, snow, dust motes in light shafts, lightning bolts (procedural branching geometry), shockwave rings, debris chunks (Rapier bodies).
- Every hit gives: hit-stop of 40 to 80 ms, camera shake with trauma decay, a flash light, sparks and a refraction ripple.

Audio is synthesised to match: layered noise and oscillators per effect, a generative ambient bed per biome, and a music layer that adds voices as Luminance rises.

## Performance and deployment

Target 60 fps at 1080p on a mid-range laptop GPU, and 30 fps or better on a recent phone.

| Tier | Particles | Volumetrics | Shadows | Extras |
|---|---|---|---|---|
| High | 200,000 | Half resolution | 2 lights, 2048 px | SSR, motion blur, DoF |
| Medium | 60,000 | Quarter resolution | 1 light, 1024 px | DoF |
| Low | 15,000 | Analytic fog only | Blob shadows | Bloom only |

- Pick the starting tier from a short benchmark at load, then adjust resolution scale dynamically to hold frame rate.
- Fixed 60 Hz simulation step with render interpolation.
- Compile shaders and generate textures behind a loading screen, never mid-play.
- Pool everything. No allocations in the frame loop.
- A debug overlay (toggle with a key): frame time, draw calls, particle count, tier, seed.
- Deploy as a static site to GitHub Pages through a GitHub Actions workflow. Set the Vite base path for the repo.

## Milestones

Build in this order. Each milestone ends deployed and playable, and is checked by taking screenshots in a headless browser and looking at them.

1. **Look test.** One static ash-forest scene: all depth bands, player light, shadows, volumetric shafts, full post chain. No gameplay. Do not continue until this frame looks like a film still.
2. **Movement.** Player rig with IK and springs, cloak, run, jump, wall slide, camera follow, terrain collision.
3. **Particles and combat.** GPU particle system, one enemy type, basic attack, hit feedback, Flare Dash.
4. **Vertical slice.** Full ash-forest biome with streaming chunks, boss, motes, shrine, upgrade tree, relighting, audio.
5. **Remaining biomes and powers.** One biome, boss and power at a time, in the order listed.
6. **Polish.** Quality tiers, touch controls, save, New Game Plus, performance pass.

## Additions from the user (7 Dec 2026, after seeing Milestone 2)

These carry the same weight as the rest of the brief.

- **Levels must always be completable.** Procedural generation may never produce a section the player cannot pass with the abilities they have at that point: every gap, wall, ledge and cave must be within the player's actual jump, wall-jump and dash envelope (derived from the controller's constants, not guessed), and nothing may block the path or trap the player. Enforce it in the generator and prove it with an automated check that walks many seeds per biome and fails on any impassable or inescapable spot.
- **Animation quality.** The run must read as a natural, weighty gait at a believable speed (not a fast shuffle): cadence and stride length tied to ground speed so feet do not slide. The cloak must move like heavy cloth: no jitter, no popping, no stiff planks. Review animation in motion (frame sequences), not single stills.
- **The game explains itself.** A main menu (new game, continue, settings, controls), a pause menu, a controls screen for keyboard, gamepad and touch, and short contextual prompts in the first level that teach each action and each newly unlocked power when it is first needed. A new player must never have to guess what to do.
- **Atmospheric music.** A synthesised, generative ambient score from the first screen on (menu included), per biome, adding voices as Luminance rises. No audio files.
- **Fire and light typography.** All text (menu, HUD, prompts, overlays other than the debug overlay) is rendered as fire or light, generated in code: no font files or web-font downloads, so build the letterforms from a system font stack or procedural glyphs and render them with shader or filter effects. The style evolves with progression: faint ember script at low Luminance, living flame, then white-gold radiance, with an electric, lightning-like treatment in the storm biome and late game. Text must stay legible.

## Additions from the user (8 Dec 2026, on movement feel)

User feedback, verbatim: "jumping and sticking to walls is very awkward. animation for running looks funny like a robot in cartoon. make wall jump not require directional move".

- **Wall jump needs no direction.** Jump on or just off a wall always kicks away from it; a held direction only shades the arc. Chained wall jumps work with jump alone (wall coyote time and momentum carried through the input lock).
- **Walls do not fight the player.** The slide engages when falling against a wall and releases cleanly; the jump is snappy (faster fall than rise, variable height kept).
- **An organic run.** Pelvis bob and surge, torso pitch, soft knees with heel strike and toe-off, loose arm swing with elbow lag, a stable head, spring follow-through and slight stride-to-stride variation; cadence tied to ground speed with no foot slide.

## Additions from the user (8 Dec 2026, on validation, mobile and polish)

User words, verbatim: "i want you to run multiple iterations and try different playing through the game to validate it works fine. Also, ensure it works on mobiles properly too, since many consume content on mobile phones nowadays".

User words, verbatim: "Keep iterating and keep improving the system. This is very important to achieve max polish on".

- **Mobile is a first-class target.** Multi-touch controls for every action, portrait and landscape, safe areas, legible text, audio on first touch, pause when hidden, recovery from context loss, and a tier that holds 30 fps on phones.
- **Playthrough validation.** `npm run playtest` plays the real game through the real input layer with several play styles and seeds, from New Game to New Game Plus, and asserts no errors, softlocks, stuck states or unbounded growth.
- **A polish loop.** Capture, judge critically (motion in frame strips), fix the worst thing, repeat.

## Acceptance criteria

- No asset files in the repo beyond code and shaders.
- No custom engine: rendering through Three.js, physics through Rapier.
- Holds the frame-rate target on each tier with the debug overlay as evidence.
- A side-by-side screenshot of Luminance at minimum and maximum in the same spot shows an obvious difference.
- A fixed seed reproduces the same level.
- Works from the GitHub Pages URL in current Chrome, Firefox and Safari.
