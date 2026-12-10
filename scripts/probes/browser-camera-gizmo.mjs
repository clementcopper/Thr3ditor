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
    const vitePort = 5230 + n++
    const R = (results[label] = {})
    log(`== ${label}: dev server for ${dir}`)
    server = await createServer({ root: dir, configFile: join(dir, 'vite.config.ts'), logLevel: 'silent', server: { host: '127.0.0.1', port: vitePort, strictPort: true, hmr: false, fs: { strict: false } } })
    await server.listen()
    url = `http://127.0.0.1:${vitePort}/`

    await fresh(); consoleLog = []
    const ED = `const vsrc = await (await fetch('/src/components/viewport/Viewport3D.tsx')).text(); const fiberUrl = vsrc.match(/from\\s+"([^"]*react-three_fiber[^"]*)"/)[1]; const { _roots } = await import(fiberUrl); const entry = [..._roots.entries()].sort((a, b) => a[0].getBoundingClientRect().left - b[0].getBoundingClientRect().left || b[0].getBoundingClientRect().width - a[0].getBoundingClientRect().width)[0]; const canvas = entry[0]; const st = entry[1].store.getState();`
    await inPage(`useGraphStore.getState().updateNodeData('n6', { positionX: 1.5, positionY: 0.8, positionZ: 0 }); useEditorStore.getState().setSelectedNode('n6')`)
    await sleep(900)
    const camNode = () => inPage(`const d = useGraphStore.getState().nodes.find((n) => n.id === 'n6').data; return [d.positionX, d.positionY, d.positionZ].map((v) => (+v).toFixed(3)).join(',')`)
    const editorCam = () => inPage(`${ED} return { pos: st.camera.position.toArray().map((v) => +v.toFixed(3)).join(','), orbitEnabled: st.controls ? st.controls.enabled : null }`)
    const at = await inPage(`${ED} const d = useGraphStore.getState().nodes.find((n) => n.id === 'n6').data; const v = st.camera.position.clone().set(d.positionX, d.positionY, d.positionZ).project(st.camera); const r = canvas.getBoundingClientRect(); return { x: r.left + (v.x + 1) / 2 * r.width, y: r.top + (1 - v.y) / 2 * r.height, canvasW: Math.round(r.width) }`)
    const startNode = await camNode(), startEd = await editorCam()
    let found = null, midDrag = null
    outer: for (const r of [70, 100, 45, 130]) for (let k = 0; k < 12; k++) {
      await inPage(`if (useEditorStore.getState().selectedNodeId !== 'n6') useEditorStore.getState().setSelectedNode('n6')`)
      await sleep(120)
      const ang = k * Math.PI / 6, ux = Math.cos(ang), uy = -Math.sin(ang)
      const sx = at.x + r * ux, sy = at.y + r * uy
      const edBefore = await editorCam()
      await mouse('mouseMoved', sx - 3, sy - 3, { buttons: 0 }); await sleep(40)
      await mouse('mouseMoved', sx, sy, { buttons: 0 }); await sleep(90)
      await mouse('mousePressed', sx, sy)
      for (let i = 1; i <= 8; i++) { await mouse('mouseMoved', sx + ux * 10 * i, sy + uy * 10 * i); await sleep(20) }
      await sleep(80)
      const mid = await editorCam()
      await mouse('mouseReleased', sx + ux * 80, sy + uy * 80)
      await sleep(500)
      if (await camNode() !== startNode) { found = { r, deg: k * 30, edBefore }; midDrag = mid; break outer }
    }
    const afterNode = await camNode(), afterEd = await editorCam()
    await undo()
    R.cameraGizmo = { cameraIconAt: `${Math.round(at.x)},${Math.round(at.y)}`, drag: found ? `r=${found.r} ${found.deg}deg` : 'not registered', cameraNode: `${startNode} -> ${afterNode}`, orbitEnabledDuringDrag: midDrag?.orbitEnabled ?? null, orbitEnabledAfter: afterEd.orbitEnabled, editorViewMovedByThatDrag: found ? found.edBefore.pos !== afterEd.pos : null, afterOneUndo: await camNode(), consoleErrors: consoleLog.length }
    log(`${label} camera gizmo: ${JSON.stringify(R.cameraGizmo)}`)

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
