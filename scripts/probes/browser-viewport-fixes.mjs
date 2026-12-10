// Paket 3 (visible malfunctions) in the real app, headless Brave over CDP. One page reload per test = clean history.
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
    const vitePort = 5198 + n++
    const R = (results[label] = {})
    log(`== ${label}: dev server for ${dir}`)
    server = await createServer({ root: dir, configFile: join(dir, 'vite.config.ts'), logLevel: 'silent', server: { host: '127.0.0.1', port: vitePort, strictPort: true, hmr: false, fs: { strict: false } } })
    await server.listen()
    url = `http://127.0.0.1:${vitePort}/`

    const canvases = async () => evaluate(`[...document.querySelectorAll('canvas')].map((c) => { const r = c.getBoundingClientRect(); return { left: r.left, top: r.top, w: r.width, h: r.height } }).sort((a, b) => a.left - b.left)`)
    const pixel = async (x, y) => {
      const r = await send('Page.captureScreenshot', { format: 'png', clip: { x: Math.round(x) - 2, y: Math.round(y) - 2, width: 4, height: 4, scale: 1 } })
      return evaluate(`new Promise((res) => { const i = new Image(); i.onload = () => { const c = document.createElement('canvas'); c.width = 4; c.height = 4; const g = c.getContext('2d'); g.drawImage(i, 0, 0); const d = g.getImageData(1, 1, 1, 1).data; res([d[0], d[1], d[2]]) }; i.src = 'data:image/png;base64,${r.data}' })`)
    }
    const near = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) < 12

    // --- 6: swap the image of a Texture node
    await fresh()
    await inPage(`
      const solid = (css) => { const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d'); g.fillStyle = css; g.fillRect(0, 0, 64, 64); return c.toDataURL('image/png') }
      window.__red = solid('#ff0000'); window.__green = solid('#00ff00')
      const g = useGraphStore.getState()
      g.setNodes([...g.nodes.map((n) => n.id === 'n2' ? { ...n, data: { ...n.data, color: [1, 1, 1, 1] } } : n), { id: 't1', type: 'texture', position: { x: -300, y: 200 }, data: { mode: 0, imageFile: { name: 'red.png', dataUrl: window.__red } } }])
      g.setEdges([...g.edges, { id: 'e-t1', source: 't1', sourceHandle: 'texture', target: 'n2', targetHandle: 'map' }])`)
    await sleep(1500)
    const cv = await canvases()
    const ecx = cv[0].left + cv[0].w / 2, ecy = cv[0].top + cv[0].h / 2
    const texRed = await pixel(ecx, ecy + 25)
    await inPage(`useGraphStore.getState().updateNodeData('t1', { imageFile: { name: 'green.png', dataUrl: window.__green } })`)
    await sleep(1500)
    const texAfter = await pixel(ecx, ecy + 25)
    R.textureSwap = { withRedImage: texRed.join(','), afterSwapToGreen: texAfter.join(','), changed: !near(texRed, texAfter) }
    log(`${label} 6 texture swap: red image ${R.textureSwap.withRedImage} -> after swap to green ${R.textureSwap.afterSwapToGreen}`)

    // --- 7: Area Light width port
    await fresh()
    await inPage(`
      const g = useGraphStore.getState()
      g.setNodes([...g.nodes.map((n) => n.id === 'n5' ? { ...n, data: { ...n.data, mode: 3 } } : n), { id: 'm1', type: 'math', position: { x: -300, y: 380 }, data: { mode: 0, numFloat: 7 } }])
      g.setEdges([...g.edges, { id: 'e-m1', source: 'm1', sourceHandle: 'value', target: 'n5', targetHandle: 'areaWidth' }])`)
    await sleep(1200)
    R.areaLight = await inPage(`const l = useSceneStore.getState().scene.lights[0]; return { type: l.lightType, width: l.props.width, strayAreaWidth: l.props.areaWidth ?? null }`)
    log(`${label} 7 area light, Number 7 -> Width port: ${JSON.stringify(R.areaLight)}`)

    // --- 8: Escape in the slider's number field
    await fresh()
    await inPage(`useEditorStore.getState().setSelectedNode('n1')`)
    await sleep(400)
    const field = await rectOf('input.font-mono')
    if (!field) throw new Error('slider number field not found')
    const fieldBefore = await evaluate(`document.querySelector('input.font-mono').value`)
    await click(field.x, field.y)
    await send('Input.insertText', { text: '9' }); await sleep(100)
    await key('Escape', 'Escape', 27); await sleep(400)
    R.escape = { fieldBefore, typed: '9', nodeWidthAfterEscape: await inPage(`return useGraphStore.getState().nodes.find((n) => n.id === 'n1').data.width ?? 'unchanged'`), fieldAfter: await evaluate(`document.querySelector('input.font-mono').value`) }
    log(`${label} 8 Escape: field ${fieldBefore}, typed 9, Escape -> node width ${R.escape.nodeWidthAfterEscape}, field shows ${R.escape.fieldAfter}`)

    // --- 9: Pattern mouse sliders with Effect "None"
    await fresh()
    await inPage(`
      const g = useGraphStore.getState()
      g.setNodes([...g.nodes, { id: 'p1', type: 'shader/pattern', position: { x: 300, y: 400 }, data: {} }, { id: 'ms', type: 'shader/mouse', position: { x: 0, y: 700 }, data: {} }])
      g.setEdges([...g.edges, { id: 'e-ms', source: 'ms', sourceHandle: 'mouse', target: 'p1', targetHandle: 'mouse' }])
      useEditorStore.getState().setSelectedNode('p1')`)
    await sleep(500)
    const hasStrength = () => evaluate(`[...document.querySelectorAll('label')].some((l) => l.textContent.trim() === 'Strength')`)
    const noneVisible = await hasStrength()
    await inPage(`useGraphStore.getState().updateNodeData('p1', { mouseEffect: 1 })`)
    await sleep(400)
    R.patternSliders = { strengthVisibleWithEffectNone: noneVisible, strengthVisibleWithEffectSet: await hasStrength() }
    log(`${label} 9 pattern: Strength visible with Effect None=${noneVisible}, with an effect=${R.patternSliders.strengthVisibleWithEffectSet}`)

    // --- 10: HDR background switched off / HDR removed -> background colour must come back (camera view)
    await fresh()
    await inPage(`
      const head = '#?RADIANCE\\nFORMAT=32-bit_rle_rgbe\\n\\n-Y 2 +X 4\\n'
      const bytes = new Uint8Array(head.length + 32)
      for (let i = 0; i < head.length; i++) bytes[i] = head.charCodeAt(i)
      for (let p = 0; p < 8; p++) bytes.set([0, 128, 0, 129], head.length + p * 4)
      let bin = ''; for (const b of bytes) bin += String.fromCharCode(b)
      window.__hdr = { name: 'tiny.hdr', dataUrl: 'data:application/octet-stream;base64,' + btoa(bin) }
      useGraphStore.getState().updateNodeData('n4', { bgColor: [1, 0, 1, 1], envMap: window.__hdr, showEnvBackground: true })`)
    await sleep(2000)
    const cv2 = await canvases()
    const cam = cv2[cv2.length - 1]
    const corner = [cam.left + 12, cam.top + 12]
    const bgShown = await pixel(...corner)
    await inPage(`useGraphStore.getState().updateNodeData('n4', { showEnvBackground: false })`)
    await sleep(900)
    const bgOff = await pixel(...corner)
    await inPage(`useGraphStore.getState().updateNodeData('n4', { showEnvBackground: true })`)
    await sleep(900)
    const bgOn2 = await pixel(...corner)
    await inPage(`useGraphStore.getState().updateNodeData('n4', { envMap: '' })`)
    await sleep(900)
    const bgRemoved = await pixel(...corner)
    R.envBackground = { hdrShown: bgShown.join(','), switchedOff: bgOff.join(','), shownAgain: bgOn2.join(','), hdrRemoved: bgRemoved.join(','), expected: 'magenta 255,0,255 when off / removed' }
    log(`${label} 10 env background (magenta bg colour): HDR shown ${R.envBackground.hdrShown} | off ${R.envBackground.switchedOff} | on again ${R.envBackground.shownAgain} | HDR removed ${R.envBackground.hdrRemoved}`)

    // --- 11: custom GLSL material follows pause / play
    await fresh()
    await inPage(`
      const g = useGraphStore.getState()
      g.setNodes([...g.nodes, { id: 'gl', type: 'shader/glsl', position: { x: 0, y: 700 }, data: { fragCode: 'void main() { gl_FragColor = vec4(vec3(fract(uTime * 0.37)), 1.0); }' } }])
      g.setEdges([...g.edges.filter((e) => !(e.target === 'n3' && e.targetHandle === 'material')), { id: 'e-gl', source: 'gl', sourceHandle: 'material', target: 'n3', targetHandle: 'material' }])`)
    await sleep(1500)
    const cv3 = await canvases()
    const gx = cv3[0].left + cv3[0].w / 2, gy = cv3[0].top + cv3[0].h / 2 + 25
    const g1 = await pixel(gx, gy); await sleep(800); const g2 = await pixel(gx, gy)
    await evaluate(`(async () => { const { useAnimationStore } = await import('/src/store/animation-store.ts'); useAnimationStore.getState().play() })()`)
    await sleep(500); const g3 = await pixel(gx, gy); await sleep(800); const g4 = await pixel(gx, gy)
    await evaluate(`(async () => { const { useAnimationStore } = await import('/src/store/animation-store.ts'); useAnimationStore.getState().stop() })()`)
    R.glslTime = { paused: `${g1.join(',')} -> ${g2.join(',')}`, pausedStill: near(g1, g2), playing: `${g3.join(',')} -> ${g4.join(',')}`, playingMoves: !near(g3, g4) }
    log(`${label} 11 GLSL time: paused ${R.glslTime.paused} (still=${R.glslTime.pausedStill}) | playing ${R.glslTime.playing} (moves=${R.glslTime.playingMoves})`)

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
