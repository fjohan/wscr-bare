/* global idbStore, pako, diff_match_patch */

const NOTES_INDEX_KEY = "wsnotes_index_v1";
const NOTE_KEY_PREFIX = "wsnote_";

let recorder;
let messages;
let userCode;
let bRecord;
let bRecStop;
let bNewNote;
let bDeleteNote;
let noteSelect;
let activeNoteInfo;
let bShowRecord;
let bShowAnalysis;
let recordPanel;
let analysisPanel;

let header_record = {};
let key_record = {};
let text_record = {};
let cursor_record = {};
let scroll_record = {};
let keySet = new Set();
let dmpEngine = null;

let activeNoteId = "";
let notesById = new Map();

function initDiffEngine() {
  if (typeof diff_match_patch === "function") {
    dmpEngine = new diff_match_patch();
  }
}

function deriveTextOps(prevText, nextText) {
  if (!dmpEngine) {
    return [];
  }

  const diffs = dmpEngine.diff_main(prevText, nextText);
  dmpEngine.diff_cleanupEfficiency(diffs);

  const ops = [];
  let prevPos = 0;

  for (const diff of diffs) {
    const op = diff[0];
    const chunk = diff[1];
    if (!chunk) {
      continue;
    }

    if (op === 0) {
      prevPos += chunk.length;
      continue;
    }

    if (op === -1) {
      ops.push({ type: "delete", at: prevPos, text: chunk });
      prevPos += chunk.length;
      continue;
    }

    if (op === 1) {
      ops.push({ type: "insert", at: prevPos, text: chunk });
    }
  }

  return ops;
}

function deriveTextRecordDiffs(records) {
  if (!records || typeof records !== "object") {
    return [];
  }

  const timestamps = Object.keys(records)
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v))
    .sort((a, b) => a - b);

  let prevText = "";
  const result = [];

  for (const ts of timestamps) {
    const nextText = records[String(ts)];
    result.push({ ts: ts, ops: deriveTextOps(prevText, nextText), from: prevText, to: nextText });
    prevText = nextText;
  }

  return result;
}

function appendMessage(text) {
  messages.value += text + "\n";
  messages.scrollTop = messages.scrollHeight;
}

function sanitizeCode(raw) {
  return String(raw || "").replace(/[^a-z0-9]/gi, "").slice(0, 6);
}

function noteStorageKey(noteId) {
  return NOTE_KEY_PREFIX + noteId;
}

function createNoteId() {
  return String(Date.now()) + "_" + Math.random().toString(36).slice(2, 8);
}

function formatWhen(ts) {
  const d = new Date(ts);
  const date = d.toLocaleDateString();
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return date + " " + time;
}

function getNoteDisplayTitle(note) {
  const firstLine = String(note.text || "").split("\n")[0].trim();
  if (firstLine.length > 0) {
    return firstLine.slice(0, 40);
  }
  return "Untitled";
}

function setRecordButtonsState(isRecording) {
  bRecord.disabled = isRecording || userCode.value.length !== 6 || !activeNoteId;
  bRecStop.disabled = !isRecording;
}

function checkUserCode() {
  userCode.value = sanitizeCode(userCode.value);
  setRecordButtonsState(Boolean(recorder.recording));
}

function setPanel(which) {
  const showRecord = which === "record";
  recordPanel.hidden = !showRecord;
  analysisPanel.hidden = showRecord;

  bShowRecord.classList.toggle("is-active", showRecord);
  bShowAnalysis.classList.toggle("is-active", !showRecord);
  bShowRecord.setAttribute("aria-selected", showRecord ? "true" : "false");
  bShowAnalysis.setAttribute("aria-selected", showRecord ? "false" : "true");
}

async function getNotesIndex() {
  const out = await idbStore.getItem(NOTES_INDEX_KEY);
  return Array.isArray(out) ? out : [];
}

async function setNotesIndex(ids) {
  await idbStore.setItem(NOTES_INDEX_KEY, ids);
}

