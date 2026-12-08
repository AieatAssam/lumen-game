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
| Move | Arrows or A / D | D-pad or left stick |
| Jump (hold for higher) | Space, Up, W, Z or K | A |
| Pause | Esc | Start (or B) |
| Menus | Arrows or W / S, Enter or Space, Esc to go back | D-pad, A to select, B to go back |

Mouse works on every menu. Touch controls come later (Milestone 6). Music starts on your first click or key press (browsers block sound until then); a gamepad-only player needs one click or key press first.

## Live

https://aieatassam.github.io/lumen-game/

## Status

Early. Milestones 1 and 2 of 6 are done; the rest of the game is not built yet. The design source of truth is [BRIEF.md](BRIEF.md).

## License

Apache License 2.0. See [LICENSE](LICENSE).
