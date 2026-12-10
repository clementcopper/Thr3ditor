import { useCallback, useMemo, useEffect, useRef, useState } from 'react'
import {
  ReactFlow,
  Background,
  BackgroundVariant,
  useReactFlow,
  useNodesInitialized,
  type Connection,
  type Node,
  type Edge,
  type NodeChange,
  type EdgeChange,
  applyNodeChanges,
  applyEdgeChanges,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { useGraphStore } from '../../store/graph-store'
import { useEditorStore } from '../../store/editor-store'
import { NodeRenderer } from './NodeRenderer'
import { DataEdge } from './DataEdge'
import { NodePalette } from './NodePalette'
import { getAllNodeDefs, getNodeDef } from '../../graph-engine/node-registry'
import { canConnect, createsCycle, connectEdge } from '../../graph-engine/type-system'
import type { GraphNode, GraphEdge } from '../../types/node-graph'

type ContextMenu = { screen: { x: number; y: number }; flow: { x: number; y: number } }
type SelectionBox = { x: number; y: number; w: number; h: number }

const COLOR_RGB_HANDLES = new Set(['r', 'g', 'b'])

/**
 * A Math node on a Color R/G/B input runs in 0–255 mode. When its cable goes (deleted or replaced
 * by another cable), returns the Math node's id if no other R/G/B cable of it remains, else null.
 */
function releaseColorMode(removed: GraphEdge, remaining: GraphEdge[], nodes: GraphNode[]): string | null {
  if (!COLOR_RGB_HANDLES.has(removed.targetHandle ?? '')) return null
  const targetType = nodes.find((n) => n.id === removed.target)?.type
  const sourceType = nodes.find((n) => n.id === removed.source)?.type
  if (!sourceType) return null
  if (targetType === 'color' ? sourceType !== 'math' : targetType === 'shader/color' ? sourceType !== 'shader/math' : true) return null
  const stillOnColor = remaining.some(
    (e) => e.source === removed.source && COLOR_RGB_HANDLES.has(e.targetHandle ?? '') &&
      nodes.find((n) => n.id === e.target)?.type === targetType,
  )
  return stillOnColor ? null : removed.source
}

/** Fits the view once after nodes are fully initialized. */
function FitViewOnInit() {
  const { fitView } = useReactFlow()
  const initialized = useNodesInitialized()
  const hasFitted = useRef(false)

  useEffect(() => {
    if (initialized && !hasFitted.current) {
      hasFitted.current = true
      fitView({ padding: 0.2 })
    }
  }, [initialized, fitView])

  return null
}

/**
 * Handles right-mouse interactions (inside ReactFlow for useReactFlow access):
 * - Short right-click → context menu
 * - Right-drag → selection box
 */
function RightMouseHandler({
  containerRef,
  selStart,
  selBoxRef,
  setSelBox,
  setContextMenu,
}: {
  containerRef: React.RefObject<HTMLDivElement | null>
  selStart: React.MutableRefObject<{ x: number; y: number } | null>
  selBoxRef: React.MutableRefObject<SelectionBox | null>
  setSelBox: (box: SelectionBox | null) => void
  setContextMenu: (menu: ContextMenu | null) => void
}) {
  const { getNodes, setNodes: rfSetNodes, getViewport, screenToFlowPosition } = useReactFlow()

  useEffect(() => {
    function onMouseMove(e: MouseEvent) {
      if (!selStart.current) return
      const s = selStart.current
      const box: SelectionBox = {
        x: Math.min(e.clientX, s.x),
        y: Math.min(e.clientY, s.y),
        w: Math.abs(e.clientX - s.x),
        h: Math.abs(e.clientY - s.y),
      }
      selBoxRef.current = box
      setSelBox({ ...box })
    }

    function onMouseUp(e: MouseEvent) {
      if (e.button !== 2) return
      const box = selBoxRef.current
      const start = selStart.current

      selStart.current = null
      selBoxRef.current = null
      setSelBox(null)

      if (!start) return

      const dx = Math.abs(e.clientX - start.x)
      const dy = Math.abs(e.clientY - start.y)

      if (dx < 5 && dy < 5) {
        // Short click → context menu
        const flow = screenToFlowPosition({ x: e.clientX, y: e.clientY })
        setContextMenu({ screen: { x: e.clientX, y: e.clientY }, flow })
        return
      }

      // Drag → selection box
      if (!box || !containerRef.current) return
      const containerRect = containerRef.current.getBoundingClientRect()
      const { x: vpX, y: vpY, zoom } = getViewport()

      const allNodes = getNodes()
      const selectedIds = new Set(
        allNodes
          .filter((node) => {
            const nx = node.position.x * zoom + vpX + containerRect.left
            const ny = node.position.y * zoom + vpY + containerRect.top
            const nw = (node.measured?.width ?? 160) * zoom
            const nh = (node.measured?.height ?? 80) * zoom
            return nx < box.x + box.w && nx + nw > box.x &&
                   ny < box.y + box.h && ny + nh > box.y
          })
          .map((n) => n.id)
      )
      rfSetNodes(allNodes.map((n) => ({ ...n, selected: selectedIds.has(n.id) })))
    }

    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
    return () => {
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
    }
  }, [containerRef, selStart, selBoxRef, setSelBox, setContextMenu, getNodes, getViewport, rfSetNodes, screenToFlowPosition])

  return null
}

export function NodeEditor() {
  const nodes = useGraphStore((s) => s.nodes)
  const edges = useGraphStore((s) => s.edges)
  const setNodes = useGraphStore((s) => s.setNodes)
  const setEdges = useGraphStore((s) => s.setEdges)
  const updateNodeData = useGraphStore((s) => s.updateNodeData)
  const setSelectedNode = useEditorStore((s) => s.setSelectedNode)

  const containerRef = useRef<HTMLDivElement>(null)
  const selStart = useRef<{ x: number; y: number } | null>(null)
  const selBoxRef = useRef<SelectionBox | null>(null)
  const [selBox, setSelBox] = useState<SelectionBox | null>(null)
  const [contextMenu, setContextMenu] = useState<ContextMenu | null>(null)

  const altDragOrigin = useRef<{ nodeId: string; position: { x: number; y: number } } | null>(null)

  const nodeTypes = useMemo(() => {
    const types: Record<string, typeof NodeRenderer> = {}
    for (const def of getAllNodeDefs()) {
      types[def.type] = NodeRenderer
    }
    return types
  }, [])

  const edgeTypes = useMemo(() => ({ data: DataEdge }), [])

  const snapshot = useGraphStore((s) => s.snapshot)

  // Deleting a node removes its cables and then the node in the same tick: one undo step for both
  const removalSnapshotTaken = useRef(false)
  const snapshotRemoval = useCallback(() => {
    if (removalSnapshotTaken.current) return
    removalSnapshotTaken.current = true
    snapshot()
    setTimeout(() => { removalSnapshotTaken.current = false }, 0)
  }, [snapshot])

  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      if (changes.some((c) => c.type === 'remove')) snapshotRemoval()
      // Live store, not the render's `nodes`: deleting a node first removes its cables, and that
      // handler's updateNodeData (colorMode reset) must not be overwritten by a stale copy
      const updated = applyNodeChanges<Node>(changes, useGraphStore.getState().nodes) as GraphNode[]
      setNodes(updated)
    },
    [setNodes, snapshotRemoval],
  )

  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      if (changes.some((c) => c.type === 'remove')) snapshotRemoval()
      // When a Math→Color.r/g/b edge is removed, clear colorMode if no other Color connections remain
      // (all cables removed in this batch count as gone: deleting a node takes its R, G and B at once)
      const removedIds = new Set(changes.flatMap((c) => (c.type === 'remove' ? [c.id] : [])))
      const remaining = edges.filter((e) => !removedIds.has(e.id))
      for (const edge of edges.filter((e) => removedIds.has(e.id))) {
        const release = releaseColorMode(edge, remaining, nodes)
        if (release) updateNodeData(release, { colorMode: false })
      }
      const updated = applyEdgeChanges<Edge>(changes, edges) as GraphEdge[]
      setEdges(updated)
    },
    [edges, nodes, setEdges, snapshotRemoval, updateNodeData],
  )

  const isValidConnection = useCallback(
    (connection: Connection | Edge) => {
      const sourceNode = nodes.find((n) => n.id === connection.source)
      const targetNode = nodes.find((n) => n.id === connection.target)
      if (!sourceNode || !targetNode) return false
      const sourceDef = getNodeDef(sourceNode.type)
      const targetDef = getNodeDef(targetNode.type)
      if (!sourceDef || !targetDef) return false
      const sourcePort = sourceDef.outputs.find((p) => p.name === connection.sourceHandle)
      const targetPort = targetDef.inputs.find((p) => p.name === connection.targetHandle)
      if (!sourcePort || !targetPort) return false
      if (!canConnect(sourcePort.type, targetPort.type)) return false
      // A loop (or a node onto itself) sends compiler and evaluator into endless recursion
      return !createsCycle(edges, connection.source, connection.target)
    },
    [nodes, edges],
  )

  const onConnect = useCallback(
    (connection: Connection) => {
      if (!isValidConnection(connection)) return
      const targetType = getNodeDef(nodes.find((n) => n.id === connection.target)?.type ?? '')
        ?.inputs.find((p) => p.name === connection.targetHandle)?.type
      if (!targetType) return
      // One undo step for the whole connection: auto-configuration below + the cable itself
      snapshot()
      // Auto-switch texture node to Normal mode when connecting to its 'source' port
      if (connection.targetHandle === 'source') {
        const targetNode = nodes.find((n) => n.id === connection.target)
        if (targetNode?.type === 'texture') updateNodeData(connection.target!, { mode: 2 })
      }
      // Auto-configure Number nodes for 0-255 color channel mode
      if (COLOR_RGB_HANDLES.has(connection.targetHandle ?? '')) {
        const targetNode = nodes.find((n) => n.id === connection.target)
        const sourceNode = nodes.find((n) => n.id === connection.source)
        if (targetNode?.type === 'color' && sourceNode?.type === 'math' && Number(sourceNode.data.mode ?? 0) === 0) {
          updateNodeData(connection.source!, { numType: '1', colorMode: true })
        }
        if (targetNode?.type === 'shader/color' && sourceNode?.type === 'shader/math' && Number(sourceNode.data.op ?? 0) === 9) {
          updateNodeData(connection.source!, { colorMode: true })
        }
      }
      // A single-cable input swaps its old cable for the new one (Scene Output mesh/light keep all)
      const before = useGraphStore.getState().edges
      const next = connectEdge(before, {
        id: `e-${connection.source}-${connection.sourceHandle}-${connection.target}-${connection.targetHandle}`,
        source: connection.source!,
        sourceHandle: connection.sourceHandle!,
        target: connection.target!,
        targetHandle: connection.targetHandle!,
      }, targetType)
      // A Math node whose Color R/G/B cable was swapped out leaves 0–255 mode, as on delete
      for (const dropped of before.filter((e) => !next.includes(e))) {
        const release = releaseColorMode(dropped, next, useGraphStore.getState().nodes)
        if (release) updateNodeData(release, { colorMode: false })
      }
      setEdges(next)
    },
    [setEdges, snapshot, isValidConnection, nodes, updateNodeData],
  )

  const onNodeClick = useCallback(
    (_: React.MouseEvent, node: Node) => { setSelectedNode(node.id) },
    [setSelectedNode],
  )

  const onPaneClick = useCallback(() => {
    setSelectedNode(null)
    setContextMenu(null)
  }, [setSelectedNode])

  // Alt+drag: record origin on drag start; also snapshot for undo
  const onNodeDragStart = useCallback((e: React.MouseEvent, node: Node) => {
    useGraphStore.getState().snapshot()
    if (!e.altKey) return
    altDragOrigin.current = { nodeId: node.id, position: { ...node.position } }
  }, [])

  // Alt+drag: on release — snap original back, place fresh duplicate at drop position
  const onNodeDragStop = useCallback((_e: React.MouseEvent, node: Node) => {
    if (!altDragOrigin.current || altDragOrigin.current.nodeId !== node.id) return
    const { position: origin } = altDragOrigin.current
    altDragOrigin.current = null

    const { nodes: cur, setNodes: storeSet } = useGraphStore.getState()
    storeSet([
      // Restore original to start position (keeps its edges)
      ...cur.filter(n => n.id !== node.id),
      { ...cur.find(n => n.id === node.id)!, position: origin },
      // Fresh duplicate at drop position (no edges)
      { id: `n${Date.now()}`, type: node.type ?? '', position: { ...node.position }, data: { ...node.data } },
    ])
  }, [])

  // Right-click on container (not on node/edge) starts right-mouse tracking
  const onContainerMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 2) return
    const target = e.target as HTMLElement
    if (target.closest('.react-flow__node') || target.closest('.react-flow__edge')) return
    e.preventDefault()
    selStart.current = { x: e.clientX, y: e.clientY }
  }, [])

  return (
    <div
      ref={containerRef}
      className="w-full h-full relative"
      onMouseDown={onContainerMouseDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        isValidConnection={isValidConnection}
        onNodeClick={onNodeClick}
        onPaneClick={onPaneClick}
        onNodeDragStart={onNodeDragStart}
        onNodeDragStop={onNodeDragStop}
        fitView
        minZoom={0.25}
        maxZoom={2.00}
        proOptions={{ hideAttribution: true }}
        defaultEdgeOptions={{ type: 'data', animated: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="var(--color-border-default)" />
        <FitViewOnInit />
        <RightMouseHandler
          containerRef={containerRef}
          selStart={selStart}
          selBoxRef={selBoxRef}
          setSelBox={setSelBox}
          setContextMenu={setContextMenu}
        />
      </ReactFlow>

      {/* Right-drag selection box */}
      {selBox && selBox.w > 2 && selBox.h > 2 && (
        <div
          style={{
            position: 'fixed',
            left: selBox.x,
            top: selBox.y,
            width: selBox.w,
            height: selBox.h,
            border: '1px solid var(--color-accent)',
            background: 'color-mix(in oklch, var(--color-accent) 10%, transparent)',
            pointerEvents: 'none',
            zIndex: 1000,
          }}
        />
      )}

      {/* Right-click context menu */}
      <NodePalette
        contextMenu={contextMenu}
        onClose={() => setContextMenu(null)}
      />
    </div>
  )
}
