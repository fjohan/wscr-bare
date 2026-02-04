/* global idbStore, pako, diff_match_patch */

(function () {
  const NOTE_KEY_PREFIX = "wsnote_";

  let noteSelect;
  let canvas;
  let graphInfo;
  let dmp = null;
  let graphLoadToken = 0;

  let replayMarker = {
    noteId: "",
    offsetMs: 0
  };

  let graphState = {
    points: [],
    startTs: 0,
    endTs: 0,
    maxChars: 1,
    maxPauseMs: 1
  };

  function initDiffEngine() {
    if (typeof diff_match_patch === "function") {
      dmp = new diff_match_patch();
    }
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

  function fmtMs(ms) {
    const v = Math.max(0, Math.floor(ms));
    const minutes = Math.floor(v / 60000);
    const seconds = Math.floor((v % 60000) / 1000);
    const millis = v % 1000;
    return pad2(minutes) + ":" + pad2(seconds) + "." + String(millis).padStart(3, "0");
  }

  function fmtPause(ms) {
    return (Math.max(0, ms) / 1000).toFixed(2) + "s";
  }

  function calcInsertedChars(prevText, nextText) {
    if (!dmp) {
      return Math.max(0, nextText.length - prevText.length);
    }
    const diffs = dmp.diff_main(prevText, nextText);
    dmp.diff_cleanupEfficiency(diffs);
    let inserted = 0;
    for (const diff of diffs) {
      if (diff[0] === 1) {
        inserted += diff[1].length;
      }
    }
    return inserted;
  }

  async function loadSessionLog(logKey) {
    const compressed = await idbStore.getItem(logKey);
    if (!compressed) {
      return null;
    }
    const json = pako.inflate(compressed, { to: "string" });
    return JSON.parse(json);
  }

  function collectTimes(textRecords, cursorRecords) {
    const times = new Set();

    for (const k of Object.keys(textRecords)) {
      const ts = Number(k);
      if (Number.isFinite(ts)) {
        times.add(ts);
      }
    }

    for (const k of Object.keys(cursorRecords)) {
      const ts = Number(k);
      if (Number.isFinite(ts)) {
        times.add(ts);
      }
    }

    return Array.from(times).sort((a, b) => a - b);
  }

  function buildProcessPoints(sessions) {
    const points = [];
    let prevTs = 0;
    let processChars = 0;
    let currentText = "";
    let currentCursor = "0:0";

    for (const session of sessions) {
      const textRecords = (session.log && session.log.text_records) || {};
      const cursorRecords = (session.log && session.log.cursor_records) || {};
      const header = (session.log && session.log.header_records) || {};
      const times = collectTimes(textRecords, cursorRecords);

      const startTs = Number(header.starttime);
      if (Number.isFinite(startTs) && startTs > 0) {
        const pos0 = parseCursor(currentCursor);
        const initialProduct = currentText.length;
        const initialPosition = Math.max(0, Math.min(initialProduct, pos0.end));
        const initialPause = prevTs > 0 ? Math.max(0, startTs - prevTs) : 0;
        points.push({
          ts: startTs,
          process: processChars,
          product: initialProduct,
          position: initialPosition,
          pauseMs: initialPause
        });
        prevTs = startTs;
      }

      for (const ts of times) {
        const textAtTs = textRecords[String(ts)];
        if (typeof textAtTs === "string") {
          processChars += calcInsertedChars(currentText, textAtTs);
          currentText = textAtTs;
        }

        const cursorAtTs = cursorRecords[String(ts)];
        if (typeof cursorAtTs === "string") {
          currentCursor = cursorAtTs;
        }

        const pos = parseCursor(currentCursor);
        const pauseMs = prevTs > 0 ? Math.max(0, ts - prevTs) : 0;
        const productChars = currentText.length;
        const position = Math.max(0, Math.min(productChars, pos.end));

        points.push({
          ts: ts,
          process: processChars,
          product: productChars,
          position: position,
          pauseMs: pauseMs
        });

        prevTs = ts;
      }
    }

    return points;
  }

  function graphLayout(w, h) {
    const leftPad = 56;
    const rightPad = 58;
    const topPad = 20;
    const bottomPad = 34;
    return {
      leftPad: leftPad,
      rightPad: rightPad,
      topPad: topPad,
      bottomPad: bottomPad,
      plotW: w - leftPad - rightPad,
      plotH: h - topPad - bottomPad
    };
  }

  function resetGraph(infoText) {
    graphState = { points: [], startTs: 0, endTs: 0, maxChars: 1, maxPauseMs: 1 };
    if (infoText) {
      graphInfo.textContent = infoText;
    }
    drawGraph();
  }

  function drawGraph() {
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return;
    }

    const ratio = window.devicePixelRatio || 1;
    const w = Math.max(320, canvas.clientWidth);
    const h = Math.max(220, canvas.clientHeight || 260);
    canvas.width = Math.floor(w * ratio);
    canvas.height = Math.floor(h * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);

    ctx.clearRect(0, 0, w, h);

    const layout = graphLayout(w, h);
    const leftPad = layout.leftPad;
    const topPad = layout.topPad;
    const plotW = layout.plotW;
    const plotH = layout.plotH;

    if (plotW <= 10 || plotH <= 10) {
      return;
    }

    ctx.strokeStyle = "#ddd";
    ctx.lineWidth = 1;
    ctx.strokeRect(leftPad, topPad, plotW, plotH);

    if (graphState.points.length < 1) {
      ctx.fillStyle = "#666";
      ctx.font = "12px sans-serif";
      ctx.fillText("No graph data loaded.", leftPad + 8, topPad + 20);
      return;
    }

    const duration = Math.max(1, graphState.endTs - graphState.startTs);
    const maxChars = Math.max(1, graphState.maxChars);
    const maxPauseMs = Math.max(1, graphState.maxPauseMs);

    const xAt = (ts) => {
      const rel = ts - graphState.startTs;
      return leftPad + (rel / duration) * plotW;
    };

    const yCharsAt = (v) => topPad + (1 - (v / maxChars)) * plotH;
    const yPauseAt = (v) => topPad + (1 - (v / maxPauseMs)) * plotH;

    ctx.fillStyle = "#666";
    ctx.font = "11px sans-serif";

    for (let i = 0; i <= 4; i += 1) {
      const y = topPad + (i / 4) * plotH;
      const charsVal = Math.round((1 - i / 4) * maxChars);
      const pauseValMs = Math.round((1 - i / 4) * maxPauseMs);

      ctx.strokeStyle = "#f3f3f3";
      ctx.beginPath();
      ctx.moveTo(leftPad, y);
      ctx.lineTo(leftPad + plotW, y);
      ctx.stroke();

      ctx.fillStyle = "#666";
      ctx.fillText(String(charsVal), leftPad + plotW + 8, y + 4);
      ctx.fillStyle = "#d97706";
      ctx.fillText(fmtPause(pauseValMs), 4, y + 4);
    }

    for (let i = 0; i <= 4; i += 1) {
      const x = leftPad + (i / 4) * plotW;
      const t = Math.round((i / 4) * duration);
      ctx.strokeStyle = "#f3f3f3";
      ctx.beginPath();
      ctx.moveTo(x, topPad);
      ctx.lineTo(x, topPad + plotH);
      ctx.stroke();

      ctx.fillStyle = "#666";
      ctx.fillText(fmtMs(t), x - 20, topPad + plotH + 18);
    }

    const drawLine = (key, color, dashed) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.setLineDash(dashed ? [6, 4] : []);
      ctx.beginPath();

      let started = false;
      for (const p of graphState.points) {
        const x = xAt(p.ts);
        const y = yCharsAt(p[key]);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.setLineDash([]);
    };

    drawLine("process", "#1f6feb", false);
    drawLine("product", "#2da44e", false);
    drawLine("position", "#2da44e", true);

    ctx.fillStyle = "#f08c00";
    for (const p of graphState.points) {
      if (p.pauseMs < 1) {
        continue;
      }
      const x = xAt(p.ts);
      const y = yPauseAt(p.pauseMs);
      ctx.beginPath();
      ctx.arc(x, y, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }

    const durationMs = Math.max(0, graphState.endTs - graphState.startTs);
    if (
      durationMs > 0 &&
      graphState.points.length > 0 &&
      replayMarker.noteId &&
      replayMarker.noteId === noteSelect.value
    ) {
      const markerOffset = Math.max(0, Math.min(durationMs, replayMarker.offsetMs));
      const markerX = leftPad + (markerOffset / durationMs) * plotW;
      ctx.strokeStyle = "#111";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(markerX, topPad);
      ctx.lineTo(markerX, topPad + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.fillStyle = "#1f6feb";
    ctx.fillRect(leftPad, 4, 12, 2);
    ctx.fillStyle = "#111";
    ctx.fillText("Process", leftPad + 16, 10);

    ctx.fillStyle = "#2da44e";
    ctx.fillRect(leftPad + 72, 4, 12, 2);
    ctx.fillStyle = "#111";
    ctx.fillText("Product", leftPad + 88, 10);

    ctx.strokeStyle = "#2da44e";
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(leftPad + 154, 5);
    ctx.lineTo(leftPad + 166, 5);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#111";
    ctx.fillText("Position", leftPad + 170, 10);

    ctx.fillStyle = "#f08c00";
    ctx.beginPath();
    ctx.arc(leftPad + 240, 5, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#111";
    ctx.fillText("Pause", leftPad + 248, 10);

    ctx.fillStyle = "#d97706";
    ctx.fillText("Pause length (left axis)", 4, 14);
    ctx.fillStyle = "#2f6f2f";
    ctx.fillText("Characters (right axis)", leftPad + plotW - 120, 14);
  }

  async function loadProcessGraphForCurrentNote() {
    const requestToken = ++graphLoadToken;
    const noteId = noteSelect.value;
    if (!noteId) {
      resetGraph("Select a text to load analysis.");
      return;
    }

    const note = await idbStore.getItem(NOTE_KEY_PREFIX + noteId);
    if (requestToken !== graphLoadToken || noteId !== noteSelect.value) {
      return;
    }

    if (!note || !Array.isArray(note.logKeys) || note.logKeys.length < 1) {
      resetGraph("No logs found for this text.");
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
        console.error("Graph load error for", key, err);
      }
    }

    if (requestToken !== graphLoadToken || noteId !== noteSelect.value) {
      return;
    }

    sessions.sort((a, b) => a.start - b.start);

    const points = buildProcessPoints(sessions).sort((a, b) => a.ts - b.ts);
    if (points.length < 1) {
      resetGraph("No usable event points found in text logs.");
      return;
    }

    let maxChars = 1;
    let maxPauseMs = 1;

    for (const p of points) {
      maxChars = Math.max(maxChars, p.process, p.product, p.position);
      maxPauseMs = Math.max(maxPauseMs, p.pauseMs);
    }

    graphState = {
      points: points,
      startTs: points[0].ts,
      endTs: points[points.length - 1].ts,
      maxChars: maxChars,
      maxPauseMs: maxPauseMs
    };

    const duration = graphState.endTs - graphState.startTs;
    graphInfo.textContent =
      "Points: " + points.length +
      " | Duration: " + fmtMs(duration) +
      " | Max process chars: " + maxChars +
      " | Max pause: " + fmtPause(maxPauseMs);

    drawGraph();
  }

  function onReplayState(ev) {
    const detail = ev && ev.detail;
    if (!detail) {
      return;
    }
    replayMarker.noteId = detail.noteId || "";
    replayMarker.offsetMs = Number(detail.offsetMs) || 0;
    drawGraph();
  }

  function onGraphClick(ev) {
    if (graphState.points.length < 1) {
      return;
    }

    const rect = canvas.getBoundingClientRect();
    const w = Math.max(320, canvas.clientWidth);
    const h = Math.max(220, canvas.clientHeight || 260);
    const layout = graphLayout(w, h);

    if (layout.plotW <= 10 || layout.plotH <= 10) {
      return;
    }

    const x = ev.clientX - rect.left;
    const clampedX = Math.max(layout.leftPad, Math.min(layout.leftPad + layout.plotW, x));
    const duration = Math.max(0, graphState.endTs - graphState.startTs);
    const rel = (clampedX - layout.leftPad) / layout.plotW;
    const offsetMs = Math.round(rel * duration);

    replayMarker.noteId = noteSelect.value || "";
    replayMarker.offsetMs = offsetMs;
    drawGraph();

    window.dispatchEvent(new CustomEvent("wscr:replay-seek", {
      detail: {
        noteId: noteSelect.value || "",
        offsetMs: offsetMs,
        source: "graph"
      }
    }));
  }

  function initProcessGraph() {
    noteSelect = document.getElementById("noteSelect");
    canvas = document.getElementById("processGraph");
    graphInfo = document.getElementById("graphInfo");

    if (!noteSelect || !canvas || !graphInfo) {
      return;
    }

    initDiffEngine();

    noteSelect.addEventListener("change", () => {
      replayMarker = { noteId: "", offsetMs: 0 };
      loadProcessGraphForCurrentNote().catch((err) => {
        console.error(err);
        resetGraph("Failed to load process graph.");
      });
    });
    canvas.addEventListener("click", onGraphClick);
    window.addEventListener("wscr:replay-state", onReplayState);
    window.addEventListener("resize", drawGraph);

    resetGraph("Select a text to load process/product/position and pause analysis.");
  }

  window.addEventListener("DOMContentLoaded", initProcessGraph);
})();
