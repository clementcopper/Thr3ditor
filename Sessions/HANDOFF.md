# Handoff — 2026-12-10 14:23
Arbeitsverzeichnis: /Users/danielmartin/Thr3ditor

## Stand
Bug-Runde in fünf Paketen abgeschlossen: Abstürze und Shader-Fehler, Undo, sichtbare Fehlfunktionen,
Leistung/Speicher, Aufräumen. Jede Korrektur lief im unsichtbaren Brave gegen den vorigen Commit
(vorher rot, nachher grün). Typecheck, Build und `pnpm lint` (0 Fehler, 14 Warnungen) sind grün.
Die Prüfskripte liegen in `scripts/probes/` (README dort), Entscheidungen in `Sessions/2026-12-10.md`.
HEAD: 8c1b0ca

## Nächster Schritt
Daniel fragen, was als Nächstes kommt: Triplanar-Projektion für Shader Pattern (offen im Plan unter
„Shader Graph Erweiterungen“) oder Phase 6 (React/R3F-Export). Vor der ersten Änderung als Kontrolle:
`node scripts/probes/compiler-check.mjs "$PWD"` (muss mit „all checks passed“ enden).

## Schon probiert, geht nicht
- „Ein Kabel pro Eingang“ für alle Ports: bricht Scene Output. `mesh`- und `light`-Eingänge brauchen
  mehrere Kabel (`connectEdge` in `type-system.ts`).
- Textur-Schlüssel aus dem Ende der Data-URL: PNG-Enden sind konstant. Jetzt 512 verteilte Zeichen
  (`dataUrlKey`).
- Winzige Test-HDR (4×2 Pixel, flaches RGBE): wird schwarz dargestellt, der Zustand „HDR an“ lässt sich
  damit nicht bestätigen. Die echten HDRs in `3D Assets/HDR` sind 25 MB groß.
- Kamera-Gizmo im Standardprojekt testen: das Kamera-Icon liegt außerhalb des Editor-Bilds
  (projiziert auf −801,1027). Szenen-Kamera erst auf etwa (1.5, 0.8, 0) setzen.
- Pixelproben in der Kameraansicht: Der Editor-Viewport startet maximiert, die Kameraansicht liegt
  dahinter.
- Daniels Testprojekt „blob“ suchen: nicht auf diesem Mac (Benutzerordner, Papierkorb, iCloud; kein
  Time Machine). Vermutlich auf dem zweiten Rechner als `.wvs`.

## Was Daniel entschieden hat
- Er will, dass ich im Browser selbst teste statt Klicklisten zu liefern; Commit pro Paket nach
  einer Frage. Verhaltensfragen einzeln, Empfehlung zuerst.
- Ob der Öffnen-Dialog wieder `.wvs` annehmen soll, ist gefragt und unbeantwortet.

## Erledigt und vom Tisch
- Alle 22 Funde der Bestandsaufnahme sind behoben, entschieden oder bewusst liegen gelassen.
- Bewusst nicht gebaut, weil keine Wirkung gemessen: neue Vektoren pro Frame, Noise-Textur pro Frame
  bei Time am Noise-Parameter, Leeren des glTF-Geometrie-Caches.
- Camera Look-Ahead auf gedrehten Kreis-Pfaden bleibt zurückgestellt (THR3DITOR-PLAN.md Phase 5a).
- Offene Kleinigkeiten stehen in `Sessions/2026-12-10.md` § Open items.
