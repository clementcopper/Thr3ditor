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
    const vitePort = 5222 + n++
    const R = (results[label] = {})
    log(`== ${label}: dev server for ${dir}`)
    server = await createServer({ root: dir, configFile: join(dir, 'vite.config.ts'), logLevel: 'silent', server: { host: '127.0.0.1', port: vitePort, strictPort: true, hmr: false, fs: { strict: false } } })
    await server.listen()
    url = `http://127.0.0.1:${vitePort}/`

    // --- animated value on the second of two Translate nodes
    await fresh()
    await inPage(`
      const g = useGraphStore.getState()
      g.setNodes([...g.nodes, { id: 't1', type: 'transform', position: { x: 450, y: 80 }, data: { mode: 0, tx: 2, ty: 0, tz: 0 } }, { id: 't2', type: 'transform', position: { x: 600, y: 80 }, data: { mode: 0, tx: 0, ty: 0, tz: 0 } }, { id: 'num', type: 'math', position: { x: 450, y: 300 }, data: { mode: 0, numFloat: 1.5 } }])
      g.setEdges([...g.edges.filter((e) => e.id !== 'e3'), { id: 'q1', source: 'n3', sourceHandle: 'mesh', target: 't1', targetHandle: 'mesh' }, { id: 'q2', source: 't1', sourceHandle: 'mesh', target: 't2', targetHandle: 'mesh' }, { id: 'q3', source: 't2', sourceHandle: 'mesh', target: 'n4', targetHandle: 'mesh' }, { id: 'q4', source: 'num', sourceHandle: 'value', target: 't2', targetHandle: 'x' }])`)
    await sleep(1200)
    R.animatedChain = await inPage(`return useSceneStore.getState().scene.meshes[0].transform.position.map((v) => +v.toFixed(3)).join(',')`)
    log(`${label} Translate x=2 -> Translate x<-Number 1.5: mesh position ${R.animatedChain} (expected 3.5,0,0)`)

    // --- gizmo drag on a chain Translate(0,1,0) -> Translate(0,-1,0): the object starts at the origin
    await fresh()
    await inPage(`
      const g = useGraphStore.getState()
      g.setNodes([...g.nodes, { id: 't1', type: 'transform', position: { x: 450, y: 80 }, data: { mode: 0, tx: 0, ty: 1, tz: 0 } }, { id: 't2', type: 'transform', position: { x: 600, y: 80 }, data: { mode: 0, tx: 0, ty: -1, tz: 0 } }])
      g.setEdges([...g.edges.filter((e) => e.id !== 'e3'), { id: 'q1', source: 'n3', sourceHandle: 'mesh', target: 't1', targetHandle: 'mesh' }, { id: 'q2', source: 't1', sourceHandle: 'mesh', target: 't2', targetHandle: 'mesh' }, { id: 'q3', source: 't2', sourceHandle: 'mesh', target: 'n4', targetHandle: 'mesh' }])`)
    await sleep(1000)
    const canvas = await evaluate(`(() => { const c = [...document.querySelectorAll('canvas')].sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)[0]; const r = c.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
    const tdata = () => inPage(`const t = useGraphStore.getState().nodes.find((n) => n.id === 't1'); return [t.data.tx, t.data.ty, t.data.tz].map((v) => (+v).toFixed(3)).join(',')`)
    const gizmoDrag = async (cx, cy) => {
      const before = await tdata()
      for (const r of [70, 100, 45, 130]) for (let k = 0; k < 12; k++) {
        await inPage(`if (useEditorStore.getState().selectedNodeId !== 'n3') useEditorStore.getState().setSelectedNode('n3')`)
        await sleep(120)
        const ang = k * Math.PI / 6, ux = Math.cos(ang), uy = -Math.sin(ang)
        const sx = cx + r * ux, sy = cy + r * uy
        await mouse('mouseMoved', sx - 3, sy - 3, { buttons: 0 }); await sleep(40)
        await mouse('mouseMoved', sx, sy, { buttons: 0 }); await sleep(90)
        await mouse('mousePressed', sx, sy)
        for (let i = 1; i <= 8; i++) { await mouse('mouseMoved', sx + ux * 10 * i, sy + uy * 10 * i); await sleep(20) }
        await sleep(80)
        await mouse('mouseReleased', sx + ux * 80, sy + uy * 80)
        await sleep(500)
        const now = await tdata()
        if (now !== before) return { r, deg: k * 30, dx: ux * 80, dy: uy * 80, t: now }
      }
      return null
    }

    const posBefore = await inPage(`return useSceneStore.getState().scene.meshes[0].transform.position.map((v) => +v.toFixed(3)).join(',')`)
    const d = await gizmoDrag(canvas.x, canvas.y)
    await sleep(600)
    R.gizmoChain = { start: posBefore, drag: d ? `r=${d.r} ${d.deg}deg` : 'not registered', firstTranslateNow: await tdata(), meshPositionAfter: await inPage(`return useSceneStore.getState().scene.meshes[0].transform.position.map((v) => +v.toFixed(3)).join(',')`) }
    log(`${label} gizmo on Translate(0,1,0)+Translate(0,-1,0): start ${posBefore} | ${R.gizmoChain.drag} | first Translate now ${R.gizmoChain.firstTranslateNow} | mesh position ${R.gizmoChain.meshPositionAfter} (y must stay 0)`)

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
