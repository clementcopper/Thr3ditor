// Paket 3 part two in the real app, headless Brave over CDP. One page reload per test = clean history.
// usage: node browser-probe2.mjs <repo-root> <project.3dtr> <outdir> <label=dir> [<label=dir> ...]
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const [repo, projectFile, outDir, ...builds] = process.argv.slice(2)
const BRAVE = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const t0 = Date.now()
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a)
mkdirSync(outDir, { recursive: true })
const badFile = join(outDir, 'not-a-project.3dtr')
writeFileSync(badFile, JSON.stringify({ foo: 1 }))
const { createServer } = await import(pathToFileURL(repo + '/node_modules/vite/dist/node/index.js').href)

const profile = mkdtempSync(join(outDir, 'brave-profile-'))
const brave = spawn(BRAVE, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--no-session-restore', '--hide-scrollbars', '--mute-audio', 'about:blank'], { stdio: 'ignore' })
let ws, msgId = 0
const pending = new Map()
let fileChooser = null
let consoleLog = []
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++msgId; pending.set(i, (m) => (m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result))); ws.send(JSON.stringify({ id: i, method, params })) })
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
  return r.result.value
}
const STORES = `const { useGraphStore } = await import('/src/store/graph-store.ts'); const { useEditorStore } = await import('/src/store/editor-store.ts'); const { useSceneStore } = await import('/src/store/scene-store.ts');`
const inPage = (body) => evaluate(`(async () => { ${STORES} ${body} })()`)
const state = () => inPage(`const g = useGraphStore.getState(); return { nodes: g.nodes.length, edges: g.edges.length, canUndo: g.canUndo, selected: useEditorStore.getState().selectedNodeId, meshes: useSceneStore.getState().scene.meshes.length }`)
const mouse = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra })
const click = async (x, y) => { await mouse('mouseMoved', x, y, { buttons: 0 }); await mouse('mousePressed', x, y); await sleep(40); await mouse('mouseReleased', x, y); await sleep(200) }
const rectOf = (selector) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, left: r.left, top: r.top } })()`)
const key = async (k, code, vk, modifiers = 0) => { await send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers, key: k, code, windowsVirtualKeyCode: vk }); await send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers, key: k, code, windowsVirtualKeyCode: vk }) }
const undo = async () => { await evaluate(`document.activeElement && document.activeElement.blur()`); await key('z', 'KeyZ', 90, 4); await sleep(450) }

const results = {}
let server = null, url = ''
const fresh = async () => {
  await send('Page.navigate', { url })
  for (let i = 0; i < 100; i++) { if (await evaluate(`document.querySelectorAll('.react-flow__node').length`).catch(() => 0) >= 6) break; await sleep(200) }
  await sleep(1200)
}
try {
  let port
  for (let i = 0; i < 100 && !port; i++) { try { port = Number(readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]) } catch { /* not yet */ } if (!port) await sleep(100) }
  if (!port) throw new Error('Brave did not open a debugging port within 10 s')
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json()
  ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP websocket failed')) })
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data)
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
    else if (m.method === 'Page.fileChooserOpened') fileChooser = m.params
    else if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning')) consoleLog.push(m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 1500))
  }
  await send('Page.enable'); await send('Runtime.enable'); await send('DOM.enable')
  await send('Page.setInterceptFileChooserDialog', { enabled: true })
  await send('Emulation.setDeviceMetricsOverride', { width: 1800, height: 1200, deviceScaleFactor: 1, mobile: false })

  let n = 0
  for (const spec of builds) {
    const [label, dir] = spec.split('=')
    const vitePort = 5206 + n++
    const R = (results[label] = {})
    log(`== ${label}: dev server for ${dir}`)
    server = await createServer({ root: dir, configFile: join(dir, 'vite.config.ts'), logLevel: 'silent', server: { host: '127.0.0.1', port: vitePort, strictPort: true, hmr: false, fs: { strict: false } } })
    await server.listen()
    url = `http://127.0.0.1:${vitePort}/`

    const THREE_SCENES = `const vsrc = await (await fetch('/src/components/viewport/Viewport3D.tsx')).text(); const fiberUrl = vsrc.match(/from\\s+"([^"]*react-three_fiber[^"]*)"/)[1]; const { _roots } = await import(fiberUrl); const scenes = [..._roots.values()].map((r) => r.store.getState().scene);`
    const shaderErrs = () => consoleLog.filter((l) => /Shader Error|undeclared identifier|no matching overloaded|field selection|cannot convert|VALIDATE_STATUS/i.test(l))
    const firstErr = () => { const all = shaderErrs().join(' '); const m = all.match(/ERROR: [^\n]{0,110}/); return m ? m[0].replace(/\s+/g, ' ') : '' }

    // --- 3a: Noise "Color" -> Component -> displacement (PBR)
    await fresh(); consoleLog = []
    await inPage(`
      const g = useGraphStore.getState()
      g.setNodes([...g.nodes, { id: 'sn', type: 'shader/noise', position: { x: -600, y: 0 }, data: {} }, { id: 'sc', type: 'shader/component', position: { x: -400, y: 0 }, data: {} }, { id: 'so', type: 'shader/output', position: { x: -200, y: 0 }, data: {} }])
      g.setEdges([...g.edges, { id: 'x1', source: 'sn', sourceHandle: 'color', target: 'sc', targetHandle: 'vec' }, { id: 'x2', source: 'sc', sourceHandle: 'value', target: 'so', targetHandle: 'displacement' }, { id: 'x3', source: 'so', sourceHandle: 'material', target: 'n2', targetHandle: 'shaderGraph' }])`)
    await sleep(2000)
    R.noiseColorDisp = { shaderErrors: shaderErrs().length, first: firstErr() }
    log(`${label} 3a noise Color -> Component -> displacement: shader errors ${R.noiseColorDisp.shaderErrors} ${R.noiseColorDisp.first}`)

    // --- 3b: Pattern "Color" -> Color (Mix) A -> value -> displacement (PBR)
    await fresh(); consoleLog = []
    await inPage(`
      const g = useGraphStore.getState()
      g.setNodes([...g.nodes, { id: 'sp', type: 'shader/pattern', position: { x: -600, y: 0 }, data: {} }, { id: 'sm', type: 'shader/color', position: { x: -400, y: 0 }, data: { colorMode: 1 } }, { id: 'so', type: 'shader/output', position: { x: -200, y: 0 }, data: {} }])
      g.setEdges([...g.edges, { id: 'x1', source: 'sp', sourceHandle: 'color', target: 'sm', targetHandle: 'colorA' }, { id: 'x2', source: 'sm', sourceHandle: 'value', target: 'so', targetHandle: 'displacement' }, { id: 'x3', source: 'so', sourceHandle: 'material', target: 'n2', targetHandle: 'shaderGraph' }])`)
    await sleep(2000)
    R.patternColorDisp = { shaderErrors: shaderErrs().length, first: firstErr() }
    log(`${label} 3b pattern Color -> Color Mix -> displacement: shader errors ${R.patternColorDisp.shaderErrors} ${R.patternColorDisp.first}`)

    // --- 12e: Shader Time mode in the displacement (vertex) code + fragment output per mode
    await fresh(); consoleLog = []
    R.timeMode = await evaluate(`(async () => {
      const { compileShaderGraph } = await import('/src/graph-engine/shader-graph-compiler.ts')
      const N = (id, type, data = {}) => ({ id, type, position: { x: 0, y: 0 }, data })
      const E = (s, sh, t, th) => ({ id: s + sh + t + th, source: s, sourceHandle: sh, target: t, targetHandle: th })
      const out = { vertexHasSine: null, fragmentByMode: [] }
      for (let mode = 0; mode < 8; mode++) {
        const sg = compileShaderGraph('o', [N('t', 'shader/time', { mode }), N('n', 'shader/noise'), N('o', 'shader/output')], [E('t', 'time', 'n', 'time'), E('n', 'value', 'o', 'displacement'), E('n', 'color', 'o', 'color')])
        out.fragmentByMode.push(sg.fragmentShader)
        if (mode === 2) out.vertexHasSine = /sin\\(_st_t\\d+ \\* 6\\.28318\\)/.test((sg.vertexShader ?? '') + (sg.vertexPreamble ?? ''))
      }
      return out
    })()`)
    log(`${label} 12e Shader Time (Sine) in displacement code: ${R.timeMode.vertexHasSine}`)
    // the same graph, live, must compile in WebGL for every mode
    let liveErrs = 0
    for (const mode of [2, 5, 7]) {
      await fresh(); consoleLog = []
      await inPage(`
        const g = useGraphStore.getState()
        g.setNodes([...g.nodes, { id: 'st', type: 'shader/time', position: { x: -800, y: 0 }, data: { mode: ${mode} } }, { id: 'sn', type: 'shader/noise', position: { x: -600, y: 0 }, data: {} }, { id: 'so', type: 'shader/output', position: { x: -200, y: 0 }, data: {} }])
        g.setEdges([...g.edges, { id: 'x0', source: 'st', sourceHandle: 'time', target: 'sn', targetHandle: 'time' }, { id: 'x2', source: 'sn', sourceHandle: 'value', target: 'so', targetHandle: 'displacement' }, { id: 'x3', source: 'so', sourceHandle: 'material', target: 'n2', targetHandle: 'shaderGraph' }])`)
      await sleep(1600)
      liveErrs += shaderErrs().length
    }
    R.timeModeLiveShaderErrors = liveErrs
    log(`${label} 12e live compile with Time modes 2/5/7 in displacement: shader errors ${liveErrs}`)

    // --- 12a: directional light aimed at a glTF object that sits at x = 4
    await fresh()
    await inPage(`
      const g = useGraphStore.getState()
      g.setNodes([...g.nodes.map((n) => n.id === 'n5' ? { ...n, data: { ...n.data, mode: 1, targetNodeId: 'gl' } } : n), { id: 'gl', type: 'object/gltf', position: { x: 300, y: 500 }, data: {} }, { id: 'gt', type: 'transform', position: { x: 500, y: 500 }, data: { mode: 0, tx: 4, ty: 0, tz: 0 } }])
      g.setEdges([...g.edges, { id: 'y1', source: 'gl', sourceHandle: 'mesh', target: 'gt', targetHandle: 'mesh' }, { id: 'y2', source: 'gt', sourceHandle: 'mesh', target: 'n4', targetHandle: 'mesh' }])`)
    await sleep(1500)
    R.lightTarget = await inPage(`${THREE_SCENES}
      const targets = []
      for (const sc of scenes) sc.traverse((o) => { if (o.isDirectionalLight) { o.target.updateMatrixWorld(); const p = o.target.getWorldPosition(o.position.clone()); targets.push([p.x, p.y, p.z].map((v) => +v.toFixed(2)).join(',')) } })
      return { gltfAt: useSceneStore.getState().scene.gltfObjects.map((o) => o.transform.position.join(',')), directionalLightTargets: targets }`)
    log(`${label} 12a light target on glTF at 4,0,0: ${JSON.stringify(R.lightTarget)}`)

    // --- 12b: Path behind a Translate (x = 3), nothing animated in the graph
    await fresh()
    await inPage(`
      const g = useGraphStore.getState()
      g.setNodes([...g.nodes, { id: 'pa', type: 'path', position: { x: 300, y: 500 }, data: {} }, { id: 'pt', type: 'transform', position: { x: 500, y: 500 }, data: { mode: 0, tx: 3, ty: 0, tz: 0 } }])
      g.setEdges([...g.edges, { id: 'z1', source: 'pa', sourceHandle: 'path', target: 'pt', targetHandle: 'path' }])`)
    await sleep(1200)
    R.pathPosition = await inPage(`return useSceneStore.getState().scene.paths.map((p) => p.position.join(','))`)
    log(`${label} 12b path behind Translate x=3, drawn at: ${JSON.stringify(R.pathPosition)}`)

    // --- 12c: clear the file of a glTF node
    await fresh()
    const countMeshes = () => inPage(`${THREE_SCENES} let n = 0; scenes[0].traverse((o) => { if (o.isMesh && o.visible) n++ }); return n`)
    await inPage(`
      const g = useGraphStore.getState()
      g.setNodes([...g.nodes, { id: 'gl', type: 'object/gltf', position: { x: 300, y: 500 }, data: {} }])
      g.setEdges([...g.edges, { id: 'y1', source: 'gl', sourceHandle: 'mesh', target: 'n4', targetHandle: 'mesh' }])`)
    await sleep(1000)
    const meshesNoFile = await countMeshes()
    await inPage(`
      const blob = await (await fetch('/@fs' + ${JSON.stringify(join(repo, '3D Assets/glTF/QuadSphere.glb')).replace(/ /g, '%20')})).blob()
      const dataUrl = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(blob) })
      window.__glb = dataUrl.length
      useGraphStore.getState().updateNodeData('gl', { glbFile: { name: 'QuadSphere.glb', dataUrl } })`)
    await sleep(2500)
    const meshesLoaded = await countMeshes()
    await inPage(`useGraphStore.getState().updateNodeData('gl', { glbFile: '' })`)
    await sleep(1200)
    const meshesCleared = await countMeshes()
    R.gltfClear = { glbChars: await evaluate('window.__glb'), meshesWithoutFile: meshesNoFile, meshesLoaded, meshesAfterClearing: meshesCleared }
    log(`${label} 12c glTF: meshes in scene without file ${meshesNoFile} -> loaded ${meshesLoaded} -> file cleared ${meshesCleared}`)

    await send('Page.navigate', { url: 'about:blank' })
    await server.close(); server = null
  }
  if (results.before && results.after) {
    const same = results.before.timeMode.fragmentByMode.map((f, k) => f === results.after.timeMode.fragmentByMode[k])
    log(`fragment shader identical before/after per Time mode 0-7: ${JSON.stringify(same)}`)
  }
  for (const r of Object.values(results)) if (r.timeMode) delete r.timeMode.fragmentByMode
  console.log('\nRESULTS ' + JSON.stringify(results, null, 1))
} catch (e) {
  console.log('PROBE ERROR', e.message)
  console.log('partial RESULTS ' + JSON.stringify(results, null, 1))
  process.exitCode = 2
} finally {
  try { if (server) await server.close() } catch { /* ignore */ }
  try { if (ws?.readyState === 1) await Promise.race([send('Browser.close'), sleep(2000)]) } catch { /* ignore */ }
  try { ws?.close() } catch { /* ignore */ }
  brave.kill()
  await sleep(400)
  try { rmSync(profile, { recursive: true, force: true }) } catch { /* ignore */ }
  log('browser closed')
}
process.exit(process.exitCode ?? 0)
