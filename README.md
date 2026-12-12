# Lumen

Lumen is a browser sidescroller about light. You start as a faint spark in a dead, dark world and end as a walking supernova. It is rendered in 2.5D with Three.js on WebGL2, with gameplay locked to a 2D plane, and every asset is generated in code: no image, model or audio files are loaded.

**Stack:** Three.js (WebGL2), pmndrs `postprocessing`, Rapier 2D (WASM) physics, TypeScript, Vite.

## Run it

```bash
npm install
npm run dev     # local dev server
npm run build   # type-check and build to dist/
```

## Controls

| Action | Keyboard | Gamepad |
|---|---|---|
| Move | Arrows or A / D | Left stick or D-pad |
| Jump (hold for higher) | Space, Up, W, Z or K | A |
| Attack | J or X | X |
| Flare Dash | Shift, C or L | RB or RT |
| Arc | Q, V or I | B or LB |
| Gravity Well | F, B or O | LT |
| Time Dilation | T, G or U | right stick click or D-pad up |
| Nova (hold, release) | R or N | left stick click or D-pad down |
| Interact (at a shrine) | E | Y |
| Pause | Esc | Start |
| Menus | Arrows or W / S, Enter or Space, Esc to go back | D-pad, A to select, B or Start to go back |

The bindings live in `src/game/input.ts` (BINDINGS); the in-game Controls screen reads the same table. Mouse and touch work on every menu, and a phone gets on-screen touch controls. Music starts on your first click, tap or key press (browsers block sound until then); a gamepad-only player needs one click or key press first.

## Live

https://aieatassam.github.io/lumen-game/

## Status

Early. Milestones 1 and 2 of 6 are done; the rest of the game is not built yet. The design source of truth is [BRIEF.md](BRIEF.md).

## License

Apache License 2.0. See [LICENSE](LICENSE).
