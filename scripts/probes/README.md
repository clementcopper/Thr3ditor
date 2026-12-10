# Probes

Checks that drive the real app without a test framework. Written during the bug round of
2026-12-10; each one compares a build against another, so a fix is shown failing before and passing
after. None of them is wired into `pnpm` — run them by hand, one at a time.

## Compiler only (Node, about 4 s)

```bash
node scripts/probes/compiler-check.mjs "$PWD"          # exit 0 = all checks passed
node scripts/probes/compiler-check.mjs "$PWD" dump     # list node types, ports, defaults
node scripts/probes/make-test-project.mjs "$PWD" "$PWD/3D Assets/paket1-test.3dtr"
```

They load `src/graph-engine/*` through Vite's SSR loader (`server.ssrLoadModule`), so the real
compiler runs with its extension-less imports.

## Browser (headless Brave over CDP, 20–120 s each)

```bash
# after only
node scripts/probes/browser-undo.mjs "$PWD" "$PWD/3D Assets/paket1-test.3dtr" /tmp/probe-out "after=$PWD"

# before / after: a worktree of the commit to compare against, with the repo's node_modules linked in
git worktree add --detach /tmp/before HEAD && ln -s "$PWD/node_modules" /tmp/before/node_modules
node scripts/probes/browser-undo.mjs "$PWD" "$PWD/3D Assets/paket1-test.3dtr" /tmp/probe-out "before=/tmp/before" "after=$PWD"
rm /tmp/before/node_modules && git worktree remove --force /tmp/before
```

Arguments: repo root, test project (`make-test-project.mjs` writes it; `3D Assets/` is git-ignored),
output folder (the throwaway browser profile and screenshots go there — keep it outside the repo),
then one `label=dir` per build.

| Probe | Covers |
|---|---|
| `browser-cables-shader.mjs` | cable loops, one cable per input, PBR displacement compile, Time Speed animation |
| `browser-undo.mjs` | delete node, palette Mesh, gizmo drags, typing, ramp drag, empty step, open project |
| `browser-viewport-fixes.mjs` | texture swap, Area Light ports, slider Escape, Pattern sliders, env background, GLSL time |
| `browser-shader-gltf-path.mjs` | colour outputs in displacement, Shader Time modes, light → glTF target, path position, glTF clear |
| `browser-color-mode-replace.mjs` | Math → Color R/G/B 0–255 mode: cable swap, undo, cable delete, Color node delete (args: repo, outdir, builds — no project) |
| `browser-perf-measure.mjs` | measures only: noise texture with Time cable, allocations per frame, glTF cache (args: repo, project, outdir, scenarios `noise` `alloc` `gltf`) |
| `browser-noise-worker.mjs` | noise map and noise normal map pixel-identical across builds, Time cable smoothness (`SHORT=1`: one 3 s case, no pictures) |
| `lookahead-check.mjs` | Node only, no browser: Look-Ahead roll, step and distance to the drawn path on rotated circles/arcs (args: repo, builds) |
| `browser-gpu-memory.mjs` | scene updates per second, shader programs, textures and geometries in GPU memory |
| `browser-hidden-port-cables.mjs` | a mode switch removes the cables of hidden ports |
| `browser-transform-chain.mjs` | two Translate nodes: animated value and gizmo drag |
| `browser-color-icons.mjs` | node icons, colour control (hex, channel drag, outside change) |
| `browser-camera-gizmo.mjs` | camera gizmo drag, OrbitControls off during the drag, undo |
| `browser-shader-output-panel.mjs` | controls shown for a Shader Output node |

How they reach the app: each starts its own dev server through Vite's JS API (`fs.strict: false`, so
a worktree can use the linked `node_modules`), imports the live stores in the page
(`import('/src/store/graph-store.ts')`) and reads the Three scene through R3F's `_roots`, whose module
URL it takes from the served source of `Viewport3D.tsx`. Mouse and keys are real CDP input events.
The editor viewport starts maximized, so the camera view's canvas lies behind it and pixel checks
only see the editor.
