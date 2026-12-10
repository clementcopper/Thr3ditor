// Noise texture (Texture node, noise mode) in the real app, headless Brave over CDP, one build after another.
//  same picture: a static noise map and a noise-made normal map must render pixel for pixel alike in every build
//  smooth:       Time → Texture.roughness / .scale while playing: frame gaps, main-thread share of noise
//                generation, and how often the picture changes per second
// usage: node browser-noise-worker.mjs <repo-root> <outdir> <label=dir> [<label=dir> ...]
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'

// SHORT=1: one 3 s timing case on 256², no pictures, no screenshot series (this Intel MacBook's graphics
// firmware panicked twice during the long run, 2026-12-10)
const SHORT = process.env.SHORT === '1'
const WINDOW_MS = SHORT ? 3000 : 6000
const ONLY_PICTURES = process.env.ONLY === 'pictures'   // ONLY=pictures skips the timing part
const NOISE_FNS = ['generateNoiseCanvas', 'canvasToNormalMap', 'noisePixels', 'heightToNormalPixels', 'uploadTexture', 'texImage2D']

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
const STORES = `const { useGraphStore } = await import('/src/store/graph-store.ts'); const { useAnimationStore } = await import('/src/store/animation-store.ts');`
const inPage = (body) => evaluate(`(async () => { ${STORES} ${body} })()`)

