// Probe for Paket 1: runs the real graph-engine modules through Vite's SSR loader.
// usage: node probe-paket1.mjs <repo-root> [dump]
import { pathToFileURL } from 'node:url'

const root = process.argv[2]
const mode = process.argv[3] ?? 'run'
const { createServer } = await import(pathToFileURL(root + '/node_modules/vite/dist/node/index.js').href)
const server = await createServer({
  root,
  configFile: false,
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
})
const load = (p) => server.ssrLoadModule(p)

let failed = 0
const check = (name, ok, detail = '') => {
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

try {
  const { registerAllNodes } = await load('/src/graph-engine/register-all.ts')
  const { getNodeDef, getAllNodeDefs } = await load('/src/graph-engine/node-registry.ts')
  registerAllNodes()

  if (mode === 'dump') {
    for (const d of getAllNodeDefs()) {
      console.log(d.type, '| in:', d.inputs.map((p) => `${p.name}:${p.type}`).join(','), '| out:', d.outputs.map((p) => `${p.name}:${p.type}`).join(','))
    }
    for (const t of ['math', 'color', 'shader/math', 'shader/noise', 'shader/pattern', 'shader/output', 'material']) {
      console.log(t, JSON.stringify(getNodeDef(t)?.defaults))
    }
  } else {
    const { compileGraph } = await load('/src/graph-engine/compiler.ts')
    const { evaluateFloatPort } = await load('/src/graph-engine/evaluator.ts')
    const { compileShaderGraph } = await load('/src/graph-engine/shader-graph-compiler.ts')
    const rules = await load('/src/graph-engine/type-system.ts')

    const N = (id, type, data = {}) => ({ id, type, position: { x: 0, y: 0 }, data })
    const E = (source, sourceHandle, target, targetHandle) => ({ id: `e-${source}-${sourceHandle}-${target}-${targetHandle}`, source, sourceHandle, target, targetHandle })

    // --- 1. Cycle Math A <-> Math B feeding Color.r -> Material.color -> Mesh -> Scene Output
    const cycNodes = [
      N('geo', 'geometry'), N('mat', 'material'), N('mesh', 'object/mesh'), N('out', 'scene/output'),
      N('col', 'color'), N('a', 'math', { mode: 1 }), N('b', 'math', { mode: 1 }),
    ]
    const cycEdges = [
      E('geo', 'geometry', 'mesh', 'geometry'), E('mat', 'material', 'mesh', 'material'), E('mesh', 'mesh', 'out', 'mesh'),
      E('col', 'color', 'mat', 'color'), E('a', 'result', 'col', 'r'),
      E('b', 'result', 'a', 'a'), E('a', 'result', 'b', 'a'),
    ]
    let compileErr = null
    try { compileGraph(cycNodes, cycEdges) } catch (e) { compileErr = e }
    console.log(`INFO  compileGraph on a cyclic graph: ${compileErr ? compileErr.constructor.name + ': ' + compileErr.message : 'no error'}`)
    let evalErr = null
    try { evaluateFloatPort('a', 'result', cycNodes, cycEdges, { elapsed: 0, mouseX: 0, mouseY: 0, screenW: 1, screenH: 1 }, new Map()) } catch (e) { evalErr = e }
    console.log(`INFO  evaluateFloatPort on a cyclic graph: ${evalErr ? evalErr.constructor.name + ': ' + evalErr.message : 'no error'}`)

    // control: the same graph without the back edge compiles and yields one mesh
    const okScene = compileGraph(cycNodes, cycEdges.filter((e) => e.id !== 'e-a-result-b-a'))
    check('control: acyclic graph compiles to 1 mesh', okScene.meshes.length === 1, `meshes=${okScene.meshes.length}`)

    if (typeof rules.createsCycle === 'function') {
      const base = cycEdges.filter((e) => e.id !== 'e-a-result-b-a')
      check('createsCycle: a -> b closes the loop', rules.createsCycle(base, 'a', 'b') === true)
      check('createsCycle: node to itself', rules.createsCycle(base, 'a', 'a') === true)
      check('createsCycle: geo -> mesh is fine (control)', rules.createsCycle(base, 'geo', 'mesh') === false)
      check('createsCycle: long loop out -> geo would not exist, mesh -> geo does', rules.createsCycle(base, 'mesh', 'geo') === true)
      check('createsCycle: unrelated nodes (control)', rules.createsCycle(base, 'b', 'col') === false)
    } else {
      check('createsCycle exists in type-system.ts', false, 'not implemented')
    }

    if (typeof rules.connectEdge === 'function') {
      const base = [E('a', 'result', 'col', 'r'), E('mesh', 'mesh', 'out', 'mesh')]
      const r1 = rules.connectEdge(base, E('b', 'result', 'col', 'r'), 'float')
      check('connectEdge: float input keeps only the new cable', r1.filter((e) => e.target === 'col' && e.targetHandle === 'r').map((e) => e.source).join() === 'b', JSON.stringify(r1.map((e) => e.id)))
      const r2 = rules.connectEdge(base, E('mesh2', 'mesh', 'out', 'mesh'), 'mesh')
      check('connectEdge: Scene Output mesh keeps both cables', r2.filter((e) => e.target === 'out').length === 2)
      const r3 = rules.connectEdge(base, E('mesh', 'mesh', 'out', 'mesh'), 'mesh')
      check('connectEdge: identical cable is not added twice', r3.filter((e) => e.target === 'out').length === 1 && new Set(r3.map((e) => e.id)).size === r3.length)
      const r4 = rules.connectEdge(base, E('l2', 'light', 'out', 'light'), 'light')
      check('connectEdge: other inputs untouched', r4.length === 3)
    } else {
      check('connectEdge exists in type-system.ts', false, 'not implemented')
    }

    // --- 2. PBR displacement with Shader Math (Number) -> Noise.scale
    const sgNodes = [
      N('num', 'shader/math', { op: 9 }), N('noise', 'shader/noise'), N('sout', 'shader/output'),
    ]
    const sgEdges = [E('num', 'value', 'noise', 'scale'), E('noise', 'value', 'sout', 'displacement')]
    const sg = compileShaderGraph('sout', sgNodes, sgEdges)
    const pre = sg.vertexPreamble ?? ''
    const fnBody = (src, name) => {
      const start = src.indexOf(`float ${name}(`)
      if (start < 0) return null
      const open = src.indexOf('{', start)
      let depth = 0
      for (let k = open; k < src.length; k++) {
        if (src[k] === '{') depth++
        else if (src[k] === '}' && --depth === 0) return src.slice(open + 1, k)
      }
      return null
    }
    const undeclared = (body) => {
      const used = new Set(body.match(/\b_n\d+\b/g) ?? [])
      return [...used].filter((v) => !new RegExp(`\\b(float|vec2|vec3|vec4)\\s+${v}\\b`).test(body))
    }
    const uvBody = fnBody(pre, '_sg_disp_uv')
    check('shader: _sg_disp_uv() is emitted', uvBody !== null, `vertexPreamble ${pre.length} chars`)
    if (uvBody !== null) {
      const miss = undeclared(uvBody)
      check('shader: _sg_disp_uv() declares every node variable it uses', miss.length === 0, miss.length ? `undeclared: ${miss.join(', ')}` : '')
    }
    const dBody = fnBody(pre, '_sg_disp')
    if (dBody !== null) check('control: _sg_disp() declares every node variable it uses', undeclared(dBody).length === 0)

    // --- 3. Time Speed with a free time port must be uTime * timeSpeed
    const speedLines = (src) => src.split('\n').filter((l) => /_timeSpeed\b/.test(l) && !/^\s*uniform\b/.test(l))
    const allTimed = (lines) => lines.length > 0 && lines.every((l) => /uTime\s*\*\s*_u\d+_timeSpeed/.test(l))
    const nFrag = speedLines(sg.fragmentShader ?? sg.fragmentPBRBody ?? '')
    const allFrag = [sg.fragmentShader, sg.fragmentPBRBody, sg.fragmentPBR].filter(Boolean).join('\n')
    check('noise fragment: timeSpeed is multiplied by uTime', allTimed(speedLines(allFrag)), `${speedLines(allFrag).length} line(s), first: ${(speedLines(allFrag)[0] ?? nFrag[0] ?? '').trim().slice(0, 110)}`)
    const allVert = [sg.vertexShader, sg.vertexPreamble, sg.vertexBodyForPBR].filter(Boolean).join('\n')
    check('noise vertex: timeSpeed is multiplied by uTime', allTimed(speedLines(allVert)), `${speedLines(allVert).length} line(s), first: ${(speedLines(allVert)[0] ?? '').trim().slice(0, 110)}`)
    check('vertex code declares uTime', /uniform float uTime/.test(allVert))

    const pat = compileShaderGraph('po', [N('p', 'shader/pattern'), N('po', 'shader/output')], [E('p', 'color', 'po', 'color')])
    const patFrag = [pat.fragmentShader, pat.fragmentPBRBody, pat.fragmentPBR].filter(Boolean).join('\n')
    check('pattern fragment: timeSpeed is multiplied by uTime', allTimed(speedLines(patFrag)), `${speedLines(patFrag).length} line(s), first: ${(speedLines(patFrag)[0] ?? '').trim().slice(0, 110)}`)

    const dw = compileShaderGraph('do', [N('d', 'shader/domainwarp'), N('dn', 'shader/noise'), N('do', 'shader/output')], [E('d', 'warped', 'dn', 'position'), E('dn', 'color', 'do', 'color')])
    const dwFrag = [dw.fragmentShader, dw.fragmentPBRBody, dw.fragmentPBR].filter(Boolean).join('\n')
    const dwLines = speedLines(dwFrag).filter((l) => /_dw_|domain/i.test(l) || true)
    console.log(`INFO  domain-warp graph: ${dwLines.length} timeSpeed line(s), ${dwLines.filter((l) => /uTime\s*\*\s*_u\d+_timeSpeed/.test(l)).length} with uTime`)
  }
} catch (e) {
  failed++
  console.log('PROBE ERROR', e)
} finally {
  await server.close()
}
console.log(failed === 0 ? 'RESULT: all checks passed' : `RESULT: ${failed} check(s) failed`)
process.exit(failed === 0 ? 0 : 1)
