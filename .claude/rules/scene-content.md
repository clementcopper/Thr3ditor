---
paths:
  - "src/components/viewport/SceneRenderer.tsx"
  - "src/graph-engine/compiler.ts"
  - "src/graph-engine/gltf-expand.ts"
  - "src/graph-engine/node-definitions/light.ts"
  - "src/graph-engine/node-definitions/geometry.ts"
  - "src/graph-engine/node-definitions/scene.ts"
  - "src/graph-engine/node-definitions/object.ts"
---

# Lights, environment, geometry, glTF

Copied one-to-one from `LEARNINGS.md` § Lights & Environment, § Geometry, § glTF; the bullets there were already one-liners. New findings: bullet here **and** in `LEARNINGS.md`.

## Lights & environment

- Light nodes: unified `positionX/Y/Z` for both Directional and Point — `ptPositionX/Y/Z` removed.
- `RectAreaLight` needs `RectAreaLightUniformsLib.init()` once at module level; no shadow support.
- Area Light editor visual: custom LineSegments + Line (RectAreaLightHelper has unwanted BackSide mesh).
- HDR IBL: `RGBELoader` + `PMREMGenerator.fromEquirectangular()` → `scene.environment`; `environmentIntensity` (r163+).
- `EnvironmentLoader` background: use `showEnvBgRef` (ref, not closure) to avoid stale value in cleanup.
- `EnvironmentLoader` clears `scene.background` only while it is the env texture — `<color>` attaches before effects.
- Light port names differ from compiled props (`areaWidth` → `width`): map via `LIGHT_PORT_TO_PROP` in LiveEvaluator.
- Light target lookup covers `scene.meshes` and `scene.gltfObjects` — the Target picker offers both.

## Geometry

- Geometry node: one `Segments` slider per type; secondary segs auto-computed in `normalizeGeoProps`.
- Quad Sphere: BoxGeometry → toNonIndexed() → inflate → lat/lon UV + seam fix. No mergeVertices (breaks UVs).
- IcosahedronGeometry `detail` is linear: triangles = 20×(detail+1)². detail=80 ≈ 256-seg sphere. Max 256.
- Sphere pole UV fix (pole vertex u = avg neighbors) creates holes — non-indexed geometry displaces per triangle.
- Quad-Cylinder caps need CCW winding: top `(center, ring[i+1], ring[i])`, bottom `(center, ring[i], ring[i+1])`.
- Quad-Capsule: `L = length/radius`, `totalYSegs = 2*capSegs + round(capSegs*L)`; transforms equal at y=±L/2.
- `createQuadTorus`: ring in XY-plane (Z-axis), `toNonIndexed()` + longitude and latitude seam fix.
- Vertex displacement needs geo density ≥ noise feature size ×5. Silhouette jaggies are a WebGL limit.

## glTF

- `FileControl`: `param.accept?.includes('gltf')` controls folder button visibility.
- glTF bbox centering: compute raw bbox BEFORE `groupRef.current.add(scene)` — parent matrices skew it otherwise.
- `computeVertexNormals()` destroys UV seams on glTF — only toggle `flatShading = false/true` + `needsUpdate`.
- glTF texture UV fix: store `flipY: false` in node data → compiler → SceneRenderer. Don't pre-flip canvas.
- `geometry/gltf-mesh` index: `gltf-expand.ts` and `loadGltfGeometries` both traverse depth-first — indices match.
- gltfGeometryCache: module-level Map with in-flight Promise dedup via `gltfGeometryLoading` Map.
- MeshObject clones BufferGeometry from cache (nodes stay independent); disposes clone on cleanup.
- glTF Expand: store `matrixWorld` (16 floats) in gltf-mesh node data → `geo.applyMatrix4()` on clone.
- glTF Expand transparency: `MeshPhysicalMaterial.transmission > 0` → `transparent: true, opacity: 1 - transmission`.
- Multi-file glTF Expand: `extraFiles` through node data → compiler → geometrySource → loadGltfGeometries manager.
- GltfObject: a cleared file removes `loadedRef` from the group — the node stays compiled without a file.
- A glTF scene taken off screen (replaced, cleared, unmounted) goes through `disposeObject3D`.
