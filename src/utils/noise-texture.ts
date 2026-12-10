// Noise texture pixels for the Texture node (noise mode), shared by the main thread and noise.worker.ts.
// Pure functions on byte arrays: no DOM, so the worker can run them.

/** The values the generator really uses: scale and detail are rounded, resolution too. */
export function noiseParams(props: Record<string, unknown>) {
  const resolution = Math.round((props.resolution as number) ?? 256)
  const scale = (props.scale as number) ?? 4
  return {
    resolution,
    // Scale snaps to an integer: noise must tile exactly at the boundary for RepeatWrapping to work
    tile: Math.max(1, Math.round(scale)),
    detail: Math.max(1, Math.round((props.detail as number) ?? 4)),
    roughness: (props.roughness as number) ?? 0.5,
    noiseType: (props.noiseType as number) ?? 0,
  }
}

/** Same key ⇔ same pixels. A Time cable on Scale changes the raw value every frame, the image once per unit. */
export function noiseKey(props: Record<string, unknown>, normalStrength?: number): string {
  const p = noiseParams(props)
  return `${p.noiseType}:${p.tile}:${p.detail}:${p.roughness}:${p.resolution}${normalStrength === undefined ? '' : `:n${normalStrength}`}`
}

/** Grey RGBA height map, resolution × resolution, one tile period. */
export function noisePixels(props: Record<string, unknown>): { size: number; data: Uint8ClampedArray<ArrayBuffer> } {
  const { resolution, tile, detail, roughness, noiseType } = noiseParams(props)
  const tileX = tile, tileY = tile
  const data = new Uint8ClampedArray(resolution * resolution * 4)
  function hash(x: number, y: number) { const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123; return n - Math.floor(n) }
  // Tile in both X and Y — wrap lattice at tile period per octave
  function hashT(x: number, y: number, tx: number, ty: number) {
    return hash(((x % tx) + tx) % tx, ((y % ty) + ty) % ty)
  }
  function valueNoise(px: number, py: number, tx: number, ty: number) {
    const ix = Math.floor(px), iy = Math.floor(py), fx = px - ix, fy = py - iy
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy)
    return hashT(ix,iy,tx,ty)*(1-ux)*(1-uy)+hashT(ix+1,iy,tx,ty)*ux*(1-uy)+hashT(ix,iy+1,tx,ty)*(1-ux)*uy+hashT(ix+1,iy+1,tx,ty)*ux*uy
  }
  function noiseFbm(px: number, py: number) {
    let val=0,amp=1,freq=1,max=0
    for(let i=0;i<detail;i++){val+=valueNoise(px*freq,py*freq,tileX*freq,tileY*freq)*amp;max+=amp;amp*=roughness;freq*=2}
    return val/max
  }
  function ridgedFbm(px: number, py: number) {
    let val=0,amp=1,freq=1,max=0,prev=1
    for(let i=0;i<detail;i++){const n=1-Math.abs(valueNoise(px*freq,py*freq,tileX*freq,tileY*freq)*2-1);val+=n*n*amp*prev;prev=n*n;max+=amp;amp*=roughness;freq*=2}
    return max>0?val/max:0
  }
  function voronoiFbm(px: number, py: number) {
    let val=0,amp=1,freq=1,max=0
    for(let i=0;i<detail;i++){
      const tx=tileX*freq,ty=tileY*freq
      const gx=Math.floor(px*freq),gy=Math.floor(py*freq);let md=1e9
      for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
        const cx=((gx+dx)%tx+tx)%tx,cy=((gy+dy)%ty+ty)%ty
        const ox=hash(cx+0.5,cy),oy=hash(cx,cy+0.5)
        const nx=gx+dx+ox-px*freq,ny=gy+dy+oy-py*freq
        const d=Math.sqrt(nx*nx+ny*ny);if(d<md)md=d
      }
      val+=Math.min(1,md)*amp;max+=amp;amp*=roughness;freq*=2
    }
    return max>0?val/max:0
  }
  const fn = noiseType===2?voronoiFbm:noiseType===1?ridgedFbm:noiseFbm
  // Sample using tileX/tileY so the image covers exactly one tile period — RepeatWrapping then seals the seam
  for(let j=0;j<resolution;j++)for(let i=0;i<resolution;i++){const v=Math.round(fn((i/resolution)*tileX,(j/resolution)*tileY)*255),idx=(j*resolution+i)*4;data[idx]=v;data[idx+1]=v;data[idx+2]=v;data[idx+3]=255}
  return { size: resolution, data }
}

/** Normal map from a height map (red channel) using a Sobel gradient. */
export function heightToNormalPixels(src: Uint8ClampedArray, w: number, h: number, strength: number = 3): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(w * h * 4)
  const get = (x: number, y: number) => src[(((y % h) + h) % h * w + ((x % w) + w) % w) * 4] / 255
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Sobel 3×3
      const dx = (get(x+1,y-1) + 2*get(x+1,y) + get(x+1,y+1)) - (get(x-1,y-1) + 2*get(x-1,y) + get(x-1,y+1))
      const dy = (get(x-1,y+1) + 2*get(x,y+1) + get(x+1,y+1)) - (get(x-1,y-1) + 2*get(x,y-1) + get(x+1,y-1))
      const nx = -dx * strength, ny = -dy * strength, nz = 1
      const len = Math.sqrt(nx*nx + ny*ny + nz*nz)
      const i = (y * w + x) * 4
      out[i]   = Math.round((nx/len * 0.5 + 0.5) * 255)
      out[i+1] = Math.round((ny/len * 0.5 + 0.5) * 255)
      out[i+2] = Math.round((nz/len * 0.5 + 0.5) * 255)
      out[i+3] = 255
    }
  }
  return out
}