let url = ''
const fresh = async () => {
  await send('Page.navigate', { url })
  for (let i = 0; i < 100; i++) { if (await evaluate(`document.querySelectorAll('.react-flow__node').length`).catch(() => 0) >= 3) break; await sleep(200) }
  await sleep(1200)
}
// The editor viewport: the largest canvas on screen
const viewportClip = () => evaluate(`(() => { const c = [...document.querySelectorAll('canvas')].map((el) => el.getBoundingClientRect()).filter((r) => r.width > 50).sort((a, b) => b.width * b.height - a.width * a.height)[0]; return { x: Math.round(c.left), y: Math.round(c.top), width: Math.round(c.width), height: Math.round(c.height) } })()`)
const shot = async (clip, file) => {
  let r
  // A busy compositor sometimes answers "Unable to capture screenshot": try three times
  for (let i = 0; ; i++) { try { r = await send('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 } }); break } catch (e) { if (i === 2) throw e; await sleep(150) } }
  const buf = Buffer.from(r.data, 'base64')
  if (file) writeFileSync(join(outDir, file), buf)
  return createHash('sha1').update(buf).digest('hex').slice(0, 12)
}
const pct = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))] }
const measureWindow = async () => {
  await send('Profiler.setSamplingInterval', { interval: 1000 })
  await send('Profiler.start')
  const gaps = await evaluate(`new Promise((res) => { const g = []; let last = performance.now(); const end = last + ${WINDOW_MS}; const f = (t) => { g.push(t - last); last = t; if (t < end) requestAnimationFrame(f); else res(g) }; requestAnimationFrame(f) })`)
  const { profile: prof } = await send('Profiler.stop')
  const parent = new Map()
  for (const nd of prof.nodes) for (const c of nd.children ?? []) parent.set(c, nd.id)
  const byId = new Map(prof.nodes.map((nd) => [nd.id, nd]))
  let busy = 0, target = 0
  prof.samples.forEach((id, i) => {
    const dt = prof.timeDeltas[i + 1] ?? prof.timeDeltas[i] ?? 0
    const name = byId.get(id).callFrame.functionName
    if (name === '(idle)' || name === '(program)') return
    busy += dt
    for (let cur = id; cur !== undefined; cur = parent.get(cur)) { if (NOISE_FNS.includes(byId.get(cur).callFrame.functionName)) { target += dt; break } }
  })
  return { frames: gaps.length, medianMs: +pct(gaps, 0.5).toFixed(1), p95Ms: +pct(gaps, 0.95).toFixed(1), over33: gaps.filter((g) => g > 33).length, noiseShareOfMainCpu: busy ? +(target / busy).toFixed(3) : 0 }
}
// How often the picture changes: screenshots of a small crop in the middle of the viewport for 4 s
const changesPerSecond = async (clip) => {
  const small = { x: clip.x + Math.round(clip.width / 2) - 60, y: clip.y + Math.round(clip.height / 2) - 60, width: 120, height: 120 }
  let last = await shot(small), n = 0, k = 0
  const end = Date.now() + 4000
  while (Date.now() < end) { await sleep(100); const h = await shot(small); k++; if (h !== last) n++; last = h }
  return { changesPerSecond: +(n / 4).toFixed(1), samples: k }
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
    else if (m.method === 'Runtime.exceptionThrown') consoleLog.push(`exception: ${(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).slice(0, 300)}`)
  }
  await send('Page.enable'); await send('Runtime.enable'); await send('Profiler.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 1800, height: 1200, deviceScaleFactor: 1, mobile: false })

  let n = 0
  for (const spec of builds) {
    const [label, dir] = spec.split('=')
    const R = (results[label] = {})
    log(`== ${label}: dev server for ${dir}`)
    server = await createServer({ root: dir, configFile: join(dir, 'vite.config.ts'), logLevel: 'silent', server: { host: '127.0.0.1', port: 5240 + n++, strictPort: true, hmr: false, fs: { strict: false } } })
    await server.listen()
    url = `http://127.0.0.1:${server.config.server.port}/`
    consoleLog = []
    await fresh()
    const MAT = await inPage(`return useGraphStore.getState().nodes.find((n) => n.type === 'material').id`)
    const clip = await viewportClip()
    const add = (nodes, edges) => inPage(`const g = useGraphStore.getState(); g.setNodes([...g.nodes, ...${JSON.stringify(nodes)}]); g.setEdges([...g.edges, ...${JSON.stringify(edges).replaceAll('"MAT"', JSON.stringify(MAT))}])`)

    // --- same picture: no texture (control), static noise map, static noise normal map
    if (!SHORT) {
    R.plain = await shot(clip, `${label}-plain.png`)
    await add([{ id: 'tx', type: 'texture', position: { x: -400, y: 300 }, data: { mode: 1, resolution: 256, scale: 4, roughness: 0.5 } }], [{ id: 'e-tx', source: 'tx', sourceHandle: 'texture', target: 'MAT', targetHandle: 'map' }])
    await sleep(3000)
    R.noiseMap = await shot(clip, `${label}-noise-map.png`)
    await fresh()
    await add([{ id: 'tx', type: 'texture', position: { x: -600, y: 300 }, data: { mode: 1, resolution: 256, scale: 6, noiseType: 1 } }, { id: 'tn', type: 'texture', position: { x: -400, y: 300 }, data: { mode: 2, strength: 5 } }],
      [{ id: 'e-src', source: 'tx', sourceHandle: 'texture', target: 'tn', targetHandle: 'source' }, { id: 'e-tn', source: 'tn', sourceHandle: 'texture', target: 'MAT', targetHandle: 'normalMap' }])
    await sleep(3000)
    R.normalMap = await shot(clip, `${label}-normal-map.png`)
    log(`${label} pictures: plain ${R.plain}, noise map ${R.noiseMap}, noise normal map ${R.normalMap}`)
    }

    // --- smooth: Time cable while playing
    const cases = [
      ['Time->roughness 256', 256, 'roughness', { mode: 1, speed: 0.25, amplitude: 0.4, offset: 0.5 }],
      ['Time->roughness 512', 512, 'roughness', { mode: 1, speed: 0.25, amplitude: 0.4, offset: 0.5 }],
      ['Time->scale 256', 256, 'scale', { mode: 0, speed: 1 }],
    ]
    for (const [name, res, handle, time] of ONLY_PICTURES ? [] : SHORT ? cases.slice(0, 1) : cases) {
      await fresh()
      await add([{ id: 'tx', type: 'texture', position: { x: -400, y: 300 }, data: { mode: 1, resolution: res, scale: 4 } }, { id: 'tm', type: 'time', position: { x: -700, y: 300 }, data: time }],
        [{ id: 'e-tx', source: 'tx', sourceHandle: 'texture', target: 'MAT', targetHandle: 'map' }, { id: 'e-tm', source: 'tm', sourceHandle: 'value', target: 'tx', targetHandle: handle }])
      // Worker runs started (after build only): counts how often the texture is remade
      await evaluate(`(() => { window.__noiseRuns = 0; const orig = Worker.prototype.postMessage; Worker.prototype.postMessage = function (...a) { window.__noiseRuns++; return orig.apply(this, a) } })()`)
      await inPage(`useAnimationStore.getState().play()`)
      await sleep(1500)
      const runs0 = await evaluate('window.__noiseRuns')
      const w = await measureWindow()
      const runs = (await evaluate('window.__noiseRuns')) - runs0
      R[name] = { ...w, workerRunsPerSecond: +(runs / (WINDOW_MS / 1000)).toFixed(1), ...(SHORT ? {} : await changesPerSecond(clip)) }
      log(`${label} ${name}: ${JSON.stringify(R[name])}`)
    }
    R.consoleErrors = consoleLog.slice(0, 6)
    if (R.consoleErrors.length) log(`${label} console errors:`, R.consoleErrors)
    await send('Page.navigate', { url: 'about:blank' })
    await server.close(); server = null
  }
  const labels = Object.keys(results)
  if (labels.length > 1) {
    const [a, b] = labels.map((l) => results[l])
    console.log(`\nSAME PICTURE  noise map ${a.noiseMap === b.noiseMap ? 'identical' : 'DIFFERENT'}, noise normal map ${a.normalMap === b.normalMap ? 'identical' : 'DIFFERENT'} (control: textured differs from plain: ${b.noiseMap !== b.plain && b.normalMap !== b.plain})`)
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
