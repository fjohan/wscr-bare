# WSCR Bare

`wscr-bare` is a minimal recording-first variant of the app.

## Scope
It keeps only the essentials:
- two-mode UI: `Record` and `Replay + Analysis`
- user code input (`#userCode`, 6 alnum chars)
- text workspace (`Delete`, saved-text selector)
- recording textarea (`#recorder`) with `Start` / `Continue` / `Stop`
- event logging (keyboard, mouse, input, scroll)
- local persistence to IndexedDB (compressed with `pako` for logs)
- note replay from saved logs (timeline, speed, progress slider, auto-load on text select)
- process graph analysis (process/product/position + pause-length dots over time)

Everything else from the main app (analysis UI, server upload, tables, i18n UI, tabs) is intentionally removed.

## Files
- `index.html`: small standalone page and script includes
- `bare.css`: minimal mobile-friendly styling
- `bare.js`: recording logic, event capture, serialization, compression, IndexedDB save
- `replay.js`: note replay logic from stored `wslog_*` sessions
- `process-graph.js`: canvas-based process graph from note logs

## Runtime dependencies
Loaded from parent repo:
- `helpers_js/idbStore.js`
- `ext_js/pako.min.js`
- `ext_js/diff_match_patch.js` (optional analysis helper for deriving diffs from `text_records`)

## Data format
On stop, it stores a compressed JSON payload with:
- `header_records`
- `text_records`
- `cursor_records`
- `key_records`
- `scroll_records`

Key format in IndexedDB:
`wslog_<code>_<dd-mm-yyyy>_<HH:MM:SS>`

Additional IndexedDB keys for text management:
- `wsnotes_index_v1`: array of note ids
- `wsnote_<id>`: note object (`text`, timestamps, `logKeys`, `lastLogKey`)

Use this directory as a clean base for rebuilding features incrementally.

## Diff helper (no format changes)
To keep backwards compatibility, the saved log format is unchanged.

The app exposes:
- `window.wscrBare.deriveTextRecordDiffs(text_records)`

This derives `insert`/`delete` operations between consecutive `text_records` snapshots
using `diff_match_patch`, so downstream tools can inspect writing changes without
changing the stored payload schema.
