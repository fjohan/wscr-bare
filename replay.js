/* global idbStore, pako */

(function () {
  const NOTE_KEY_PREFIX = "wsnote_";

  let noteSelect;
  let bReplayToggle;
  let replaySpeed;
  let replayProgress;
  let replayView;
  let replayCursorInfo;
  let replayTimeInfo;

  let replayTimeline = [];
  let replayStartTs = 0;
  let replayEndTs = 0;
  let replayPlaying = false;
  let replayOffsetMs = 0;
  let replayLastFrame = 0;
  let replayRaf = 0;
  let replayLoadToken = 0;

  function getSelectedNoteId() {
    return noteSelect ? noteSelect.value : "";
  }

  function emitReplayState() {
    const noteId = getSelectedNoteId();
    const duration = Math.max(0, replayEndTs - replayStartTs);
    window.dispatchEvent(new CustomEvent("wscr:replay-state", {
      detail: {
        noteId: noteId,
        startTs: replayStartTs,
        endTs: replayEndTs,
        offsetMs: replayOffsetMs,
        durationMs: duration,
        hasTimeline: replayTimeline.length > 0
      }
    }));
  }

  function parseCursor(cursor) {
    if (typeof cursor !== "string") {
      return { start: 0, end: 0 };
    }
    const parts = cursor.split(":");
    const start = Number(parts[0]);
    const end = Number(parts[1]);
    return {
      start: Number.isFinite(start) ? start : 0,
      end: Number.isFinite(end) ? end : 0
    };
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function pad3(n) {
    return String(n).padStart(3, "0");
  }

  function fmtMs(ms) {
    const clamped = Math.max(0, Math.floor(ms));
    const minutes = Math.floor(clamped / 60000);
    const seconds = Math.floor((clamped % 60000) / 1000);
    const millis = clamped % 1000;
    return pad2(minutes) + ":" + pad2(seconds) + "." + pad3(millis);
  }

  function setReplayEnabled(enabled) {
    bReplayToggle.disabled = !enabled;
    replayProgress.disabled = !enabled;
  }

  function setReplayPlaying(playing) {
    replayPlaying = playing;
    bReplayToggle.textContent = playing ? "Pause" : "Play";
    if (playing) {
      replayLastFrame = performance.now();
      replayRaf = requestAnimationFrame(onReplayFrame);
    } else if (replayRaf) {
      cancelAnimationFrame(replayRaf);
      replayRaf = 0;
    }
  }

  function currentSpeed() {
    const v = Number(replaySpeed.value);
    return Number.isFinite(v) && v > 0 ? v : 1;
  }

  function findSnapshotAt(ts) {
    if (replayTimeline.length < 1) {
      return null;
    }

    let lo = 0;
    let hi = replayTimeline.length - 1;
    let out = replayTimeline[0];

    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      const item = replayTimeline[mid];
      if (item.ts <= ts) {
        out = item;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    return out;
  }

  function renderReplayAtOffset(offsetMs) {
    if (replayTimeline.length < 1) {
      replayView.value = "";
      replayCursorInfo.textContent = "Cursor: -";
      replayTimeInfo.textContent = "00:00.000 / 00:00.000";
      replayProgress.value = "0";
      emitReplayState();
      return;
    }

    const duration = Math.max(0, replayEndTs - replayStartTs);
    replayOffsetMs = Math.max(0, Math.min(duration, Math.floor(offsetMs)));

    const ts = replayStartTs + replayOffsetMs;
    const snapshot = findSnapshotAt(ts);

    const text = snapshot ? snapshot.text : "";
    replayView.value = text;

    const cursor = snapshot ? snapshot.cursor : "0:0";
    const parsed = parseCursor(cursor);
    const max = text.length;
    const start = Math.max(0, Math.min(max, parsed.start));
    const end = Math.max(0, Math.min(max, parsed.end));

    replayView.setSelectionRange(start, end);
    replayCursorInfo.textContent = "Cursor: " + start + ":" + end;

    replayTimeInfo.textContent = fmtMs(replayOffsetMs) + " / " + fmtMs(duration);
    replayProgress.value = String(replayOffsetMs);
    emitReplayState();
  }

  function resetReplay() {
    setReplayPlaying(false);
    replayTimeline = [];
    replayStartTs = 0;
    replayEndTs = 0;
    replayOffsetMs = 0;
    setReplayEnabled(false);
    renderReplayAtOffset(0);
  }

  function onReplayFrame(now) {
    if (!replayPlaying) {
      return;
    }

    const dt = Math.max(0, now - replayLastFrame);
    replayLastFrame = now;

    const duration = Math.max(0, replayEndTs - replayStartTs);
    const next = replayOffsetMs + dt * currentSpeed();

    if (next >= duration) {
      renderReplayAtOffset(duration);
      setReplayPlaying(false);
      return;
    }

    renderReplayAtOffset(next);
    replayRaf = requestAnimationFrame(onReplayFrame);
  }

  function buildSessionTimeline(logObj, carryText, carryCursor) {
    const textRecords = (logObj && logObj.text_records) || {};
    const cursorRecords = (logObj && logObj.cursor_records) || {};

    const times = new Set();
    for (const k of Object.keys(textRecords)) {
      const t = Number(k);
      if (Number.isFinite(t)) {
        times.add(t);
      }
    }
    for (const k of Object.keys(cursorRecords)) {
      const t = Number(k);
      if (Number.isFinite(t)) {
        times.add(t);
      }
    }

    const sorted = Array.from(times).sort((a, b) => a - b);
    const out = [];
    let text = carryText;
    let cursor = carryCursor;

    for (const ts of sorted) {
      const textAtTs = textRecords[String(ts)];
      if (typeof textAtTs === "string") {
        text = textAtTs;
      }

      const cursorAtTs = cursorRecords[String(ts)];
      if (typeof cursorAtTs === "string") {
        cursor = cursorAtTs;
      }

      out.push({ ts: ts, text: text, cursor: cursor });
    }

    return { events: out, lastText: text, lastCursor: cursor };
  }

  async function loadSessionLog(logKey) {
    const compressed = await idbStore.getItem(logKey);
    if (!compressed) {
      return null;
    }

    const json = pako.inflate(compressed, { to: "string" });
    return JSON.parse(json);
  }

  async function loadReplayForCurrentNote() {
    const requestToken = ++replayLoadToken;
    const noteId = getSelectedNoteId();
    if (!noteId) {
      resetReplay();
      return;
    }

    resetReplay();

    const note = await idbStore.getItem(NOTE_KEY_PREFIX + noteId);
    if (requestToken !== replayLoadToken || noteId !== getSelectedNoteId()) {
      return;
    }

    if (!note || !Array.isArray(note.logKeys) || note.logKeys.length < 1) {
      emitReplayState();
      return;
    }

    const sessions = [];
    for (const key of note.logKeys) {
      try {
        const logObj = await loadSessionLog(key);
        if (logObj && logObj.header_records) {
          sessions.push({
            start: Number(logObj.header_records.starttime) || 0,
            log: logObj
          });
        }
      } catch (err) {
        console.error("Replay load error for", key, err);
      }
    }

    if (requestToken !== replayLoadToken || noteId !== getSelectedNoteId()) {
      return;
    }

    sessions.sort((a, b) => a.start - b.start);

    let carryText = "";
    let carryCursor = "0:0";
    let timeline = [];

    for (const session of sessions) {
      const built = buildSessionTimeline(session.log, carryText, carryCursor);
      timeline = timeline.concat(built.events);
      carryText = built.lastText;
      carryCursor = built.lastCursor;
    }

    replayTimeline = timeline.sort((a, b) => a.ts - b.ts);

    if (replayTimeline.length < 1) {
      emitReplayState();
      return;
    }

    replayStartTs = replayTimeline[0].ts;
    replayEndTs = replayTimeline[replayTimeline.length - 1].ts;

    const duration = Math.max(0, replayEndTs - replayStartTs);
    replayProgress.min = "0";
    replayProgress.max = String(duration);
    replayProgress.step = "1";

    setReplayEnabled(true);
    renderReplayAtOffset(0);
  }

  function onReplayToggleClick() {
    if (replayTimeline.length < 1) {
      return;
    }
    setReplayPlaying(!replayPlaying);
  }

  function onReplayProgressInput() {
    setReplayPlaying(false);
    const v = Number(replayProgress.value);
    renderReplayAtOffset(Number.isFinite(v) ? v : 0);
  }

  function onReplaySpeedChange() {
    if (replayPlaying) {
      replayLastFrame = performance.now();
    }
  }

  function onExternalReplaySeek(ev) {
    const detail = ev && ev.detail;
    if (!detail || detail.source !== "graph") {
      return;
    }

    const noteId = getSelectedNoteId();
    if (!noteId || detail.noteId !== noteId || replayTimeline.length < 1) {
      return;
    }

    const v = Number(detail.offsetMs);
    setReplayPlaying(false);
    renderReplayAtOffset(Number.isFinite(v) ? v : 0);
  }

  function onNoteChanged(ev) {
    const detail = ev && ev.detail;
    if (detail && detail.noteId && detail.noteId !== getSelectedNoteId()) {
      return;
    }
    loadReplayForCurrentNote().catch((err) => {
      console.error(err);
      resetReplay();
    });
  }

  function initReplay() {
    noteSelect = document.getElementById("noteSelect");
    bReplayToggle = document.getElementById("b_replay_toggle");
    replaySpeed = document.getElementById("replaySpeed");
    replayProgress = document.getElementById("replayProgress");
    replayView = document.getElementById("replayView");
    replayCursorInfo = document.getElementById("replayCursorInfo");
    replayTimeInfo = document.getElementById("replayTimeInfo");

    if (!noteSelect || !bReplayToggle || !replaySpeed || !replayProgress || !replayView) {
      return;
    }

    bReplayToggle.addEventListener("click", onReplayToggleClick);
    replayProgress.addEventListener("input", onReplayProgressInput);
    replaySpeed.addEventListener("change", onReplaySpeedChange);
    noteSelect.addEventListener("change", () => {
      loadReplayForCurrentNote().catch((err) => {
        console.error(err);
        resetReplay();
      });
    });
    window.addEventListener("wscr:active-note", onNoteChanged);
    window.addEventListener("wscr:replay-seek", onExternalReplaySeek);

    resetReplay();
  }

  window.addEventListener("DOMContentLoaded", initReplay);
})();
