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
    const vitePort = 5210 + n++
    const R = (results[label] = {})
    log(`== ${label}: dev server for ${dir}`)
    server = await createServer({ root: dir, configFile: join(dir, 'vite.config.ts'), logLevel: 'silent', server: { host: '127.0.0.1', port: vitePort, strictPort: true, hmr: false, fs: { strict: false } } })
    await server.listen()
    url = `http://127.0.0.1:${vitePort}/`

    const GL = `const vsrc = await (await fetch('/src/components/viewport/Viewport3D.tsx')).text(); const fiberUrl = vsrc.match(/from\\s+"([^"]*react-three_fiber[^"]*)"/)[1]; const { _roots } = await import(fiberUrl); const infos = [..._roots.values()].map((r) => r.store.getState().gl.info);`
    const gpu = () => inPage(`${GL} return { programs: infos.reduce((a, i) => a + (i.programs?.length ?? 0), 0), textures: infos.reduce((a, i) => a + i.memory.textures, 0), geometries: infos.reduce((a, i) => a + i.memory.geometries, 0) }`)

    // --- 17: constant Number on a camera port — scene updates per second while paused
    await fresh()
    await inPage(`
      const g = useGraphStore.getState()
      g.setNodes([...g.nodes, { id: 'm1', type: 'math', position: { x: -300, y: 560 }, data: { mode: 0, numFloat: 50 } }])
      g.setEdges([...g.edges, { id: 'e-m1', source: 'm1', sourceHandle: 'value', target: 'n6', targetHandle: 'fov' }])`)
    await sleep(1500)
    R.sceneUpdatesPerSecond = await inPage(`let n = 0; const un = useSceneStore.subscribe(() => { n++ }); await new Promise((r) => setTimeout(r, 3000)); un(); return +(n / 3).toFixed(1)`)
    R.cameraFov = await inPage(`return useSceneStore.getState().scene.camera?.fov`)
    log(`${label} 17 Number 50 -> camera FOV, paused: scene updates per second ${R.sceneUpdatesPerSecond} (fov in scene ${R.cameraFov})`)

    // --- 18a: custom GLSL material, 10 code edits
    await fresh()
    await inPage(`
      const g = useGraphStore.getState()
      g.setNodes([...g.nodes, { id: 'gl', type: 'shader/glsl', position: { x: 0, y: 700 }, data: { fragCode: 'void main() { gl_FragColor = vec4(0.10, 0.5, 0.5, 1.0); }' } }])
      g.setEdges([...g.edges.filter((e) => !(e.target === 'n3' && e.targetHandle === 'material')), { id: 'e-gl', source: 'gl', sourceHandle: 'material', target: 'n3', targetHandle: 'material' }])`)
    await sleep(1500)
    const glsl0 = await gpu()
    for (let k = 1; k <= 10; k++) { await inPage(`useGraphStore.getState().updateNodeData('gl', { fragCode: 'void main() { gl_FragColor = vec4(0.${10 + k}, 0.5, 0.5, 1.0); }' })`); await sleep(350) }
    await sleep(600)
    const glsl1 = await gpu()
    R.glslEdits = { programsStart: glsl0.programs, programsAfter10Edits: glsl1.programs }
    log(`${label} 18a GLSL material, 10 code edits: programs ${glsl0.programs} -> ${glsl1.programs}`)

    // --- 18b: PBR shader graph, 10 topology changes (noise type)
    await fresh()
    await inPage(`
      const g = useGraphStore.getState()
      g.setNodes([...g.nodes, { id: 'sn', type: 'shader/noise', position: { x: -600, y: 0 }, data: {} }, { id: 'so', type: 'shader/output', position: { x: -200, y: 0 }, data: {} }])
      g.setEdges([...g.edges, { id: 'x1', source: 'sn', sourceHandle: 'color', target: 'so', targetHandle: 'color' }, { id: 'x2', source: 'sn', sourceHandle: 'value', target: 'so', targetHandle: 'displacement' }, { id: 'x3', source: 'so', sourceHandle: 'material', target: 'n2', targetHandle: 'shaderGraph' }])`)
    await sleep(1800)
    const pbr0 = await gpu()
    for (let k = 1; k <= 10; k++) { await inPage(`useGraphStore.getState().updateNodeData('sn', { noiseType: ${k % 4} })`); await sleep(450) }
    await sleep(600)
    const pbr1 = await gpu()
    R.pbrChanges = { programsStart: pbr0.programs, programsAfter10Changes: pbr1.programs, shaderErrors: consoleLog.filter((l) => /Shader Error/.test(l)).length }
    log(`${label} 18b PBR shader graph, 10 noise-type changes: programs ${pbr0.programs} -> ${pbr1.programs}`)

    // --- 18c: delete a mesh that carries an image texture
    await fresh()
    const texBase = await gpu()
    await inPage(`
      const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d'); x.fillStyle = '#ff0000'; x.fillRect(0, 0, 64, 64)
      const g = useGraphStore.getState()
      g.setNodes([...g.nodes, { id: 't1', type: 'texture', position: { x: -300, y: 200 }, data: { mode: 0, imageFile: { name: 'red.png', dataUrl: c.toDataURL('image/png') } } }])
      g.setEdges([...g.edges, { id: 'e-t1', source: 't1', sourceHandle: 'texture', target: 'n2', targetHandle: 'map' }])`)
    await sleep(1500)
    const texOn = await gpu()
    await inPage(`useGraphStore.getState().removeNode('n3')`)
    await sleep(1200)
    const texOff = await gpu()
    R.textureOnDelete = { texturesBefore: texBase.textures, withTexturedMesh: texOn.textures, afterDeletingMesh: texOff.textures }
    log(`${label} 18c textures in GPU memory: none ${texBase.textures} -> textured mesh ${texOn.textures} -> mesh deleted ${texOff.textures}`)

    // --- 18d: glTF model loaded, then file cleared
    await fresh()
    await inPage(`
      const g = useGraphStore.getState()
      g.setNodes([...g.nodes, { id: 'gl', type: 'object/gltf', position: { x: 300, y: 500 }, data: {} }])
      g.setEdges([...g.edges, { id: 'y1', source: 'gl', sourceHandle: 'mesh', target: 'n4', targetHandle: 'mesh' }])`)
    await sleep(1000)
    const g0 = await gpu()
    await inPage(`
      const blob = await (await fetch('/@fs' + ${JSON.stringify(join(repo, '3D Assets/glTF/QuadSphere.glb')).replace(/ /g, '%20')})).blob()
      const dataUrl = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(blob) })
      useGraphStore.getState().updateNodeData('gl', { glbFile: { name: 'QuadSphere.glb', dataUrl } })`)
    await sleep(2500)
    const g1 = await gpu()
    await inPage(`useGraphStore.getState().removeNode('gl')`)
    await sleep(1200)
    const g2 = await gpu()
    R.gltfMemory = { geometries: `${g0.geometries} -> ${g1.geometries} -> ${g2.geometries}`, textures: `${g0.textures} -> ${g1.textures} -> ${g2.textures}` }
    log(`${label} 18d glTF node (no file -> loaded -> node deleted): geometries ${R.gltfMemory.geometries}, textures ${R.gltfMemory.textures}`)

    await send('Page.navigate', { url: 'about:blank' })
    await server.close(); server = null
  }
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
