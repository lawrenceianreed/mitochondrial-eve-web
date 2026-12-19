const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const FLAT_NOTE_NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
const MODES = {
  "Major (Ionian)": [0, 2, 4, 5, 7, 9, 11],
  Dorian: [0, 2, 3, 5, 7, 9, 10],
  Phrygian: [0, 1, 3, 5, 7, 8, 10],
  Lydian: [0, 2, 4, 6, 7, 9, 11],
  Mixolydian: [0, 2, 4, 5, 7, 9, 10],
  "Minor (Aeolian)": [0, 2, 3, 5, 7, 8, 10],
  Locrian: [0, 1, 3, 5, 6, 8, 10],
  "Major Pentatonic": [0, 2, 4, 7, 9],
  "Minor Pentatonic": [0, 3, 5, 7, 10],
};
const NATURAL_DIATONIC_STEPS = { 0: 0, 2: 1, 4: 2, 5: 3, 7: 4, 9: 5, 11: 6 };
const SYLLABLES_1 = ["Aer", "Bel", "Cor", "Dra", "El", "Fae", "Gal", "Hel", "Kael", "Lyr", "Sol", "Wren"];
const SYLLABLES_2 = ["a", "an", "ar", "el", "en", "ia", "iel", "in", "ion", "is", "or", "ra"];

const state = {
  eveSeq: null,
  eveBass: null,
  root: "C",
  mode: "Mixolydian",
  generationNum: 0,
  history: [],
  activeGenIdx: null,
  selectedVarIdx: 0,
  forcedSteps: [],
  selectedNoteRef: null,
  undoStack: [],
  audioCtx: null,
  stopTimer: null,
  highlightTimers: [],
  playingTarget: null,
  midiAccess: null,
  midiInput: null,
  isRecording: false,
  recStartTime: null,
  activeNotes: new Map(),
  completedEvents: [],
  clickTimer: null,
  clickIdx: 0,
};

function cloneArray(arr) {
  return (arr || []).map((ev) => ({
    notes: Array.isArray(ev.notes) ? [...ev.notes] : [],
    duration: Number(ev.duration) || 1,
    tag: ev.tag || "1/4",
    locked: Boolean(ev.locked),
  }));
}

function pushUndo() {
  state.undoStack.push({
    eveSeq: state.eveSeq ? cloneArray(state.eveSeq) : null,
    eveBass: state.eveBass ? cloneArray(state.eveBass) : null,
    history: cloneArray(state.history.flatMap((g) => [])),
    activeGenIdx: state.activeGenIdx,
    selectedVarIdx: state.selectedVarIdx,
    varSeq: state.history[state.activeGenIdx]?.variants?.[state.selectedVarIdx]?.seq
      ? cloneArray(state.history[state.activeGenIdx].variants[state.selectedVarIdx].seq)
      : null,
    varBass: state.history[state.activeGenIdx]?.variants?.[state.selectedVarIdx]?.bass
      ? cloneArray(state.history[state.activeGenIdx].variants[state.selectedVarIdx].bass)
      : null,
  });
  if (state.undoStack.length > 30) state.undoStack.shift();
  const undoBtn = document.getElementById("btn-undo");
  if (undoBtn) undoBtn.disabled = false;
}

function applyUndo() {
  if (!state.undoStack.length) return;
  const snap = state.undoStack.pop();
  state.eveSeq = snap.eveSeq;
  state.eveBass = snap.eveBass;
  const activeVar = state.history[snap.activeGenIdx]?.variants?.[snap.selectedVarIdx];
  if (activeVar) {
    if (snap.varSeq) activeVar.seq = snap.varSeq;
    if (snap.varBass) activeVar.bass = snap.varBass;
  }
  const undoBtn = document.getElementById("btn-undo");
  if (undoBtn) undoBtn.disabled = state.undoStack.length === 0;
  refreshUI();
}

function midiToName(midi, spelling = "sharp") {
  const n = Number(midi) || 60;
  const oct = Math.floor(n / 12) - 1;
  const pc = ((n % 12) + 12) % 12;
  const names = spelling === "flat" ? FLAT_NOTE_NAMES : NOTE_NAMES;
  return `${names[pc]}${oct}`;
}

function midiToFreq(midi) {
  return 440 * Math.pow(2, ((Number(midi) || 60) - 69) / 12);
}

function tagForDuration(dur) {
  const d = Number(dur) || 0.0625;
  const table = [
    [4, "1"],
    [2, "1/2"],
    [1, "1/4"],
    [0.5, "1/8"],
    [0.25, "1/16"],
    [0.125, "1/32"],
    [0.0625, "1/64"],
  ];
  for (const [b, t] of table) {
    if (Math.abs(d - b) < 1e-6) return t;
  }
  if (d >= 3.5) return "1";
  if (d >= 1.75) return "1/2";
  if (d >= 0.75) return "1/4";
  if (d >= 0.375) return "1/8";
  if (d >= 0.1875) return "1/16";
  if (d >= 0.09375) return "1/32";
  return "1/64";
}

function computeChangedSteps(childSeq, parentSeq) {
  const changed = new Set();
  if (!Array.isArray(childSeq) || !Array.isArray(parentSeq)) return changed;
  childSeq.forEach((cEv, idx) => {
    if (idx >= parentSeq.length) {
      changed.add(idx);
      return;
    }
    const pEv = parentSeq[idx];
    const cNotes = Array.isArray(cEv.notes) ? cEv.notes : [];
    const pNotes = Array.isArray(pEv.notes) ? pEv.notes : [];
    const sameLen = cNotes.length === pNotes.length;
    const sameNotes = sameLen && cNotes.every((n, i) => n === pNotes[i]);
    const sameDur = Math.abs((Number(cEv.duration) || 1) - (Number(pEv.duration) || 1)) < 1e-6;
    if (!sameNotes || !sameDur) {
      changed.add(idx);
    }
  });
  return changed;
}

function diatonicIndexFromC4(midi) {
  const oct = Math.floor(midi / 12) - 1;
  const pc = ((midi % 12) + 12) % 12;
  const basePc = [1, 3, 6, 8, 10].includes(pc) ? pc - 1 : pc;
  const deg = NATURAL_DIATONIC_STEPS[basePc] ?? 0;
  return (oct - 4) * 7 + deg;
}

function midiToStaffPos(midi, clef) {
  const dC4 = diatonicIndexFromC4(midi);
  return clef === "bass" ? dC4 + 10 : dC4 - 2;
}

function buildScalePool(rootName, modeName) {
  const rootIdx = Math.max(0, NOTE_NAMES.indexOf(rootName));
  const intervals = MODES[modeName] || MODES.Mixolydian;
  const pool = [];
  for (const octBase of [60, 72, 84]) {
    for (const iv of intervals) {
      const n = octBase + rootIdx + iv;
      if (n >= 60 && n <= 84) pool.push(n);
    }
  }
  return pool.length ? [...new Set(pool)].sort((a, b) => a - b) : [60, 62, 64, 67, 69, 72];
}

function getAllowedRhythmDurs() {
  const checked = [...document.querySelectorAll(".rhythm-chk:checked")].map((el) => Number(el.value));
  return checked.length ? checked : [1.0];
}

function buildRhythmPlan(beatsPerBar, beatUnit, measures) {
  const measureBeats = beatsPerBar * (4 / beatUnit);
  const allowed = getAllowedRhythmDurs();
  const plan = [];
  for (let m = 0; m < measures; m++) {
    let rem = measureBeats;
    let guard = 0;
    while (rem > 1e-6 && guard < 128) {
      const fitting = allowed.filter((d) => d <= rem + 1e-6);
      const dur = fitting.length ? fitting[Math.floor(Math.random() * fitting.length)] : Math.min(rem, 0.25);
      const actual = Math.min(dur, rem);
      plan.push({ duration: actual, tag: tagForDuration(actual) });
      rem -= actual;
      guard += 1;
    }
  }
  return plan;
}

function invertChord(notes, inversionChoice) {
  if (!Array.isArray(notes) || notes.length < 2) return [...(notes || [])];
  const sorted = [...new Set(notes)].sort((a, b) => a - b);
  let steps = 0;
  if (inversionChoice === "1st Inversion") steps = 1;
  else if (inversionChoice === "2nd Inversion") steps = 2;
  else if (inversionChoice === "3rd Inversion") steps = 3;
  else if (inversionChoice === "Random") steps = Math.floor(Math.random() * sorted.length);
  steps = steps % sorted.length;
  for (let s = 0; s < steps; s++) {
    const low = sorted.shift();
    sorted.push(Math.min(88, low + 12));
  }
  return sorted.sort((a, b) => a - b);
}

function hasParallelFifth(prevNotes, currNotes) {
  if (!Array.isArray(prevNotes) || !Array.isArray(currNotes)) return false;
  const pSorted = [...prevNotes].sort((a, b) => a - b);
  const cSorted = [...currNotes].sort((a, b) => a - b);
  const count = Math.min(pSorted.length, cSorted.length);
  for (let i = 0; i < count; i++) {
    for (let j = i + 1; j < count; j++) {
      const d1 = cSorted[i] - pSorted[i];
      const d2 = cSorted[j] - pSorted[j];
      if (d1 !== 0 && d2 !== 0 && d1 * d2 > 0) {
        if (Math.abs(cSorted[j] - cSorted[i]) % 12 === 7) return true;
      }
    }
  }
  return false;
}


function snapNotesToScale(seq, rootName, modeName, nonScaleChancePct = 0) {
  if (!Array.isArray(seq) || !seq.length) return seq;
  const pool = buildScalePool(rootName, modeName);
  const nonScaleProb = Math.max(0, Math.min(1, (Number(nonScaleChancePct) || 0) / 100));

  return seq.map((ev) => {
    if (ev.locked || !Array.isArray(ev.notes) || !ev.notes.length) {
      return { ...ev, notes: Array.isArray(ev.notes) ? [...ev.notes] : [] };
    }
    const mapped = ev.notes.map((midi) => {
      if (nonScaleProb > 0 && Math.random() < nonScaleProb) {
        const shifted = midi + (Math.random() < 0.5 ? -1 : 1);
        return Math.max(55, Math.min(88, shifted));
      }
      return pool.reduce(
        (best, p) => (Math.abs(p - midi) < Math.abs(best - midi) ? p : best),
        pool[0]
      );
    });
    return { ...ev, notes: [...new Set(mapped)].sort((a, b) => a - b) };
  });
}

