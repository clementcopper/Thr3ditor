// Camera Look-Ahead on rotated circle / arc paths, computed in Node (no browser, no GPU).
// Runs the real path-utils.ts through Vite's SSR loader and repeats CameraView.tsx's orientation math.
// Per path, one orbit in 720 steps:
//   roll    angle between the camera's up and the normal of the camera's own trajectory (spread = wobble)
//   step    rotation between two steps (on a circle it must be constant)
//   offPath distance between the camera and the drawn path (PathObject rotates with Three's Euler 'XYZ')
// usage: node lookahead-check.mjs <repo-root> <label=dir> [<label=dir> ...]   exit 1 if a roll spread > MAX_SPREAD_DEG
import { pathToFileURL } from 'node:url'

const MAX_SPREAD_DEG = 0.5
const STEPS = 720
const [repo, ...builds] = process.argv.slice(2)
const THREE = await import(pathToFileURL(repo + '/node_modules/three/build/three.module.js').href)
const { createServer } = await import(pathToFileURL(repo + '/node_modules/vite/dist/node/index.js').href)
const DEG = Math.PI / 180

const CASES = [
  ['circle', [0, 0, 0]], ['circle', [30, 0, 0]], ['circle', [0, 45, 0]], ['circle', [0, 0, 60]],
  ['circle', [30, 45, 0]], ['circle', [30, 45, 60]], ['arc', [30, 45, 0]],
]

let failed = false
for (const spec of builds) {
  const [label, dir] = spec.split('=')
  const server = await createServer({ root: dir, configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } })
  const { evaluatePathPosition, evaluatePathTangent } = await server.ssrLoadModule('/src/graph-engine/path-utils.ts')
  console.log(`== ${label}`)
  for (const [type, [rx, ry, rz]] of CASES) {
    const path = { id: 'p', pathType: type, position: [1, 0.5, -2], pathProps: { radius: 3, sweepAngle: 180, rotationX: rx, rotationY: ry, rotationZ: rz } }
    const flat = { ...path, position: [0, 0, 0], pathProps: { ...path.pathProps, rotationX: 0, rotationY: 0, rotationZ: 0 } }
    const drawnRot = new THREE.Euler(rx * DEG, ry * DEG, rz * DEG, 'XYZ')
    // CameraView.tsx: up = Y rotated by the path's Euler 'XYZ', lookAt along the tangent, sign continuity
    const qPath = new THREE.Quaternion().setFromEuler(drawnRot)
    const q = new THREE.Quaternion(), qPrev = new THREE.Quaternion(), m = new THREE.Matrix4()
    const center = new THREE.Vector3(...path.position)
    const rolls = [], steps = []
    let offPath = 0
    const span = type === 'arc' ? 0.98 : 1
    for (let i = 0; i <= STEPS; i++) {
      const t = type === 'arc' ? 0.01 + (i / STEPS) * span : i / STEPS
      const pos = new THREE.Vector3(...evaluatePathPosition(path, t))
      const tan = new THREE.Vector3(...evaluatePathTangent(path, t))
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(qPath)
      m.lookAt(new THREE.Vector3(), tan, up)
      q.setFromRotationMatrix(m)
      if (i > 0 && q.dot(qPrev) < 0) q.set(-q.x, -q.y, -q.z, -q.w)
      if (i > 0) steps.push(qPrev.angleTo(q) / DEG)
      qPrev.copy(q)
      // Normal of the camera's own trajectory at this point (circle/arc around `center`)
      const n = new THREE.Vector3().crossVectors(tan, pos.clone().sub(center)).normalize()
      const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(q)
      rolls.push(Math.acos(Math.max(-1, Math.min(1, Math.abs(camUp.dot(n))))) / DEG)
      const drawn = new THREE.Vector3(...evaluatePathPosition(flat, t)).applyEuler(drawnRot).add(center)
      offPath = Math.max(offPath, drawn.distanceTo(pos))
    }
    const spread = Math.max(...rolls) - Math.min(...rolls)
    const bad = spread > MAX_SPREAD_DEG
    if (bad) failed = true
    console.log(`${bad ? 'FAIL' : 'PASS'}  ${type.padEnd(6)} rot ${[rx, ry, rz].join('/').padEnd(9)} roll ${Math.min(...rolls).toFixed(2)}–${Math.max(...rolls).toFixed(2)}° (spread ${spread.toFixed(2)}°)  step ${Math.min(...steps).toFixed(3)}–${Math.max(...steps).toFixed(3)}°  offPath max ${offPath.toFixed(3)}`)
  }
  await server.close()
}
process.exit(failed ? 1 : 0)
