# Lumen

![Lumen: a small figure of light stands in a dark, dead forest](docs/hero-forest.jpg)

<p align="center"><a href="https://aieatassam.github.io/lumen-game/"><strong>Play in your browser</strong></a></p>

Lumen is a 2.5D sidescroller about light. You are a small figure of light crossing five dark worlds, lighting the way and fighting what lives in the dark. It runs in the browser, with on-screen touch controls on a phone.

## The five worlds

**Forest.** Snow, dead trees and the first sparks of light.

![Forest: the hero walks a snowy ridge between bare trees](docs/hero-forest.jpg)

**Drowned City.** Rain-soaked streets and lit windows, where the lamps have gone out.

![Drowned City: the hero stands on a wet street under lit windows](docs/drowned-city.jpg)

**Caverns.** Crystal caves under the city, where crystals wake when the light reaches them.

![Caverns: the hero stands among glowing crystals under a stalactite roof](docs/caverns.jpg)

**Storm Peaks.** Wind, snow and beacons above the clouds.

![Storm Peaks: the hero stands on a snowy ledge in a gale, with snow blowing across the frame](docs/storm-peaks.jpg)

**Core.** The heart of the world, glowing and going out.

![Core: the hero stands on a lava-veined ledge under a glowing sky](docs/core.jpg)

## What you do

- **Move, jump and dash** through each world, with a Flare Dash that carries you through enemies.
- **Fight** with a light pulse, Arc chain lightning, a Gravity Well and Time Dilation.
- **Gather light**, and hold Nova to gather more and release it in a burst.
- **Spend it at shrines.**
- **Face five bosses**, one at the end of each world.

![A crystal boss in the Caverns, stunned, with the hero striking its exposed heart](docs/boss-caverns.jpg)

![Core: a cracked sphere of glowing light hangs in the sky above the hero](docs/boss-core.jpg)

## Controls

| Action | Keyboard | Gamepad |
|---|---|---|
| Move | Arrows or A / D | Left stick or D-pad |
| Jump (hold for higher) | Space, Up, W, Z or K | A |
| Attack | J or X | X |
| Flare Dash | Shift, C or L | RB or RT |
| Arc | Q, V or I | B or LB |
| Gravity Well | F, B or O | LT |
| Time Dilation | T, G or U | Right stick click or D-pad up |
| Nova (hold, release) | R or N | Left stick click or D-pad down |
| Interact (at a shrine) | E | Y |
| Pause | Esc | Start |
| Menus | Arrows or W / S, Enter or Space, Esc to go back | D-pad, A to select, B or Start to go back |

Touch: a phone shows on-screen controls. Music starts on your first click, tap or key press, because browsers block sound until then.

## Run it locally

```bash
npm install
npm run dev     # local dev server
npm run build   # type-check and build to dist/
```

The bindings live in `src/game/input.ts`, and the in-game Controls screen reads the same table.

## Built with

- [Three.js](https://threejs.org/) on WebGL2, with [pmndrs postprocessing](https://github.com/pmndrs/postprocessing) for the light
- [Rapier](https://rapier.rs/) 2D physics (WebAssembly)
- TypeScript and [Vite](https://vitejs.dev/)

Almost everything is generated in code. The one imported asset set is the hero's character model and animations by Quaternius, released under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/); see [public/models/LICENSES.md](public/models/LICENSES.md).

## License

Apache License 2.0. See [LICENSE](LICENSE). The design source of truth is [BRIEF.md](BRIEF.md).