function applyHarmonyRules(seq, rootName, modeName) {
  const pool = buildScalePool(rootName, modeName);
  const chordsOn = Boolean(document.getElementById("chords-checkbox")?.checked);
  const chordsOnly = chordsOn && Boolean(document.getElementById("chords-only-checkbox")?.checked);
  const shareNote = chordsOn && Boolean(document.getElementById("shared-note-checkbox")?.checked);
  const noP5 = Boolean(document.getElementById("no-p5-checkbox")?.checked);
  const chordSize = Math.max(2, Math.min(4, Number(document.getElementById("chord-notes-input")?.value) || 3));
  const invChoice = document.getElementById("inversion-select")?.value || "Root Position";
  const endingRule = document.getElementById("ending-select")?.value || "Same Note";

  let prevSounding = null;
  seq.forEach((ev, idx) => {
    if (ev.locked) {
      if (ev.notes.length) prevSounding = [...ev.notes];
      return;
    }
    if (!ev.notes.length) return;

    let notes = [...ev.notes];
    if (chordsOnly && notes.length < chordSize) {
      const set = new Set(notes);
      while (set.size < chordSize && pool.length > set.size) {
        set.add(pool[Math.floor(Math.random() * pool.length)]);
      }
      notes = [...set].sort((a, b) => a - b);
    }

    if (shareNote && notes.length >= 2 && prevSounding && prevSounding.length) {
      if (!notes.some((n) => prevSounding.includes(n))) {
        const anchor = prevSounding[Math.floor(Math.random() * prevSounding.length)];
        notes[0] = anchor;
        notes = [...new Set(notes)].sort((a, b) => a - b);
      }
    }

    if (notes.length >= 2 && chordsOn) {
      notes = invertChord(notes, invChoice);
    }

    if (noP5 && prevSounding && hasParallelFifth(prevSounding, notes)) {
      for (let t = 0; t < 20; t++) {
        const cand = notes.map((n, k) => (k === notes.length - 1 ? pool[Math.floor(Math.random() * pool.length)] : n)).sort((a, b) => a - b);
        if (!hasParallelFifth(prevSounding, cand)) {
          notes = cand;
          break;
        }
      }
    }

    ev.notes = notes;
    if (notes.length) prevSounding = [...notes];

    if (idx === seq.length - 1 && endingRule !== "Free") {
      const firstEv = seq.find((item) => Array.isArray(item.notes) && item.notes.length > 0);
      if (firstEv) {
        const base = firstEv.notes[0];
        let target = base;
        if (endingRule === "Octave Above") target = Math.min(88, base + 12);
        else if (endingRule === "Octave Below") target = Math.max(55, base - 12);
        ev.notes = [target];
      }
    }
  });
  return seq;
}

function buildBassSeq(seq, rootName) {
  const rootIdx = Math.max(0, NOTE_NAMES.indexOf(rootName));
  const rootLow = 36 + rootIdx;
  const style = document.getElementById("bass-style-select")?.value || "Root Drone";
  return (seq || []).map((ev, idx) => {
    let notes = [];
    if (style === "Root Drone") {
      notes = idx % 2 === 0 ? [rootLow] : [];
    } else if (style === "Octave Pulse") {
      notes = [idx % 2 === 0 ? rootLow : Math.min(59, rootLow + 12)];
    } else if (style === "Walking Scale") {
      notes = [Math.min(59, rootLow + ((idx * 2) % 12))];
    } else {
      const anchor = ev.notes && ev.notes.length ? 36 + ((ev.notes[0] % 12 + 12) % 12) : rootLow;
      notes = [Math.max(36, Math.min(59, anchor))];
    }
    return {
      notes,
      duration: Number(ev.duration) || 1,
      tag: ev.tag || "1/4",
      locked: Boolean(ev.locked),
    };
  });
}

function generateMelody(beatsPerBar, beatUnit, measures, rootName, modeName) {
  const pool = buildScalePool(rootName, modeName);
  const plan = buildRhythmPlan(beatsPerBar, beatUnit, measures);
  const chordsOn = Boolean(document.getElementById("chords-checkbox")?.checked);
  const chordSize = Math.max(2, Math.min(4, Number(document.getElementById("chord-notes-input")?.value) || 3));
  const contour = document.getElementById("contour-select")?.value || "Ascending";

  const out = plan.map((slot, i) => {
    const progress = plan.length > 1 ? i / (plan.length - 1) : 0;
    let center = 72;
    if (contour === "Ascending") center = 60 + progress * 20;
    else if (contour === "Descending") center = 82 - progress * 20;
    else center = 60 + Math.random() * 24;

    if (i > 0 && Math.random() < 0.16) {
      return { notes: [], duration: slot.duration, tag: slot.tag, locked: false };
    }
    const sortedByDist = [...pool].sort((a, b) => Math.abs(a - center) - Math.abs(b - center));
    const n1 = sortedByDist[Math.floor(Math.random() * Math.min(4, sortedByDist.length))];
    const notes = [n1];
    if (chordsOn && Math.random() < 0.6 && pool.length > 1) {
      while (notes.length < chordSize) {
        const cand = pool[Math.floor(Math.random() * pool.length)];
        if (!notes.includes(cand)) notes.push(cand);
        else break;
      }
      notes.sort((a, b) => a - b);
    }
    return { notes, duration: slot.duration, tag: slot.tag, locked: false };
  });

  return applyHarmonyRules(out, rootName, modeName);
}

function mutateSequence(parentSeq, mutCount, rootName, modeName, forcedStepList) {
  const pool = buildScalePool(rootName, modeName);
  const child = cloneArray(parentSeq);
  if (!child.length) return child;

  const chordsOn = Boolean(document.getElementById("chords-checkbox")?.checked);
  const chordSize = Math.max(2, Math.min(4, Number(document.getElementById("chord-notes-input")?.value) || 3));
  const candidates = [];

  for (const idx of (forcedStepList || [])) {
    if (idx >= 0 && idx < child.length && !child[idx].locked && !candidates.includes(idx)) {
      candidates.push(idx);
    }
  }

  const unlocked = child
    .map((ev, i) => (!ev.locked && !candidates.includes(i) ? i : -1))
    .filter((i) => i >= 0);

  const desiredTotal = Math.max(candidates.length, Math.min(mutCount, child.length));
  while (candidates.length < desiredTotal && unlocked.length > 0) {
    const pickPos = Math.floor(Math.random() * unlocked.length);
    candidates.push(unlocked.splice(pickPos, 1)[0]);
  }

  for (const idx of candidates) {
    const origNotes = Array.isArray(child[idx].notes) ? child[idx].notes : [];
    let newNotes = origNotes;
    let attempts = 0;
    while (
      attempts < 20 &&
      newNotes.length === origNotes.length &&
      newNotes.every((n, i) => n === origNotes[i])
    ) {
      const n1 = pool[Math.floor(Math.random() * pool.length)];
      const notes = [n1];
      if (chordsOn && Math.random() < 0.6 && pool.length > 1) {
        while (notes.length < chordSize) {
          const cand = pool[Math.floor(Math.random() * pool.length)];
          if (!notes.includes(cand)) notes.push(cand);
          else break;
        }
        notes.sort((a, b) => a - b);
      }
      newNotes = notes;
      attempts += 1;
    }
    child[idx].notes = newNotes;
  }

  return applyHarmonyRules(child, rootName, modeName);
}

function applyMotifToSeq(seq, rootName, modeName) {
  const pool = buildScalePool(rootName, modeName);
  const steps = Math.max(2, Math.min(8, Number(document.getElementById("motif-steps-input")?.value) || 4));
  const dev = document.getElementById("motif-dev-select")?.value || "Exact Repeat";
  if (!Array.isArray(seq) || seq.length <= steps) return cloneArray(seq);

  const out = cloneArray(seq);
  const seed = out.slice(0, steps).map((ev) => [...ev.notes]);

  for (let i = steps; i < out.length; i++) {
    if (out[i].locked) continue;
    const rep = Math.floor(i / steps);
    const offset = i % steps;
    let notes = [...(seed[offset] || [])];

    if (!notes.length) {
      out[i].notes = [];
      continue;
    }

    const mode = dev === "Mixed Development"
      ? ["Exact Repeat", "Transpose Up (+2)", "Invert Contour", "Retrograde", "Transpose Down (-2)"][rep % 5]
      : dev;

    if (mode === "Retrograde") {
      notes = [...(seed[steps - 1 - offset] || notes)];
    } else if (mode === "Transpose Up (+2)") {
      notes = notes.map((n) => pool.reduce((best, p) => (Math.abs(p - (n + 2 * rep)) < Math.abs(best - (n + 2 * rep)) ? p : best), pool[0]));
    } else if (mode === "Transpose Down (-2)") {
      notes = notes.map((n) => pool.reduce((best, p) => (Math.abs(p - (n - 2 * rep)) < Math.abs(best - (n - 2 * rep)) ? p : best), pool[0]));
    } else if (mode === "Invert Contour") {
      const pivot = (seed.find((s) => s.length) || [72])[0];
      notes = notes.map((n) => pool.reduce((best, p) => (Math.abs(p - (pivot - (n - pivot))) < Math.abs(best - (pivot - (n - pivot))) ? p : best), pool[0]));
    }
    out[i].notes = [...new Set(notes)].sort((a, b) => a - b);
  }
  return applyHarmonyRules(out, rootName, modeName);
}

function formatSeqText(seq, changedSteps = null) {
  if (!Array.isArray(seq) || !seq.length) return "Empty";
  const spelling = document.getElementById("spelling-select")?.value || "sharp";
  const changedSet = changedSteps instanceof Set ? changedSteps : new Set();
  const targetSet = new Set(state.forcedSteps || []);
  return seq
    .map((ev, idx) => {
      const prefix = `${ev.locked ? "[LOCK]" : ""}${targetSet.has(idx) ? "[TGT]" : ""}${changedSet.has(idx) ? "[✦]" : ""}`;
      const notes = Array.isArray(ev.notes) ? ev.notes : [];
      const body = notes.length ? notes.map((n) => midiToName(n, spelling)).join("+") : "Rest";
      return `${prefix}${body}(${ev.tag || "1/4"})`;
    })
    .join(" ");
}

