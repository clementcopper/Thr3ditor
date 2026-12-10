// A Math node on a Color R/G/B input runs in 0–255 mode (data.colorMode). When another cable replaces
// its cable, it must leave that mode, as it does when the cable or the Color node is deleted. Real mouse drags in
// headless Brave over CDP; both pairs: math → color and shader/math → shader/color.
// usage: node browser-color-mode-replace.mjs <repo-root> <outdir> <label=dir> [<label=dir> ...]
// exit 0 = every build passed every step, 1 = a step failed, 2 = probe error
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const [repo, outDir, ...builds] = process.argv.slice(2)
const BRAVE = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const t0 = Date.now()
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a)
mkdirSync(outDir, { recursive: true })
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
let failed = false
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
    else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') consoleLog.push(`error: ${m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300)}`)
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
    await sleep(400)
  }
  const key = async (k, code, vk, modifiers = 0) => { await send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers, key: k, code, windowsVirtualKeyCode: vk }); await send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers, key: k, code, windowsVirtualKeyCode: vk }) }
  const undo = async () => { await evaluate(`document.activeElement && document.activeElement.blur()`); await key('z', 'KeyZ', 90, 4); await sleep(450) }
  // { A: colorMode on?, B: …, r: sources on r, g: sources on g }
  const state = (a, b, c) => evaluate(`(async () => {
    const { useGraphStore } = await import('/src/store/graph-store.ts')
    const { nodes, edges } = useGraphStore.getState()
    const on = (id) => !!nodes.find((n) => n.id === id)?.data.colorMode
    const into = (h) => edges.filter((e) => e.target === '${c}' && e.targetHandle === h).map((e) => e.source).join(',')
    return { A: on('${a}'), B: on('${b}'), r: into('r'), g: into('g') }
  })()`)

  let n = 0
  for (const spec of builds) {
    const [label, dir] = spec.split('=')
    const vitePort = 5190 + n++
    const R = (results[label] = { steps: [] })
    log(`== ${label}: starting dev server for ${dir}`)
    server = await createServer({ root: dir, configFile: join(dir, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: vitePort, strictPort: true, hmr: false, fs: { strict: false } } })
    await server.listen()
    consoleLog = []
    await send('Page.navigate', { url: `http://127.0.0.1:${vitePort}/` })
    for (let i = 0; i < 100; i++) { if (await evaluate(`document.querySelectorAll('.react-flow__node').length`).catch(() => 0) > 0) break; await sleep(200) }
    await sleep(1500)

    // Six test nodes inside the visible graph pane, the default project's nodes moved far away
    await evaluate(`(async () => {
      const { useGraphStore } = await import('/src/store/graph-store.ts')
      const pane = document.querySelector('.react-flow').getBoundingClientRect()
      const m = new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.react-flow__viewport')).transform)
      const zoom = m.a, tx = m.e, ty = m.f
      const fx = (sx) => (sx - tx) / zoom, fy = (sy) => (sy - ty) / zoom
      const stepX = Math.min(300, (pane.width - 240) / 3 / zoom), stepY = Math.min(240, (pane.height - 200) / zoom)
      const at = (col, row) => ({ x: fx(30) + col * stepX, y: fy(20) + row * stepY })
      const away = useGraphStore.getState().nodes.map((nd) => ({ ...nd, position: { x: nd.position.x + 40000, y: nd.position.y + 40000 } }))
      useGraphStore.setState({ edges: [], nodes: [...away,
        { id: 'A', type: 'math', position: at(0, 0), data: { mode: 0 } },
        { id: 'B', type: 'math', position: at(0, 1), data: { mode: 0 } },
        { id: 'C', type: 'color', position: at(1, 0), data: { color: [1, 1, 1, 1] } },
        { id: 'SA', type: 'shader/math', position: at(2, 0), data: { op: 9, value: 0 } },
        { id: 'SB', type: 'shader/math', position: at(2, 1), data: { op: 9, value: 0 } },
        { id: 'SC', type: 'shader/color', position: at(3, 0), data: { colorMode: 0 } },
      ] })
    })()`)
    await sleep(1500)

    const check = async (name, got, want) => {
      const ok = Object.entries(want).every(([k, v]) => got[k] === v)
      if (!ok) failed = true
      R.steps.push({ step: name, ok, got })
      log(`${label} ${ok ? 'PASS' : 'FAIL'}  ${name}  got ${JSON.stringify(got)}${ok ? '' : `  want ${JSON.stringify(want)}`}`)
    }
    for (const [a, b, c, out] of [['A', 'B', 'C', 'value'], ['SA', 'SB', 'SC', 'value']]) {
      await drag(a, out, c, 'r')
      await check(`${a} -> ${c}.r`, await state(a, b, c), { A: true, r: a })
      await drag(b, out, c, 'r')
      await check(`${b} replaces ${a} on ${c}.r`, await state(a, b, c), { A: false, B: true, r: b })
      await undo()
      await check(`one Cmd+Z`, await state(a, b, c), { A: true, B: false, r: a })
      await drag(a, out, c, 'g')
      await drag(b, out, c, 'g')
      await check(`${b} replaces ${a} on ${c}.g, ${a} still on r`, await state(a, b, c), { A: true, B: true, r: a, g: b })
    }
    // Delete path (onEdgesChange): click the cable A → C.r, Backspace — A leaves 0–255 mode, B (on g) stays
    const mid = await evaluate(`(() => {
      const p = [...document.querySelectorAll('.react-flow__edge')].find((g) => (g.getAttribute('data-id') ?? g.id ?? '').includes('A-value-C-r'))?.querySelector('path')
      if (!p) return null
      const pt = p.getPointAtLength(p.getTotalLength() / 2), m = p.getScreenCTM()
      return { x: pt.x * m.a + pt.y * m.c + m.e, y: pt.x * m.b + pt.y * m.d + m.f }
    })()`)
    if (!mid) throw new Error('cable A -> C.r not found in the DOM')
    await mouse('mouseMoved', mid.x, mid.y, { buttons: 0 }); await mouse('mousePressed', mid.x, mid.y); await mouse('mouseReleased', mid.x, mid.y)
    await sleep(300)
    await key('Backspace', 'Backspace', 8)
    await sleep(450)
    await check('delete cable A -> C.r', await state('A', 'B', 'C'), { A: false, B: true, r: '', g: 'B' })
    // Node delete: A on r and b, B on g; deleting Color node C takes all three cables at once
    await drag('A', 'value', 'C', 'r')
    await drag('A', 'value', 'C', 'b')
    await check('A on C.r and C.b, B on C.g', await state('A', 'B', 'C'), { A: true, B: true, r: 'A', g: 'B' })
    const hdr = await evaluate(`(() => { const r = document.querySelector('.react-flow__node[data-id="C"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 10 } })()`)
    await mouse('mouseMoved', hdr.x, hdr.y, { buttons: 0 }); await mouse('mousePressed', hdr.x, hdr.y); await mouse('mouseReleased', hdr.x, hdr.y)
    await sleep(300)
    await key('Backspace', 'Backspace', 8)
    await sleep(450)
    const del = await state('A', 'B', 'C')
    const cGone = await evaluate(`(async () => { const { useGraphStore } = await import('/src/store/graph-store.ts'); return !useGraphStore.getState().nodes.some((n) => n.id === 'C') })()`)
    await check('delete Color node C', { ...del, cGone }, { cGone: true, A: false, B: false })
    R.errors = consoleLog.slice(0, 6)
    if (R.errors.length) log(`${label} console errors:`, R.errors)

    await send('Page.navigate', { url: 'about:blank' })
    await server.close(); server = null
    log(`${label}: dev server closed`)
  }
  console.log('\nSUMMARY')
  for (const [label, R] of Object.entries(results)) console.log(`${label}: ${R.steps.filter((s) => s.ok).length}/${R.steps.length} passed, ${R.errors.length} console errors`)
  if (failed) process.exitCode = 1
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
