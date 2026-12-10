import type { GraphNode, GraphEdge } from '../types/node-graph'
import type { ColorRampStop } from '../types/properties'
import { getNodeDef } from './node-registry'

export interface CompiledShaderGraph {
  fragmentShader: string
  /** Full custom vertex shader — unlit mode (shader/output → mesh directly) */
  vertexShader?: string
  /** PBR injection: prepend to Three.js vertex shader in onBeforeCompile */
  vertexPreamble?: string
  /** PBR injection: inject after #include <displacementmap_vertex> in onBeforeCompile */
  vertexBodyForPBR?: string
  uniforms: Record<string, { value: number | [number, number] | [number, number, number] | [number, number, number, number] }>
  uniformNodeMap: Record<string, string>  // "nodeId:propName" → uniformKey
  /** CPU float nodes wired to sfloat inputs: uniformKey → "sourceNodeId:sourceHandle" */
  bridgeUniforms: Record<string, string>
  /** Noise lib + uniform declarations for fragment shader injection (PBR mode) */
  fragmentPreamble?: string
  /** All intermediate variable computations (without gl_FragColor) for injection into Three.js main() */
  fragmentPBRBody?: string
  /** Per-channel GLSL expressions referencing variables from fragmentPBRBody */
  fragmentPBR?: {
    roughness?: string  // float expression
    metalness?: string  // float expression
    emissive?: string   // vec3 expression
    albedo?: string     // vec3 expression (shader-graph color used as PBR albedo)
  }
}

const SHADER_NODE_TYPES = new Set([
  'shader/uv', 'shader/time', 'shader/mouse', 'shader/position',
  'shader/noise', 'shader/gradient', 'shader/mix', 'shader/math',
  'shader/color', 'shader/number', 'shader/band', 'shader/component', 'shader/colorramp', 'shader/domainwarp',
  'shader/pattern', 'shader/dots', 'shader/lines',
  'shader/output',
])


const NOISE_PREAMBLE = `
// --- Shader Graph Noise Library ---
// 2D helpers
vec3 _sg_mod289(vec3 x){return x-floor(x*(1./289.))*289.;}
vec2 _sg_mod289v2(vec2 x){return x-floor(x*(1./289.))*289.;}
vec4 _sg_mod289v4(vec4 x){return x-floor(x*(1./289.))*289.;}
vec3 _sg_permute(vec3 x){return _sg_mod289(((x*34.)+10.)*x);}
vec4 _sg_permute4(vec4 x){return _sg_mod289v4(((x*34.)+10.)*x);}
vec4 _sg_taylorInvSqrt(vec4 r){return 1.79284291400159-.85373472095314*r;}

// 3D Simplex Noise (Ashima Arts)
float _sg_snoise3(vec3 v){
  const vec2 C=vec2(1./6.,1./3.);
  const vec4 D=vec4(0.,.5,1.,2.);
  vec3 i=floor(v+dot(v,C.yyy));
  vec3 x0=v-i+dot(i,C.xxx);
  vec3 g=step(x0.yzx,x0.xyz);
  vec3 l=1.-g;
  vec3 i1=min(g.xyz,l.zxy);
  vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx;
  vec3 x2=x0-i2+C.yyy;
  vec3 x3=x0-D.yyy;
  i=_sg_mod289(i);
  vec4 p=_sg_permute4(_sg_permute4(_sg_permute4(
    i.z+vec4(0.,i1.z,i2.z,1.))+
    i.y+vec4(0.,i1.y,i2.y,1.))+
    i.x+vec4(0.,i1.x,i2.x,1.));
  float n_=.142857142857;
  vec3 ns=n_*D.wyz-D.xzx;
  vec4 j=p-49.*floor(p*ns.z*ns.z);
  vec4 x_=floor(j*ns.z);
  vec4 y_=floor(j-7.*x_);
  vec4 xx=x_*ns.x+ns.yyyy;
  vec4 yy=y_*ns.x+ns.yyyy;
  vec4 h=1.-abs(xx)-abs(yy);
  vec4 b0=vec4(xx.xy,yy.xy);
  vec4 b1=vec4(xx.zw,yy.zw);
  vec4 s0=floor(b0)*2.+1.;
  vec4 s1=floor(b1)*2.+1.;
  vec4 sh=-step(h,vec4(0.));
  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy;
  vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x);
  vec3 p1=vec3(a0.zw,h.y);
  vec3 p2=vec3(a1.xy,h.z);
  vec3 p3=vec3(a1.zw,h.w);
  vec4 norm=_sg_taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
  p0*=norm.x; p1*=norm.y; p2*=norm.z; p3*=norm.w;
  vec4 m=max(.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.);
  m=m*m;
  return 42.*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}
// 3D fBm — XY = space, Z = time
float _sg_fbm3(vec3 p,int oct){
  float v=0.,a=.5;
  for(int i=0;i<8;i++){if(i>=oct)break; v+=a*_sg_snoise3(p); p*=2.; a*=.5;}
  return v*.5+.5;
}
float _sg_ridged3(vec3 p,int oct){
  float v=0.,a=.5;
  for(int i=0;i<8;i++){if(i>=oct)break; v+=a*(1.-abs(_sg_snoise3(p))); p*=2.; a*=.5;}
  return clamp(v,0.,1.);
}
// True 3D Voronoi (F1) — works seamlessly on any 3D surface
float _sg_voronoi3(vec3 p){
  vec3 ip=floor(p),fp=fract(p); float d=8.;
  for(int z=-1;z<=1;z++)for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){
    vec3 nb=vec3(float(x),float(y),float(z));
    vec3 rnd=fract(sin(vec3(
      dot(ip+nb,vec3(127.1,311.7,74.7)),
      dot(ip+nb,vec3(269.5,183.3,246.1)),
      dot(ip+nb,vec3(113.5,271.9,124.6))
    ))*43758.5453);
    vec3 diff=nb+rnd-fp;
    d=min(d,dot(diff,diff));
  }
  return clamp(sqrt(d),0.,1.);
}
// Worley (F2-F1) — cell wall/edge pattern, distinct from Voronoi F1
float _sg_worley3(vec3 p){
  vec3 ip=floor(p),fp=fract(p); float d1=8.,d2=8.;
  for(int z=-1;z<=1;z++)for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){
    vec3 nb=vec3(float(x),float(y),float(z));
    vec3 rnd=fract(sin(vec3(
      dot(ip+nb,vec3(127.1,311.7,74.7)),
      dot(ip+nb,vec3(269.5,183.3,246.1)),
      dot(ip+nb,vec3(113.5,271.9,124.6))
    ))*43758.5453);
    float d=dot(nb+rnd-fp,nb+rnd-fp);
    if(d<d1){d2=d1;d1=d;}else if(d<d2){d2=d;}
  }
  return clamp(sqrt(d2)-sqrt(d1),0.,1.);
}
// Curl noise (scalar) — 2D curl of fBm vector field → swirling flow patterns
float _sg_curl3(vec3 p,int oct){
  float h=0.1;
  float dFy_dx=(_sg_fbm3(p+vec3(h,0.,0.)+vec3(5.2,1.3,2.8),oct)-_sg_fbm3(p-vec3(h,0.,0.)+vec3(5.2,1.3,2.8),oct));
  float dFx_dy=(_sg_fbm3(p+vec3(0.,h,0.),oct)-_sg_fbm3(p-vec3(0.,h,0.),oct));
  return clamp((dFy_dx-dFx_dy)*0.5/(2.*h)+0.5,0.,1.);
}
`

// BFS backwards from outputNode through shader edges to collect all upstream shader nodes
function collectShaderNodes(
  outputNodeId: string,
  nodes: GraphNode[],
  edges: GraphEdge[],
): Set<string> {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]))
  const visited = new Set<string>()
  const queue = [outputNodeId]
  while (queue.length > 0) {
    const id = queue.shift()!
    if (visited.has(id)) continue
    visited.add(id)
    for (const edge of edges) {
      if (edge.target === id) {
        const src = nodeMap.get(edge.source)
        if (src && SHADER_NODE_TYPES.has(src.type)) {
          queue.push(src.id)
        }
      }
    }
  }
  return visited
}

// Kahn's algorithm topological sort
function topoSort(nodeIds: string[], edges: GraphEdge[]): string[] {
  const idSet = new Set(nodeIds)
  const inDeg = new Map<string, number>()
  const adj = new Map<string, string[]>()
  for (const id of nodeIds) {
    inDeg.set(id, 0)
    adj.set(id, [])
  }
  for (const edge of edges) {
    if (idSet.has(edge.source) && idSet.has(edge.target)) {
      adj.get(edge.source)!.push(edge.target)
      inDeg.set(edge.target, (inDeg.get(edge.target) ?? 0) + 1)
    }
  }
  const queue = nodeIds.filter((id) => (inDeg.get(id) ?? 0) === 0)
  const result: string[] = []
  while (queue.length > 0) {
    const id = queue.shift()!
    result.push(id)
    for (const next of adj.get(id) ?? []) {
      const deg = (inDeg.get(next) ?? 0) - 1
      inDeg.set(next, deg)
      if (deg === 0) queue.push(next)
    }
  }
  return result
}

function getNodeProps(node: GraphNode): Record<string, unknown> {
  const def = getNodeDef(node.type)
  return { ...(def?.defaults ?? {}), ...node.data }
}

// Extract a vec3 value from a color property [r,g,b,a] or [r,g,b]
function colorToVec3(val: unknown): [number, number, number] {
  if (Array.isArray(val) && val.length >= 3) {
    return [val[0] as number, val[1] as number, val[2] as number]
  }
  return [1, 1, 1]
}