function drawStaff(canvasId, seq, clef, beatsPerBar, options = {}, onCanvasClick = null) {
  const {
    changedSteps = null,
    playingStep = null,
    selectedStep = null,
    targetedSteps = null,
  } = options;
  const changedSet = changedSteps instanceof Set ? changedSteps : new Set();
  const targetSet = targetedSteps instanceof Set ? targetedSteps : new Set();
  const spelling = document.getElementById("spelling-select")?.value || "sharp";

  const canvas = document.getElementById(canvasId);
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const parentW = canvas.parentElement ? canvas.parentElement.clientWidth : 0;
  const cssW = Math.max(240, (canvas.clientWidth || parentW || 700) - 2);
  const cssH = 116;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);

  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  const gap = 8;
  const stepPx = gap / 2;
  const topY = 48;
  const bottomY = topY + 4 * gap;

  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 1;
  for (let i = 0; i < 5; i++) {
    const y = topY + i * gap;
    ctx.beginPath();
    ctx.moveTo(12, y);
    ctx.lineTo(cssW - 12, y);
    ctx.stroke();
  }

  ctx.fillStyle = "#111827";
  ctx.font = "bold 11px Consolas, monospace";
  ctx.fillText(clef === "bass" ? "BASS" : "TREB", 16, topY + 2.5 * gap + 4);
  ctx.fillText(`${beatsPerBar}/4`, 52, topY + 2 * gap + 4);

  const leftMargin = 86;
  const rightMargin = 18;
  const usableW = Math.max(120, cssW - leftMargin - rightMargin);
  canvas._slots = [];

  if (!Array.isArray(seq) || seq.length === 0) {
    ctx.fillStyle = "#6b7280";
    ctx.font = "italic 12px Segoe UI, sans-serif";
    ctx.fillText("Empty staff — click to place a note", leftMargin + 12, topY + 2 * gap + 4);
  } else {
    const totalBeats = Math.max(0.25, seq.reduce((acc, ev) => acc + (Number(ev.duration) || 1), 0));

    ctx.strokeStyle = "#94a3b8";
    ctx.lineWidth = 1;
    if (beatsPerBar > 0) {
      for (let b = beatsPerBar; b < totalBeats - 1e-6; b += beatsPerBar) {
        const bx = leftMargin + (b / totalBeats) * usableW;
        ctx.beginPath();
        ctx.moveTo(bx, topY - 4);
        ctx.lineTo(bx, bottomY + 4);
        ctx.stroke();
      }
    }

    let cursor = 0;
    seq.forEach((ev, stepIdx) => {
      const dur = Number(ev.duration) || 1;
      const x1 = leftMargin + (cursor / totalBeats) * usableW;
      const x2 = leftMargin + ((cursor + dur) / totalBeats) * usableW;
      const cx = (x1 + x2) / 2;
      canvas._slots.push({ stepIdx, x1, x2, cx, bottomY, stepPx });

      const isPlaying = playingStep !== null && playingStep === stepIdx;
      const isChanged = changedSet.has(stepIdx);
      const isTargeted = targetSet.has(stepIdx);
      const isSelected = selectedStep !== null && selectedStep === stepIdx;
      const isLocked = Boolean(ev.locked);

      if (isPlaying) {
        ctx.fillStyle = "#fef3c7";
        ctx.strokeStyle = "#f59e0b";
        ctx.lineWidth = 1.4;
        ctx.fillRect(cx - 14, topY - 8, 28, bottomY - topY + 16);
        ctx.strokeRect(cx - 14, topY - 8, 28, bottomY - topY + 16);
      } else if (isChanged) {
        ctx.fillStyle = "#f3e8ff";
        ctx.strokeStyle = "#7c3aed";
        ctx.lineWidth = 1.2;
        ctx.fillRect(cx - 13, topY - 6, 26, bottomY - topY + 12);
        ctx.strokeRect(cx - 13, topY - 6, 26, bottomY - topY + 12);
      } else if (isLocked) {
        ctx.fillStyle = "#fff7ed";
        ctx.strokeStyle = "#d97706";
        ctx.lineWidth = 1.0;
        ctx.fillRect(cx - 12, topY - 6, 24, bottomY - topY + 12);
        ctx.strokeRect(cx - 12, topY - 6, 24, bottomY - topY + 12);
      } else if (isTargeted) {
        ctx.fillStyle = "#ecfdf5";
        ctx.strokeStyle = "#0d9488";
        ctx.lineWidth = 1.1;
        ctx.fillRect(cx - 12, topY - 6, 24, bottomY - topY + 12);
        ctx.strokeRect(cx - 12, topY - 6, 24, bottomY - topY + 12);
      } else if (isSelected) {
        ctx.fillStyle = "#eff6ff";
        ctx.strokeStyle = "#2563eb";
        ctx.lineWidth = 1.2;
        ctx.fillRect(cx - 13, topY - 6, 26, bottomY - topY + 12);
        ctx.strokeRect(cx - 13, topY - 6, 26, bottomY - topY + 12);
      }

      const notes = Array.isArray(ev.notes) ? ev.notes : [];
      const labelColor = isPlaying ? "#b45309" : isChanged ? "#6d28d9" : isSelected ? "#2563eb" : isLocked ? "#b45309" : isTargeted ? "#0f766e" : "#374151";
      ctx.fillStyle = labelColor;
      ctx.font = isPlaying || isChanged || isSelected ? "bold 10px Consolas, monospace" : "10px Consolas, monospace";
      ctx.textAlign = "center";
      const badges = `${isLocked ? "🔒" : ""}${isTargeted ? "🎯" : ""}${isChanged ? "✦" : ""}`;
      const label = badges + (notes.length ? notes.map((n) => midiToName(n, spelling)).join("+") : "Rest");
      ctx.fillText(label, cx, 14);
      ctx.textAlign = "start";

      if (notes.length === 0) {
        ctx.fillStyle = isPlaying ? "#b45309" : isChanged ? "#7c3aed" : "#6b7280";
        ctx.font = "bold 11px Consolas, monospace";
        ctx.textAlign = "center";
        ctx.fillText("R", cx, topY + 2 * gap + 4);
        ctx.textAlign = "start";
      } else {
        const noteColor = isPlaying ? "#d97706" : isChanged ? "#7c3aed" : isSelected ? "#2563eb" : isLocked ? "#d97706" : isTargeted ? "#0d9488" : "#111827";
        const stemColor = isPlaying ? "#b45309" : isChanged ? "#6d28d9" : isSelected ? "#2563eb" : isLocked ? "#b45309" : isTargeted ? "#0f766e" : "#111827";

        for (const note of notes) {
          const pos = midiToStaffPos(note, clef);
          const ny = Math.max(22, Math.min(cssH - 10, bottomY - pos * stepPx));

          if (pos <= -2) {
            ctx.strokeStyle = "#94a3b8";
            ctx.lineWidth = 1;
            for (let k = -2; k >= pos; k -= 2) {
              const ly = bottomY - k * stepPx;
              if (ly <= cssH - 6) {
                ctx.beginPath();
                ctx.moveTo(cx - 8, ly);
                ctx.lineTo(cx + 8, ly);
                ctx.stroke();
              }
            }
          }

          if (pos >= 10) {
            ctx.strokeStyle = "#94a3b8";
            ctx.lineWidth = 1;
            for (let k = 10; k <= pos; k += 2) {
              const ly = bottomY - k * stepPx;
              if (ly >= 20) {
                ctx.beginPath();
                ctx.moveTo(cx - 8, ly);
                ctx.lineTo(cx + 8, ly);
                ctx.stroke();
              }
            }
          }

          const pc = ((note % 12) + 12) % 12;
          if ([1, 3, 6, 8, 10].includes(pc)) {
            ctx.fillStyle = stemColor;
            ctx.font = "10px Segoe UI Symbol, sans-serif";
            ctx.fillText(spelling === "flat" ? "♭" : "♯", cx - 12, ny + 3);
          }

          const isHollow = dur >= 2.0 - 1e-6;
          const hasStem = dur < 4.0 - 1e-6;
          let numFlags = 0;
          if (dur <= 0.0625 + 1e-6) numFlags = 4;
          else if (dur <= 0.125 + 1e-6) numFlags = 3;
          else if (dur <= 0.25 + 1e-6) numFlags = 2;
          else if (dur <= 0.5 + 1e-6) numFlags = 1;

          ctx.beginPath();
          ctx.ellipse(cx, ny, 5.2, 3.6, -0.22, 0, Math.PI * 2);
          if (isHollow) {
            ctx.fillStyle = "#fcfcfb";
            ctx.fill();
            ctx.strokeStyle = noteColor;
            ctx.lineWidth = 1.8;
            ctx.stroke();
          } else {
            ctx.fillStyle = noteColor;
            ctx.fill();
          }

          if (hasStem) {
            ctx.strokeStyle = stemColor;
            ctx.lineWidth = isPlaying || isChanged || isSelected ? 1.4 : 1.1;
            ctx.beginPath();
            if (pos < 4) {
              const sx = cx + 5;
              const syEnd = Math.max(18, ny - 20);
              ctx.moveTo(sx, ny);
              ctx.lineTo(sx, syEnd);
              for (let f = 0; f < numFlags; f++) {
                const fy = syEnd + f * 3.5;
                ctx.moveTo(sx, fy);
                ctx.lineTo(sx + 5.5, fy + 3.5);
              }
            } else {
              const sx = cx - 5;
              const syEnd = Math.min(cssH - 6, ny + 20);
              ctx.moveTo(sx, ny);
              ctx.lineTo(sx, syEnd);
              for (let f = 0; f < numFlags; f++) {
                const fy = syEnd - f * 3.5;
                ctx.moveTo(sx, fy);
                ctx.lineTo(sx + 5.5, fy - 3.5);
              }
            }
            ctx.stroke();
          }
        }
      }

      cursor += dur;
    });
  }

  if (onCanvasClick) {
    canvas._clickHandler = onCanvasClick;
    if (!canvas._boundClick) {
      canvas._boundClick = true;
      canvas.addEventListener("click", (e) => {
        if (!canvas._clickHandler) return;
        const rect = canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        canvas._clickHandler(canvas, x, y, e.shiftKey);
      });
    }
  }
}

