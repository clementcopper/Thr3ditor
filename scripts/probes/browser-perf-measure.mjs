// Measures three open performance points in the real app (headless Brave over CDP), changes nothing.
//  1 noise:   Texture (noise mode) on a material, with and without Time → Texture.scale
//  2 alloc:   test project + camera path, animation playing: GC share of CPU, allocation rate, top sites
//  3 gltf:    glTF Expand geometry node, four files one after the other, then deleted: heap kept
// usage: node browser-perf-measure.mjs <repo-root> <project.3dtr> <outdir> [<scenario> ...]   (default: all)
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, mkdirSync } from 'node:fs'
import { join, basename } from 'node:path'
import { pathToFileURL } from 'node:url'

// Thresholds: a point counts as "has an effect" above these (plan of 2026-12-10)
const NOISE_P95_FACTOR = 1.5      // p95 frame gap with Time cable vs without
const NOISE_CPU_SHARE = 0.10      // share of busy CPU in noise generation + upload
const GC_CPU_SHARE = 0.02         // garbage collector share of busy CPU
const ALLOC_SITE_KBS = 100        // one allocation site in a frame loop, KB per second
const WINDOW_MS = 8000

const [repo, projectFile, outDir, ...only] = process.argv.slice(2)
const want = (s) => only.length === 0 || only.includes(s)
const BRAVE = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const t0 = Date.now()
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a)
mkdirSync(outDir, { recursive: true })
const project = JSON.parse(readFileSync(projectFile, 'utf8'))
const { createServer } = await import(pathToFileURL(repo + '/node_modules/vite/dist/node/index.js').href)

const profile = mkdtempSync(join(outDir, 'brave-profile-'))
const brave = spawn(BRAVE, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--no-session-restore', '--hide-scrollbars', '--mute-audio', 'about:blank'], { stdio: 'ignore' })
let ws, msgId = 0
const pending = new Map()
let consoleLog = []
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++msgId; pending.set(i, (m) => (m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result))); ws.send(JSON.stringify({ id: i, method, params })) })
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
  return r.result.value
}
const STORES = `const { useGraphStore } = await import('/src/store/graph-store.ts'); const { useAnimationStore } = await import('/src/store/animation-store.ts'); const { useSceneStore } = await import('/src/store/scene-store.ts');`
const inPage = (body) => evaluate(`(async () => { ${STORES} ${body} })()`)
const GL = `const vsrc = await (await fetch('/src/components/viewport/Viewport3D.tsx')).text(); const fiberUrl = vsrc.match(/from\\s+"([^"]*react-three_fiber[^"]*)"/)[1]; const { _roots } = await import(fiberUrl); const infos = [..._roots.values()].map((r) => r.store.getState().gl.info);`
const gpu = () => inPage(`${GL} return { textures: infos.reduce((a, i) => a + i.memory.textures, 0), geometries: infos.reduce((a, i) => a + i.memory.geometries, 0) }`)

let url = ''
const fresh = async () => {
  await send('Page.navigate', { url })
  for (let i = 0; i < 100; i++) { if (await evaluate(`document.querySelectorAll('.react-flow__node').length`).catch(() => 0) >= 3) break; await sleep(200) }
  await sleep(1200)
}

// Frame gaps from requestAnimationFrame over the window, plus a CPU profile of the same window
const pct = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))] }
const measureWindow = async (fnNames) => {
  await send('Profiler.setSamplingInterval', { interval: 1000 })
  await send('Profiler.start')
  const gaps = await evaluate(`new Promise((res) => { const g = []; let last = performance.now(); const end = last + ${WINDOW_MS}; const f = (t) => { g.push(t - last); last = t; if (t < end) requestAnimationFrame(f); else res(g) }; requestAnimationFrame(f) })`)
  const { profile: prof } = await send('Profiler.stop')
  const parent = new Map()
  for (const nd of prof.nodes) for (const c of nd.children ?? []) parent.set(c, nd.id)
  const byId = new Map(prof.nodes.map((nd) => [nd.id, nd]))
  let busy = 0, gc = 0, target = 0
  const dts = prof.timeDeltas
  prof.samples.forEach((id, i) => {
    const dt = dts[i + 1] ?? dts[i] ?? 0
    const name = byId.get(id).callFrame.functionName
    if (name === '(idle)' || name === '(program)') return
    busy += dt
    if (name === '(garbage collector)') gc += dt
    for (let cur = id; cur !== undefined; cur = parent.get(cur)) { if (fnNames.includes(byId.get(cur).callFrame.functionName)) { target += dt; break } }
  })
  return {
    frames: gaps.length, medianMs: +pct(gaps, 0.5).toFixed(1), p95Ms: +pct(gaps, 0.95).toFixed(1), over33: gaps.filter((g) => g > 33).length,
    busyShare: +(busy / (prof.endTime - prof.startTime)).toFixed(3), gcShareOfBusy: busy ? +(gc / busy).toFixed(3) : 0, targetShareOfBusy: busy ? +(target / busy).toFixed(3) : 0,
  }
}

