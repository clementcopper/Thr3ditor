---
paths:
  - "src/components/viewport/**"
  - "src/graph-engine/evaluator.ts"
  - "src/graph-engine/node-definitions/camera.ts"
---

# Viewport, camera, gizmos

Copied one-to-one from `LEARNINGS.md` § Viewport, Camera & Gizmos; the bullets there were already one-liners. New findings: bullet here **and** in `LEARNINGS.md`.

- `SceneRenderer` takes `editorShading` prop — only the editor viewport passes it, CameraView does not.
- TransformControls + OrbitControls: `makeDefault` on OrbitControls → disable via `useThree().controls.enabled`.
- Mesh gizmo without Transform node: auto-create and wire into graph chain on first drag.
- Path gizmo drag without downstream edge: fallback silently (no Transform auto-create). Connect path first.
- Camera/Light gizmo snap-back: also write to scene store directly on drag end, not just graph store.
- `renderOrder={999}` + `depthTest={false}` required for viewport icons to appear in front of meshes.
- Three.js `<color>` doesn't parse `oklch()` — use hex values for R3F Canvas backgrounds.
- Two separate R3F Canvas instances (not drei `<View>`) work cleanly with react-resizable-panels.
- CSS 3D ViewCube: sync via `useFrame` + OrbitControls `getPolarAngle`/`getAzimuthalAngle`; mutate DOM directly.
- CSS 3D cube face label bug: check labels first before changing transforms or rotation-sync sign.
- Persp↔Ortho camera preservation: watch `useThree(s => s.camera)` object reference change in `useEffect`.
- OrbitControls: disable damping in ortho (`enableDamping={projectionMode==='perspective'}`) — prevents drift.
- OrbitControls top/bottom: custom `camera.up` swaps orbit axes — use `up:[0,1,0]` + `[eps,±dist,0]` epsilon.
- Editor viewport lights: fixed ambient + directional (no scene lights) — CameraView uses scene lights.
- Wireframe mode: use `meshBasicMaterial` (no lighting), not `meshStandardMaterial + wireframe=true`.
- Origin indicator: `THREE.LineSegments` + `transparent:true` to render above drei `Grid` (queue order).
- Camera icon cone tip at group origin: `rotation=[PI/2,0,0]`, `position=[0,0,-height/2]`, `thetaStart=PI/4`.
- CameraView uses raw THREE.PerspectiveCamera (no drei) — all state set imperatively in useFrame.
- R3F PerspectiveCamera `rotation` prop overrides quaternion from useFrame — new array ref re-applies every render.
- Three.js `cam.quaternion._onChangeCallback` corrupts multi-step quaternion ops — use scratch quaternion + copy.
- Path rotation is Three's Euler 'XYZ' (matrix Rx·Ry·Rz) everywhere: `applyEulerXYZ`, PathObject, Look-Ahead up. The reverse order made Look-Ahead roll up to 44° on multi-axis rotated circles; `lookahead-check.mjs`.
- Look-ahead only in Free mode (mode=0) — Target mode always uses lookAt to target mesh.
- Live evaluator must NOT compute euler for pathLookAhead — only CameraPathLookAhead handles orientation.
- Circle path: DO NOT clamp pathProgress — `evaluatePathPosition` wraps via `((t % 1) + 1) % 1`.
- Circle path `t=0` starts at +Z axis (π/2 offset in `evaluatePathPosition`).
- Texture effect key carries the image (`dataUrlKey`), not only the node id — else a swapped image never reloads.
- Custom GLSL `uTime` reads `animation-store.elapsed`, never the R3F clock (ignores pause and scrubber).
- LiveEvaluator's early exit stays open for a Path behind Transform nodes — its position is set at runtime.
- A material or geometry from `useMemo` mounted via `<primitive>` needs `useDisposeOnChange` — R3F never frees primitives.
- LiveEvaluator sets `changed` only when a value differs — an unconditional flag re-rendered both viewports at 60 fps.
- Mesh textures are disposed on unmount via `loadedTexturesRef`; a new slot set frees the previous one.
- Transform chains: LiveEvaluator sums via `evaluateTransformChain`, never overwrites the compiled sum with one port value.
- Gizmo write-back adds the drag to the node's own value (`gizmoWriteBack`) — the world value double-counts other Transforms.