function drawBranchTree() {
  const canvas = document.getElementById("tree-canvas");
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const parentW = canvas.parentElement ? canvas.parentElement.clientWidth : 0;
  const cssW = Math.max(240, (canvas.clientWidth || parentW || 700) - 2);
  const cssH = 106;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);

  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  if (!state.eveSeq) {
    ctx.fillStyle = "#6b7280";
    ctx.font = "italic 12px Segoe UI, sans-serif";
    ctx.fillText("Lineage tree appears once Mitochondrial Eve is created.", 16, cssH / 2 + 4);
    return;
  }

  const cols = [[{ key: "Eve", short: "Eve", genIdx: null, varIdx: null, parent: null }]];
  state.history.forEach((g, gIdx) => {
    cols.push(
      (g.variants || []).map((v, vIdx) => ({
        key: v.name,
        short: v.name.split(":")[0],
        genIdx: gIdx,
        varIdx: vIdx,
        parent: g.parentKey,
      }))
    );
  });

  const positions = new Map();
  cols.forEach((nodes, cIdx) => {
    const x = 44 + cIdx * 92;
    const spacing = (cssH - 20) / Math.max(1, nodes.length);
    nodes.forEach((n, rIdx) => {
      positions.set(n.key, { x, y: 10 + spacing * (rIdx + 0.5), node: n });
    });
  });

  ctx.strokeStyle = "#94a3b8";
  positions.forEach(({ x: x2, y: y2, node }) => {
    if (node.parent && positions.has(node.parent)) {
      const { x: x1, y: y1 } = positions.get(node.parent);
      const midX = (x1 + x2) / 2;
      ctx.beginPath();
      ctx.moveTo(x1 + 22, y1);
      ctx.lineTo(midX, y1);
      ctx.lineTo(midX, y2);
      ctx.lineTo(x2 - 22, y2);
      ctx.stroke();
    }
  });

  const activeVar = state.history[state.activeGenIdx]?.variants?.[state.selectedVarIdx];
  positions.forEach(({ x, y, node }, key) => {
    const active = Boolean(activeVar && activeVar.name === key);
    ctx.fillStyle = active ? "#2563eb" : "#ffffff";
    ctx.strokeStyle = active ? "#2563eb" : "#94a3b8";
    ctx.fillRect(x - 22, y - 9, 44, 18);
    ctx.strokeRect(x - 22, y - 9, 44, 18);
    ctx.fillStyle = active ? "#ffffff" : "#111827";
    ctx.font = "10px Consolas, monospace";
    ctx.fillText(node.short, x - 16, y + 3);
  });
}

function writeVarLen(value) {
  let buffer = value & 0x7f;
  const bytes = [];
  while ((value >>= 7) > 0) {
    buffer <<= 8;
    buffer |= (value & 0x7f) | 0x80;
  }
  while (true) {
    bytes.push(buffer & 0xff);
    if (buffer & 0x80) buffer >>= 8;
    else break;
  }
  return bytes;
}

function buildMidiTrackBytes(sequence, tpq, velocity) {
  const bytes = [];
  let pendingRest = 0;
  for (const ev of sequence || []) {
    const durTicks = Math.max(30, Math.round((Number(ev.duration) || 1) * tpq));
    const notes = Array.isArray(ev.notes) ? ev.notes : [];
    if (!notes.length) {
      pendingRest += durTicks;
      continue;
    }
    notes.forEach((n, i) => {
      bytes.push(...writeVarLen(i === 0 ? pendingRest : 0), 0x90, n & 0x7f, velocity & 0x7f);
    });
    pendingRest = 0;
    notes.forEach((n, i) => {
      bytes.push(...writeVarLen(i === 0 ? durTicks : 0), 0x80, n & 0x7f, 0x40);
    });
  }
  bytes.push(0x00, 0xff, 0x2f, 0x00);
  return bytes;
}