async function saveNote(note) {
  await idbStore.setItem(noteStorageKey(note.id), note);
  notesById.set(note.id, note);
}

function updateActiveNoteInfo() {
  const note = notesById.get(activeNoteId);
  if (!note) {
    activeNoteInfo.textContent = "Active text: -";
    return;
  }
  activeNoteInfo.textContent = "Active text: " + getNoteDisplayTitle(note) + " (" + formatWhen(note.updatedAt) + ")";
}

function emitActiveNoteChanged() {
  window.dispatchEvent(new CustomEvent("wscr:active-note", {
    detail: { noteId: activeNoteId }
  }));
}

function renderNoteOptions() {
  const notes = Array.from(notesById.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  noteSelect.innerHTML = "";

  for (const note of notes) {
    const option = document.createElement("option");
    option.value = note.id;
    option.textContent = getNoteDisplayTitle(note) + " (" + formatWhen(note.updatedAt) + ")";
    noteSelect.appendChild(option);
  }

  if (activeNoteId) {
    noteSelect.value = activeNoteId;
  }
}

function loadActiveNoteIntoEditor() {
  const note = notesById.get(activeNoteId);
  recorder.value = note ? (note.text || "") : "";
  updateActiveNoteInfo();
}

async function createNewNote() {
  if (recorder.recording) {
    appendMessage("Stop recording before creating a new text.");
    return;
  }

  const ids = await getNotesIndex();
  const now = Date.now();
  const note = {
    id: createNoteId(),
    text: "",
    createdAt: now,
    updatedAt: now,
    logKeys: []
  };

  ids.unshift(note.id);
  await setNotesIndex(ids);
  await saveNote(note);

  activeNoteId = note.id;
  renderNoteOptions();
  loadActiveNoteIntoEditor();
  setRecordButtonsState(Boolean(recorder.recording));
  emitActiveNoteChanged();
  appendMessage("Created new text.");
}

async function deleteActiveNote() {
  if (!activeNoteId) {
    return;
  }
  if (recorder.recording) {
    appendMessage("Stop recording before deleting a text.");
    return;
  }

  const note = notesById.get(activeNoteId);
  if (!note) {
    return;
  }

  if (!window.confirm("Delete selected text and all of its logs?")) {
    return;
  }

  const logKeys = Array.isArray(note.logKeys) ? note.logKeys : [];
  for (const key of logKeys) {
    try {
      await idbStore.removeItem(key);
    } catch (err) {
      console.error(err);
    }
  }

  await idbStore.removeItem(noteStorageKey(note.id));

  const ids = (await getNotesIndex()).filter((id) => id !== note.id);
  await setNotesIndex(ids);

  notesById.delete(note.id);

  if (notesById.size < 1) {
    await createNewNote();
    appendMessage("Deleted text and created a new empty one.");
    return;
  }

  const sorted = Array.from(notesById.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  activeNoteId = sorted[0].id;
  renderNoteOptions();
  loadActiveNoteIntoEditor();
  setRecordButtonsState(Boolean(recorder.recording));
  emitActiveNoteChanged();
  appendMessage("Deleted text.");
}

async function loadAllNotes() {
  notesById = new Map();
  const ids = await getNotesIndex();

  for (const id of ids) {
    const note = await idbStore.getItem(noteStorageKey(id));
    if (note && note.id) {
      notesById.set(note.id, note);
    }
  }
}

async function persistActiveNote(partial) {
  if (!activeNoteId) {
    return;
  }
  const prev = notesById.get(activeNoteId);
  if (!prev) {
    return;
  }
  const next = Object.assign({}, prev, partial, { updatedAt: Date.now() });
  await saveNote(next);
  renderNoteOptions();
  noteSelect.value = activeNoteId;
  updateActiveNoteInfo();
}

function doRecording() {
  header_record = {};
  key_record = {};
  text_record = {};
  cursor_record = {};
  scroll_record = {};
  keySet = new Set();

  recorder.addEventListener("keydown", recordKeyDown, false);
  recorder.addEventListener("keyup", recordKeyUp, false);
  recorder.addEventListener("mousedown", recordMouseDown, false);
  recorder.addEventListener("mouseup", recordMouseUp, false);
  recorder.addEventListener("mousemove", recordMouseMove, false);
  recorder.addEventListener("input", recordInput, false);
  recorder.addEventListener("scroll", recordScroll, false);

  recorder.readOnly = false;
  recorder.focus();
  recorder.recording = true;

  header_record.starttime = Date.now();
  appendMessage("Recording started at " + header_record.starttime + ".");
  setRecordButtonsState(true);
}

function startRecording() {
  if (recorder.recording) {
    appendMessage("Already recording.");
    return;
  }
  if (!activeNoteId) {
    appendMessage("Select or create a text first.");
    return;
  }
  doRecording();
}

async function saveSessionLog() {
  const d = new Date();
  const key =
    "wslog_" + userCode.value + "_" +
    String(d.getDate()).padStart(2, "0") + "-" +
    String(d.getMonth() + 1).padStart(2, "0") + "-" +
    d.getFullYear() + "_" +
    String(d.getHours()).padStart(2, "0") + ":" +
    String(d.getMinutes()).padStart(2, "0") + ":" +
    String(d.getSeconds()).padStart(2, "0");

  const jsonStr = JSON.stringify({
    header_records: header_record,
    text_records: text_record,
    cursor_records: cursor_record,
    key_records: key_record,
    scroll_records: scroll_record
  }, null, "\t");

  let compressed;
  try {
    compressed = pako.deflate(jsonStr);
  } catch (e) {
    console.error(e);
    appendMessage("Compression failed.");
    return "";
  }

  try {
    await idbStore.setItem(key, compressed);
    appendMessage("Saved to IndexedDB as " + key + ".");
    return key;
  } catch (e) {
    console.error(e);
    appendMessage("IndexedDB save failed.");
    return "";
  }
}

async function stopRecording() {
  if (!recorder.recording) {
    appendMessage("Not recording.");
    return;
  }

  header_record.endtime = Date.now();
  recorder.recording = false;
  recorder.readOnly = true;

  recorder.removeEventListener("keydown", recordKeyDown, false);
  recorder.removeEventListener("keyup", recordKeyUp, false);
  recorder.removeEventListener("mousedown", recordMouseDown, false);
  recorder.removeEventListener("mouseup", recordMouseUp, false);
  recorder.removeEventListener("mousemove", recordMouseMove, false);
  recorder.removeEventListener("input", recordInput, false);
  recorder.removeEventListener("scroll", recordScroll, false);

  appendMessage("Recording ended at " + header_record.endtime + ".");
  setRecordButtonsState(false);

  if (Object.keys(text_record).length < 1) {
    appendMessage("No text records.");
    return;
  }

  const logKey = await saveSessionLog();
  if (!logKey || !activeNoteId) {
    return;
  }

  const note = notesById.get(activeNoteId);
  if (!note) {
    return;
  }

  const logKeys = Array.isArray(note.logKeys) ? note.logKeys.slice() : [];
  logKeys.push(logKey);

  await persistActiveNote({
    text: recorder.value,
    lastLogKey: logKey,
    logKeys: logKeys
  });
  emitActiveNoteChanged();
}

function recordKeyDown(e) {
  const t = Date.now();
  const s = recorder.selectionStart;
  const ePos = recorder.selectionEnd;
  if (!keySet.has(e.key)) {
    keySet.add(e.key);
    key_record[t] = "keydown: " + e.key;
  } else {
    key_record[t] = "repeat: " + e.key;
    cursor_record[t] = s + ":" + ePos;
  }
}

function recordKeyUp(e) {
  const t = Date.now();
  const s = recorder.selectionStart;
  const ePos = recorder.selectionEnd;
  if (keySet.delete(e.key)) {
    key_record[t] = "keyup: " + e.key;
    cursor_record[t] = s + ":" + ePos;
  }
}

function recordMouseDown() {
  const t = Date.now();
  key_record[t] = "mousedown: yes";
  cursor_record[t] = recorder.selectionStart + ":" + recorder.selectionEnd;
}

function recordMouseUp() {
  const t = Date.now();
  key_record[t] = "mouseup: yes";
  cursor_record[t] = recorder.selectionStart + ":" + recorder.selectionEnd;
}

function recordMouseMove(ev) {
  if (ev.buttons > 0 && ev.buttons < 5) {
    const t = Date.now();
    key_record[t] = "mousemove: yes";
    cursor_record[t] = recorder.selectionStart + ":" + recorder.selectionEnd;
  }
}

function recordInput() {
  const t = Date.now();
  text_record[t] = recorder.value;
  cursor_record[t] = recorder.selectionStart + ":" + recorder.selectionEnd;
}

function recordScroll() {
  const t = Date.now();
  scroll_record[t] = recorder.scrollTop;
}

async function onNoteSelectionChange() {
  if (recorder.recording) {
    appendMessage("Stop recording before switching texts.");
    noteSelect.value = activeNoteId;
    return;
  }

  activeNoteId = noteSelect.value;
  loadActiveNoteIntoEditor();
  setRecordButtonsState(Boolean(recorder.recording));
  emitActiveNoteChanged();
}

async function bootstrapNotes() {
  await loadAllNotes();

  if (notesById.size < 1) {
    await createNewNote();
    return;
  }

  const sorted = Array.from(notesById.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  activeNoteId = sorted[0].id;
  renderNoteOptions();
  loadActiveNoteIntoEditor();
  setRecordButtonsState(Boolean(recorder.recording));
  emitActiveNoteChanged();
  appendMessage("Loaded " + sorted.length + " saved text(s).");
}

function init() {
  recorder = document.getElementById("recorder");
  messages = document.getElementById("messages");
  userCode = document.getElementById("userCode");
  bRecord = document.getElementById("b_record");
  bRecStop = document.getElementById("b_recstop");
  bNewNote = document.getElementById("b_newnote");
  bDeleteNote = document.getElementById("b_deletenote");
  noteSelect = document.getElementById("noteSelect");
  activeNoteInfo = document.getElementById("activeNoteInfo");
  bShowRecord = document.getElementById("b_show_record");
  bShowAnalysis = document.getElementById("b_show_analysis");
  recordPanel = document.getElementById("recordPanel");
  analysisPanel = document.getElementById("analysisPanel");

  recorder.recording = false;
  recorder.readOnly = true;
  initDiffEngine();

  userCode.addEventListener("input", checkUserCode);
  bRecord.addEventListener("click", startRecording);
  bRecStop.addEventListener("click", stopRecording);
  bNewNote.addEventListener("click", () => {
    createNewNote().catch((err) => {
      console.error(err);
      appendMessage("Failed to create text.");
    });
  });
  bDeleteNote.addEventListener("click", () => {
    deleteActiveNote().catch((err) => {
      console.error(err);
      appendMessage("Failed to delete text.");
    });
  });
  noteSelect.addEventListener("change", onNoteSelectionChange);

  bShowRecord.addEventListener("click", () => setPanel("record"));
  bShowAnalysis.addEventListener("click", () => setPanel("analysis"));

  // Backwards-compatible: this helper derives edit operations from existing text_records.
  window.wscrBare = {
    deriveTextRecordDiffs: deriveTextRecordDiffs
  };

  setPanel("record");
  setRecordButtonsState(false);
  appendMessage("Ready.");

  bootstrapNotes().catch((err) => {
    console.error(err);
    appendMessage("Failed to load saved texts.");
  });
}

window.addEventListener("DOMContentLoaded", init);
