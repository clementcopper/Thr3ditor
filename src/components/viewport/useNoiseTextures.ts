import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { noiseKey, noiseParams } from '../../utils/noise-texture'
import type { NoiseRequest, NoiseResult } from './noise.worker'

export type NoiseSlot = { props: Record<string, unknown>; normalStrength?: number; colorSpace: THREE.ColorSpace }

// One worker for the app. Requests with the same key share one run: the editor viewport and the
// camera view each mount the mesh and ask for the same pixels.
let worker: Worker | null = null
let nextId = 0
const waiting = new Map<number, (r: NoiseResult) => void>()
const running = new Map<string, Promise<NoiseResult>>()

function requestNoise(slot: NoiseSlot): Promise<NoiseResult> {
  const key = noiseKey(slot.props, slot.normalStrength)
  const shared = running.get(key)
  if (shared) return shared
  if (!worker) {
    worker = new Worker(new URL('./noise.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (e: MessageEvent<NoiseResult>) => { waiting.get(e.data.id)?.(e.data); waiting.delete(e.data.id) }
  }
  const id = ++nextId
  const p = new Promise<NoiseResult>((resolve) => waiting.set(id, resolve)).finally(() => running.delete(key))
  running.set(key, p)
  // Only the values the generator reads: node data may carry an old image file as a data URL
  const n = noiseParams(slot.props)
  const msg: NoiseRequest = { id, props: { resolution: n.resolution, scale: n.tile, detail: n.detail, roughness: n.roughness, noiseType: n.noiseType }, normalStrength: slot.normalStrength }
  worker.postMessage(msg)
  return p
}

const slotKey = (s: NoiseSlot) => `${noiseKey(s.props, s.normalStrength)}:${s.colorSpace}`

/**
 * Noise textures per material slot, generated in a worker. While a slot's texture is being made,
 * newer values only mark it as wanted; when the run ends, the latest value goes next (values in
 * between are skipped). The previous texture stays on screen until the new one is ready.
 */
export function useNoiseTextures(slots: Record<string, NoiseSlot>): Record<string, THREE.Texture> {
  const [textures, setTextures] = useState<Record<string, THREE.Texture>>({})
  const state = useRef(new Map<string, { busy: boolean; shown: string | null }>())
  const slotsRef = useRef(slots)
  const texturesRef = useRef(textures)
  const alive = useRef(true)
  const joined = Object.entries(slots).map(([k, s]) => `${k}=${slotKey(s)}`).join('|')

  useEffect(() => { texturesRef.current = textures }, [textures])
  useEffect(() => {
    alive.current = true
    const slotState = state.current
    return () => {
      alive.current = false
      slotState.clear()
      Object.values(texturesRef.current).forEach((t) => t.dispose())
    }
  }, [])

  useEffect(() => {
    slotsRef.current = slots
    const run = (slot: string) => {
      const st = state.current.get(slot)
      const s = slotsRef.current[slot]
      if (!st || !s || st.busy) return
      const key = slotKey(s)
      if (key === st.shown) return
      st.busy = true
      requestNoise(s).then((r) => {
        st.busy = false
        if (!alive.current || state.current.get(slot) !== st) return
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = r.size
        canvas.getContext('2d')!.putImageData(new ImageData(r.pixels, r.size, r.size), 0, 0)
        const tex = new THREE.CanvasTexture(canvas)
        tex.colorSpace = s.colorSpace
        tex.wrapS = tex.wrapT = THREE.RepeatWrapping
        st.shown = key
        setTextures((prev) => { if (prev[slot] && prev[slot] !== tex) prev[slot].dispose(); return { ...prev, [slot]: tex } })
        run(slot)
      })
    }
    for (const slot of Object.keys(slots)) if (!state.current.has(slot)) state.current.set(slot, { busy: false, shown: null })
    const gone = [...state.current.keys()].filter((k) => !(k in slots))
    if (gone.length > 0) {
      gone.forEach((k) => state.current.delete(k))
      setTextures((prev) => {
        const next = { ...prev }
        for (const k of gone) { next[k]?.dispose(); delete next[k] }
        return next
      })
    }
    Object.keys(slots).forEach(run)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joined])

  return textures
}