function downloadMidiFile(sequence, bassSeq, filenameBase) {
  if (!Array.isArray(sequence) || !sequence.length) return;
  const tpq = 480;
  const bassOnly = Boolean(document.getElementById("bass-only-checkbox")?.checked) && Boolean(document.getElementById("bass-checkbox")?.checked);
  const includeBass = Boolean(document.getElementById("bass-checkbox")?.checked);
  const tracks = [];
  if (!bassOnly) tracks.push(buildMidiTrackBytes(sequence, tpq, 82));
  if (includeBass && Array.isArray(bassSeq) && bassSeq.length) tracks.push(buildMidiTrackBytes(bassSeq, tpq, 72));
  if (!tracks.length) tracks.push(buildMidiTrackBytes(sequence, tpq, 82));

  const header = [
    0x4d, 0x54, 0x68, 0x64,
    0x00, 0x00, 0x00, 0x06,
    0x00, 0x01,
    (tracks.length >> 8) & 0xff, tracks.length & 0xff,
    (tpq >> 8) & 0xff, tpq & 0xff,
  ];

  const allBytes = [...header];
  for (const tr of tracks) {
    const len = tr.length;
    allBytes.push(
      0x4d, 0x54, 0x72, 0x6b,
      (len >> 24) & 0xff, (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff,
      ...tr
    );
  }

  const blob = new Blob([new Uint8Array(allBytes)], { type: "audio/midi" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${filenameBase.replace(/[^a-zA-Z0-9_-]/g, "_")}.mid`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function parseMidiArrayBuffer(arrayBuffer, defaultBeats = 4, defaultMeasures = 2) {
  const bytes = new Uint8Array(arrayBuffer);
  let pos = 0;
  function readStr(n) {
    const s = String.fromCharCode(...bytes.slice(pos, pos + n));
    pos += n;
    return s;
  }
  function readU32() {
    const v = ((bytes[pos] << 24) >>> 0) + (bytes[pos + 1] << 16) + (bytes[pos + 2] << 8) + bytes[pos + 3];
    pos += 4;
    return v;
  }
  function readU16() {
    const v = (bytes[pos] << 8) + bytes[pos + 1];
    pos += 2;
    return v;
  }
  function readVar() {
    let val = 0;
    while (pos < bytes.length) {
      const b = bytes[pos++];
      val = (val << 7) | (b & 0x7f);
      if ((b & 0x80) === 0) break;
    }
    return val;
  }

  if (readStr(4) !== "MThd") throw new Error("Invalid MIDI header.");
  const hdrLen = readU32();
  const format = readU16();
  const numTracks = readU16();
  const division = readU16();
  void format;
  pos += Math.max(0, hdrLen - 6);
  const tpq = (division & 0x8000) ? 480 : Math.max(1, division);

  let detectedBpm = null;
  let detectedBeats = null;
  const trebleRaw = [];
  const bassRaw = [];

  for (let t = 0; t < numTracks && pos + 8 <= bytes.length; t++) {
    const chunkId = readStr(4);
    const chunkLen = readU32();
    const endPos = Math.min(bytes.length, pos + chunkLen);
    if (chunkId !== "MTrk") {
      pos = endPos;
      continue;
    }

    let absTicks = 0;
    let runningStatus = 0;
    const active = new Map();

    while (pos < endPos) {
      absTicks += readVar();
      if (pos >= endPos) break;
      let status = bytes[pos];
      if (status < 0x80) {
        status = runningStatus;
      } else {
        pos += 1;
        if (status < 0xf0) runningStatus = status;
      }

      if (status === 0xff) {
        const metaType = bytes[pos++] || 0;
        const mLen = readVar();
        const mData = bytes.slice(pos, pos + mLen);
        pos += mLen;
        if (metaType === 0x51 && mLen === 3) {
          const usPerQuarter = (mData[0] << 16) | (mData[1] << 8) | mData[2];
          if (usPerQuarter > 0) detectedBpm = Math.round(60000000 / usPerQuarter);
        } else if (metaType === 0x58 && mLen >= 1) {
          detectedBeats = Math.max(2, Math.min(12, mData[0]));
        }
      } else if (status === 0xf0 || status === 0xf7) {
        const sLen = readVar();
        pos += sLen;
      } else {
        const cmd = status & 0xf0;
        const ch = status & 0x0f;
        const d1 = bytes[pos++] ?? 0;
        const d2 = (cmd === 0xc0 || cmd === 0xd0) ? 0 : (bytes[pos++] ?? 0);
        const beatPos = absTicks / tpq;
        if (cmd === 0x90 && d2 > 0) {
          const key = `${ch}:${d1}`;
          if (!active.has(key)) active.set(key, []);
          active.get(key).push({ beatPos, ch, note: d1 });
        } else if (cmd === 0x80 || (cmd === 0x90 && d2 === 0)) {
          const key = `${ch}:${d1}`;
          const starts = active.get(key);
          if (starts && starts.length) {
            const st = starts.shift();
            const item = { startBeat: st.beatPos, durBeats: Math.max(0.0625, beatPos - st.beatPos), note: st.note };
            if (st.ch === 1 || st.note < 60) bassRaw.push(item);
            else trebleRaw.push(item);
          }
        }
      }
    }
    pos = endPos;
  }

  if (!trebleRaw.length && bassRaw.length) {
    for (const b of bassRaw) {
      trebleRaw.push({ startBeat: b.startBeat, durBeats: b.durBeats, note: Math.min(84, Math.max(60, b.note + 24)) });
    }
  }
  if (!trebleRaw.length) throw new Error("No playable notes were found in the selected MIDI file.");

  const barBeats = Math.max(2, Number(detectedBeats || defaultBeats) || 4);
  const maxEnd = Math.max(...trebleRaw.map((r) => r.startBeat + r.durBeats));
  const totalBeats = Math.min(barBeats * 8, Math.max(barBeats * Math.max(1, defaultMeasures), Math.ceil(maxEnd / barBeats) * barBeats));
  const stepDur = 0.0625;
  const numSteps = Math.max(4, Math.round(totalBeats / stepDur));

  function buildGrid(rawList, minM, maxM) {
    const notesByCell = Array.from({ length: numSteps }, () => new Set());
    const lenByCell = Array.from({ length: numSteps }, () => 1);
    for (const rn of rawList) {
      if (rn.startBeat >= totalBeats - 1e-6) continue;
      const sc = Math.max(0, Math.min(numSteps - 1, Math.round(rn.startBeat / stepDur)));
      const lc = Math.max(1, Math.min(numSteps - sc, Math.round(Math.max(stepDur, rn.durBeats) / stepDur)));
      const fitted = Math.max(minM, Math.min(maxM, rn.note));
      notesByCell[sc].add(fitted);
      lenByCell[sc] = Math.max(lenByCell[sc], lc);
    }

    const seqOut = [];
    let idx = 0;
    while (idx < numSteps) {
      if (!notesByCell[idx].size) {
        let j = idx + 1;
        while (j < numSteps && !notesByCell[j].size) j += 1;
        const dur = (j - idx) * stepDur;
        seqOut.push({ notes: [], duration: dur, tag: tagForDuration(dur), locked: false });
        idx = j;
      } else {
        let avail = 1;
        while (idx + avail < numSteps && !notesByCell[idx + avail].size) avail += 1;
        const actualLen = Math.min(lenByCell[idx], avail);
        const dur = actualLen * stepDur;
        seqOut.push({
          notes: [...notesByCell[idx]].sort((a, b) => a - b),
          duration: dur,
          tag: tagForDuration(dur),
          locked: false,
        });
        idx += actualLen;
      }
    }
    return seqOut;
  }

  return {
    trebleSeq: buildGrid(trebleRaw, 55, 88),
    bassSeq: bassRaw.length ? buildGrid(bassRaw, 36, 59) : null,
    detectedBpm,
    detectedBeats,
  };
}

function openStepPickerModal(mode) {
  const seq = getActiveReferenceSeq() || [];
  if (!seq.length) {
    alert("Create Mitochondrial Eve or load/click notes first.");
    return;
  }
  const spelling = document.getElementById("spelling-select")?.value || "sharp";
  const isTarget = mode === "target";

  const overlay = document.createElement("div");
  overlay.style.cssText = "position:fixed;inset:0;background:rgba(15,23,42,0.35);display:flex;align-items:center;justify-content:center;z-index:9999;";

  const box = document.createElement("div");
  box.style.cssText = "background:#ffffff;border:1px solid #e5e7eb;border-radius:6px;padding:12px;width:360px;max-height:75vh;display:flex;flex-direction:column;gap:8px;box-shadow:0 10px 25px rgba(0,0,0,0.15);";

  const title = document.createElement("div");
  title.style.cssText = "font-weight:600;font-size:13px;";
  title.textContent = isTarget ? "Select Target Steps to Mutate" : "Select Steps to Lock Against Mutation";
  box.appendChild(title);

  const list = document.createElement("div");
  list.style.cssText = "overflow-y:auto;display:flex;flex-direction:column;gap:4px;padding:6px;background:#f9fafb;border:1px solid #e5e7eb;border-radius:4px;";

  const boxes = [];
  seq.forEach((ev, i) => {
    const lbl = document.createElement("label");
    lbl.style.cssText = "display:flex;align-items:center;gap:6px;font-family:Consolas,monospace;font-size:11px;cursor:pointer;";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = isTarget ? state.forcedSteps.includes(i) : Boolean(ev.locked);
    const notesStr = ev.notes.length ? ev.notes.map((n) => midiToName(n, spelling)).join("+") : "Rest";
    const span = document.createElement("span");
    span.textContent = `Step #${i + 1}: ${notesStr} (${ev.tag || "1/4"})`;
    lbl.appendChild(cb);
    lbl.appendChild(span);
    list.appendChild(lbl);
    boxes.push({ idx: i, cb });
  });
  box.appendChild(list);

  const footer = document.createElement("div");
  footer.style.cssText = "display:flex;justify-content:space-between;gap:6px;";

  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "btn";
  clearBtn.textContent = "Clear All";
  clearBtn.onclick = () => boxes.forEach((b) => (b.cb.checked = false));

  const rightGroup = document.createElement("div");
  rightGroup.style.cssText = "display:flex;gap:6px;";

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "btn";
  cancelBtn.textContent = "Cancel";
  cancelBtn.onclick = () => overlay.remove();

  const applyBtn = document.createElement("button");
  applyBtn.type = "button";
  applyBtn.className = "btn btn-primary";
  applyBtn.textContent = "Apply";
  applyBtn.onclick = () => {
    if (isTarget) {
      state.forcedSteps = boxes.filter((b) => b.cb.checked).map((b) => b.idx);
    } else {
      pushUndo();
      boxes.forEach((b) => {
        if (seq[b.idx]) seq[b.idx].locked = b.cb.checked;
      });
    }
    overlay.remove();
    refreshUI();
  };

  rightGroup.appendChild(cancelBtn);
  rightGroup.appendChild(applyBtn);
  footer.appendChild(clearBtn);
  footer.appendChild(rightGroup);
  box.appendChild(footer);
  overlay.appendChild(box);
  document.body.appendChild(overlay);
}

function getActiveReferenceSeq() {
  if (state.activeGenIdx !== null && state.history[state.activeGenIdx]) {
    return state.history[state.activeGenIdx].variants?.[state.selectedVarIdx]?.seq || state.eveSeq;
  }
  return state.eveSeq;
}

function updateSelectedNoteControls() {
  const lbl = document.getElementById("selected-note-lbl");
  const lockBtn = document.getElementById("btn-toggle-lock-sel");
  const tgtBtn = document.getElementById("btn-target-sel");
  const spelling = document.getElementById("spelling-select")?.value || "sharp";
  const ref = state.selectedNoteRef;

  if (!ref) {
    if (lbl) lbl.textContent = "Selected Note: None";
    if (lockBtn) lockBtn.disabled = true;
    if (tgtBtn) tgtBtn.disabled = true;
    return;
  }

  const seq = ref.type === "variant"
    ? state.history[state.activeGenIdx]?.variants?.[state.selectedVarIdx]?.seq
    : state.eveSeq;
  const ev = seq?.[ref.stepIdx];
  if (!ev) {
    if (lbl) lbl.textContent = "Selected Note: None";
    if (lockBtn) lockBtn.disabled = true;
    if (tgtBtn) tgtBtn.disabled = true;
    return;
  }

  const notes = Array.isArray(ev.notes) ? ev.notes : [];
  const noteMidi = notes[ref.noteIdx] ?? notes[0];
  const noteStr = noteMidi !== undefined ? midiToName(noteMidi, spelling) : "Rest";
  const lockStr = ev.locked ? " [LOCKED]" : "";
  if (lbl) {
    lbl.textContent = `Selected: ${ref.type === "variant" ? "Variant" : "Eve"} ${ref.voice} #${ref.stepIdx + 1} (${noteStr}, ${ev.tag || "1/4"})${lockStr}`;
  }
  if (lockBtn) lockBtn.disabled = false;
  if (tgtBtn) tgtBtn.disabled = false;
}

function refreshSelectors() {
  const seq = getActiveReferenceSeq() || [];
  const spelling = document.getElementById("spelling-select")?.value || "sharp";
  const targetSel = document.getElementById("target-select");
  const lockSel = document.getElementById("lock-select");
  const chordTargetSel = document.getElementById("chord-target-select");

  if (targetSel) {
    targetSel.innerHTML = `<option value="auto">Auto (Random)</option><option value="__multi__">Select Multiple...</option>`;
    if (state.forcedSteps.length > 0) {
      const mOpt = document.createElement("option");
      mOpt.value = "__multi_active__";
      mOpt.textContent = `Multi (${state.forcedSteps.length}): ${state.forcedSteps.map((i) => `#${i + 1}`).join(", ")}`;
      mOpt.selected = true;
      targetSel.appendChild(mOpt);
    }
    seq.forEach((ev, i) => {
      const notes = Array.isArray(ev.notes) ? ev.notes : [];
      const label = `Step #${i + 1}: ${notes.length ? notes.map((n) => midiToName(n, spelling)).join("+") : "Rest"} (${ev.tag || "1/4"})${ev.locked ? " 🔒" : ""}`;
      const opt = document.createElement("option");
      opt.value = String(i);
      opt.textContent = label;
      if (state.forcedSteps.length === 1 && state.forcedSteps[0] === i) opt.selected = true;
      targetSel.appendChild(opt);
    });
  }

  if (lockSel) {
    const lockedCount = seq.filter((ev) => ev.locked).length;
    lockSel.innerHTML = `<option value="">${lockedCount ? `${lockedCount} Locked` : "None Locked"}</option><option value="__multi__">Select Multiple...</option><option value="__unlock_all__">Unlock All</option>`;
    seq.forEach((ev, i) => {
      const notes = Array.isArray(ev.notes) ? ev.notes : [];
      const label = `Step #${i + 1}: ${notes.length ? notes.map((n) => midiToName(n, spelling)).join("+") : "Rest"} (${ev.tag || "1/4"})${ev.locked ? " 🔒" : ""}`;
      const opt = document.createElement("option");
      opt.value = String(i);
      opt.textContent = label;
      lockSel.appendChild(opt);
    });
  }

  if (chordTargetSel) {
    const cur = chordTargetSel.value;
    chordTargetSel.innerHTML = `<option value="all">All Chords</option>`;
    seq.forEach((ev, i) => {
      const opt = document.createElement("option");
      opt.value = String(i);
      opt.textContent = `Step ${i + 1}`;
      if (cur === String(i)) opt.selected = true;
      chordTargetSel.appendChild(opt);
    });
  }
}

function handleStaffStepClick(canvas, x, shiftKey, targetType, voice, seq) {
  if (!Array.isArray(seq)) return;
  const slot = (canvas._slots || []).find((s) => x >= s.x1 && x <= s.x2);
  if (!slot || !seq[slot.stepIdx]) return;
  pushUndo();
  const clickIn = Boolean(document.getElementById("click-in-checkbox")?.checked);
  if (shiftKey) {
    seq[slot.stepIdx].locked = !seq[slot.stepIdx].locked;
  } else if (clickIn || seq[slot.stepIdx].notes.length === 0) {
    const pool = buildScalePool(state.root, state.mode);
    const dur = Number(document.getElementById("note-len-select")?.value) || 1.0;
    const pitch = pool[Math.floor(Math.random() * pool.length)];
    seq[slot.stepIdx] = { notes: [pitch], duration: dur, tag: tagForDuration(dur), locked: seq[slot.stepIdx].locked };
    state.selectedNoteRef = { type: targetType, voice, stepIdx: slot.stepIdx, noteIdx: 0 };
  } else {
    state.selectedNoteRef = { type: targetType, voice, stepIdx: slot.stepIdx, noteIdx: 0 };
  }
  refreshUI();
}

function refreshUI() {
  try {
    const beats = Math.max(2, Number(document.getElementById("beats-input")?.value) || 4);
    const includeBass = Boolean(document.getElementById("bass-checkbox")?.checked);
    const evePlayStep = state.playingTarget && state.playingTarget.type === "eve" ? state.playingTarget.stepIdx : null;
    const varPlayStep = state.playingTarget && state.playingTarget.type === "variant" ? state.playingTarget.stepIdx : null;
    const eveSelStep = state.selectedNoteRef && state.selectedNoteRef.type === "eve" ? state.selectedNoteRef.stepIdx : null;
    const varSelStep = state.selectedNoteRef && state.selectedNoteRef.type === "variant" ? state.selectedNoteRef.stepIdx : null;
    const targetedSet = new Set(state.forcedSteps || []);

    const eveReadout = document.getElementById("eve-readout");
    if (state.eveSeq && eveReadout) {
      eveReadout.textContent = `${state.root} ${state.mode} | ${beats}/4 || Treble: ${formatSeqText(state.eveSeq)}`;
    }

    drawStaff(
      "eve-treble-canvas",
      state.eveSeq,
      "treble",
      beats,
      { playingStep: evePlayStep, selectedStep: eveSelStep, targetedSteps: targetedSet },
      (canvas, x, y, shiftKey) => handleStaffStepClick(canvas, x, shiftKey, "eve", "treble", state.eveSeq)
    );

    drawStaff(
      "eve-bass-canvas",
      includeBass ? state.eveBass : [],
      "bass",
      beats,
      { playingStep: evePlayStep, selectedStep: eveSelStep },
      (canvas, x, y, shiftKey) => handleStaffStepClick(canvas, x, shiftKey, "eve", "bass", state.eveBass)
    );

    const histPanel = document.getElementById("history-panel");
    if (histPanel) {
      if (!state.history.length) {
        histPanel.innerHTML = `<div class="muted">No generations yet.</div>`;
      } else {
        histPanel.innerHTML = "";
        state.history.forEach((g, gIdx) => {
          const card = document.createElement("div");
          card.className = "gen-card";
          card.innerHTML = `<div class="gen-card-title">Gen ${g.gen} · Parent: ${g.parentLabel}</div>`;
          (g.variants || []).forEach((v, vIdx) => {
            const row = document.createElement("div");
            row.className = "var-row";

            const selBtn = document.createElement("button");
            selBtn.type = "button";
            const isSel = gIdx === state.activeGenIdx && vIdx === state.selectedVarIdx;
            selBtn.className = "var-select" + (isSel ? " selected" : "");
            selBtn.textContent = `${isSel ? "● " : "○ "}${v.name}`;
            selBtn.onclick = () => {
              state.activeGenIdx = gIdx;
              state.selectedVarIdx = vIdx;
              const repBtn = document.getElementById("btn-reproduce-selected");
              const invVarBtn = document.getElementById("btn-invert-variant");
              if (repBtn) repBtn.disabled = false;
              if (invVarBtn) invVarBtn.disabled = false;
              refreshUI();
            };

            const playBtn = document.createElement("button");
            playBtn.type = "button";
            playBtn.className = "btn btn-xs";
            playBtn.textContent = "▶";
            playBtn.title = "Play variant";
            playBtn.onclick = () => {
              state.activeGenIdx = gIdx;
              state.selectedVarIdx = vIdx;
              refreshUI();
              playSequence(v.seq, v.bass, "variant");
            };

            const midiBtn = document.createElement("button");
            midiBtn.type = "button";
            midiBtn.className = "btn btn-xs";
            midiBtn.textContent = "MIDI";
            midiBtn.title = "Save variant MIDI file";
            midiBtn.onclick = () => downloadMidiFile(v.seq, v.bass, v.name);

            const repChildBtn = document.createElement("button");
            repChildBtn.type = "button";
            repChildBtn.className = "btn btn-sky btn-xs";
            repChildBtn.textContent = "Rep";
            repChildBtn.title = "Reproduce from this variant";
            repChildBtn.onclick = () => spawnVariants(v.seq, v.name, v.name, v.bass);

            row.appendChild(selBtn);
            row.appendChild(playBtn);
            row.appendChild(midiBtn);
            row.appendChild(repChildBtn);
            card.appendChild(row);
          });
          histPanel.appendChild(card);
        });
      }
    }

    const activeVar = state.history[state.activeGenIdx]?.variants?.[state.selectedVarIdx];
    const varReadout = document.getElementById("variant-readout");
    if (activeVar) {
      const changedSteps = computeChangedSteps(activeVar.seq, activeVar.parentSeq);
      if (varReadout) {
        varReadout.textContent = `${activeVar.name} — Treble: ${formatSeqText(activeVar.seq, changedSteps)}`;
      }
      drawStaff(
        "var-treble-canvas",
        activeVar.seq,
        "treble",
        beats,
        { changedSteps, playingStep: varPlayStep, selectedStep: varSelStep, targetedSteps: targetedSet },
        (canvas, x, y, shiftKey) => handleStaffStepClick(canvas, x, shiftKey, "variant", "treble", activeVar.seq)
      );
      drawStaff(
        "var-bass-canvas",
        includeBass ? activeVar.bass : [],
        "bass",
        beats,
        { playingStep: varPlayStep, selectedStep: varSelStep },
        (canvas, x, y, shiftKey) => handleStaffStepClick(canvas, x, shiftKey, "variant", "bass", activeVar.bass)
      );
    } else {
      if (varReadout) {
        varReadout.textContent = "Select a generated variant to inspect its notes and staves.";
      }
      drawStaff("var-treble-canvas", [], "treble", beats);
      drawStaff("var-bass-canvas", [], "bass", beats);
    }

    drawBranchTree();
    refreshSelectors();
    updateSelectedNoteControls();
  } catch (err) {
    console.error("UI refresh error:", err);
  }
}

function getAudioContext() {
  if (!state.audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    state.audioCtx = new Ctx();
  }
  if (state.audioCtx.state === "suspended") {
    state.audioCtx.resume();
  }
  return state.audioCtx;
}

function playClickHit(ctx, whenSec, isAccent, volScale) {
  if (volScale <= 0) return;
  const sound = document.getElementById("click-sound-select")?.value || "Woodblock";
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  if (sound === "Metronome Tick") {
    osc.type = "sine";
    osc.frequency.setValueAtTime(isAccent ? 1760 : 1175, whenSec);
  } else if (sound === "Rimshot") {
    osc.type = "square";
    osc.frequency.setValueAtTime(isAccent ? 1480 : 1046, whenSec);
  } else {
    osc.type = "triangle";
    osc.frequency.setValueAtTime(isAccent ? 1200 : 820, whenSec);
  }
  gain.gain.setValueAtTime(0.001, whenSec);
  gain.gain.exponentialRampToValueAtTime(0.18 * volScale, whenSec + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, whenSec + 0.05);
  osc.connect(gain).connect(ctx.destination);
  osc.start(whenSec);
  osc.stop(whenSec + 0.055);
}

function clearHighlightTimers() {
  state.highlightTimers.forEach((id) => clearTimeout(id));
  state.highlightTimers = [];
  if (state.playingTarget !== null) {
    state.playingTarget = null;
    refreshUI();
  }
}

function stopPlayback() {
  if (state.stopTimer) {
    clearTimeout(state.stopTimer);
    state.stopTimer = null;
  }
  clearHighlightTimers();
  if (state.audioCtx) {
    state.audioCtx.close().catch(() => {});
    state.audioCtx = null;
  }
}

function playSequence(seq, bassSeq, targetType = "eve") {
  if (!Array.isArray(seq) || !seq.length) return;
  stopPlayback();
  const ctx = getAudioContext();
  const bpm = Math.max(45, Math.min(190, Number(document.getElementById("bpm-input")?.value) || 96));
  const secPerBeat = 60 / bpm;
  const beatsPerBar = Math.max(2, Number(document.getElementById("beats-input")?.value) || 4);
  const includeBass = Boolean(document.getElementById("bass-checkbox")?.checked);
  const bassOnly = includeBass && Boolean(document.getElementById("bass-only-checkbox")?.checked);
  const includeTreble = !bassOnly;
  const includeClick = Boolean(document.getElementById("click-checkbox")?.checked);

  const trebleInst = document.getElementById("treble-inst-select")?.value || "Acoustic Piano";
  const bassInst = document.getElementById("bass-inst-select")?.value || "Acoustic Bass Piano";
  const trebleVol = Math.max(0, (Number(document.getElementById("treble-vol-slider")?.value) || 100) / 100);
  const bassVol = Math.max(0, (Number(document.getElementById("bass-vol-slider")?.value) || 100) / 100);
  const clickVol = Math.max(0, (Number(document.getElementById("click-vol-slider")?.value) || 100) / 100);
  const t0 = ctx.currentTime + 0.03;

  const trebleWave = trebleInst === "Wind Chime" ? "sine" : trebleInst === "Electric Rhodes" ? "triangle" : trebleInst === "Warm Pad" ? "sawtooth" : "sine";
  const bassWave = bassInst === "Sub Synth Bass" ? "sine" : bassInst === "Plucked Bass" ? "sawtooth" : bassInst === "Warm Pad" ? "triangle" : "triangle";

  let beatCursor = 0;
  seq.forEach((ev, idx) => {
    const durSec = (Number(ev.duration) || 1) * secPerBeat;
    const startSec = t0 + beatCursor * secPerBeat;
    const startDelayMs = Math.max(0, Math.round((beatCursor * secPerBeat + 0.03) * 1000));

    const hTimer = setTimeout(() => {
      state.playingTarget = { type: targetType, stepIdx: idx };
      refreshUI();
    }, startDelayMs);
    state.highlightTimers.push(hTimer);

    if (includeTreble && trebleVol > 0) {
      (ev.notes || []).forEach((midi) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = trebleWave;
        osc.frequency.setValueAtTime(midiToFreq(midi), startSec);
        gain.gain.setValueAtTime(0.001, startSec);
        gain.gain.linearRampToValueAtTime(0.16 * trebleVol, startSec + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0008, startSec + Math.max(0.08, durSec * 0.95));
        osc.connect(gain).connect(ctx.destination);
        osc.start(startSec);
        osc.stop(startSec + durSec + 0.02);
      });
    }

    if (includeBass && bassVol > 0 && bassSeq && bassSeq[idx] && Array.isArray(bassSeq[idx].notes) && bassSeq[idx].notes.length) {
      bassSeq[idx].notes.forEach((bMidi) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = bassWave;
        osc.frequency.setValueAtTime(midiToFreq(bMidi), startSec);
        gain.gain.setValueAtTime(0.001, startSec);
        gain.gain.linearRampToValueAtTime(0.18 * bassVol, startSec + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0008, startSec + Math.max(0.08, durSec * 0.95));
        osc.connect(gain).connect(ctx.destination);
        osc.start(startSec);
        osc.stop(startSec + durSec + 0.02);
      });
    }

    beatCursor += Number(ev.duration) || 1;
  });

  if (includeClick && clickVol > 0) {
    const totalBeats = Math.ceil(beatCursor);
    for (let b = 0; b < totalBeats; b++) {
      playClickHit(ctx, t0 + b * secPerBeat, b % beatsPerBar === 0, clickVol);
    }
  }

  state.stopTimer = setTimeout(stopPlayback, Math.ceil(beatCursor * secPerBeat * 1000) + 180);
}

