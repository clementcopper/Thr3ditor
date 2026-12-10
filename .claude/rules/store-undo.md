---
paths:
  - "src/store/**"
  - "src/components/editor/**"
  - "src/components/properties/**"
---

# Store, compiler trigger, undo

Copied one-to-one from `LEARNINGS.md` § Store, Compiler & Undo; the bullets there were already one-liners. New findings: bullet here **and** in `LEARNINGS.md`.

- `CompiledScene` passed to `setScene` must include `camera` or CameraView loses its camera on play.
- After `updateNodeData`, wait 2 RAF frames before clearing `isDragging` (compiler runs in useEffect).
- Compiler recompile on graph node drag: use `useGraphStore.subscribe` with custom equality, not hook deps.
- Undo/Redo toolbar buttons: use `useGraphStore.subscribe` + `useState` — selector hooks don't re-render reliably.
- Toolbar buttons: use `getState().undo()` / `getState().redo()` in onClick — same as keyboard shortcut.
- `snapshot()` in properties: use `() => useGraphStore.getState().snapshot()`, not hook selector (stale ref).
- SelectControl stores values as strings ('0','1','2') — use `Number(props.X ?? 0)`, never `(props.X as number)`.
- Color node defaults must be RGBA arrays `[r,g,b,a]` (0–1), never hex — compiler converts via `rgbaToHex6`.
- Several graph changes in one action: `snapshot()` once, then `setGraph(nodes, edges)` — `addNode`/`addEdge` snapshot each.
- `updateNodeData` never snapshots — gizmo write-back and any new caller call `snapshot()` first.
- Opening a project: `setGraph` + `resetHistory()` + clear selection, or Cmd+Z returns to the old project.
- Continuous controls (text area, ramp stop) use `handleChange(…, 'burst')`: one undo step per 500 ms burst.
