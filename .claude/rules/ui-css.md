---
paths:
  - "src/components/properties/**"
  - "src/components/tool/**"
  - "src/components/editor/**"
  - "src/index.css"
---

# Properties panel, controls, panels, CSS

Copied one-to-one from `LEARNINGS.md` § Properties Panel & CSS, § Panels & Layout; the bullets there were already one-liners. New findings: bullet here **and** in `LEARNINGS.md`.

## Properties panel & CSS

- Font sizes: always Tailwind utility classes (`text-xs`, `text-[10px]`) — no inline `fontSize` px values.
- Conditional Tailwind classes break hover if the color class is missing in the false branch.
- Use inline `style` for opacity, static className for hover; never inline `style` for active/inactive color.
- Viewport toggles (Shaded/Wireframe, Persp/Ortho): conditional className for active state, or `hover:` won't fire.
- SliderControl `onBeforeChange`: fires on pointerdown, commitEdit (typed), first wheel tick (500ms idle reset).
- ColorControl `onBeforeChange`: fires on swatch open or first picker interaction (inline, 500ms idle reset).
- `SliderControl`: drag-bar (`flex-1`) + text input (`w-12`) in one row — drag-only, no click-to-edit toggle.
- `ColorControl`: R/G/B/A are inline `ChannelSlider` sub-components; HEX `w-[66px]`; dropdown `left-0 right-0`.
- `react-colorful` pointer CSS overrides must go in `index.css` — Tailwind arbitrary variants don't apply.
- SliderControl Escape: set `cancelEdit` before `blur()` — blur runs `commitEdit` with the typed text.

## Panels & layout

- `react-resizable-panels` exports: `Group`, `Panel`, `Separator` — not PanelGroup/PanelResizeHandle/direction.
- ResizeHandle orientation arg must match PanelGroup orientation — swapping causes invisible handles.
- Panel collapse buttons (`BorderCollapseBtn`) live inside the panel at the border edge, NOT in the Separator.
- `PlaybackOverlay` `stacked`: full-width above controls when viewport < 820px; `ResizeObserver` detects it.
- `border-radius: 0 !important` on `*` overrides inline styles — use a named class with `!important` instead.
- CSS radius exceptions defined via `--radius-panel-btn` in the `@theme` block (`index.css`).