function spawnVariants(parentSeq, parentLabel, parentKey, parentBass) {
  if (!Array.isArray(parentSeq) || !parentSeq.length) return;
  try {
    state.generationNum += 1;
    const mutCount = Math.max(1, Number(document.getElementById("mut-input")?.value) || 1);
    const parentSnapshot = cloneArray(parentSeq);
    const variants = [];

    for (let i = 0; i < 5; i++) {
      const s1 = SYLLABLES_1[Math.floor(Math.random() * SYLLABLES_1.length)];
      const s2 = SYLLABLES_2[Math.floor(Math.random() * SYLLABLES_2.length)];
      const childSeq = mutateSequence(parentSeq, mutCount, state.root, state.mode, state.forcedSteps);
      const childBass = Array.isArray(parentBass) && parentBass.length
        ? cloneArray(parentBass)
        : buildBassSeq(childSeq, state.root);
      variants.push({
        name: `G${state.generationNum}-${i + 1}: ${s1}${s2}`,
        seq: childSeq,
        bass: childBass,
        parentSeq: parentSnapshot,
      });
    }

    state.history.push({
      gen: state.generationNum,
      parentLabel,
      parentKey,
      variants,
    });
    state.activeGenIdx = state.history.length - 1;
    state.selectedVarIdx = 0;
    const statusEl = document.getElementById("gen-status");
    if (statusEl) {
      statusEl.textContent = `3. Evolutionary Generations (Gen ${state.generationNum} · Parent: ${parentLabel} · ✦ = Mutated vs. Parent)`;
    }
    const repSelBtn = document.getElementById("btn-reproduce-selected");
    const invVarBtn = document.getElementById("btn-invert-variant");
    if (repSelBtn) repSelBtn.disabled = false;
    if (invVarBtn) invVarBtn.disabled = false;
    refreshUI();
  } catch (err) {
    alert(`Error reproducing sequence: ${err.message}`);
  }
}

