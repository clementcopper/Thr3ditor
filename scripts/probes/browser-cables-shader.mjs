// Drives the real app in headless Brave over CDP: loads the test project, drags cables with mouse
// events, checks shader compile errors and animation. Runs once per build directory.
// usage: node browser-probe.mjs <repo-root> <project.3dtr> <outdir> <label=dir> [<label=dir> ...]
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'

const [repo, projectFile, outDir, ...builds] = process.argv.slice(2)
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
    else if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning')) consoleLog.push(`${m.params.type}: ${m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 400)}`)
    else if (m.method === 'Runtime.exceptionThrown') consoleLog.push(`exception: ${(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).slice(0, 300)}`)
  }
  await send('Page.enable'); await send('Runtime.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 1800, height: 1200, deviceScaleFactor: 1, mobile: false })

  const mouse = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra })
  const handlePos = (nodeId, handleId, kind) => evaluate(`(() => {
    const el = document.querySelector('.react-flow__handle.${kind}[data-nodeid="${nodeId}"][data-handleid="${handleId}"]')
    if (!el) return null
    const r = el.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2
    const top = document.elementFromPoint(x, y)
    return { x, y, hit: top === el || el.contains(top) }
  })()`)
  const drag = async (srcNode, srcHandle, dstNode, dstHandle) => {
    const a = await handlePos(srcNode, srcHandle, 'source'), b = await handlePos(dstNode, dstHandle, 'target')
    if (!a || !b) throw new Error(`handle missing: ${srcNode}.${srcHandle} -> ${dstNode}.${dstHandle} (${JSON.stringify(a)} ${JSON.stringify(b)})`)
    if (!a.hit || !b.hit) throw new Error(`handle covered: ${srcNode}.${srcHandle} hit=${a.hit}, ${dstNode}.${dstHandle} hit=${b.hit}`)
    await mouse('mouseMoved', a.x, a.y, { buttons: 0 })
    await mouse('mousePressed', a.x, a.y)
    for (let i = 1; i <= 12; i++) { await mouse('mouseMoved', a.x + (b.x - a.x) * i / 12, a.y + (b.y - a.y) * i / 12); await sleep(25) }
    await sleep(120)
    await mouse('mouseReleased', b.x, b.y)
    await sleep(350)
  }
  const edgesInto = (node, handle) => evaluate(`(async () => { const { useGraphStore } = await import('/src/store/graph-store.ts'); return useGraphStore.getState().edges.filter((e) => e.target === '${node}' && e.targetHandle === '${handle}').map((e) => e.source + '.' + e.sourceHandle) })()`)
  const shot = async (clip, file) => {
    const r = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 } } : {}) })
    const buf = Buffer.from(r.data, 'base64')
    if (file) writeFileSync(join(outDir, file), buf)
    return createHash('sha1').update(buf).digest('hex').slice(0, 10)
  }

  let n = 0
  for (const spec of builds) {
    const [label, dir] = spec.split('=')
    const vitePort = 5190 + n++
    const R = (results[label] = {})
    log(`== ${label}: starting dev server for ${dir}`)
    server = await createServer({ root: dir, configFile: join(dir, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: vitePort, strictPort: true, hmr: false, fs: { strict: false } } })
    await server.listen()
    consoleLog = []
    await send('Page.navigate', { url: `http://127.0.0.1:${vitePort}/` })
    for (let i = 0; i < 100; i++) { if (await evaluate(`document.querySelectorAll('.react-flow__node').length`).catch(() => 0) > 0) break; await sleep(200) }
    await sleep(1500)
    R.webgl = await evaluate(`(() => { const c = document.querySelectorAll('canvas'); const g = document.createElement('canvas').getContext('webgl2'); return { canvases: c.length, webgl2: !!g, renderer: g ? g.getParameter(g.VERSION) : null } })()`)
    log(`${label}: page up, ${JSON.stringify(R.webgl)}`)

    // Load the test project into the live store, lay the nodes under test out inside the visible graph pane
    const layout = await evaluate(`(async () => {
      const { useGraphStore } = await import('/src/store/graph-store.ts')
      const project = ${JSON.stringify(project)}
      const pane = document.querySelector('.react-flow').getBoundingClientRect()
      const m = new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.react-flow__viewport')).transform)
      const zoom = m.a, tx = m.e, ty = m.f
      const fx = (sx) => (sx - tx) / zoom, fy = (sy) => (sy - ty) / zoom
      const slots = { n13: [0, 0], n14: [0, 1], n15: [1, 0], n16: [2, 0], n9: [0, 2], n12: [1, 2] }
      const stepX = Math.min(320, (pane.width - 260) / 2 / zoom), stepY = Math.min(190, (pane.height - 170) / 2 / zoom)
      const nodes = project.nodes.map((n) => slots[n.id]
        ? { ...n, position: { x: fx(40) + slots[n.id][0] * stepX, y: fy(30) + slots[n.id][1] * stepY } }
        : { ...n, position: { x: fx(0) + 20000 + n.position.x, y: fy(0) + 20000 + n.position.y } })
      useGraphStore.setState({ nodes, edges: project.edges })
      return { pane: { w: Math.round(pane.width), h: Math.round(pane.height) }, zoom: +zoom.toFixed(3), stepX: Math.round(stepX), stepY: Math.round(stepY) }
    })()`)
    await sleep(2500)
    R.layout = layout
    R.nodesInDom = await evaluate(`['n9','n12','n13','n14','n15','n16'].filter((id) => document.querySelector('.react-flow__node[data-id="' + id + '"]')).length`)
    log(`${label}: project loaded, layout ${JSON.stringify(layout)}, test nodes in DOM: ${R.nodesInDom}/6`)

    // 4 — shader compile errors with Shader Math (Number) -> Noise.scale -> displacement
    const isShaderErr = (l) => /Shader Error|WebGLProgram|undeclared identifier|VALIDATE_STATUS/i.test(l)
    R.shaderErrors = consoleLog.filter(isShaderErr).length
    R.shaderErrorSample = (consoleLog.find((l) => /undeclared|ERROR:/i.test(l)) ?? consoleLog.find(isShaderErr) ?? '').replace(/\s+/g, ' ').slice(0, 260)
    log(`${label}: shader errors in console: ${R.shaderErrors}`)

    // 5 — animation: central patch of the editor canvas, paused twice, then playing twice
    const clip = await evaluate(`(() => { const c = [...document.querySelectorAll('canvas')].sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)[0]; const r = c.getBoundingClientRect(); const w = Math.min(360, r.width * 0.5), h = Math.min(300, r.height * 0.5); return { x: Math.round(r.left + r.width / 2 - w / 2), y: Math.round(r.top + r.height / 2 - h / 2), width: Math.round(w), height: Math.round(h) } })()`)
    const p1 = await shot(clip); await sleep(500); const p2 = await shot(clip)
    await evaluate(`(async () => { const { useAnimationStore } = await import('/src/store/animation-store.ts'); useAnimationStore.getState().play() })()`)
    await sleep(600); const a1 = await shot(clip, `${label}-playing-1.png`); await sleep(900); const a2 = await shot(clip, `${label}-playing-2.png`)
    R.elapsed = await evaluate(`(async () => { const { useAnimationStore } = await import('/src/store/animation-store.ts'); const s = useAnimationStore.getState(); const e = s.elapsed; s.stop(); return +e.toFixed(2) })()`)
    R.pausedIdentical = p1 === p2
    R.playingDiffers = a1 !== a2
    await shot(null, `${label}-full.png`)
    log(`${label}: paused frames identical=${R.pausedIdentical}, playing frames differ=${R.playingDiffers}, elapsed=${R.elapsed}s`)

    // 3 — Scene Output keeps several mesh cables: unplug the Box, drag it back in
    await evaluate(`(async () => { const { useGraphStore } = await import('/src/store/graph-store.ts'); const s = useGraphStore.getState(); s.setEdges(s.edges.filter((e) => !(e.source === 'n9' && e.target === 'n12'))) })()`)
    await sleep(300)
    R.sceneBefore = await edgesInto('n12', 'mesh')
    await drag('n9', 'mesh', 'n12', 'mesh')
    R.sceneAfter = await edgesInto('n12', 'mesh')
    log(`${label}: Scene Output mesh cables ${JSON.stringify(R.sceneBefore)} -> ${JSON.stringify(R.sceneAfter)}`)

    // 2 — one cable per float input: Number D onto Math A.a, which already has Number C; then Cmd+Z
    R.oneBefore = await edgesInto('n15', 'a')
    await drag('n14', 'value', 'n15', 'a')
    R.oneAfter = await edgesInto('n15', 'a')
    await send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers: 4, key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90 })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 4, key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90 })
    await sleep(300)
    R.oneAfterUndo = await edgesInto('n15', 'a')
    log(`${label}: Math A.a cables ${JSON.stringify(R.oneBefore)} -> ${JSON.stringify(R.oneAfter)} -> after Cmd+Z ${JSON.stringify(R.oneAfterUndo)}`)

    // 1 — loop: Math B.result back into Math A.b, and Math A onto itself
    const before = consoleLog.length
    await drag('n15', 'result', 'n15', 'b')
    R.selfLoop = await edgesInto('n15', 'b')
    await evaluate(`(async () => { const { useGraphStore } = await import('/src/store/graph-store.ts'); const s = useGraphStore.getState(); s.setEdges(s.edges.filter((e) => !(e.target === 'n15' && e.targetHandle === 'b'))) })()`)
    await sleep(300)
    await drag('n16', 'result', 'n15', 'b')
    R.loop = await edgesInto('n15', 'b')
    await sleep(600)
    R.stackErrors = consoleLog.slice(before).filter((l) => /Maximum call stack/i.test(l)).length
    log(`${label}: self cable ${JSON.stringify(R.selfLoop)}, loop cable ${JSON.stringify(R.loop)}, "Maximum call stack" messages: ${R.stackErrors}`)
    R.otherErrors = consoleLog.filter((l) => !isShaderErr(l) && !/Maximum call stack/i.test(l) && /^(error|exception)/.test(l)).slice(0, 4).map((l) => l.replace(/\s+/g, ' ').slice(0, 160))

    await send('Page.navigate', { url: 'about:blank' })
    await server.close(); server = null
    log(`${label}: dev server closed`)
  }
  console.log('\nRESULTS ' + JSON.stringify(results, null, 1))
} catch (e) {
  console.log('PROBE ERROR', e.message)
  console.log('console tail:', consoleLog.slice(-6))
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
