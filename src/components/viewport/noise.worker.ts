// Generates noise texture pixels off the main thread: generated there, a Time cable on a noise
// parameter dropped the viewport to 7 fps (256²) / 2 fps (512²). Client: useNoiseTextures.ts.
import { noisePixels, heightToNormalPixels } from '../../utils/noise-texture'

export type NoiseRequest = { id: number; props: Record<string, unknown>; normalStrength?: number }
export type NoiseResult = { id: number; size: number; pixels: Uint8ClampedArray<ArrayBuffer> }

const scope = self as unknown as {
  addEventListener(type: 'message', fn: (e: MessageEvent<NoiseRequest>) => void): void
  postMessage(msg: NoiseResult, transfer: Transferable[]): void
}

scope.addEventListener('message', (e) => {
  const { id, props, normalStrength } = e.data
  const { size, data } = noisePixels(props)
  const pixels = normalStrength === undefined ? data : heightToNormalPixels(data, size, size, normalStrength)
  scope.postMessage({ id, size, pixels }, [pixels.buffer])
})
