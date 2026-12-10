// Paket 2 (undo) in the real app, headless Brave over CDP. One page reload per test = clean history.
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
  }
  await send('Page.enable'); await send('Runtime.enable'); await send('DOM.enable')
  await send('Page.setInterceptFileChooserDialog', { enabled: true })
  await send('Emulation.setDeviceMetricsOverride', { width: 1800, height: 1200, deviceScaleFactor: 1, mobile: false })

  let n = 0
  for (const spec of builds) {
    const [label, dir] = spec.split('=')
    const vitePort = 5194 + n++
    const R = (results[label] = {})
    log(`== ${label}: dev server for ${dir}`)
    server = await createServer({ root: dir, configFile: join(dir, 'vite.config.ts'), logLevel: 'silent', server: { host: '127.0.0.1', port: vitePort, strictPort: true, hmr: false, fs: { strict: false } } })
    await server.listen()
    url = `http://127.0.0.1:${vitePort}/`

    // --- A: delete a node that has a cable (Material n2), one Cmd+Z
    await fresh()
    R.start = await state()
    const n2 = await rectOf('.react-flow__node[data-id="n2"]')
    await click(n2.left + 20, n2.top + 8)
    await key('Backspace', 'Backspace', 8); await sleep(500)
    const delAfter = await state()
    await undo()
    const delUndo = await state()
    R.deleteNode = { afterDelete: `${delAfter.nodes}n/${delAfter.edges}e`, afterOneUndo: `${delUndo.nodes}n/${delUndo.edges}e`, meshesAfterUndo: delUndo.meshes }
    log(`${label} A delete node: start ${R.start.nodes}n/${R.start.edges}e -> ${R.deleteNode.afterDelete} -> one undo ${R.deleteNode.afterOneUndo}`)

    // --- B: Mesh from the palette (3 nodes + 2 cables), one Cmd+Z
    await fresh()
    const pane = await rectOf('.react-flow__pane')
    const px = pane.left + pane.w - 420, py = pane.top + pane.h - 60
    R.paneHit = await evaluate(`document.elementFromPoint(${px}, ${py})?.className?.toString().slice(0, 40)`)
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: px, y: py })
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: px, y: py, button: 'right', buttons: 2, clickCount: 1 })
    await sleep(60)
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: px, y: py, button: 'right', buttons: 0, clickCount: 1 })
    await sleep(400)
    const meshBtn = await evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Mesh'); if (!b) return null; b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
    if (!meshBtn) throw new Error('palette entry "Mesh" not found')
    await click(meshBtn.x, meshBtn.y); await sleep(400)
    const palAfter = await state()
    await undo()
    const palUndo = await state()
    R.paletteMesh = { afterAdd: `${palAfter.nodes}n/${palAfter.edges}e`, afterOneUndo: `${palUndo.nodes}n/${palUndo.edges}e` }
    log(`${label} B palette Mesh: -> ${R.paletteMesh.afterAdd} -> one undo ${R.paletteMesh.afterOneUndo}`)

    // --- C: gizmo drag on a mesh without Transform, second drag, then undo twice
    await fresh()
    const canvas = await evaluate(`(() => { const c = [...document.querySelectorAll('canvas')].sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)[0]; const r = c.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
    const tdata = () => inPage(`const t = useGraphStore.getState().nodes.find((n) => n.type === 'transform'); return t ? [t.data.tx, t.data.ty, t.data.tz].map((v) => (+v).toFixed(3)).join(',') : null`)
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
    const d1 = await gizmoDrag(canvas.x, canvas.y)
    if (!d1) { R.gizmo = 'no gizmo drag found'; log(`${label} C gizmo: no drag registered`) }
    else {
      const s1 = await state()
      const d2 = await gizmoDrag(canvas.x + d1.dx, canvas.y + d1.dy)
      const s2 = await state()
      await undo(); const u1 = await state(); const t1 = await tdata()
      await undo(); const u2 = await state(); const t2 = await tdata()
      R.gizmo = {
        drag1: `r=${d1.r} ${d1.deg}deg -> ${s1.nodes}n/${s1.edges}e meshes=${s1.meshes} t=${d1.t}`,
        drag2: d2 ? `r=${d2.r} ${d2.deg}deg -> ${s2.nodes}n/${s2.edges}e t=${d2.t}` : 'not registered',
        undo1: `${u1.nodes}n/${u1.edges}e meshes=${u1.meshes} t=${t1}`,
        undo2: `${u2.nodes}n/${u2.edges}e meshes=${u2.meshes} t=${t2}`,
      }
      log(`${label} C gizmo: drag1 ${R.gizmo.drag1} | drag2 ${R.gizmo.drag2} | undo1 ${R.gizmo.undo1} | undo2 ${R.gizmo.undo2}`)
    }

    // --- D: typing 10 characters into a GLSL text area, one Cmd+Z
    await fresh()
    await inPage(`const g = useGraphStore.getState(); g.setNodes([...g.nodes, { id: 'g1', type: 'shader/glsl', position: { x: 300, y: 400 }, data: {} }]); useEditorStore.getState().setSelectedNode('g1')`)
    await sleep(500)
    const ta = await rectOf('textarea')
    if (!ta) throw new Error('textarea not found')
    await click(ta.left + 30, ta.top + 12)
    const origLen = await evaluate(`document.querySelector('textarea').value.length`)
    await evaluate(`(() => { const t = document.querySelector('textarea'); t.selectionStart = t.selectionEnd = t.value.length })()`)
    for (const ch of '//abcdefgh') { await send('Input.insertText', { text: ch }); await sleep(70) }
    await sleep(200)
    const typedLen = await evaluate(`document.querySelector('textarea').value.length`)
    await undo()
    const afterUndoLen = await evaluate(`document.querySelector('textarea').value.length`)
    R.typing = { original: origLen, afterTyping: typedLen, afterOneUndo: afterUndoLen }
    log(`${label} D typing: ${origLen} chars -> ${typedLen} -> one undo ${afterUndoLen}`)

    // --- E: dragging a colour-ramp stop, one Cmd+Z
    await fresh()
    await inPage(`const g = useGraphStore.getState(); g.setNodes([...g.nodes, { id: 'c1', type: 'shader/color', position: { x: 300, y: 400 }, data: { colorMode: 2 } }]); useEditorStore.getState().setSelectedNode('c1')`)
    await sleep(500)
    const stops = await evaluate(`[...document.querySelectorAll('.cursor-grab')].map((el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })`)
    if (stops.length < 2) throw new Error(`ramp stops not found (${stops.length})`)
    const rampPos = () => inPage(`const s = useGraphStore.getState().nodes.find((n) => n.id === 'c1').data.stops; return s ? s.map((x) => x.pos.toFixed(3)).join(',') : 'default'`)
    const last = stops[stops.length - 1]
    await mouse('mouseMoved', last.x, last.y, { buttons: 0 }); await mouse('mousePressed', last.x, last.y)
    for (let i = 1; i <= 10; i++) { await mouse('mouseMoved', last.x - 6 * i, last.y); await sleep(25) }
    await mouse('mouseReleased', last.x - 60, last.y); await sleep(300)
    const rampDragged = await rampPos()
    await undo()
    R.ramp = { stops: stops.length, afterDrag: rampDragged, afterOneUndo: await rampPos() }
    log(`${label} E ramp: ${stops.length} stops, after drag ${R.ramp.afterDrag} -> one undo ${R.ramp.afterOneUndo}`)

    // --- F: an interaction that changes nothing (click on a slider) must not cost an undo step
    await fresh()
    await inPage(`useGraphStore.getState().removeNode('n5'); useEditorStore.getState().setSelectedNode('n1')`)
    await sleep(500)
    const slider = await rectOf('.cursor-ew-resize')
    if (!slider) throw new Error('slider not found')
    const fBefore = await state()
    await click(slider.x, slider.y)
    await undo()
    const fAfter = await state()
    R.emptyStep = { afterRemove: `${fBefore.nodes}n`, afterSliderClickAndOneUndo: `${fAfter.nodes}n` }
    log(`${label} F empty step: removed a node (${fBefore.nodes}n), clicked a slider, one undo -> ${fAfter.nodes}n`)

    // --- G: open a project — history and selection must not carry over; a bad file gives a message
    await fresh()
    await inPage(`useGraphStore.getState().removeNode('n5'); useEditorStore.getState().setSelectedNode('n3')`)
    await sleep(300)
    const openFile = async (path) => {
      fileChooser = null
      const b = await rectOf('button[title="Open project"]')
      await click(b.x, b.y)
      for (let i = 0; i < 30 && !fileChooser; i++) await sleep(100)
      if (!fileChooser) throw new Error('file chooser did not open')
      await send('DOM.setFileInputFiles', { files: [path], backendNodeId: fileChooser.backendNodeId })
      await sleep(900)
    }
    await openFile(projectFile)
    const opened = await state()
    await undo()
    const openedUndo = await state()
    await openFile(badFile)
    const badState = await state()
    const msg = await evaluate(`(() => { const el = [...document.querySelectorAll('span')].find((s) => /could not open/i.test(s.textContent)); return el ? el.textContent : null })()`)
    { const r = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 900, height: 44, scale: 2 } }); writeFileSync(join(outDir, label + '-toolbar-error.png'), Buffer.from(r.data, 'base64')) }
    R.openProject = { afterOpen: `${opened.nodes}n canUndo=${opened.canUndo} selected=${opened.selected}`, afterOneUndo: `${openedUndo.nodes}n`, badFile: `${badState.nodes}n message=${JSON.stringify(msg)}` }
    log(`${label} G open: ${R.openProject.afterOpen} -> one undo ${R.openProject.afterOneUndo} | bad file: ${R.openProject.badFile}`)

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