async function toggleMidiRecording() {
  const btn = document.getElementById("btn-rec-midi");
  if (!btn) return;
  if (state.isRecording) {
    state.isRecording = false;
    if (state.clickTimer) {
      clearTimeout(state.clickTimer);
      state.clickTimer = null;
    }
    btn.textContent = "● Record MIDI";
    refreshUI();
    return;
  }

  if (!navigator.requestMIDIAccess) {
    alert("Web MIDI is not supported in this browser. Try Chrome or Edge with a USB MIDI keyboard.");
    return;
  }

  try {
    state.midiAccess = await navigator.requestMIDIAccess();
    const inputs = [...state.midiAccess.inputs.values()];
    if (!inputs.length) {
      alert("No MIDI keyboard input detected.");
      return;
    }
    state.midiInput = inputs[0];
    state.isRecording = true;
    state.recStartTime = null;
    state.activeNotes.clear();
    state.completedEvents = [];
    state.clickIdx = 0;
    btn.textContent = "■ Stop Rec";

    const ctx = getAudioContext();
    const bpm = Math.max(45, Math.min(190, Number(document.getElementById("bpm-input")?.value) || 96));
    const beatsPerBar = Math.max(2, Number(document.getElementById("beats-input")?.value) || 4);
    const beatUnit = Math.max(1, Number(document.getElementById("unit-select")?.value) || 4);
    const clickVol = Math.max(0.35, (Number(document.getElementById("click-vol-slider")?.value) || 100) / 100);
    const secPerBeat = 60 / bpm;
    const secPerClick = secPerBeat * (4 / beatUnit);
    const clickOriginMs = performance.now();

    function runClickTick() {
      if (!state.isRecording) return;
      const nowMs = performance.now();
      const elapsedSec = Math.max(0, (nowMs - clickOriginMs) / 1000);
      const expectedIdx = Math.floor(elapsedSec / secPerClick + 1e-6);
      if (expectedIdx >= state.clickIdx) {
        playClickHit(ctx, ctx.currentTime, state.clickIdx % beatsPerBar === 0, clickVol);
        state.clickIdx += 1;
      }
      const nextTargetMs = clickOriginMs + state.clickIdx * secPerClick * 1000;
      const waitMs = Math.max(1, Math.round(nextTargetMs - performance.now()));
      state.clickTimer = setTimeout(runClickTick, waitMs);
    }

    runClickTick();

    state.midiInput.onmidimessage = (msg) => {
      if (!state.isRecording) return;
      const [status, note, vel] = msg.data;
      const cmd = status & 0xf0;
      const nowSec = performance.now() / 1000;
      const secPerBeat = 60 / bpm;

      if (cmd === 0x90 && vel > 0) {
        if (state.recStartTime === null) state.recStartTime = nowSec;
        const beatPos = Math.max(0, (nowSec - state.recStartTime) / secPerBeat);
        state.activeNotes.set(note, beatPos);
      } else if (cmd === 0x80 || (cmd === 0x90 && vel === 0)) {
        if (state.recStartTime === null || !state.activeNotes.has(note)) return;
        const startBeat = state.activeNotes.get(note);
        state.activeNotes.delete(note);
        const fineStep = 0.0625;
        const rawEndBeat = Math.max(startBeat + fineStep, (nowSec - state.recStartTime) / secPerBeat);
        const rawStart = Math.max(0, Math.round(startBeat / fineStep) * fineStep);
        const rawDur = Math.max(fineStep, Math.round((rawEndBeat - rawStart) / fineStep) * fineStep);
        state.completedEvents.push({ notes: [note], duration: rawDur, tag: tagForDuration(rawDur), locked: false, _start: rawStart });
        state.completedEvents.sort((a, b) => a._start - b._start);

        const rebuilt = [];
        let cursorBeat = 0;
        for (const item of state.completedEvents) {
          const itemStart = Math.max(0, Number(item._start) || 0);
          const itemDur = Math.max(fineStep, Number(item.duration) || fineStep);
          if (itemStart > cursorBeat + 1e-6) {
            const restDur = Math.max(fineStep, Math.round((itemStart - cursorBeat) / fineStep) * fineStep);
            if (restDur > 1e-6) {
              rebuilt.push({ notes: [], duration: restDur, tag: tagForDuration(restDur), locked: false });
              cursorBeat += restDur;
            }
          }
          const actualStart = Math.max(cursorBeat, itemStart);
          const endBeat = Math.max(actualStart + fineStep, itemStart + itemDur);
          const finalDur = Math.max(fineStep, Math.round((endBeat - actualStart) / fineStep) * fineStep);
          rebuilt.push({
            notes: [...item.notes],
            duration: finalDur,
            tag: tagForDuration(finalDur),
            locked: false,
          });
          cursorBeat = actualStart + finalDur;
        }
        state.eveSeq = rebuilt;
        state.eveBass = buildBassSeq(state.eveSeq, state.root);
        document.getElementById("btn-play").disabled = false;
        document.getElementById("btn-save-eve-midi").disabled = false;
        document.getElementById("btn-reproduce-eve").disabled = false;
        refreshUI();
      }
    };
  } catch (err) {
    alert(`Could not access MIDI device: ${err.message}`);
  }
}

