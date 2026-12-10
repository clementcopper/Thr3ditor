import type { PortType, NodeDefinition, GraphEdge } from '../types/node-graph'

// Port type colors for visual handles
export const PORT_COLORS: Record<PortType, string> = {
  geometry: '#4ADE54', // green
  material: '#F47274', // pink
  mesh: '#60A5FA',     // blue
  light: '#FACC15',    // yellow
  camera: '#38BDF8',   // sky blue
  scene: '#000000',    // amber
  float: '#A78BFA',    // violet
  vec3: '#D42DA2',     // teal
  color: '#FB923C',    // orange
  texture: '#22D3EE',  // fuchsia
  path: '#C084FC',     // purple
  sfloat: '#2DD4BF',  // teal  (shader float)
  svec2: '#E879F9',   // fuchsia (shader vec2)
  svec3: '#F59E0B',   // amber  (shader vec3/color)
}

// Category header colors
export const CATEGORY_COLORS: Record<NodeDefinition['category'], string> = {
  geometry: '#00ff11',
  material: '#ee00ff',
  object: '#0073ff',
  transform: '#ff7300',
  light: '#ffcc00',
  camera: '#0ea5e9',
  shader: '#A3E635',  // lime green
  math: '#6600ff',
  color: '#FB923C',
  texture: '#22D3EE',
  time: '#0004ff',
  input: '#7a7875',
  effect: '#000000',
  scene: '#ff0000',
  path: '#7C3AED',
}

// Can source → target connect?
export function canConnect(sourceType: PortType, targetType: PortType): boolean {
  return sourceType === targetType
}

/** Input port types that collect several cables (Scene Output mesh/light, Transform mesh). Every other input takes one. */
const MULTI_CABLE_INPUTS: ReadonlySet<PortType> = new Set<PortType>(['mesh', 'light'])

/** Would a cable source → target close a loop? True for a node onto itself, or when target already feeds source. */
export function createsCycle(edges: GraphEdge[], source: string, target: string): boolean {
  if (source === target) return true
  const seen = new Set<string>()
  const stack = [target]
  while (stack.length > 0) {
    const id = stack.pop()!
    if (id === source) return true
    if (seen.has(id)) continue
    seen.add(id)
    for (const e of edges) if (e.source === id) stack.push(e.target)
  }
  return false
}

/**
 * Edge list after plugging in a new cable: a single-cable input drops the cable it had,
 * a multi-cable input only drops an identical one (same source port → same input).
 */
export function connectEdge(edges: GraphEdge[], edge: GraphEdge, targetType: PortType): GraphEdge[] {
  const many = MULTI_CABLE_INPUTS.has(targetType)
  const kept = edges.filter((e) => {
    if (e.target !== edge.target || e.targetHandle !== edge.targetHandle) return true
    if (!many) return false
    return e.source !== edge.source || e.sourceHandle !== edge.sourceHandle
  })
  return [...kept, edge]
}

/**
 * Port names that are visible with `before` data and gone with `after` data (a mode switch that
 * hides ports). Their cables are removed — an invisible cable would keep driving values.
 */
export function portsHiddenByChange(
  def: NodeDefinition,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  connectedInputs: Set<string>,
): { inputs: Set<string>; outputs: Set<string> } {
  const visible = (ports: NodeDefinition['inputs'], data: Record<string, unknown>) =>
    new Set(ports.filter((p) => isVisible(p.visibleWhen, (k) => data[k], connectedInputs)).map((p) => p.name))
  const gone = (ports: NodeDefinition['inputs']) => {
    const now = visible(ports, after)
    return new Set([...visible(ports, before)].filter((name) => !now.has(name)))
  }
  return { inputs: gone(def.inputs), outputs: gone(def.outputs) }
}

// Check if a port/property is visible given a visibleWhen condition and current data
export function isVisible(
  visibleWhen: import('../types/properties').VisibleWhenCondition | import('../types/properties').VisibleWhenCondition[] | undefined,
  getData: (uniform: string) => unknown,
  connectedPorts?: Set<string>,
): boolean {
  if (!visibleWhen) return true
  const conditions = Array.isArray(visibleWhen) ? visibleWhen : [visibleWhen]
  return conditions.every((cond) => {
    if ('portDisconnected' in cond) {
      return !connectedPorts?.has(cond.portDisconnected)
    }
    if ('portConnected' in cond) {
      return connectedPorts?.has(cond.portConnected) ?? false
    }
    if ('uniformFalsy' in cond) {
      return !getData(cond.uniformFalsy)
    }
    const depVal = getData(cond.uniform)
    if (cond.equal !== undefined) {
      const eq = cond.equal
      // eslint-disable-next-line eqeqeq
      const matches = Array.isArray(eq) ? eq.some((v) => depVal == v) : depVal == eq
      if (!matches) return false
    }
    if (cond.notEqual !== undefined) {
      if (depVal == cond.notEqual) return false
    }
    return true
  })
}
