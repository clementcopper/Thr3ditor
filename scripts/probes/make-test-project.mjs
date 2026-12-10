// Builds the Paket-1 test project and validates it against the real node registry and compiler.
// usage: node make-test-project.mjs <repo-root> <out-file>
import { pathToFileURL } from 'node:url'
import { writeFileSync } from 'node:fs'

const [root, outFile] = process.argv.slice(2)
const { createServer } = await import(pathToFileURL(root + '/node_modules/vite/dist/node/index.js').href)
const server = await createServer({ root, configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } })

const N = (id, type, x, y, data = {}) => ({ id, type, position: { x, y }, data })
const E = (source, sourceHandle, target, targetHandle) => ({ id: `e-${source}-${sourceHandle}-${target}-${targetHandle}`, source, sourceHandle, target, targetHandle })

const nodes = [
  // Row 1 — displaced sphere (tests 4 + 5)
  N('n1', 'shader/math', 0, 0, { op: 9, value: 3, label: 'Noise Scale (Number)' }),
  N('n2', 'shader/noise', 260, 0),
  N('n3', 'shader/output', 520, 0),
  N('n4', 'geometry', 520, 260, { mode: 1, sphereSegments: 96 }),
  N('n5', 'material', 780, 0),
  N('n6', 'object/mesh', 1040, 120, { label: 'Sphere' }),
  // Row 2 — second mesh into the same Scene Output input (test 3)
  N('n7', 'geometry', 520, 480),
  N('n8', 'material', 780, 480, { color: [0.9, 0.45, 0.1, 1] }),
  N('n9', 'object/mesh', 1040, 480, { positionX: 1.6, label: 'Box' }),
  N('n10', 'light', 1040, 700),
  N('n11', 'camera', 1040, 900),
  N('n12', 'scene/output', 1340, 400),
  // Row 3 — float chain for the loop and the one-cable tests (tests 1 + 2)
  N('n13', 'math', 0, 760, { mode: 0, numFloat: 1, label: 'Number C' }),
  N('n14', 'math', 0, 900, { mode: 0, numFloat: 2, label: 'Number D' }),
  N('n15', 'math', 260, 760, { mode: 1, label: 'Math A' }),
  N('n16', 'math', 520, 760, { mode: 1, label: 'Math B' }),
]
const edges = [
  E('n1', 'value', 'n2', 'scale'),
  E('n2', 'value', 'n3', 'displacement'),
  E('n2', 'color', 'n3', 'color'),
  E('n3', 'material', 'n5', 'shaderGraph'),
  E('n4', 'geometry', 'n6', 'geometry'),
  E('n5', 'material', 'n6', 'material'),
  E('n7', 'geometry', 'n9', 'geometry'),
  E('n8', 'material', 'n9', 'material'),
  E('n6', 'mesh', 'n12', 'mesh'),
  E('n9', 'mesh', 'n12', 'mesh'),
  E('n10', 'light', 'n12', 'light'),
  E('n11', 'camera', 'n12', 'camera'),
  E('n13', 'value', 'n15', 'a'),
  E('n15', 'result', 'n16', 'a'),
]

let bad = 0
const fail = (m) => { bad++; console.log('FAIL ', m) }
try {
  const { registerAllNodes } = await server.ssrLoadModule('/src/graph-engine/register-all.ts')
  const { getNodeDef } = await server.ssrLoadModule('/src/graph-engine/node-registry.ts')
  const { isVisible, canConnect, createsCycle } = await server.ssrLoadModule('/src/graph-engine/type-system.ts')
  const { compileGraph } = await server.ssrLoadModule('/src/graph-engine/compiler.ts')
  registerAllNodes()

  const byId = new Map(nodes.map((n) => [n.id, n]))
  for (const n of nodes) if (!getNodeDef(n.type)) fail(`unknown node type ${n.type}`)
  for (const e of edges) {
    const s = byId.get(e.source), t = byId.get(e.target)
    const sd = getNodeDef(s.type), td = getNodeDef(t.type)
    const data = (n, d) => (k) => ({ ...d.defaults, ...n.data })[k]
    const sp = sd.outputs.find((p) => p.name === e.sourceHandle && isVisible(p.visibleWhen, data(s, sd)))
    const tp = td.inputs.find((p) => p.name === e.targetHandle && isVisible(p.visibleWhen, data(t, td)))
    if (!sp) fail(`${e.id}: no visible output "${e.sourceHandle}" on ${s.type}`)
    if (!tp) fail(`${e.id}: no visible input "${e.targetHandle}" on ${t.type}`)
    if (sp && tp && !canConnect(sp.type, tp.type)) fail(`${e.id}: ${sp.type} cannot feed ${tp.type}`)
    if (createsCycle(edges.filter((x) => x !== e), e.source, e.target)) fail(`${e.id}: closes a loop`)
  }
  if (new Set(edges.map((e) => e.id)).size !== edges.length) fail('duplicate edge ids')

  const scene = compileGraph(nodes, edges)
  const sphere = scene.meshes.find((m) => m.id === 'n6')
  console.log(`INFO  compiled: meshes=${scene.meshes.length} lights=${scene.lights.length} camera=${scene.camera ? 'yes' : 'no'}`)
  if (scene.meshes.length !== 2) fail('expected 2 meshes')
  if (scene.lights.length !== 1) fail('expected 1 light')
  if (!scene.camera) fail('expected a camera')
  const sg = sphere && Object.values(sphere).find((v) => v && typeof v === 'object' && 'vertexPreamble' in v)
  if (!sg) fail('sphere has no PBR shader graph')
  else {
    console.log(`INFO  sphere shader graph: pbrMode=${sg.pbrMode} vertexPreamble=${sg.vertexPreamble.length} chars, has _sg_disp_uv=${sg.vertexPreamble.includes('_sg_disp_uv(')}`)
    if (!sg.pbrMode) fail('sphere shader graph is not in PBR mode')
  }
  console.log(`INFO  sphere geometry: ${sphere?.geometryType} ${JSON.stringify(sphere?.geometryProps)}`)

  if (bad === 0) {
    writeFileSync(outFile, JSON.stringify({ version: 1, nodes, edges }, null, 2))
    console.log(`WROTE ${outFile} (${nodes.length} nodes, ${edges.length} edges)`)
  }
} catch (e) { bad++; console.log('ERROR', e) } finally { await server.close() }
process.exit(bad === 0 ? 0 : 1)
