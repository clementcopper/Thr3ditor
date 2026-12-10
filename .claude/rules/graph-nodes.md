---
paths:
  - "src/components/graph/**"
  - "src/graph-engine/node-registry.ts"
  - "src/graph-engine/compiler.ts"
  - "src/graph-engine/path-utils.ts"
  - "src/graph-engine/node-definitions/**"
  - "src/types/**"
---

# Graph and nodes (ReactFlow, node definitions)

Copied one-to-one from `LEARNINGS.md` § Graph & Nodes (ReactFlow); the bullets there were already one-liners. New findings: bullet here **and** in `LEARNINGS.md`.

- Gizmo write-back: use `getState()` inside event handlers, not hook subscriptions (stale closure).
- `noderef` PropertyType: filter by `getNodeDef(n.type)?.category`, NOT `n.data.category`.
- Node custom names: stored in `node.data.label`; `getNodeDisplayName()` in SceneExplorer.tsx.
- `useNodesInitialized` (xyflow) fires after node measurement — use for reliable fitView on init.
- `useReactFlow()` must be inside `<ReactFlow>` tree — crashes with "zustand provider" error otherwise.
- ReactFlow `panOnDrag={[0]}` + `onPaneMouseDown` unreliable for right-click; use container `onMouseDown`.
- Alt+drag duplicate: `useGraphStore.getState().setNodes(...)` in `onNodeDragStop` — atomic snap-back + new node.
- `portConnected`/`uniformFalsy` in VisibleWhenCondition — use for conditional port/property display.
- ReactFlow `visibleWhen` ports: handle only registers when rendered — set mode first, then connect cable.
- `NodeDefinition.hidden = true` hides node from palette (filtered in NodePalette.tsx).
- NodeRenderer fallback label: no `mode` select prop → first select prop appends ("Shader Math: Fract").
- Node port value display: `w-10 tabular-nums` fixed width prevents node width jumping during animation.
- Path constraints: connect via port cables, not noderef — compiler detects `edges.find(e => e.targetHandle === 'path')`.
- Path position/rotation via Transform chain — Path node has NO ports/props for position. See PATTERNS.md.
- `linkedPath: true` on PropertyDef → shows live evaluator value when `path` input port connected.
- `linkedPath: true` shows real world position (`evaluatePathPosition` result), NOT the Transform offset.
- Scale on Transform hidden when path port connected (`visibleWhenPortDisconnected: 'path'` on option).
- Loops are refused in `isValidConnection` (`createsCycle`) — compiler and evaluator recurse without a visited set.
- Node delete = edge removes, then node removes, same tick: `onNodesChange` reads `useGraphStore.getState().nodes`, or the render's copy overwrites what `onEdgesChange` just wrote (colorMode reset); edge removes of one batch count as gone together.
- One cable per input; only `mesh`/`light` inputs collect many — `connectEdge` in `type-system.ts`.
- `visibleWhen` `equal` and `notEqual` both compare loosely — select values arrive as `'0'` or `0`.
- A port hidden by a property change loses its cables: `portsHiddenByChange` in `PropertiesPanel.handleChange`.
- Mesh node has no position fields — Position/Rotation/Scale live on Transform nodes only (PATTERNS.md).