document.addEventListener("DOMContentLoaded", () => {
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      const panel = document.getElementById(`tab-${btn.dataset.tab}`);
      if (panel) panel.classList.add("active");
    });
  });

  document.getElementById("btn-create-eve")?.addEventListener("click", () => {
    state.root = document.getElementById("root-select")?.value || "C";
    state.mode = document.getElementById("mode-select")?.value || "Mixolydian";
    state.generationNum = 0;
    state.history = [];
    state.activeGenIdx = null;
    state.forcedSteps = [];
    state.selectedNoteRef = null;
    state.undoStack = [];
    document.getElementById("btn-undo").disabled = true;
    const beats = Math.max(2, Number(document.getElementById("beats-input")?.value) || 4);
    const unit = Number(document.getElementById("unit-select")?.value) || 4;
    const measures = Math.max(1, Number(document.getElementById("measures-input")?.value) || 2);
    state.eveSeq = generateMelody(beats, unit, measures, state.root, state.mode);
    state.eveBass = buildBassSeq(state.eveSeq, state.root);
    document.getElementById("btn-play").disabled = false;
    document.getElementById("btn-save-eve-midi").disabled = false;
    document.getElementById("btn-reproduce-eve").disabled = false;
    document.getElementById("btn-apply-motif").disabled = false;
    document.getElementById("btn-reproduce-selected").disabled = true;
    document.getElementById("btn-invert-variant").disabled = true;
    const statusEl = document.getElementById("gen-status");
    if (statusEl) statusEl.textContent = "3. Evolutionary Generations (Gen 0 · Ready to reproduce)";
    refreshUI();
  });

  document.getElementById("btn-blank-staff")?.addEventListener("click", () => {
    pushUndo();
    state.root = document.getElementById("root-select")?.value || "C";
    state.mode = document.getElementById("mode-select")?.value || "Mixolydian";
    state.generationNum = 0;
    state.history = [];
    state.activeGenIdx = null;
    state.forcedSteps = [];
    state.selectedNoteRef = null;
    const beats = Math.max(2, Number(document.getElementById("beats-input")?.value) || 4);
    const unit = Number(document.getElementById("unit-select")?.value) || 4;
    const measures = Math.max(1, Number(document.getElementById("measures-input")?.value) || 2);
    const dur = Number(document.getElementById("note-len-select")?.value) || 1.0;
    const count = Math.max(2, Math.round(((beats * (4 / unit)) * measures) / dur));
    state.eveSeq = Array.from({ length: count }, () => ({ notes: [], duration: dur, tag: tagForDuration(dur), locked: false }));
    state.eveBass = buildBassSeq(state.eveSeq, state.root);
    document.getElementById("btn-play").disabled = false;
    document.getElementById("btn-save-eve-midi").disabled = false;
    document.getElementById("btn-reproduce-eve").disabled = false;
    document.getElementById("btn-apply-motif").disabled = false;
    refreshUI();
  });

  const fileInput = document.getElementById("midi-file-input");
  document.getElementById("btn-load-midi")?.addEventListener("click", () => fileInput?.click());
  fileInput?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      pushUndo();
      const buf = await file.arrayBuffer();
      const curBeats = Math.max(2, Number(document.getElementById("beats-input")?.value) || 4);
      const curMeasures = Math.max(1, Number(document.getElementById("measures-input")?.value) || 2);
      const parsed = parseMidiArrayBuffer(buf, curBeats, curMeasures);

      if (parsed.detectedBpm) {
        const bpmEl = document.getElementById("bpm-input");
        if (bpmEl) bpmEl.value = String(Math.max(45, Math.min(190, parsed.detectedBpm)));
      }
      if (parsed.detectedBeats) {
        const beatsEl = document.getElementById("beats-input");
        if (beatsEl) beatsEl.value = String(parsed.detectedBeats);
      }

      state.root = document.getElementById("root-select")?.value || "C";
      state.mode = document.getElementById("mode-select")?.value || "Mixolydian";
      state.generationNum = 0;
      state.history = [];
      state.activeGenIdx = null;
      state.forcedSteps = [];
      state.selectedNoteRef = null;
      state.eveSeq = parsed.trebleSeq;
      state.eveBass = parsed.bassSeq || buildBassSeq(state.eveSeq, state.root);
      if (parsed.bassSeq) {
        const bassChk = document.getElementById("bass-checkbox");
        if (bassChk) bassChk.checked = true;
      }

      document.getElementById("btn-play").disabled = false;
      document.getElementById("btn-save-eve-midi").disabled = false;
      document.getElementById("btn-reproduce-eve").disabled = false;
      document.getElementById("btn-apply-motif").disabled = false;
      document.getElementById("btn-reproduce-selected").disabled = true;
      document.getElementById("btn-invert-variant").disabled = true;
      const statusEl = document.getElementById("gen-status");
      if (statusEl) statusEl.textContent = `3. Evolutionary Generations (Gen 0 · Loaded MIDI: ${file.name} — click Reproduce to evolve)`;
      refreshUI();
    } catch (err) {
      alert(`Could not load MIDI file: ${err.message}`);
    } finally {
      e.target.value = "";
    }
  });

  document.getElementById("btn-quantize-now")?.addEventListener("click", () => {
    const seq = getActiveReferenceSeq();
    if (!seq || !seq.length) return;
    pushUndo();
    const qStep = Number(document.getElementById("quantize-select")?.value) || 0.25;
    seq.forEach((ev) => {
      if (!ev.locked) {
        const qDur = Math.max(qStep, Math.round((Number(ev.duration) || 1) / qStep) * qStep);
        ev.duration = qDur;
        ev.tag = tagForDuration(qDur);
      }
    });
    refreshUI();
  });

  document.getElementById("btn-undo")?.addEventListener("click", applyUndo);

  document.getElementById("btn-play")?.addEventListener("click", () => {
    const activeVar = state.history[state.activeGenIdx]?.variants?.[state.selectedVarIdx];
    if (activeVar) playSequence(activeVar.seq, activeVar.bass, "variant");
    else playSequence(state.eveSeq, state.eveBass, "eve");
  });

  document.getElementById("btn-stop")?.addEventListener("click", stopPlayback);
  document.getElementById("btn-save-eve-midi")?.addEventListener("click", () => {
    downloadMidiFile(state.eveSeq, state.eveBass, "Mitochondrial_Eve");
  });
  document.getElementById("btn-rec-midi")?.addEventListener("click", toggleMidiRecording);

  document.getElementById("btn-reproduce-eve")?.addEventListener("click", () => {
    if (state.eveSeq) spawnVariants(state.eveSeq, "Mitochondrial Eve", "Eve", state.eveBass);
  });

  document.getElementById("btn-reproduce-selected")?.addEventListener("click", () => {
    const activeVar = state.history[state.activeGenIdx]?.variants?.[state.selectedVarIdx];
    if (activeVar) spawnVariants(activeVar.seq, activeVar.name, activeVar.name, activeVar.bass);
  });

  document.getElementById("btn-invert-eve")?.addEventListener("click", () => {
    if (!state.eveSeq) return;
    pushUndo();
    const inv = document.getElementById("inversion-select")?.value || "Root Position";
    const tVal = document.getElementById("chord-target-select")?.value || "all";
    const onlyIdx = tVal === "all" ? null : Number(tVal);
    state.eveSeq = state.eveSeq.map((ev, i) => {
      if (!ev.locked && ev.notes.length >= 2 && (onlyIdx === null || onlyIdx === i)) {
        return { ...ev, notes: invertChord(ev.notes, inv) };
      }
      return ev;
    });
    refreshUI();
  });

  document.getElementById("btn-invert-variant")?.addEventListener("click", () => {
    const activeVar = state.history[state.activeGenIdx]?.variants?.[state.selectedVarIdx];
    if (!activeVar || !activeVar.seq) return;
    pushUndo();
    const inv = document.getElementById("inversion-select")?.value || "Root Position";
    const tVal = document.getElementById("chord-target-select")?.value || "all";
    const onlyIdx = tVal === "all" ? null : Number(tVal);
    activeVar.seq = activeVar.seq.map((ev, i) => {
      if (!ev.locked && ev.notes.length >= 2 && (onlyIdx === null || onlyIdx === i)) {
        return { ...ev, notes: invertChord(ev.notes, inv) };
      }
      return ev;
    });
    refreshUI();
  });

  document.getElementById("btn-apply-motif")?.addEventListener("click", () => {
    if (!state.eveSeq) return;
    pushUndo();
    state.eveSeq = applyMotifToSeq(state.eveSeq, state.root, state.mode);
    state.eveBass = buildBassSeq(state.eveSeq, state.root);
    refreshUI();
  });

  document.getElementById("non-scale-slider")?.addEventListener("input", (e) => {
    const lbl = document.getElementById("non-scale-lbl");
    if (lbl) lbl.textContent = `${e.target.value}%`;
  });

  document.getElementById("btn-apply-key-mode")?.addEventListener("click", () => {
    const nextRoot = document.getElementById("root-select")?.value || "C";
    const nextMode = document.getElementById("mode-select")?.value || "Mixolydian";
    const nonScalePct = Number(document.getElementById("non-scale-slider")?.value) || 0;
    const activeVar = state.history[state.activeGenIdx]?.variants?.[state.selectedVarIdx];

    if (!state.eveSeq && !activeVar?.seq) {
      alert("Create Mitochondrial Eve or load/record a sequence first.");
      return;
    }

    pushUndo();
    state.root = nextRoot;
    state.mode = nextMode;

    if (Array.isArray(state.eveSeq) && state.eveSeq.length) {
      state.eveSeq = applyHarmonyRules(
        snapNotesToScale(state.eveSeq, nextRoot, nextMode, nonScalePct),
        nextRoot,
        nextMode
      );
      state.eveBass = buildBassSeq(state.eveSeq, nextRoot);
    }

    if (activeVar && Array.isArray(activeVar.seq) && activeVar.seq.length) {
      activeVar.seq = applyHarmonyRules(
        snapNotesToScale(activeVar.seq, nextRoot, nextMode, nonScalePct),
        nextRoot,
        nextMode
      );
      activeVar.bass = buildBassSeq(activeVar.seq, nextRoot);
    }

    refreshUI();
  });

  document.getElementById("btn-regen-bass")?.addEventListener("click", () => {
    if (state.eveSeq) state.eveBass = buildBassSeq(state.eveSeq, state.root);
    state.history.forEach((g) => {
      (g.variants || []).forEach((v) => {
        v.bass = buildBassSeq(v.seq, state.root);
      });
    });
    refreshUI();
  });

  document.getElementById("btn-toggle-lock-sel")?.addEventListener("click", () => {
    const ref = state.selectedNoteRef;
    if (!ref) return;
    const seq = ref.type === "variant"
      ? state.history[state.activeGenIdx]?.variants?.[state.selectedVarIdx]?.seq
      : state.eveSeq;
    if (seq?.[ref.stepIdx]) {
      pushUndo();
      seq[ref.stepIdx].locked = !seq[ref.stepIdx].locked;
      refreshUI();
    }
  });

  document.getElementById("btn-target-sel")?.addEventListener("click", () => {
    if (!state.selectedNoteRef) return;
    const idx = state.selectedNoteRef.stepIdx;
    if (!state.forcedSteps.includes(idx)) state.forcedSteps.push(idx);
    refreshUI();
  });

  ["btn-acc-sharp", "btn-acc-flat", "btn-acc-nat"].forEach((btnId) => {
    document.getElementById(btnId)?.addEventListener("click", () => {
      const ref = state.selectedNoteRef;
      if (!ref) return;
      const seq = ref.type === "variant"
        ? state.history[state.activeGenIdx]?.variants?.[state.selectedVarIdx]?.seq
        : state.eveSeq;
      const ev = seq?.[ref.stepIdx];
      if (!ev || !ev.notes.length) return;
      pushUndo();
      const nIdx = Math.min(ref.noteIdx || 0, ev.notes.length - 1);
      const cur = ev.notes[nIdx];
      let next = cur;
      if (btnId === "btn-acc-sharp") {
        next = Math.min(88, cur + 1);
        document.getElementById("spelling-select").value = "sharp";
      } else if (btnId === "btn-acc-flat") {
        next = Math.max(36, cur - 1);
        document.getElementById("spelling-select").value = "flat";
      } else {
        const pool = buildScalePool(state.root, state.mode);
        next = pool.reduce((best, p) => (Math.abs(p - cur) < Math.abs(best - cur) ? p : best), pool[0]);
      }
      ev.notes[nIdx] = next;
      ev.notes = [...new Set(ev.notes)].sort((a, b) => a - b);
      refreshUI();
    });
  });

  document.getElementById("btn-set-length")?.addEventListener("click", () => {
    const ref = state.selectedNoteRef;
    if (!ref) return;
    const seq = ref.type === "variant"
      ? state.history[state.activeGenIdx]?.variants?.[state.selectedVarIdx]?.seq
      : state.eveSeq;
    if (seq?.[ref.stepIdx]) {
      pushUndo();
      const dur = Number(document.getElementById("edit-len-select")?.value) || 1.0;
      seq[ref.stepIdx].duration = dur;
      seq[ref.stepIdx].tag = tagForDuration(dur);
      refreshUI();
    }
  });

  [["treble-vol-slider", "treble-vol-lbl"], ["bass-vol-slider", "bass-vol-lbl"], ["click-vol-slider", "click-vol-lbl"]].forEach(([sId, lId]) => {
    document.getElementById(sId)?.addEventListener("input", (e) => {
      const lbl = document.getElementById(lId);
      if (lbl) lbl.textContent = `${e.target.value}%`;
    });
  });

  document.getElementById("target-select")?.addEventListener("change", (e) => {
    const v = e.target.value;
    if (v === "__multi__") {
      openStepPickerModal("target");
    } else if (v === "auto") {
      state.forcedSteps = [];
      refreshUI();
    } else if (v !== "__multi_active__") {
      state.forcedSteps = [Number(v)];
      refreshUI();
    }
  });
  document.getElementById("btn-pick-target")?.addEventListener("click", () => openStepPickerModal("target"));

  document.getElementById("lock-select")?.addEventListener("change", (e) => {
    const v = e.target.value;
    const seq = getActiveReferenceSeq();
    if (!v) return;
    if (v === "__multi__") {
      openStepPickerModal("lock");
    } else if (v === "__unlock_all__") {
      if (seq && seq.length) {
        pushUndo();
        seq.forEach((ev) => (ev.locked = false));
        refreshUI();
      }
    } else {
      const idx = Number(v);
      if (seq?.[idx]) {
        pushUndo();
        seq[idx].locked = !seq[idx].locked;
        refreshUI();
      }
    }
  });
  document.getElementById("btn-pick-lock")?.addEventListener("click", () => openStepPickerModal("lock"));

  ["bass-checkbox", "bass-only-checkbox", "beats-input", "unit-select", "root-select", "mode-select", "spelling-select"].forEach((id) => {
    document.getElementById(id)?.addEventListener("change", () => {
      state.root = document.getElementById("root-select")?.value || "C";
      state.mode = document.getElementById("mode-select")?.value || "Mixolydian";
      refreshUI();
    });
  });

  window.addEventListener("resize", refreshUI);
  refreshUI();
});
