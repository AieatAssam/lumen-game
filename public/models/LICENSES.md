# Third-party models

## hero.glb

- Source: "Universal Animation Library" mannequin and clips by **Quaternius** — https://quaternius.com/packs/universalanimationlibrary.html
  (copy taken from https://github.com/pmndrs/ecctrl/blob/main/public/AnimationLibrary.glb, whose NOTICE credits Quaternius, CC0)
- Licence: **CC0 1.0 Universal** (public domain dedication) — https://creativecommons.org/publicdomain/zero/1.0/
- Changes: kept 10 clips, renamed Idle_Loop→idle, Walk_Loop→walk, Sprint_Loop→run, Jump_Start→jump, Jump_Loop→fall, Jump_Land→land,
  Sword_Attack→strike, Roll→dash, Crouch_Idle_Loop→wallslide, Hit_Chest→hurt; dropped scale and non-root translation tracks;
  resampled, quantized and meshopt-compressed with glTF-Transform. Materials are replaced in code (src/render/player.ts).

`hero-low.glb` is the same model for the Low tier, derived by `weld` + meshopt `simplify` (13.7k → 2.5k triangles), two joint influences per vertex and coarser animation resampling. Same licence.
