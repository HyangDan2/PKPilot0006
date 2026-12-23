# #10 — Pickle B UI / responsive / state pass

Branch `feat/dosplayer-ux-b-ui` · base `main@ec50de9d` · UI, CSS, markup and
state presentation only (`src/input/*`, `src/core/*`, `src/files/*`, `src/main.js`
untouched — Pickle A owns input/core wiring).

## What changed

- **One state surface.** `PlayerView.setPhase()` writes `html[data-player]`,
  `body[data-player-state]`, `#screenShell[data-state]` and `#stateChip` in the
  same call. Before, `html[data-player]` lagged behind (landscape measured
  `html=idle` while `body=running`). CSS shows state-aware controls from
  `html[data-player]` only: nothing state-bound is shown in idle/error.
- **One control row (PC).** Pause · 다시 시작 · 중지 · 소리/음량 · 전체화면 ·
  마우스 캡처 · 키 설정 in one 44 px row under the screen; dead buttons are not
  shown in idle/error; the engine chip is hidden when ready/running so “실행 중”
  appears once (state chip).
- **Screen maximized.** The 16:10 screen is sized from the viewport height
  (`clamp(320px, 100dvh - 232px, 760px)`), 1069×668 at 1440×900 (was 1180×594);
  compact heading above it; starting a game from the library scrolls the screen
  back into view (was left off-screen at y=−645).
- **Phone portrait.** Compact heading (screen starts at y≈95, was 209), 2-row
  bar (106 px, was 159) with one equal row of 44 px icon buttons while running,
  46 px d-pad, 44 px pad keys / 보조 키 / opener, toast under the header.
- **Phone landscape.** Overlay card sits under the mini bar and never covers the
  action keys; pad dims while the overlay is up; 보조 키 opener moved above the
  action keys (no more 42 px spacer); mini bar uses HD2Lab SVG icons with
  aria-labels and 44 px targets; safe-area insets on pad left/right/bottom.
- **Error state.** Reason (`#overlaySub` + `#overlayHint` detail) plus both
  다시 시도 and 닫기 (returns to idle).
- **Soft keyboard hook.** `visualViewport` height loss sets
  `html[data-softkeyboard="on"]` → pad/library fold away and restore when the
  keyboard closes; rotation re-syncs and reveals the screen.
- **Markup prepared for Pickle A's wiring** (`#pauseBtn` + `#pauseLabel`,
  `#stopBtn`, `#mouseCaptureBtn`, `#miniPauseBtn`, `#miniStopBtn`). They exist
  and are styled; click/pause/resume/stop/mouse-capture behaviour is A's
  `feat/dosplayer-ux-a-input` (`34071da2`) binding. Existing ids/attributes
  (`#pad [data-pad-key][data-code]`, `#pad[data-hidden|data-extra|data-profile]`,
  `#captureFlag`, `#volumeRange`, …) are unchanged.

## Measured before → after (Chromium 1259 device emulation + js-dos stub)

| probe | before | after |
|---|---|---|
| PC 1440×900 screen | 1180×594 (54 % of viewport) | 1069×668 (55 %, height 74 %) |
| PC library pick → screen in view | no (y=−645) | yes (revealed) |
| PC status texts (running) | 실행 중 ×2 (+READY etc.) | 실행 중 once |
| Portrait screen top | 209 px | 95 px |
| Portrait control bar | 159 px, 3 rows, 40 px buttons | 106 px, 44–46 px buttons |
| Portrait pad opener / keys | 28 px / 42 px d-pad | 44 px / 46 px d-pad |
| Landscape `html[data-player]` after boot | `idle` (stale) | `running` |
| Landscape overlay vs action keys | overlaps | no overlap |
| Landscape mini controls | ⌨/🔊/✕ emoji, no aria-label, 36–40 px | SVG icon, aria-label, ≥44 px |

## Verification

- `node tools/static-check.mjs` — pass (style.css 50 KB / src 134 KB).
- `npx vitest run` — 90 passed.
- `npx playwright test` — 110 passed (102 existing + 8 new in `tests/e2e/ui-b.spec.js`),
  desktop + iPhone 13 Chromium profile, js-dos stubbed.
- Real js-dos 8.5.4 Digger boot in Chromium 1440×900 — running, canvas
  1066×666 inside 1069×668, 0 page/console errors (`after_pc_real_digger.png`).

### NOT RUN

- Real physical Android / iOS Safari (WebKit) devices, real soft-keyboard
  appearance, real rotation (emulation only).
- Real Digger/DOOM full playthrough with A's input wiring (A's Draft PR #11 is
  not merged into this branch; pause/stop/mouse-capture remain inert here).
- Real DOOM bundle boot, real local `.jsdos` playback on a device.

Screenshots live outside the repo: `/workspace/downloads/pkp0006_b_{base,after}_*.png`.