/** GLSL for a Shader Time node: `uTime * speed`, shaped by the node's mode. One source for fragment and vertex pass. */
function shaderTimeLines(mode: number, i: number, speedExpr: string, outVar: string): string[] {
  const t = `_st_t${i}`
  const f = `_st_f${i}`
  const lines = [`float ${t} = uTime * ${speedExpr};`]
  let expr: string
  switch (mode) {
    case 1: expr = `fract(${t})`; break                                           // Sawtooth
    case 2: expr = `sin(${t} * 6.28318) * 0.5 + 0.5`; break                       // Sine
    case 3: expr = `step(0.5, fract(${t}))`; break                                // Square
    case 4: expr = `abs(sin(${t} * 3.14159))`; break                              // Bounce
    case 5: lines.push(`float ${f}=fract(${t});`); expr = `${f}*${f}`; break       // Ease-In
    case 6: lines.push(`float ${f}=fract(${t});`); expr = `1.0-(1.0-${f})*(1.0-${f})`; break  // Ease-Out
    case 7: lines.push(`float ${f}=fract(${t});`); expr = `${f}<0.5?2.0*${f}*${f}:1.0-2.0*(1.0-${f})*(1.0-${f})`; break  // Ease-In-Out
    default: expr = t; break                                                      // Linear
  }
  lines.push(`float ${outVar} = ${expr};`)
  return lines
}