const results = {}
let server = null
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
    else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') consoleLog.push(m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300))
  }
  await send('Page.enable'); await send('Runtime.enable'); await send('Profiler.enable'); await send('HeapProfiler.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 1800, height: 1200, deviceScaleFactor: 1, mobile: false })

  server = await createServer({ root: repo, configFile: join(repo, 'vite.config.ts'), logLevel: 'silent', server: { host: '127.0.0.1', port: 5230, strictPort: true, hmr: false, fs: { strict: false } } })
  await server.listen()
  url = 'http://127.0.0.1:5230/'
  await fresh()
  const defaults = await inPage(`return useGraphStore.getState().nodes.map((n) => n.id + ':' + n.type)`)
  log('default project:', defaults.join(' '))
  const idOf = (type) => defaults.find((d) => d.endsWith(':' + type))?.split(':')[0]
  const MAT = idOf('material'), MESH = idOf('object/mesh')
  if (!MAT || !MESH) throw new Error('default project has no material or mesh node')

  // ---------------- 1: noise texture ----------------
  if (want('noise')) {
    const R = (results.noise = {})
    const NOISE_FNS = ['generateNoiseCanvas', 'canvasToNormalMap', 'uploadTexture', 'texImage2D']
    for (const [label, res, cable] of [['A 256 no cable', 256, false], ['B 256 Time->scale', 256, true], ['B 512 Time->scale', 512, true]]) {
      await fresh()
      await inPage(`
        const g = useGraphStore.getState()
        g.setNodes([...g.nodes, { id: 'tx', type: 'texture', position: { x: -400, y: 300 }, data: { mode: 1, resolution: ${res}, scale: 4 } }, { id: 'tm', type: 'time', position: { x: -700, y: 300 }, data: { mode: 0, speed: 1, amplitude: 1, offset: 4 } }])
        g.setEdges([...g.edges, { id: 'e-tx', source: 'tx', sourceHandle: 'texture', target: '${MAT}', targetHandle: 'map' }${cable ? `, { id: 'e-tm', source: 'tm', sourceHandle: 'value', target: 'tx', targetHandle: 'scale' }` : ''}])
        useAnimationStore.getState().play()`)
      await sleep(1500)
      const w = await measureWindow(NOISE_FNS)
      R[label] = w
      log(`noise ${label}: ${JSON.stringify(R[label])}`)
    }
    const a = R['A 256 no cable'], b = R['B 256 Time->scale'], c = R['B 512 Time->scale']
    // Control: noise functions must show up in the profile with the cable and not without it
    R.control = b.targetShareOfBusy > 0 && a.targetShareOfBusy === 0 ? 'ok' : 'BROKEN: noise functions not seen in the profile'
    R.effect = (b.p95Ms > a.p95Ms * NOISE_P95_FACTOR || b.targetShareOfBusy > NOISE_CPU_SHARE || c.p95Ms > a.p95Ms * NOISE_P95_FACTOR || c.targetShareOfBusy > NOISE_CPU_SHARE)
    log(`noise: control ${R.control}, effect ${R.effect}`)
  }

  // ---------------- 2: allocations per frame ----------------
  if (want('alloc')) {
    const R = (results.alloc = {})
    await fresh()
    await inPage(`
      const project = ${JSON.stringify(project)}
      useGraphStore.setState({ nodes: project.nodes, edges: project.edges })
      await new Promise((r) => setTimeout(r, 800))
      const g = useGraphStore.getState()
      const cam = g.nodes.find((n) => n.type === 'camera')
      if (cam) { g.setNodes([...g.nodes, { id: 'pp', type: 'path', position: { x: -600, y: 900 }, data: {} }]); g.setEdges([...g.edges, { id: 'e-pp', source: 'pp', sourceHandle: 'path', target: cam.id, targetHandle: 'path' }]) }
      useAnimationStore.getState().play()`)
    await sleep(1500)
    R.window = await measureWindow([])
    await send('HeapProfiler.startSampling', { samplingInterval: 16384, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true })
    await sleep(WINDOW_MS)
    const { profile: hp } = await send('HeapProfiler.stopSampling')
    const sites = new Map()
    let total = 0
    const walk = (nd) => {
      const cf = nd.callFrame
      const key = `${cf.functionName || '(anonymous)'} ${basename(cf.url || '')}:${cf.lineNumber + 1}`
      const self = nd.selfSize ?? 0
      total += self
      if (self) sites.set(key, (sites.get(key) ?? 0) + self)
      for (const c of nd.children ?? []) walk(c)
    }
    walk(hp.head)
    const sec = WINDOW_MS / 1000
    R.allocKBs = +(total / 1024 / sec).toFixed(0)
    R.topSites = [...sites.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => `${k}  ${(v / 1024 / sec).toFixed(0)} KB/s`)
    const VIEWPORT = /SceneRenderer|CameraView|Viewport3D|evaluator|path-utils/
    R.viewportSites = [...sites.entries()].filter(([k]) => VIEWPORT.test(k)).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${k}  ${(v / 1024 / sec).toFixed(0)} KB/s`)
    R.viewportKBs = +([...sites.entries()].filter(([k]) => VIEWPORT.test(k)).reduce((x, [, v]) => x + v, 0) / 1024 / sec).toFixed(0)
    R.control = total > 0 ? 'ok' : 'BROKEN: heap sampling saw no allocation'
    R.effect = R.window.gcShareOfBusy > GC_CPU_SHARE || [...sites.entries()].some(([k, v]) => VIEWPORT.test(k) && v / 1024 / sec > ALLOC_SITE_KBS)
    log(`alloc: ${JSON.stringify(R.window)} | ${R.allocKBs} KB/s total | control ${R.control}, effect ${R.effect}`)
    R.topSites.forEach((s) => log('   ', s))
    log(`alloc: viewport/evaluator files together ${R.viewportKBs} KB/s`)
    R.viewportSites.forEach((s) => log('    vp', s))
  }

  // ---------------- 3: glTF geometry cache ----------------
  if (want('gltf')) {
    const R = (results.gltf = { steps: [] })
    await fresh()
    const heap = async () => { await send('HeapProfiler.collectGarbage'); await sleep(300); await send('HeapProfiler.collectGarbage'); const h = await send('Runtime.getHeapUsage'); return +(h.usedSize / 1048576).toFixed(1) }
    // mesh's geometry input moves to a glTF Expand geometry node
    await inPage(`
      const g = useGraphStore.getState()
      g.setNodes([...g.nodes, { id: 'gg', type: 'geometry/gltf-mesh', position: { x: -400, y: 300 }, data: { meshIndex: 0, matrixWorld: [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1] } }])
      g.setEdges([...g.edges.filter((e) => !(e.target === '${MESH}' && e.targetHandle === 'geometry')), { id: 'e-gg', source: 'gg', sourceHandle: 'geometry', target: '${MESH}', targetHandle: 'geometry' }])`)
    await sleep(1000)
    const base = await heap()
    R.steps.push({ step: 'no file', heapMB: base, ...(await gpu()) })
    for (const f of ['QuadSphere.glb', 'USDShaderBallForGltf.glb', 'DamagedHelmet.glb', 'Peanut_v3.gltf']) {
      const chars = await inPage(`
        const blob = await (await fetch('/@fs' + ${JSON.stringify(join(repo, '3D Assets/glTF', f)).replace(/ /g, '%20')})).blob()
        const dataUrl = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(blob) })
        useGraphStore.getState().updateNodeData('gg', { fileDataUrl: dataUrl })
        return dataUrl.length`)
      await sleep(3500)
      const h = await heap()
      R.steps.push({ step: f, dataUrlMB: +(chars / 1048576).toFixed(1), heapMB: h, ...(await gpu()) })
      log(`gltf ${f}: dataUrl ${(chars / 1048576).toFixed(1)} MB, heap ${h} MB`)
    }
    await inPage(`useGraphStore.getState().removeNode('gg')`)
    await sleep(1500)
    const end = await heap()
    R.steps.push({ step: 'node deleted', heapMB: end, ...(await gpu()) })
    R.keptMB = +(end - base).toFixed(1)
    R.control = R.steps.slice(1, -1).some((s) => s.heapMB > base + 0.5) ? 'ok' : 'BROKEN: heap did not grow while loading'
    log(`gltf: heap ${base} MB -> after delete ${end} MB, kept ${R.keptMB} MB | control ${R.control}`)
    R.steps.forEach((s) => log('   ', JSON.stringify(s)))
  }

  results.consoleErrors = consoleLog.slice(0, 6)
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
