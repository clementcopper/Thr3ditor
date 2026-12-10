---
paths:
  - "src/graph-engine/shader-graph-compiler.ts"
  - "src/graph-engine/node-definitions/shader.ts"
  - "src/graph-engine/node-definitions/shader-graph.ts"
  - "src/graph-engine/node-definitions/texture.ts"
  - "src/graph-engine/node-definitions/material.ts"
---

# Shader graph and GLSL

Copied one-to-one from `LEARNINGS.md` § Shader Graph & GLSL; the bullets there were already one-liners. New findings: bullet here **and** in `LEARNINGS.md`.

- `customProgramCacheKey` must include `vertexPreamble` + `vertexBodyForPBR` — body alone reuses stale shaders.
- PBR displacement normals: 3-axis gradient sampling + project to tangential plane → `normalize(N - gradTan * scale)`.
- DO NOT use tangent-frame cross product for displacement normals — ring at `abs(N.y)=0.999`, pinch at poles.
- Silhouette fade (`smoothstep(0,0.8,|N·V|)`) creates circles at poles. Removed — accept minor jaggies.
- `shader/position` node → `vPosition` varying (object-space) — seamless 3D displacement without UV seams.
- `shader/colorramp` stops: positions + colors as uniforms → live update; recompile only on stop-count change.
- Domain warp IQ offsets: `(0,0,0)`, `(5.2,1.3,2.8)`, `(3.7,9.2,8.1)` for x/y/z fbm samples.
- Scan-line center: `radius − fract(t) × (radius×2)`. Use Multiply(−radius×2) + Add(radius) — Add is commutative.
- `shader/math` Lerp (op=7) needs T input port; Fract (op=8) is unary — else branch of binary/unary split.
- Displacement fold-bevel: deviation-based (`abs(center−avg6)`) hits ridge tips; gradient-based FAILS (0 at max).
- Bevel neighbour sampling: eps=0.15 in noise-space (post-scale), 6 samples (±x±y±z), 1-octave FBM.
- GLSL `if (uniform > threshold)` in vertex shader: zero-cost branch when uniform=0 — all warps same path.
- Shader Pattern aspect fix: `scaleY = scale / uAspect` → square cells; `scale` = columns, rows auto-adjust.
- Planned, not built: triplanar for sphere dots — sample XY/XZ/YZ, blend by `abs(normalize(pos))`; `vPosition` fallback.
- `timeSpeed` default 0 → no animation on existing nodes; `uTime * timeSpeed` fallback when time port free.
- Noise CanvasTexture: `wrapS = wrapT = RepeatWrapping` + tile at integer scale to eliminate UV seams.
- Texture Normal mode: input port named `source` (not `texture`) — avoids collision with output port name.
- Texture Normal `source` port: always visible + auto-switch to mode=2 in onConnect.
- Vertex pass: each node line goes into `vBody`, `vBodyFunc` and `vBodyUvFunc` — else PBR: undeclared identifier.
- Vertex pass registers `:color` in `vPortVar` for Noise and Pattern — else a float lands under a vec3 name.
- Shader Time modes: `shaderTimeLines()` is the one source for fragment and vertex pass.