export function compileShaderGraph(
  outputNodeId: string,
  nodes: GraphNode[],
  edges: GraphEdge[],
): CompiledShaderGraph {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]))
  const shaderNodeIds = collectShaderNodes(outputNodeId, nodes, edges)
  const sorted = topoSort([...shaderNodeIds], edges)

  // Map nodeId → topo index
  const topoIdx = new Map<string, number>()
  sorted.forEach((id, i) => topoIdx.set(id, i))

  // Map nodeId → primary output variable name in GLSL
  const nodeVar = new Map<string, string>()
  // Per-output variables for multi-output nodes: "nodeId:portHandle" → varName
  const portVar = new Map<string, string>()

  // Accumulated shader sections
  const uniformDecls: string[] = [
    'uniform float uTime;',
    'uniform vec2 uMouse;',
    'uniform vec2 uResolution;',
    'uniform float uAspect;',
    'varying vec2 vUv;',
    'varying vec3 vPosition;',
  ]
  const bodyLines: string[] = []
  const uniforms: Record<string, { value: number | [number, number] | [number, number, number] | [number, number, number, number] }> = {}
  const uniformNodeMap: Record<string, string> = {}
  const bridgeUniforms: Record<string, string> = {}  // uniformKey → "srcNodeId:srcHandle"
  let needsNoise = false
  const outputPBR: NonNullable<CompiledShaderGraph['fragmentPBR']> = {}

  // Helper: create a uniform for a float property
  function makeFloatUniform(node: GraphNode, propName: string, idx: number): string {
    const key = `_u${idx}_${propName}`
    const props = getNodeProps(node)
    const val = (props[propName] as number) ?? 0
    uniformDecls.push(`uniform float ${key};`)
    uniforms[key] = { value: val }
    uniformNodeMap[`${node.id}:${propName}`] = key
    return key
  }

  // Helper: create a uniform for a vec3 color property
  function makeVec3Uniform(node: GraphNode, propName: string, idx: number): string {
    const key = `_u${idx}_${propName}`
    const props = getNodeProps(node)
    const val = colorToVec3(props[propName])
    uniformDecls.push(`uniform vec3 ${key};`)
    uniforms[key] = { value: val }
    uniformNodeMap[`${node.id}:${propName}`] = key
    return key
  }

  // Helper: create a uniform for a vec4 color property (rgba)
  function makeVec4Uniform(node: GraphNode, propName: string, idx: number): string {
    const key = `_u${idx}_${propName}`
    const props = getNodeProps(node)
    const val = props[propName] as number[] ?? [1, 1, 1, 1]
    uniformDecls.push(`uniform vec4 ${key};`)
    uniforms[key] = { value: [val[0] ?? 1, val[1] ?? 1, val[2] ?? 1, val[3] ?? 1] as [number, number, number, number] }
    uniformNodeMap[`${node.id}:${propName}`] = key
    return key
  }

  // Helper: get resolved input expression (connected shader var, bridge uniform, or null)
  function resolvedInput(nodeId: string, portName: string): string | null {
    const edge = edges.find((e) => e.target === nodeId && e.targetHandle === portName)
    if (!edge) return null
    // Check per-port variable first (multi-output nodes like shader/color)
    const pk = `${edge.source}:${edge.sourceHandle}`
    if (portVar.has(pk)) return portVar.get(pk)!
    // Shader graph node — use its primary GLSL variable
    if (nodeVar.has(edge.source)) return nodeVar.get(edge.source)!
    // CPU float node — create a bridge uniform (evaluated at 60fps in useFrame)
    const srcNode = nodeMap.get(edge.source)
    if (srcNode) {
      const bridgeKey = `_br_${edge.source.replace(/[^a-zA-Z0-9]/g, '_')}`
      if (!bridgeUniforms[bridgeKey]) {
        uniformDecls.push(`uniform float ${bridgeKey};`)
        uniforms[bridgeKey] = { value: 0 }
        bridgeUniforms[bridgeKey] = `${edge.source}:${edge.sourceHandle}`
      }
      return bridgeKey
    }
    return null
  }

  for (const id of sorted) {
    const node = nodeMap.get(id)
    if (!node) continue
    const i = topoIdx.get(id) ?? 0
    const props = getNodeProps(node)
    const outVar = `_n${i}`

    switch (node.type) {
      case 'shader/uv': {
        bodyLines.push(`vec2 ${outVar} = vUv;`)
        nodeVar.set(id, outVar)
        break
      }

      case 'shader/mouse': {
        bodyLines.push(`vec2 ${outVar} = uMouse;`)
        nodeVar.set(id, outVar)
        break
      }

      case 'shader/position': {
        bodyLines.push(`vec3 ${outVar} = vPosition;`)
        nodeVar.set(id, outVar)
        break
      }

      case 'shader/time': {
        const speedU = makeFloatUniform(node, 'speed', i)
        for (const l of shaderTimeLines(Number(props.mode ?? 0), i, speedU, outVar)) bodyLines.push(l)
        nodeVar.set(id, outVar)
        break
      }

      case 'shader/number': {
        const valU = makeFloatUniform(node, 'value', i)
        bodyLines.push(`float ${outVar} = ${valU};`)
        nodeVar.set(id, outVar)
        break
      }

      case 'shader/color': {
        const colorMode = Number(props.colorMode ?? 0)
        const cVar = `_n${i}_c`
        const vVar = `_n${i}_v`

        if (colorMode === 1) {
          // Mix
          const aIn = resolvedInput(id, 'colorA')
          const aExpr = aIn ?? makeVec3Uniform(node, 'colorA', i)
          const bIn = resolvedInput(id, 'colorB')
          const bExpr = bIn ?? makeVec3Uniform(node, 'colorB', i)
          const tIn = resolvedInput(id, 't')
          const tExpr = tIn ?? makeFloatUniform(node, 't', i)
          bodyLines.push(`vec3 ${cVar} = mix(${aExpr}, ${bExpr}, clamp(${tExpr}, 0.0, 1.0));`)
          bodyLines.push(`float ${vVar} = dot(${cVar}, vec3(0.2126, 0.7152, 0.0722));`)
        } else if (colorMode === 2) {
          // Ramp
          const tIn = resolvedInput(id, 't')
          const tExpr = tIn ?? makeFloatUniform(node, 't', i)
          const rawStops = props.stops as import('../types/properties').ColorRampStop[] | undefined
          const stops = (rawStops && rawStops.length >= 2 ? rawStops : [
            { pos: 0, color: [0, 0, 0, 1] as [number, number, number, number] },
            { pos: 1, color: [1, 1, 1, 1] as [number, number, number, number] },
          ]).slice().sort((a, b) => a.pos - b.pos)
          const posUniforms: string[] = []
          const colUniforms: string[] = []
          for (let j = 0; j < stops.length; j++) {
            const pk = `_u${i}_p${j}`
            uniformDecls.push(`uniform float ${pk};`)
            uniforms[pk] = { value: stops[j].pos }
            posUniforms.push(pk)
            const ck = `_u${i}_s${j}`
            uniformDecls.push(`uniform vec3 ${ck};`)
            uniforms[ck] = { value: [stops[j].color[0], stops[j].color[1], stops[j].color[2]] as [number, number, number] }
            uniformNodeMap[`${node.id}:stops[${j}].color`] = ck
            colUniforms.push(ck)
          }
          const tVar = `_ramp_t${i}`
          bodyLines.push(`float ${tVar} = clamp(${tExpr}, 0.0, 1.0);`)
          bodyLines.push(`vec3 ${cVar} = mix(${colUniforms[0]}, ${colUniforms[1]}, clamp((${tVar} - ${posUniforms[0]}) / max(${posUniforms[1]} - ${posUniforms[0]}, 0.0001), 0.0, 1.0));`)
          for (let j = 1; j < stops.length - 1; j++) {
            const nextVar = `_ramp_next${i}_${j}`
            bodyLines.push(`vec3 ${nextVar} = mix(${colUniforms[j]}, ${colUniforms[j + 1]}, clamp((${tVar} - ${posUniforms[j]}) / max(${posUniforms[j + 1]} - ${posUniforms[j]}, 0.0001), 0.0, 1.0));`)
            bodyLines.push(`${cVar} = mix(${cVar}, ${nextVar}, step(${posUniforms[j]}, ${tVar}));`)
          }
          bodyLines.push(`float ${vVar} = dot(${cVar}, vec3(0.2126, 0.7152, 0.0722));`)
        } else {
          // Mode 0: Constant color with optional per-channel overrides
          const colorU = makeVec4Uniform(node, 'color', i)
          const rIn = resolvedInput(id, 'r')
          const gIn = resolvedInput(id, 'g')
          const bIn = resolvedInput(id, 'b')
          // When any channel is connected, unconnected channels default to 0 (not static white)
          const anyConnected = rIn !== null || gIn !== null || bIn !== null
          const rExpr = rIn ?? (anyConnected ? '0.0' : `${colorU}.r`)
          const gExpr = gIn ?? (anyConnected ? '0.0' : `${colorU}.g`)
          const bExpr = bIn ?? (anyConnected ? '0.0' : `${colorU}.b`)
          bodyLines.push(`vec3 ${cVar} = vec3(${rExpr}, ${gExpr}, ${bExpr});`)
          bodyLines.push(`float ${vVar} = dot(${cVar}, vec3(0.2126, 0.7152, 0.0722));`)
        }

        portVar.set(`${id}:color`, cVar)
        portVar.set(`${id}:value`, vVar)
        nodeVar.set(id, cVar)
        break
      }

      case 'shader/noise': {
        needsNoise = true
        const scaleIn = resolvedInput(id, 'scale')
        const scaleExpr = scaleIn ?? makeFloatUniform(node, 'scale', i)
        const timeIn = resolvedInput(id, 'time')
        const timeExpr = timeIn ?? `(uTime * ${makeFloatUniform(node, 'timeSpeed', i)})`
        const seedIn = resolvedInput(id, 'seed')
        const seedExpr = seedIn ?? makeFloatUniform(node, 'seed', i)
        const detailU = makeFloatUniform(node, 'detail', i)
        const noiseType = Number(props.noiseType ?? 0)

        // Position port takes priority over UV — avoids UV seam on meshes
        const posIn = resolvedInput(id, 'position')
        let p3: string
        if (posIn) {
          p3 = `${posIn} * ${scaleExpr} + vec3(${seedExpr}, ${seedExpr}, ${timeExpr})`
        } else {
          const uvIn = resolvedInput(id, 'uv') ?? 'vUv'
          p3 = `vec3(${uvIn} * ${scaleExpr} + vec2(${seedExpr}), ${timeExpr})`
        }

        const mkNoise = (p: string): string => {
          if (noiseType === 4) return `_sg_curl3(${p}, int(${detailU}))`
          if (noiseType === 3) return `_sg_worley3(${p})`
          if (noiseType === 2) return `_sg_voronoi3(${p})`
          if (noiseType === 1) return `_sg_ridged3(${p}, int(${detailU}))`
          return `_sg_fbm3(${p}, int(${detailU}))`
        }

        makeFloatUniform(node, 'bevel', i)  // registered here; only used in displacement vertex path
        bodyLines.push(`float ${outVar} = ${mkNoise(p3)};`)
        const noiseColorVar = `_ns_col${i}`
        bodyLines.push(`vec3 ${noiseColorVar} = vec3(${outVar});`)
        portVar.set(`${id}:value`, outVar)
        portVar.set(`${id}:color`, noiseColorVar)
        nodeVar.set(id, outVar)
        break
      }

      case 'shader/gradient': {
        const tIn = resolvedInput(id, 't')
        const tExpr = tIn ?? makeFloatUniform(node, 't', i)
        const colorAU = makeVec3Uniform(node, 'colorA', i)
        const colorBU = makeVec3Uniform(node, 'colorB', i)
        bodyLines.push(`vec3 ${outVar} = mix(${colorAU}, ${colorBU}, clamp(${tExpr}, 0.0, 1.0));`)
        nodeVar.set(id, outVar)
        break
      }

      case 'shader/mix': {
        const aIn = resolvedInput(id, 'a')
        const aExpr = aIn ?? makeVec3Uniform(node, 'a', i)
        const bIn = resolvedInput(id, 'b')
        const bExpr = bIn ?? makeVec3Uniform(node, 'b', i)
        const tIn = resolvedInput(id, 't')
        const tExpr = tIn ?? makeFloatUniform(node, 't', i)
        bodyLines.push(`vec3 ${outVar} = mix(${aExpr}, ${bExpr}, clamp(${tExpr}, 0.0, 1.0));`)
        nodeVar.set(id, outVar)
        break
      }

      case 'shader/math': {
        const op = Number(props.op ?? 0)
        if (op === 9) {  // Number — constant, no inputs
          const valU = makeFloatUniform(node, 'value', i)
          const valExpr = node.data.colorMode ? `(${valU} / 255.0)` : valU
          bodyLines.push(`float ${outVar} = ${valExpr};`)
          nodeVar.set(id, outVar)
          break
        }
        const aIn = resolvedInput(id, 'a')
        const aExpr = aIn ?? makeFloatUniform(node, 'a', i)
        let mathExpr: string
        if (op === 7) {  // Lerp
          const bIn = resolvedInput(id, 'b')
          const bExpr = bIn ?? makeFloatUniform(node, 'b', i)
          const tIn = resolvedInput(id, 't')
          const tExpr = tIn ?? makeFloatUniform(node, 'lerpT', i)
          mathExpr = `mix(${aExpr}, ${bExpr}, clamp(${tExpr}, 0.0, 1.0))`
        } else if (op <= 2) {  // Multiply(0), Add(1), Subtract(2)
          const bIn = resolvedInput(id, 'b')
          const bExpr = bIn ?? makeFloatUniform(node, 'b', i)
          switch (op) {
            case 1:  mathExpr = `${aExpr} + ${bExpr}`; break
            case 2:  mathExpr = `${aExpr} - ${bExpr}`; break
            default: mathExpr = `${aExpr} * ${bExpr}`; break
          }
        } else {
          switch (op) {
            case 4:  mathExpr = `cos(${aExpr})`; break
            case 5:  mathExpr = `abs(${aExpr})`; break
            case 6:  mathExpr = `clamp(${aExpr}, 0.0, 1.0)`; break
            case 8:  mathExpr = `fract(${aExpr})`; break
            default: mathExpr = `sin(${aExpr})`; break  // Sin
          }
        }
        bodyLines.push(`float ${outVar} = ${mathExpr};`)
        nodeVar.set(id, outVar)
        break
      }

      case 'shader/band': {
        const tIn = resolvedInput(id, 't')
        const tExpr = tIn ?? '0.0'
        const centerIn = resolvedInput(id, 'center')
        const centerExpr = centerIn ?? makeFloatUniform(node, 'center', i)
        const widthIn = resolvedInput(id, 'width')
        const widthExpr = widthIn ?? makeFloatUniform(node, 'width', i)
        const sharpU = makeFloatUniform(node, 'sharp', i)
        // smoothstep band: 1 at center, 0 outside width
        // sharpness 0 = fully soft (gradual), 1 = hard edge
        const dVar = `_band_d${i}`
        const halfW = `_band_hw${i}`
        const softW = `_band_sw${i}`
        bodyLines.push(`float ${dVar} = abs(${tExpr} - ${centerExpr});`)
        bodyLines.push(`float ${halfW} = max(${widthExpr} * 0.5, 0.0001);`)
        bodyLines.push(`float ${softW} = ${halfW} * (1.0 - ${sharpU});`)
        bodyLines.push(`float ${outVar} = 1.0 - smoothstep(${halfW} - ${softW}, ${halfW} + ${softW}, ${dVar});`)
        nodeVar.set(id, outVar)
        break
      }

      case 'shader/component': {
        const vecIn = resolvedInput(id, 'vec')
        const vecExpr = vecIn ?? 'vPosition'
        const comp = Number(props.component ?? 1)
        const swizzle = comp === 0 ? 'x' : comp === 2 ? 'z' : 'y'
        bodyLines.push(`float ${outVar} = ${vecExpr}.${swizzle};`)
        nodeVar.set(id, outVar)
        break
      }

      case 'shader/colorramp': {
        const tIn = resolvedInput(id, 't')
        const tExpr = tIn ?? makeFloatUniform(node, 't', i)
        const rawStops = props.stops as ColorRampStop[] | undefined
        const stops = (rawStops && rawStops.length >= 2 ? rawStops : [
          { pos: 0, color: [0, 0, 0, 1] as [number, number, number, number] },
          { pos: 1, color: [1, 1, 1, 1] as [number, number, number, number] },
        ]).slice().sort((a, b) => a.pos - b.pos)

        // Declare position + color uniforms for each stop
        const posUniforms: string[] = []
        const colUniforms: string[] = []
        for (let j = 0; j < stops.length; j++) {
          const pk = `_u${i}_p${j}`
          uniformDecls.push(`uniform float ${pk};`)
          uniforms[pk] = { value: stops[j].pos }
          posUniforms.push(pk)

          const ck = `_u${i}_s${j}`
          uniformDecls.push(`uniform vec3 ${ck};`)
          uniforms[ck] = { value: [stops[j].color[0], stops[j].color[1], stops[j].color[2]] as [number, number, number] }
          uniformNodeMap[`${node.id}:stops[${j}].color`] = ck
          colUniforms.push(ck)
        }

        // Generate GLSL mix chain
        const tVar = `_ramp_t${i}`
        bodyLines.push(`float ${tVar} = clamp(${tExpr}, 0.0, 1.0);`)
        // First segment
        bodyLines.push(`vec3 ${outVar} = mix(${colUniforms[0]}, ${colUniforms[1]}, clamp((${tVar} - ${posUniforms[0]}) / max(${posUniforms[1]} - ${posUniforms[0]}, 0.0001), 0.0, 1.0));`)
        // Subsequent segments
        for (let j = 1; j < stops.length - 1; j++) {
          const nextVar = `_ramp_next${i}_${j}`
          bodyLines.push(`vec3 ${nextVar} = mix(${colUniforms[j]}, ${colUniforms[j + 1]}, clamp((${tVar} - ${posUniforms[j]}) / max(${posUniforms[j + 1]} - ${posUniforms[j]}, 0.0001), 0.0, 1.0));`)
          bodyLines.push(`${outVar} = mix(${outVar}, ${nextVar}, step(${posUniforms[j]}, ${tVar}));`)
        }

        nodeVar.set(id, outVar)
        break
      }

      case 'shader/domainwarp': {
        needsNoise = true
        const posIn = resolvedInput(id, 'position')
        const posExpr = posIn ?? 'vPosition'
        const strengthIn = resolvedInput(id, 'strength')
        const strengthExpr = strengthIn ?? makeFloatUniform(node, 'strength', i)
        const timeIn = resolvedInput(id, 'time')
        const timeExpr = timeIn ?? `(uTime * ${makeFloatUniform(node, 'timeSpeed', i)})`
        const scaleU = makeFloatUniform(node, 'scale', i)
        const octavesU = makeFloatUniform(node, 'octaves', i)

        // Scale + animate the input position
        const pVar = `_dw_p${i}`
        bodyLines.push(`vec3 ${pVar} = ${posExpr} * ${scaleU} + vec3(0.0, 0.0, ${timeExpr});`)
        // Three fBm samples for x/y/z warp directions (Inigo Quilez offsets)
        const qxVar = `_dw_qx${i}`
        const qyVar = `_dw_qy${i}`
        const qzVar = `_dw_qz${i}`
        bodyLines.push(`float ${qxVar} = _sg_fbm3(${pVar} + vec3(0.0, 0.0, 0.0), int(${octavesU}));`)
        bodyLines.push(`float ${qyVar} = _sg_fbm3(${pVar} + vec3(5.2, 1.3, 2.8), int(${octavesU}));`)
        bodyLines.push(`float ${qzVar} = _sg_fbm3(${pVar} + vec3(3.7, 9.2, 8.1), int(${octavesU}));`)
        bodyLines.push(`vec3 ${outVar} = ${posExpr} + vec3(${qxVar}, ${qyVar}, ${qzVar}) * ${strengthExpr};`)
        nodeVar.set(id, outVar)
        break
      }

      case 'shader/pattern': {
        const mode = Number(props.mode ?? 0)
        const posIn = resolvedInput(id, 'position')
        let coord2D: string
        if (posIn) {
          // Spherical UV from 3D position — seamless on sphere, no linear distortion at poles
          bodyLines.push(`vec3 _pt_npos${i} = normalize(${posIn});`)
          bodyLines.push(`vec2 _pt_coord${i} = vec2(atan(_pt_npos${i}.z, _pt_npos${i}.x) * 0.15915494 + 0.5, acos(clamp(_pt_npos${i}.y, -1.0, 1.0)) * 0.31830989);`)
          coord2D = `_pt_coord${i}`
        } else {
          coord2D = resolvedInput(id, 'uv') ?? 'vUv'
        }

        const scaleIn  = resolvedInput(id, 'scale')
        const scaleExpr = scaleIn ?? makeFloatUniform(node, 'scale', i)
        const softIn   = resolvedInput(id, 'softness')
        const softExpr  = softIn ?? makeFloatUniform(node, 'softness', i)
        const fgIn  = resolvedInput(id, 'colorFG')
        const fgExpr = fgIn ?? makeVec3Uniform(node, 'colorFG', i)
        const bgIn  = resolvedInput(id, 'colorBG')
        const bgExpr = bgIn ?? makeVec3Uniform(node, 'colorBG', i)
        const timeIn   = resolvedInput(id, 'time')
        const timeExpr = timeIn ?? `(uTime * ${makeFloatUniform(node, 'timeSpeed', i)})`

        const cVar = `${outVar}_c`
        const vVar = `${outVar}_v`

        if (mode === 0) {
          const layout      = Number(props.layout ?? 0)
          const mouseEffect = Number(props.mouseEffect ?? 0)
          const mouseIn     = resolvedInput(id, 'mouse')
          const radIn       = resolvedInput(id, 'radius')
          const radExpr     = radIn ?? makeFloatUniform(node, 'radius', i)
          const mouseRadExpr = mouseIn && mouseEffect > 0 ? makeFloatUniform(node, 'mouseRadius', i) : '0.2'
          const mouseStrExpr = mouseIn && mouseEffect > 0 ? makeFloatUniform(node, 'mouseStrength', i) : '0.5'

          bodyLines.push(`float _pt_edge${i} = ${softExpr} * 0.08 + 0.001;`)

          // Shared helper: emit distance/influence/direction lines after _pt_mVec is already pushed.
          // dirExpr: GLSL for direction in cell space (may reference _pt_mPx which this fn pushes first).
          // Returns the effective radius expression (possibly modified by Grow/Shrink).
          const emitMouse = (dirExpr: string): string => {
            bodyLines.push(`vec2 _pt_mPx${i} = vec2(_pt_mVec${i}.x * uAspect, _pt_mVec${i}.y);`)
            bodyLines.push(`float _pt_mDist${i} = length(_pt_mPx${i});`)
            bodyLines.push(`float _pt_mInfl${i} = 1.0 - smoothstep(0.0, ${mouseRadExpr}, _pt_mDist${i});`)
            bodyLines.push(`vec2 _pt_mDir${i} = normalize(${dirExpr} + vec2(0.00001, 0.0));`)
            if (mouseEffect === 1) bodyLines.push(`_pt_cell${i} -= _pt_mInfl${i} * ${mouseStrExpr} * _pt_mDir${i} * 0.45;`)
            else if (mouseEffect === 2) bodyLines.push(`_pt_cell${i} += _pt_mInfl${i} * ${mouseStrExpr} * _pt_mDir${i} * 0.45;`)
            bodyLines.push(`float _pt_d${i} = length(_pt_cell${i});`)
            let er = radExpr
            if (mouseEffect === 3) { bodyLines.push(`float _pt_effRad${i} = ${radExpr} + _pt_mInfl${i} * ${mouseStrExpr} * (0.5 - ${radExpr});`); er = `_pt_effRad${i}` }
            else if (mouseEffect === 4) { bodyLines.push(`float _pt_effRad${i} = max(0.0, ${radExpr} * (1.0 - _pt_mInfl${i} * ${mouseStrExpr}));`); er = `_pt_effRad${i}` }
            return er
          }

          if (layout === 1) {
            // Hex
            bodyLines.push(`float _pt_scaleY${i} = ${scaleExpr} / uAspect;`)
            if (mouseIn && mouseEffect > 0) {
              bodyLines.push(`vec2 _pt_ts${i} = vec2(${timeExpr}, 0.0);`)
              bodyLines.push(`float _pt_row${i} = floor(${coord2D}.y * _pt_scaleY${i});`)
              bodyLines.push(`float _pt_hoff${i} = 0.5 * mod(_pt_row${i}, 2.0) / ${scaleExpr};`)
              bodyLines.push(`vec2 _pt_hexC${i} = vec2(${coord2D}.x + _pt_hoff${i}, ${coord2D}.y);`)
              bodyLines.push(`vec2 _pt_cIdx${i} = floor(_pt_hexC${i} * vec2(${scaleExpr}, _pt_scaleY${i}) + _pt_ts${i});`)
              bodyLines.push(`vec2 _pt_cell${i} = _pt_hexC${i} * vec2(${scaleExpr}, _pt_scaleY${i}) + _pt_ts${i} - _pt_cIdx${i} - 0.5;`)
              bodyLines.push(`vec2 _pt_ctrS${i} = (_pt_cIdx${i} + 0.5 - _pt_ts${i}) / vec2(${scaleExpr}, _pt_scaleY${i});`)
              bodyLines.push(`vec2 _pt_dotCtr${i} = vec2(_pt_ctrS${i}.x - _pt_hoff${i}, _pt_ctrS${i}.y);`)
              bodyLines.push(`vec2 _pt_mVec${i} = ${mouseIn} - _pt_dotCtr${i};`)
              const er = emitMouse(`_pt_mPx${i}`)
              bodyLines.push(`float ${vVar} = 1.0 - smoothstep(${er} - _pt_edge${i}, ${er} + _pt_edge${i}, _pt_d${i});`)
            } else {
              bodyLines.push(`float _pt_row${i} = floor(${coord2D}.y * _pt_scaleY${i});`)
              bodyLines.push(`float _pt_hoff${i} = 0.5 * mod(_pt_row${i}, 2.0) / ${scaleExpr};`)
              bodyLines.push(`vec2 _pt_cell${i} = fract(vec2(${coord2D}.x + _pt_hoff${i}, ${coord2D}.y) * vec2(${scaleExpr}, _pt_scaleY${i}) + vec2(${timeExpr}, 0.0)) - 0.5;`)
              bodyLines.push(`float _pt_d${i} = length(_pt_cell${i});`)
              bodyLines.push(`float ${vVar} = 1.0 - smoothstep(${radExpr} - _pt_edge${i}, ${radExpr} + _pt_edge${i}, _pt_d${i});`)
            }
          } else if (layout === 2) {
            // Diagonal — cell space is 45°-rotated, so mouse direction must be rotated to match
            if (mouseIn && mouseEffect > 0) {
              const scaleD = `(${scaleExpr} / uAspect)`
              bodyLines.push(`vec2 _pt_ts${i} = vec2(${timeExpr}, 0.0);`)
              bodyLines.push(`vec2 _pt_sq${i} = vec2(${coord2D}.x * uAspect, ${coord2D}.y);`)
              bodyLines.push(`vec2 _pt_rot${i} = vec2(0.7071 * _pt_sq${i}.x - 0.7071 * _pt_sq${i}.y, 0.7071 * _pt_sq${i}.x + 0.7071 * _pt_sq${i}.y);`)
              bodyLines.push(`vec2 _pt_cIdx${i} = floor(_pt_rot${i} * ${scaleD} + _pt_ts${i});`)
              bodyLines.push(`vec2 _pt_cell${i} = _pt_rot${i} * ${scaleD} + _pt_ts${i} - _pt_cIdx${i} - 0.5;`)
              // Invert back to UV: un-scale → inverse-rotate (R^T) → un-aspect X
              bodyLines.push(`vec2 _pt_ctrRot${i} = (_pt_cIdx${i} + 0.5 - _pt_ts${i}) / ${scaleD};`)
              bodyLines.push(`vec2 _pt_ctrSq${i} = vec2(0.7071 * _pt_ctrRot${i}.x + 0.7071 * _pt_ctrRot${i}.y, -0.7071 * _pt_ctrRot${i}.x + 0.7071 * _pt_ctrRot${i}.y);`)
              bodyLines.push(`vec2 _pt_dotCtr${i} = vec2(_pt_ctrSq${i}.x / uAspect, _pt_ctrSq${i}.y);`)
              bodyLines.push(`vec2 _pt_mVec${i} = ${mouseIn} - _pt_dotCtr${i};`)
              // Rotate pixel-space direction into the 45°-rotated cell space
              const diagDir = `vec2(0.7071 * _pt_mPx${i}.x - 0.7071 * _pt_mPx${i}.y, 0.7071 * _pt_mPx${i}.x + 0.7071 * _pt_mPx${i}.y)`
              const er = emitMouse(diagDir)
              bodyLines.push(`float ${vVar} = 1.0 - smoothstep(${er} - _pt_edge${i}, ${er} + _pt_edge${i}, _pt_d${i});`)
            } else {
              bodyLines.push(`vec2 _pt_sq${i} = vec2(${coord2D}.x * uAspect, ${coord2D}.y);`)
              bodyLines.push(`vec2 _pt_rot${i} = vec2(0.7071 * _pt_sq${i}.x - 0.7071 * _pt_sq${i}.y, 0.7071 * _pt_sq${i}.x + 0.7071 * _pt_sq${i}.y);`)
              bodyLines.push(`vec2 _pt_cell${i} = fract(_pt_rot${i} * (${scaleExpr} / uAspect) + vec2(${timeExpr}, 0.0)) - 0.5;`)
              bodyLines.push(`float _pt_d${i} = length(_pt_cell${i});`)
              bodyLines.push(`float ${vVar} = 1.0 - smoothstep(${radExpr} - _pt_edge${i}, ${radExpr} + _pt_edge${i}, _pt_d${i});`)
            }
          } else {
            // Grid
            bodyLines.push(`float _pt_scaleY${i} = ${scaleExpr} / uAspect;`)
            if (mouseIn && mouseEffect > 0) {
              bodyLines.push(`vec2 _pt_ts${i} = vec2(${timeExpr}, 0.0);`)
              bodyLines.push(`vec2 _pt_cIdx${i} = floor(${coord2D} * vec2(${scaleExpr}, _pt_scaleY${i}) + _pt_ts${i});`)
              bodyLines.push(`vec2 _pt_cell${i} = ${coord2D} * vec2(${scaleExpr}, _pt_scaleY${i}) + _pt_ts${i} - _pt_cIdx${i} - 0.5;`)
              bodyLines.push(`vec2 _pt_dotCtr${i} = (_pt_cIdx${i} + 0.5 - _pt_ts${i}) / vec2(${scaleExpr}, _pt_scaleY${i});`)
              bodyLines.push(`vec2 _pt_mVec${i} = ${mouseIn} - _pt_dotCtr${i};`)
              const er = emitMouse(`_pt_mPx${i}`)
              bodyLines.push(`float ${vVar} = 1.0 - smoothstep(${er} - _pt_edge${i}, ${er} + _pt_edge${i}, _pt_d${i});`)
            } else {
              bodyLines.push(`vec2 _pt_cell${i} = fract(${coord2D} * vec2(${scaleExpr}, _pt_scaleY${i}) + vec2(${timeExpr}, 0.0)) - 0.5;`)
              bodyLines.push(`float _pt_d${i} = length(_pt_cell${i});`)
              bodyLines.push(`float ${vVar} = 1.0 - smoothstep(${radExpr} - _pt_edge${i}, ${radExpr} + _pt_edge${i}, _pt_d${i});`)
            }
          }
        } else {
          const widthIn  = resolvedInput(id, 'width')
          const widthExpr = widthIn ?? makeFloatUniform(node, 'width', i)
          const angleIn  = resolvedInput(id, 'angle')
          const angleExpr = angleIn ?? makeFloatUniform(node, 'angle', i)
          bodyLines.push(`float _pt_a${i} = ${angleExpr} * 0.017453;`)
          bodyLines.push(`vec2 _pt_dir${i} = vec2(cos(_pt_a${i}), sin(_pt_a${i}));`)
          bodyLines.push(`float _pt_t${i} = fract(dot(${coord2D}, _pt_dir${i}) * ${scaleExpr} + ${timeExpr});`)
          bodyLines.push(`float _pt_hg${i} = (1.0 - ${widthExpr}) * 0.5;`)
          bodyLines.push(`float _pt_eg${i} = ${softExpr} * 0.04 + 0.001;`)
          bodyLines.push(`float ${vVar} = smoothstep(_pt_hg${i} - _pt_eg${i}, _pt_hg${i} + _pt_eg${i}, _pt_t${i}) * (1.0 - smoothstep(1.0 - _pt_hg${i} - _pt_eg${i}, 1.0 - _pt_hg${i} + _pt_eg${i}, _pt_t${i}));`)
        }
        bodyLines.push(`vec3 ${cVar} = mix(${bgExpr}, ${fgExpr}, ${vVar});`)
        portVar.set(`${id}:color`, cVar)
        portVar.set(`${id}:value`, vVar)
        nodeVar.set(id, cVar)
        break
      }

      case 'shader/dots': {
        const uvExpr  = resolvedInput(id, 'uv') ?? 'vUv'
        const scaleU  = makeFloatUniform(node, 'scale', i)
        const radU    = makeFloatUniform(node, 'radius', i)
        const softU   = makeFloatUniform(node, 'softness', i)
        const fgU     = makeVec3Uniform(node, 'colorFG', i)
        const bgU     = makeVec3Uniform(node, 'colorBG', i)
        const cVar = `${outVar}_c`
        const vVar = `${outVar}_v`
        bodyLines.push(`vec2 _dt_cell${i} = fract(${uvExpr} * ${scaleU}) - 0.5;`)
        bodyLines.push(`float _dt_d${i} = length(_dt_cell${i});`)
        bodyLines.push(`float _dt_edge${i} = ${softU} * 0.08 + 0.001;`)
        bodyLines.push(`float ${vVar} = 1.0 - smoothstep(${radU} - _dt_edge${i}, ${radU} + _dt_edge${i}, _dt_d${i});`)
        bodyLines.push(`vec3 ${cVar} = mix(${bgU}, ${fgU}, ${vVar});`)
        portVar.set(`${id}:color`, cVar)
        portVar.set(`${id}:value`, vVar)
        nodeVar.set(id, cVar)
        break
      }

      case 'shader/lines': {
        const uvExpr  = resolvedInput(id, 'uv') ?? 'vUv'
        const scaleU  = makeFloatUniform(node, 'scale', i)
        const widthU  = makeFloatUniform(node, 'width', i)
        const angleU  = makeFloatUniform(node, 'angle', i)
        const softU   = makeFloatUniform(node, 'softness', i)
        const fgU     = makeVec3Uniform(node, 'colorFG', i)
        const bgU     = makeVec3Uniform(node, 'colorBG', i)
        const cVar = `${outVar}_c`
        const vVar = `${outVar}_v`
        bodyLines.push(`float _ln_a${i} = ${angleU} * 0.017453;`)
        bodyLines.push(`vec2 _ln_dir${i} = vec2(cos(_ln_a${i}), sin(_ln_a${i}));`)
        bodyLines.push(`float _ln_t${i} = fract(dot(${uvExpr}, _ln_dir${i}) * ${scaleU});`)
        bodyLines.push(`float _ln_hg${i} = (1.0 - ${widthU}) * 0.5;`)
        bodyLines.push(`float _ln_edge${i} = ${softU} * 0.04 + 0.001;`)
        bodyLines.push(`float ${vVar} = smoothstep(_ln_hg${i} - _ln_edge${i}, _ln_hg${i} + _ln_edge${i}, _ln_t${i}) * (1.0 - smoothstep(1.0 - _ln_hg${i} - _ln_edge${i}, 1.0 - _ln_hg${i} + _ln_edge${i}, _ln_t${i}));`)
        bodyLines.push(`vec3 ${cVar} = mix(${bgU}, ${fgU}, ${vVar});`)
        portVar.set(`${id}:color`, cVar)
        portVar.set(`${id}:value`, vVar)
        nodeVar.set(id, cVar)
        break
      }

      case 'shader/output': {
        // Terminal node — generate gl_FragColor
        const colorIn = resolvedInput(id, 'color')
        const colorExpr = colorIn ?? makeVec3Uniform(node, 'defaultColor', i)


        // Capture PBR channel expressions (only when port is connected)
        const roughnessIn = resolvedInput(id, 'roughness')
        const metalnessIn = resolvedInput(id, 'metalness')
        const emissiveIn  = resolvedInput(id, 'emissive')
        if (roughnessIn) outputPBR.roughness = roughnessIn
        if (metalnessIn) outputPBR.metalness = metalnessIn
        if (emissiveIn)  outputPBR.emissive  = emissiveIn
        if (colorIn)     outputPBR.albedo    = colorIn

        bodyLines.push(`gl_FragColor = vec4(${colorExpr}, 1.0);`)
        break
      }

      default:
        break
    }
  }

  // If no shader/output node found or gl_FragColor not set, add fallback
  const hasOutput = sorted.some((id) => nodeMap.get(id)?.type === 'shader/output')
  if (!hasOutput) {
    bodyLines.push('gl_FragColor = vec4(vUv, 0.5, 1.0);')
  }

  // Assemble final fragment shader
  const parts: string[] = []
  if (needsNoise) parts.push(NOISE_PREAMBLE)
  parts.push(uniformDecls.join('\n'))
  parts.push('\nvoid main() {')
  for (const line of bodyLines) {
    parts.push(`  ${line}`)
  }
  parts.push('}')

  const fragmentShader = parts.join('\n')

  // Build fragment PBR fields:
  // fragmentPBRBody = all body lines except the final gl_FragColor (for injection into Three.js main)
  // fragmentPreamble = noise lib + uniform declarations (injected before Three.js fragment void main)
  const pbrBodyLines = bodyLines.slice(0, -1)  // drop gl_FragColor line
  // Fragment preamble keeps vPosition varying (not in Three.js fragment shader) but drops vUv (Three.js provides it)
  const fragmentPBRDecls = uniformDecls.filter((d) => d !== 'varying vec2 vUv;')
  const fragPreambleParts: string[] = []
  if (needsNoise) fragPreambleParts.push(NOISE_PREAMBLE)
  if (fragmentPBRDecls.length > 0) fragPreambleParts.push(fragmentPBRDecls.join('\n'))
  const fragmentPreamble = fragPreambleParts.length > 0 ? fragPreambleParts.join('\n') : undefined
  const fragmentPBRBody = pbrBodyLines.length > 0 ? pbrBodyLines.map(l => `  ${l}`).join('\n') : undefined
  const fragmentPBR = Object.keys(outputPBR).length > 0 ? outputPBR : undefined


  // === Displacement vertex shader ===
  // Compile a custom vertex shader when the displacement input is connected.
  // Nodes are recompiled in "vertex context": shader/uv → uv attribute, shader/position → position attribute.
  let vertexShader: string | undefined
  let vertexPreamble: string | undefined
  let vertexBodyForPBR: string | undefined

  const dispEdge = edges.find((e) => e.target === outputNodeId && e.targetHandle === 'displacement')
  if (dispEdge) {
    // BFS to collect displacement chain nodes
    const dispChain = new Set<string>()
    const dq = [dispEdge.source]
    while (dq.length > 0) {
      const did = dq.shift()!
      if (dispChain.has(did)) continue
      dispChain.add(did)
      for (const e of edges) {
        if (e.target === did) {
          const src = nodeMap.get(e.source)
          if (src && SHADER_NODE_TYPES.has(src.type)) dq.push(src.id)
        }
      }
    }

    // Use same topo order as fragment pass (consistent variable names)
    const dispSorted = sorted.filter((id) => dispChain.has(id))
    const vBody: string[] = []        // inline body (uses _sg_dispUv for UV)
    const vBodyFunc: string[] = []    // function body (_sg_p param — position finite differences)
    const vBodyUvFunc: string[] = []  // function body (_sg_uvp param — UV finite differences)
    const vVar = new Map<string, string>()
    const vPortVar = new Map<string, string>()  // "nodeId:portHandle" → varName (multi-output)
    let positionNodeUsed = false

    function vResolve(nodeId: string, portName: string): string | null {
      const e = edges.find((e) => e.target === nodeId && e.targetHandle === portName)
      if (!e) return null
      // Check per-port variable first (multi-output nodes like shader/color)
      const pk = `${e.source}:${e.sourceHandle}`
      if (vPortVar.has(pk)) return vPortVar.get(pk)!
      if (vVar.has(e.source)) return vVar.get(e.source)!
      const bk = `_br_${e.source.replace(/[^a-zA-Z0-9]/g, '_')}`
      return uniforms[bk] ? bk : null
    }

    for (const id of dispSorted) {
      const node = nodeMap.get(id)
      if (!node) continue
      const i = topoIdx.get(id) ?? 0
      const props = getNodeProps(node)
      const v = `_n${i}`

      switch (node.type) {
        case 'shader/uv': {
          vBody.push(`vec2 ${v} = _sg_dispUv;`)       // pole-safe UV for inline body
          vBodyFunc.push(`vec2 ${v} = uv;`)            // raw uv for position-based _sg_disp
          vBodyUvFunc.push(`vec2 ${v} = _sg_uvp;`)     // UV param for _sg_disp_uv
          vVar.set(id, v); break
        }
        case 'shader/position': {
          positionNodeUsed = true
          vBody.push(`vec3 ${v} = position;`)
          vBodyFunc.push(`vec3 ${v} = _sg_p;`)         // parameterised for position finite differences
          vBodyUvFunc.push(`vec3 ${v} = position;`)    // position accessible as attribute in function
          vVar.set(id, v); break
        }
        case 'shader/mouse': {
          const line = `vec2 ${v} = uMouse;`
          vBody.push(line); vBodyFunc.push(line); vBodyUvFunc.push(line); vVar.set(id, v); break
        }
        case 'shader/time': {
          // Same mode shaping as the fragment pass, or displacement drifts linearly under an oscillating colour
          for (const l of shaderTimeLines(Number(props.mode ?? 0), i, `_u${i}_speed`, v)) { vBody.push(l); vBodyFunc.push(l); vBodyUvFunc.push(l) }
          vVar.set(id, v); break
        }
        case 'shader/number': {
          const line = `float ${v} = _u${i}_value;`
          vBody.push(line); vBodyFunc.push(line); vBodyUvFunc.push(line); vVar.set(id, v); break
        }
        case 'shader/noise': {
          const scaleExpr = vResolve(id, 'scale') ?? `_u${i}_scale`
          const timeExpr  = vResolve(id, 'time')  ?? `(uTime * _u${i}_timeSpeed)`
          const seedExpr  = vResolve(id, 'seed')  ?? `_u${i}_seed`
          const detailU   = `_u${i}_detail`
          const noiseType = Number(props.noiseType ?? 0)
          const posIn = vResolve(id, 'position')
          const uvIn = vResolve(id, 'uv')
          // vBody: use _sg_dispUv fallback (pole-safe UV)
          const p3Body = posIn
            ? `${posIn} * ${scaleExpr} + vec3(${seedExpr}, ${seedExpr}, ${timeExpr})`
            : `vec3(${uvIn ?? '_sg_dispUv'} * ${scaleExpr} + vec2(${seedExpr}), ${timeExpr})`
          // vBodyFunc: raw uv (position-based _sg_disp helper only)
          const p3Func = posIn
            ? `${posIn} * ${scaleExpr} + vec3(${seedExpr}, ${seedExpr}, ${timeExpr})`
            : `vec3(${uvIn ?? 'uv'} * ${scaleExpr} + vec2(${seedExpr}), ${timeExpr})`
          // vBodyUvFunc: _sg_uvp parameter (UV finite difference _sg_disp_uv helper)
          const p3UvFunc = posIn
            ? `${posIn} * ${scaleExpr} + vec3(${seedExpr}, ${seedExpr}, ${timeExpr})`
            : `vec3(${uvIn ?? '_sg_uvp'} * ${scaleExpr} + vec2(${seedExpr}), ${timeExpr})`
          const makeExpr = (p3: string) => noiseType === 4 ? `_sg_curl3(${p3}, int(${detailU}))`
            : noiseType === 3 ? `_sg_worley3(${p3})`
            : noiseType === 2 ? `_sg_voronoi3(${p3})`
            : noiseType === 1 ? `_sg_ridged3(${p3}, int(${detailU}))`
            : `_sg_fbm3(${p3}, int(${detailU}))`
          const bevelU = `_u${i}_bevel`
          // 1-octave version for bevel neighbour sampling — 4× cheaper, sufficient for fold detection.
          const makeExprLo = (p3: string) => noiseType === 4 ? `_sg_curl3(${p3}, 1)`
            : noiseType === 3 ? `_sg_worley3(${p3})`
            : noiseType === 2 ? `_sg_voronoi3(${p3})`
            : noiseType === 1 ? `_sg_ridged3(${p3}, 1)`
            : `_sg_fbm3(${p3}, 1)`
          // Deviation-based bevel: ridge tips deviate above local avg → blend toward avg.
          // Wrapped in GLSL if(bevel>0) so all 7 extra samples are skipped when bevel=0.
          const pushBevel = (arr: string[], pv: string, p3expr: string) => {
            arr.push(`vec3 ${pv} = ${p3expr};`)
            arr.push(`float ${v} = ${makeExpr(pv)};`)
            arr.push(`if (${bevelU} > 0.001) {`)
            arr.push(`  float _vc_lo_${i} = ${makeExprLo(pv)};`)
            arr.push(`  float _be0_${i} = ${makeExprLo(`${pv}+vec3(0.15,0.,0.)`)};`)
            arr.push(`  float _be1_${i} = ${makeExprLo(`${pv}-vec3(0.15,0.,0.)`)};`)
            arr.push(`  float _be2_${i} = ${makeExprLo(`${pv}+vec3(0.,0.15,0.)`)};`)
            arr.push(`  float _be3_${i} = ${makeExprLo(`${pv}-vec3(0.,0.15,0.)`)};`)
            arr.push(`  float _be4_${i} = ${makeExprLo(`${pv}+vec3(0.,0.,0.15)`)};`)
            arr.push(`  float _be5_${i} = ${makeExprLo(`${pv}-vec3(0.,0.,0.15)`)};`)
            arr.push(`  float _bavg_${i} = (_be0_${i}+_be1_${i}+_be2_${i}+_be3_${i}+_be4_${i}+_be5_${i})/6.0;`)
            arr.push(`  float _bdev_${i} = abs(_vc_lo_${i} - _bavg_${i});`)
            arr.push(`  ${v} = mix(${v}, _bavg_${i}, clamp(_bdev_${i}*5.0,0.0,1.0)*${bevelU});`)
            arr.push(`}`)
          }
          pushBevel(vBody, `_p3b_${i}`, p3Body)
          pushBevel(vBodyFunc, `_p3f_${i}`, p3Func)
          pushBevel(vBodyUvFunc, `_p3u_${i}`, p3UvFunc)
          {
            // Color output = grey of the value, as in the fragment pass
            const cLine = `vec3 ${v}_c = vec3(${v});`
            vBody.push(cLine); vBodyFunc.push(cLine); vBodyUvFunc.push(cLine)
            vPortVar.set(`${id}:value`, v)
            vPortVar.set(`${id}:color`, `${v}_c`)
          }
          vVar.set(id, v); break
        }
        case 'shader/math': {
          const op = Number(props.op ?? 0)
          if (op === 9) {  // Number — constant, no inputs
            const valExpr = node.data.colorMode ? `(_u${i}_value / 255.0)` : `_u${i}_value`
            const line = `float ${v} = ${valExpr};`
            vBody.push(line); vBodyFunc.push(line); vBodyUvFunc.push(line); vVar.set(id, v); break
          }
          const aExpr = vResolve(id, 'a') ?? `_u${i}_a`
          let expr: string
          if (op === 7) {
            const bExpr = vResolve(id, 'b') ?? `_u${i}_b`
            const tExpr = vResolve(id, 't') ?? `_u${i}_lerpT`
            expr = `mix(${aExpr}, ${bExpr}, clamp(${tExpr}, 0.0, 1.0))`
          } else if (op <= 2) {
            const bExpr = vResolve(id, 'b') ?? `_u${i}_b`
            expr = op === 1 ? `${aExpr} + ${bExpr}` : op === 2 ? `${aExpr} - ${bExpr}` : `${aExpr} * ${bExpr}`
          } else {
            expr = op === 4 ? `cos(${aExpr})` : op === 5 ? `abs(${aExpr})` : op === 6 ? `clamp(${aExpr}, 0.0, 1.0)` : op === 8 ? `fract(${aExpr})` : `sin(${aExpr})`
          }
          const line = `float ${v} = ${expr};`
          vBody.push(line); vBodyFunc.push(line); vBodyUvFunc.push(line); vVar.set(id, v); break
        }
        case 'shader/band': {
          const tExpr = vResolve(id, 't') ?? '0.0'
          const centerExpr = vResolve(id, 'center') ?? `_u${i}_center`
          const widthExpr = vResolve(id, 'width') ?? `_u${i}_width`
          const sharpU = `_u${i}_sharp`
          const lines = [
            `float _band_d${i} = abs(${tExpr} - ${centerExpr});`,
            `float _band_hw${i} = max(${widthExpr} * 0.5, 0.0001);`,
            `float _band_sw${i} = _band_hw${i} * (1.0 - ${sharpU});`,
            `float ${v} = 1.0 - smoothstep(_band_hw${i} - _band_sw${i}, _band_hw${i} + _band_sw${i}, _band_d${i});`,
          ]
          for (const l of lines) { vBody.push(l); vBodyFunc.push(l); vBodyUvFunc.push(l) }
          vVar.set(id, v); break
        }
        case 'shader/component': {
          const vecIn = vResolve(id, 'vec')
          const vecExpr = vecIn ?? 'position'
          const comp = Number(props.component ?? 1)
          const swizzle = comp === 0 ? 'x' : comp === 2 ? 'z' : 'y'
          const line = `float ${v} = ${vecExpr}.${swizzle};`
          vBody.push(line); vBodyFunc.push(line); vBodyUvFunc.push(line); vVar.set(id, v); break
        }
        case 'shader/domainwarp': {
          const posIn = vResolve(id, 'position')
          const posExpr = posIn ?? 'position'
          const strengthExpr = vResolve(id, 'strength') ?? `_u${i}_strength`
          const timeExpr = vResolve(id, 'time') ?? `(uTime * _u${i}_timeSpeed)`
          const scaleU = `_u${i}_scale`
          const octavesU = `_u${i}_octaves`
          const lineP = `vec3 _dw_p${i} = ${posExpr} * ${scaleU} + vec3(0.0, 0.0, ${timeExpr});`
          const lineX = `float _dw_qx${i} = _sg_fbm3(_dw_p${i} + vec3(0.0, 0.0, 0.0), int(${octavesU}));`
          const lineY = `float _dw_qy${i} = _sg_fbm3(_dw_p${i} + vec3(5.2, 1.3, 2.8), int(${octavesU}));`
          const lineZ = `float _dw_qz${i} = _sg_fbm3(_dw_p${i} + vec3(3.7, 9.2, 8.1), int(${octavesU}));`
          const lineW = `vec3 ${v} = ${posExpr} + vec3(_dw_qx${i}, _dw_qy${i}, _dw_qz${i}) * ${strengthExpr};`
          for (const l of [lineP, lineX, lineY, lineZ, lineW]) {
            vBody.push(l); vBodyFunc.push(l); vBodyUvFunc.push(l)
          }
          vVar.set(id, v); break
        }
        case 'shader/color': {
          const colorMode = Number(props.colorMode ?? 0)
          const cVar = `_n${i}_c`
          const vVarName = `_n${i}_v`

          if (colorMode === 1) {
            const aIn = vResolve(id, 'colorA')
            const aExpr = aIn ?? `_u${i}_colorA`
            const bIn = vResolve(id, 'colorB')
            const bExpr = bIn ?? `_u${i}_colorB`
            const tIn = vResolve(id, 't')
            const tExpr = tIn ?? `_u${i}_t`
            const l1 = `vec3 ${cVar} = mix(${aExpr}, ${bExpr}, clamp(${tExpr}, 0.0, 1.0));`
            const l2 = `float ${vVarName} = dot(${cVar}, vec3(0.2126, 0.7152, 0.0722));`
            vBody.push(l1, l2); vBodyFunc.push(l1, l2); vBodyUvFunc.push(l1, l2)
          } else if (colorMode === 2) {
            const tIn = vResolve(id, 't')
            const tExpr = tIn ?? `_u${i}_t`
            // Build ramp using same uniforms declared in fragment pass
            const rawStops = props.stops as import('../types/properties').ColorRampStop[] | undefined
            const stops = (rawStops && rawStops.length >= 2 ? rawStops : [
              { pos: 0, color: [0, 0, 0, 1] as [number, number, number, number] },
              { pos: 1, color: [1, 1, 1, 1] as [number, number, number, number] },
            ]).slice().sort((a, b) => a.pos - b.pos)
            const posUniforms = stops.map((_, j) => `_u${i}_p${j}`)
            const colUniforms = stops.map((_, j) => `_u${i}_s${j}`)
            const tVar = `_ramp_t${i}`
            const lines: string[] = [
              `float ${tVar} = clamp(${tExpr}, 0.0, 1.0);`,
              `vec3 ${cVar} = mix(${colUniforms[0]}, ${colUniforms[1]}, clamp((${tVar} - ${posUniforms[0]}) / max(${posUniforms[1]} - ${posUniforms[0]}, 0.0001), 0.0, 1.0));`,
            ]
            for (let j = 1; j < stops.length - 1; j++) {
              const nextVar = `_ramp_next${i}_${j}`
              lines.push(`vec3 ${nextVar} = mix(${colUniforms[j]}, ${colUniforms[j + 1]}, clamp((${tVar} - ${posUniforms[j]}) / max(${posUniforms[j + 1]} - ${posUniforms[j]}, 0.0001), 0.0, 1.0));`)
              lines.push(`${cVar} = mix(${cVar}, ${nextVar}, step(${posUniforms[j]}, ${tVar}));`)
            }
            lines.push(`float ${vVarName} = dot(${cVar}, vec3(0.2126, 0.7152, 0.0722));`)
            for (const l of lines) { vBody.push(l); vBodyFunc.push(l); vBodyUvFunc.push(l) }
          } else {
            // Mode 0: constant color
            const colorU = `_u${i}_color`
            const rIn = vResolve(id, 'r')
            const gIn = vResolve(id, 'g')
            const bIn = vResolve(id, 'b')
            const anyConnectedV = rIn !== null || gIn !== null || bIn !== null
            const rExpr = rIn ?? (anyConnectedV ? '0.0' : `${colorU}.r`)
            const gExpr = gIn ?? (anyConnectedV ? '0.0' : `${colorU}.g`)
            const bExpr = bIn ?? (anyConnectedV ? '0.0' : `${colorU}.b`)
            const l1 = `vec3 ${cVar} = vec3(${rExpr}, ${gExpr}, ${bExpr});`
            const l2 = `float ${vVarName} = dot(${cVar}, vec3(0.2126, 0.7152, 0.0722));`
            vBody.push(l1, l2); vBodyFunc.push(l1, l2); vBodyUvFunc.push(l1, l2)
          }

          vPortVar.set(`${id}:color`, cVar)
          vPortVar.set(`${id}:value`, vVarName)
          vVar.set(id, vVarName)
          break
        }
        case 'shader/pattern': {
          const mode   = Number(props.mode ?? 0)
          const layout = Number(props.layout ?? 0)
          const posIn  = vResolve(id, 'position')
          const scaleExpr  = vResolve(id, 'scale') ?? `_u${i}_scale`
          const softExpr   = vResolve(id, 'softness') ?? `_u${i}_softness`

          const mkSphCoord = (arr: string[], posExpr: string, suffix: string) => {
            const nvar = `_pt_npos${i}_${suffix}`
            const cvar = `_pt_sphUv${i}_${suffix}`
            arr.push(`vec3 ${nvar} = normalize(${posExpr});`)
            arr.push(`vec2 ${cvar} = vec2(atan(${nvar}.z, ${nvar}.x) * 0.15915494 + 0.5, acos(clamp(${nvar}.y, -1.0, 1.0)) * 0.31830989);`)
            return cvar
          }

          // UV-based dots — no uAspect (displacement is in object space, not screen space)
          const mkDotUvLines = (coord2D: string): string[] => {
            const radExpr = vResolve(id, 'radius') ?? `_u${i}_radius`
            const lines: string[] = [`float _pt_edge${i} = ${softExpr} * 0.08 + 0.001;`]
            if (layout === 1) {
              lines.push(`float _pt_row${i} = floor(${coord2D}.y * ${scaleExpr});`)
              lines.push(`float _pt_hoff${i} = 0.5 * mod(_pt_row${i}, 2.0) / ${scaleExpr};`)
              lines.push(`vec2 _pt_cell${i} = fract(vec2(${coord2D}.x + _pt_hoff${i}, ${coord2D}.y) * ${scaleExpr}) - 0.5;`)
            } else if (layout === 2) {
              lines.push(`vec2 _pt_rot${i} = vec2(0.7071*${coord2D}.x - 0.7071*${coord2D}.y, 0.7071*${coord2D}.x + 0.7071*${coord2D}.y);`)
              lines.push(`vec2 _pt_cell${i} = fract(_pt_rot${i} * ${scaleExpr}) - 0.5;`)
            } else {
              lines.push(`vec2 _pt_cell${i} = fract(${coord2D} * ${scaleExpr}) - 0.5;`)
            }
            lines.push(`float ${v} = 1.0 - smoothstep(${radExpr} - _pt_edge${i}, ${radExpr} + _pt_edge${i}, length(_pt_cell${i}));`)
            return lines
          }

          const mkLinesLines = (coord2D: string): string[] => {
            const widthExpr = vResolve(id, 'width') ?? `_u${i}_width`
            const angleExpr = vResolve(id, 'angle') ?? `_u${i}_angle`
            return [
              `float _pt_a${i} = ${angleExpr} * 0.017453;`,
              `vec2 _pt_dir${i} = vec2(cos(_pt_a${i}), sin(_pt_a${i}));`,
              `float _pt_t${i} = fract(dot(${coord2D}, _pt_dir${i}) * ${scaleExpr});`,
              `float _pt_hg${i} = (1.0 - ${widthExpr}) * 0.5;`,
              `float _pt_eg${i} = ${softExpr} * 0.04 + 0.001;`,
              `float ${v} = smoothstep(_pt_hg${i} - _pt_eg${i}, _pt_hg${i} + _pt_eg${i}, _pt_t${i}) * (1.0 - smoothstep(1.0 - _pt_hg${i} - _pt_eg${i}, 1.0 - _pt_hg${i} + _pt_eg${i}, _pt_t${i}));`,
            ]
          }

          if (mode === 0 && posIn) {
            const c0 = mkSphCoord(vBody, posIn, 'b')
            const c1 = mkSphCoord(vBodyFunc, posIn, 'f')
            const c2 = mkSphCoord(vBodyUvFunc, posIn, 'u')
            for (const l of mkDotUvLines(c0))  vBody.push(l)
            for (const l of mkDotUvLines(c1))  vBodyFunc.push(l)
            for (const l of mkDotUvLines(c2))  vBodyUvFunc.push(l)
          } else if (mode === 0) {
            const uvB = vResolve(id, 'uv') ?? '_sg_dispUv'
            const uvF = vResolve(id, 'uv') ?? 'uv'
            const uvU = vResolve(id, 'uv') ?? '_sg_uvp'
            for (const l of mkDotUvLines(uvB))  vBody.push(l)
            for (const l of mkDotUvLines(uvF))  vBodyFunc.push(l)
            for (const l of mkDotUvLines(uvU))  vBodyUvFunc.push(l)
          } else {
            // Lines mode
            if (posIn) {
              const c0 = mkSphCoord(vBody, posIn, 'b')
              const c1 = mkSphCoord(vBodyFunc, posIn, 'f')
              const c2 = mkSphCoord(vBodyUvFunc, posIn, 'u')
              for (const l of mkLinesLines(c0))  vBody.push(l)
              for (const l of mkLinesLines(c1))  vBodyFunc.push(l)
              for (const l of mkLinesLines(c2))  vBodyUvFunc.push(l)
            } else {
              const uvB = vResolve(id, 'uv') ?? '_sg_dispUv'
              const uvF = vResolve(id, 'uv') ?? 'uv'
              const uvU = vResolve(id, 'uv') ?? '_sg_uvp'
              for (const l of mkLinesLines(uvB))  vBody.push(l)
              for (const l of mkLinesLines(uvF))  vBodyFunc.push(l)
              for (const l of mkLinesLines(uvU))  vBodyUvFunc.push(l)
            }
          }

          {
            // Color output = mix(BG, FG, value), as in the fragment pass
            const bgV = vResolve(id, 'colorBG') ?? `_u${i}_colorBG`
            const fgV = vResolve(id, 'colorFG') ?? `_u${i}_colorFG`
            const cLine = `vec3 ${v}_c = mix(${bgV}, ${fgV}, ${v});`
            vBody.push(cLine); vBodyFunc.push(cLine); vBodyUvFunc.push(cLine)
            vPortVar.set(`${id}:color`, `${v}_c`)
          }
          vPortVar.set(`${id}:value`, v)
          vVar.set(id, v)
          break
        }
      }
    }

    const dispValueExpr = vVar.get(dispEdge.source) ?? '0.0'

    // Displacement scale uniform (on shader/output node)
    const outNode = nodeMap.get(outputNodeId)!
    const outIdx = topoIdx.get(outputNodeId) ?? sorted.length
    const outProps = getNodeProps(outNode)
    const dscaleU = `_u${outIdx}_displacementScale`
    if (!uniforms[dscaleU]) {
      uniformDecls.push(`uniform float ${dscaleU};`)
      uniforms[dscaleU] = { value: (outProps.displacementScale as number) ?? 0.2 }
      uniformNodeMap[`${outputNodeId}:displacementScale`] = dscaleU
    }

    // Full custom vertex shader (unlit mode)
    const vParts: string[] = []
    if (needsNoise) vParts.push(NOISE_PREAMBLE)
    vParts.push(uniformDecls.join('\n'))
    vParts.push('\nvoid main() {')
    vParts.push('  vUv = uv;')
    vParts.push('  vPosition = position;')
    // Displacement UV derived from object-space position (spherical mapping).
    // Avoids UV attribute singularity at sphere poles and requires no USE_UV define.
    vParts.push('  vec3 _sg_np = normalize(position);')
    vParts.push('  vec2 _sg_dispUv = vec2(atan(_sg_np.z, _sg_np.x) * 0.15915494 + 0.5, acos(clamp(_sg_np.y, -1.0, 1.0)) * 0.31830989);')
    for (const l of vBody) vParts.push(`  ${l}`)
    vParts.push(`  vec3 dispPos = position + normal * ${dispValueExpr} * ${dscaleU};`)
    vParts.push('  gl_Position = projectionMatrix * modelViewMatrix * vec4(dispPos, 1.0);')
    vParts.push('}')
    vertexShader = vParts.join('\n')

    // PBR mode: preamble (exclude varyings already in Three.js) + injection body
    const pbrDecls = uniformDecls.filter((d) => !d.startsWith('varying'))
    const preambleParts: string[] = []
    if (needsNoise) preambleParts.push(NOISE_PREAMBLE)
    preambleParts.push(pbrDecls.join('\n'))

    if (positionNodeUsed) {
      // Generate _sg_disp(vec3 _sg_p) helper — enables finite difference normal computation
      preambleParts.push([
        `float _sg_disp(vec3 _sg_p) {`,
        ...vBodyFunc.map((l) => `  ${l}`),
        `  return ${dispValueExpr};`,
        `}`,
      ].join('\n'))
    } else {
      // Generate _sg_disp_uv(vec2 _sg_uvp) helper — UV-parameterized for finite difference normals
      preambleParts.push([
        `float _sg_disp_uv(vec2 _sg_uvp) {`,
        ...vBodyUvFunc.map((l) => `  ${l}`),
        `  return ${dispValueExpr};`,
        `}`,
      ].join('\n'))
    }
    vertexPreamble = preambleParts.join('\n')

    if (positionNodeUsed) {
      // Tangent-frame normal computation.
      // Build a local orthonormal frame (T, B) from the vertex normal.
      // Sample displacement along T and B, compute displaced tangent vectors,
      // then use cross(dpT, dpB) for the exact geometric normal of the displaced patch.
      // This avoids axis-alignment artifacts at poles and gives accurate smooth normals.
      //
      // Silhouette fade: near view-perpendicular edges (N·V ≈ 0), displacement and normal
      // fade back to geometric. Prevents jagged triangle silhouettes at mesh boundaries.
      vertexBodyForPBR = [
        `  vec3 _sg_N = normalize(normal);`,
        // Axis-aligned 3D gradient — no tangent frame, no pole discontinuity.
        // Sample disp in X/Y/Z, project gradient to tangential plane, tilt normal.
        `  float _sg_eps = 0.15;`,
        `  float _sg_dC = _sg_disp(position);`,
        `  float _sg_gx = (_sg_disp(position + vec3(_sg_eps, 0.0, 0.0)) - _sg_dC) / _sg_eps;`,
        `  float _sg_gy = (_sg_disp(position + vec3(0.0, _sg_eps, 0.0)) - _sg_dC) / _sg_eps;`,
        `  float _sg_gz = (_sg_disp(position + vec3(0.0, 0.0, _sg_eps)) - _sg_dC) / _sg_eps;`,
        `  vec3 _sg_grad3 = vec3(_sg_gx, _sg_gy, _sg_gz);`,
        `  vec3 _sg_gradTan = _sg_grad3 - dot(_sg_grad3, _sg_N) * _sg_N;`,
        `  vec3 _sg_norm = normalize(_sg_N - _sg_gradTan * ${dscaleU});`,
        `  #ifndef FLAT_SHADED`,
        `    vNormal = normalize(normalMatrix * _sg_norm);`,
        `  #endif`,
        `  transformed += _sg_N * _sg_dC * ${dscaleU};`,
      ].join('\n')
    } else {
      // UV-based displacement — full normal correction via UV finite differences.
      // _sg_disp_uv(vec2) is generated in vertexPreamble for this purpose.
      // Pole-safe UV: derived from object-space position (spherical mapping) to avoid
      // UV attribute singularity at sphere poles; no USE_UV dependency.
      vertexBodyForPBR = [
        `  vec3 _sg_np2 = normalize(position);`,
        `  vec2 _sg_dispUv = vec2(atan(_sg_np2.z, _sg_np2.x) * 0.15915494 + 0.5, acos(clamp(_sg_np2.y, -1.0, 1.0)) * 0.31830989);`,
        ...vBody.map((l) => `  ${l}`),
        // Continuous tangent frame — same pole-safe approach as position-based path.
        `  vec3 _sg_N2 = normalize(normal);`,
        `  float _sg_sinLat2 = length(vec2(_sg_N2.x, _sg_N2.z));`,
        `  vec3 _sg_T2 = (_sg_sinLat2 > 0.001) ? normalize(vec3(-_sg_N2.z, 0.0, _sg_N2.x)) : vec3(1.0, 0.0, 0.0);`,
        `  vec3 _sg_B2 = cross(_sg_N2, _sg_T2);`,
        // UV finite differences — sample displacement at centre + two UV-space neighbours
        `  float _sg_epsUv = 0.02;`,
        `  float _sg_dC2 = ${dispValueExpr};`,  // reuse value already computed by vBody
        `  float _sg_dU2 = _sg_disp_uv(_sg_dispUv + vec2(_sg_epsUv, 0.0));`,
        `  float _sg_dV2 = _sg_disp_uv(_sg_dispUv + vec2(0.0, _sg_epsUv));`,
        // Displaced tangent vectors → exact geometric normal of the displaced patch
        `  vec3 _sg_dpT2 = _sg_T2 * _sg_epsUv + _sg_N2 * (_sg_dU2 - _sg_dC2) * ${dscaleU};`,
        `  vec3 _sg_dpB2 = _sg_B2 * _sg_epsUv + _sg_N2 * (_sg_dV2 - _sg_dC2) * ${dscaleU};`,
        `  vec3 _sg_nraw2 = cross(_sg_dpT2, _sg_dpB2);`,
        `  vec3 _sg_norm2 = normalize(_sg_nraw2 * sign(dot(_sg_nraw2, _sg_N2)));`,
        `  #ifndef FLAT_SHADED`,
        `    vNormal = normalize(normalMatrix * _sg_norm2);`,
        `  #endif`,
        `  transformed += _sg_N2 * _sg_dC2 * ${dscaleU};`,
      ].join('\n')
    }
  }

  return { fragmentShader, vertexShader, vertexPreamble, vertexBodyForPBR, uniforms, uniformNodeMap, bridgeUniforms, fragmentPreamble, fragmentPBRBody, fragmentPBR }
}
