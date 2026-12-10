# Process (loads every session)

Copied one-to-one from `LEARNINGS.md` § Process & Environment; the bullets there were already one-liners. New findings: bullet here **and** in `LEARNINGS.md`.

- One package at a time: test it in the browser myself, report, Daniel approves commit and the next.
- Brave browser: pointer-event hitbox issues with toolbar buttons. Works in Safari. Browser bug, not code.
- Browser checks without Daniel: `scripts/probes/` (headless Brave, CDP input); usage in its README.
- A fix is shown red then green: same probe on a `git worktree` of the previous commit and on the working tree.
- Editor viewport starts maximized — the camera canvas lies behind it, pixel probes only see the editor.
- Vite's dev server can listen on `::1` only (after a reboot `localhost` resolved to IPv6): probes pin `host: '127.0.0.1'`, or every page shows chrome-error.
- Probe load on this Intel MacBook: 60 fps WebGL plus a screenshot every 100 ms over minutes panicked the Intel graphics firmware twice (2026-12-10, `IGGuC.cpp`); keep timing runs short (`SHORT=1`), one build per run.
