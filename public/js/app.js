import { normalizeSpanishWord } from "./words-es.js";
import { buildWordHint, fetchWordInsights, verifyWordInRae } from "./word-info.js";
import {
  SUPPORTED_LENGTHS,
  decodeChallenge,
  encodeChallenge,
  evaluateGuess,
  getDailyWord,
  getLocalDateKey,
  getRandomWord,
  isValidDictionaryWord,
  maxAttemptsForLength,
  mergeKeyStates,
} from "./game-core.js";

const STORAGE_KEYS = {
  STATS: "lizzy_stats_v1",
  DAILY: "lizzy_daily_v1",
  SETTINGS: "lizzy_settings_v1",
};

const KEYBOARD_ROWS = [
  ["Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P"],
  ["A", "S", "D", "F", "G", "H", "J", "K", "L", "Ñ"],
  ["INTRO", "Z", "X", "C", "V", "B", "N", "M", "⌫"],
];

const DEFAULT_SETTINGS = {
  allowAnyWord: false,
  highContrast: false,
  theme: "dark",
};

const DEFAULT_STATS = {
  played: 0,
  won: 0,
  streak: 0,
  bestStreak: 0,
};

function safeReadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...fallback, ...JSON.parse(raw) } : { ...fallback };
  } catch {
    return { ...fallback };
  }
}

function safeWriteJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignorar errores de cuota/almacenamiento privado
  }
}

const state = {
  mode: "daily", // "daily" | "unlimited" | "challenge"
  length: 5,
  solution: "",
  maxAttempts: 6,
  guesses: [], // array of { word, evaluation }
  currentChars: [],
  cursorCol: 0,
  keyStates: {},
  status: "playing", // "playing" | "won" | "lost"
  isCheckingWord: false,
  challengeMeta: null, // { word, hint, author }
  settings: safeReadJson(STORAGE_KEYS.SETTINGS, DEFAULT_SETTINGS),
  stats: safeReadJson(STORAGE_KEYS.STATS, DEFAULT_STATS),
};

const els = {
  board: document.getElementById("board"),
  keyboard: document.getElementById("keyboard"),
  btnHint: document.getElementById("btn-hint"),
  hintBox: document.getElementById("hint-box"),
  toast: document.getElementById("toast"),
  challengeBanner: document.getElementById("challenge-banner"),
  challengeBannerText: document.getElementById("challenge-banner-text"),
  hudModeLabel: document.getElementById("hud-mode-label"),
  hudAttempts: document.getElementById("hud-attempts"),
  hudStreak: document.getElementById("hud-streak"),
  hudWinrate: document.getElementById("hud-winrate"),
  endgameSummary: document.getElementById("endgame-summary"),
  endgameStatus: document.getElementById("endgame-status"),
  endgameWord: document.getElementById("endgame-word"),
  wiLoading: document.getElementById("wi-loading"),
  wiContent: document.getElementById("wi-content"),
  wiEnglish: document.getElementById("wi-english"),
  wiDefs: document.getElementById("wi-defs"),
  wiSyns: document.getElementById("wi-syns"),
  wiAnts: document.getElementById("wi-ants"),
  stPlayed: document.getElementById("st-played"),
  stWon: document.getElementById("st-won"),
  stStreak: document.getElementById("st-streak"),
  stBest: document.getElementById("st-best"),
  optAllowAny: document.getElementById("opt-allow-any"),
  optHighContrast: document.getElementById("opt-high-contrast"),
  optLightTheme: document.getElementById("opt-light-theme"),
  chForm: document.getElementById("challenge-form"),
  chWord: document.getElementById("ch-word"),
  chHint: document.getElementById("ch-hint"),
  chAuthor: document.getElementById("ch-author"),
  chOutput: document.getElementById("challenge-output"),
  chLink: document.getElementById("ch-link"),
};

let toastTimer = null;
function showToast(msg, duration = 2200) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, duration);
}

function applySettingsToDom() {
  document.documentElement.setAttribute("data-theme", state.settings.theme);
  document.documentElement.setAttribute("data-contrast", state.settings.highContrast ? "high" : "normal");
  els.optAllowAny.checked = Boolean(state.settings.allowAnyWord);
  els.optHighContrast.checked = Boolean(state.settings.highContrast);
  els.optLightTheme.checked = state.settings.theme === "light";
}

function saveDailyProgress() {
  if (state.mode !== "daily") return;
  const allDaily = safeReadJson(STORAGE_KEYS.DAILY, {});
  const dateKey = getLocalDateKey();
  allDaily[`${dateKey}:${state.length}`] = {
    guesses: state.guesses.map((g) => g.word),
    status: state.status,
  };
  safeWriteJson(STORAGE_KEYS.DAILY, allDaily);
}

function startRound({ mode = state.mode, length = state.length, challenge = null, forceNew = false } = {}) {
  state.mode = mode;
  state.length = SUPPORTED_LENGTHS.includes(length) ? length : 5;
  state.maxAttempts = maxAttemptsForLength(state.length);
  state.guesses = [];
  state.currentChars = new Array(state.length).fill("");
  state.cursorCol = 0;
  state.keyStates = {};
  state.status = "playing";
  state.challengeMeta = challenge;
  els.hintBox.hidden = true;
  els.hintBox.textContent = "";
  els.btnHint.classList.remove("is-active");

  if (mode === "challenge" && challenge) {
    state.solution = challenge.word;
    const parts = [];
    if (challenge.author) parts.push(`De ${challenge.author}`);
    if (challenge.hint) parts.push(`Pista: ${challenge.hint}`);
    els.challengeBannerText.textContent = parts.join(" · ") || "Adivina la palabra secreta";
    els.challengeBanner.hidden = false;
  } else {
    els.challengeBanner.hidden = true;
    if (mode === "daily") {
      const dateKey = getLocalDateKey();
      state.solution = getDailyWord(state.length, dateKey);
      if (!forceNew) {
        const allDaily = safeReadJson(STORAGE_KEYS.DAILY, {});
        const saved = allDaily[`${dateKey}:${state.length}`];
        if (saved && Array.isArray(saved.guesses)) {
          for (const w of saved.guesses) {
            if (w.length === state.length) {
              const evaluation = evaluateGuess(w, state.solution);
              state.guesses.push({ word: w, evaluation });
              state.keyStates = mergeKeyStates(state.keyStates, w, evaluation);
            }
          }
          if (saved.status === "won" || saved.status === "lost") {
            state.status = saved.status;
          }
        }
      }
    } else {
      state.solution = getRandomWord(state.length, state.solution);
    }
  }

  renderAll();
}

function computeTileSize() {
  const maxBoardWidth = Math.min(window.innerWidth - 64, 560);
  const gap = 8;
  const raw = Math.floor((maxBoardWidth - gap * (state.length - 1)) / state.length);
  return Math.max(36, Math.min(58, raw));
}

function renderBoard() {
  const tileSize = computeTileSize();
  els.board.style.setProperty("--tile-size", `${tileSize}px`);
  els.board.innerHTML = "";

  const activeRow = state.guesses.length;

  for (let r = 0; r < state.maxAttempts; r++) {
    const rowEl = document.createElement("div");
    rowEl.className = "board-row";
    rowEl.style.gridTemplateColumns = `repeat(${state.length}, ${tileSize}px)`;

    const pastGuess = state.guesses[r];

    for (let c = 0; c < state.length; c++) {
      const tile = document.createElement("div");
      tile.className = "tile";
      tile.setAttribute("role", "gridcell");

      if (pastGuess) {
        const ch = pastGuess.word[c];
        const st = pastGuess.evaluation[c];
        tile.textContent = ch;
        tile.classList.add(`is-${st}`);
        tile.style.animationDelay = `${c * 55}ms`;
      } else if (r === activeRow && state.status === "playing") {
        const ch = state.currentChars[c] || "";
        tile.textContent = ch;
        if (ch) tile.classList.add("is-filled");
        if (c === state.cursorCol) tile.classList.add("is-selected");
        tile.addEventListener("click", () => {
          state.cursorCol = c;
          renderBoard();
        });
      }

      rowEl.appendChild(tile);
    }

    els.board.appendChild(rowEl);
  }
  updateIntroButtonState();
}

function renderKeyboard() {
  els.keyboard.innerHTML = "";
  for (const row of KEYBOARD_ROWS) {
    const rowEl = document.createElement("div");
    rowEl.className = "kb-row";
    for (const key of row) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "kb-key";
      btn.textContent = key;
      if (key === "INTRO" || key === "⌫") {
        btn.classList.add("is-wide");
        if (key === "INTRO") btn.id = "kb-intro-btn";
      } else if (state.keyStates[key]) {
        btn.classList.add(`is-${state.keyStates[key]}`);
      }
      btn.addEventListener("click", () => handleVirtualKey(key));
      rowEl.appendChild(btn);
    }
    els.keyboard.appendChild(rowEl);
  }
  updateIntroButtonState();
}

function updateIntroButtonState() {
  const btn = document.getElementById("kb-intro-btn");
  if (!btn) return;
  btn.classList.remove("is-intro-valid", "is-intro-unknown");
  if (state.status !== "playing") return;

  const isComplete =
    state.currentChars.length === state.length && !state.currentChars.includes("");
  if (!isComplete) return;

  const word = state.currentChars.join("");
  const valid =
    state.settings.allowAnyWord ||
    state.mode === "challenge" ||
    isValidDictionaryWord(word, state.length);

  btn.classList.add(valid ? "is-intro-valid" : "is-intro-unknown");
  btn.title = valid
    ? "Palabra válida en el diccionario"
    : "No está en el diccionario local (al pulsar INTRO se consultará en la RAE)";
}

function renderHud() {
  const modeNames = { daily: "Diario", unlimited: "Ilimitado", challenge: "Reto" };
  els.hudModeLabel.textContent = `${modeNames[state.mode]} · ${state.length}L`;
  els.hudAttempts.textContent = `${state.guesses.length} / ${state.maxAttempts}`;
  els.hudStreak.textContent = String(state.stats.streak);
  const pct = state.stats.played > 0 ? Math.round((state.stats.won / state.stats.played) * 100) : 0;
  els.hudWinrate.textContent = `${pct}%`;

  document.querySelectorAll("[data-mode]").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.mode === state.mode);
  });
  document.querySelectorAll("[data-len]").forEach((btn) => {
    btn.classList.toggle("is-active", Number(btn.dataset.len) === state.length);
  });
}

function renderAll() {
  renderBoard();
  renderKeyboard();
  renderHud();
}

function shakeActiveRow() {
  const rows = els.board.querySelectorAll(".board-row");
  const row = rows[state.guesses.length];
  if (!row) return;
  row.classList.remove("is-shake");
  void row.offsetWidth;
  row.classList.add("is-shake");
}

function recordResult(won) {
  state.stats.played += 1;
  if (won) {
    state.stats.won += 1;
    state.stats.streak += 1;
    if (state.stats.streak > state.stats.bestStreak) {
      state.stats.bestStreak = state.stats.streak;
    }
  } else {
    state.stats.streak = 0;
  }
  safeWriteJson(STORAGE_KEYS.STATS, state.stats);
}

async function loadEndgameInsights(word) {
  els.wiLoading.hidden = false;
  els.wiContent.hidden = true;
  const info = await fetchWordInsights(word);
  if (state.solution !== word) return;

  els.wiLoading.hidden = true;
  els.wiContent.hidden = false;

  if (!info) {
    els.wiEnglish.textContent = "No disponible";
    els.wiDefs.innerHTML = "";
    const li = document.createElement("li");
    li.textContent = "Sin conexión al diccionario.";
    els.wiDefs.appendChild(li);
    els.wiSyns.textContent = "—";
    els.wiAnts.textContent = "—";
    return;
  }

  els.wiEnglish.textContent = info.english || "Sin traducción";
  els.wiDefs.innerHTML = "";
  const defs = info.definitions.length > 0 ? info.definitions : ["Sin definición registrada en Wikcionario."];
  for (const d of defs) {
    const li = document.createElement("li");
    li.textContent = d;
    els.wiDefs.appendChild(li);
  }
  els.wiSyns.textContent = info.synonyms.length > 0 ? info.synonyms.join(", ") : "Sin sinónimos registrados";
  els.wiAnts.textContent = info.antonyms.length > 0 ? info.antonyms.join(", ") : "Sin antónimos registrados";
}

function openStatsModal(showEndgame = false) {
  els.stPlayed.textContent = String(state.stats.played);
  els.stWon.textContent = String(state.stats.won);
  els.stStreak.textContent = String(state.stats.streak);
  els.stBest.textContent = String(state.stats.bestStreak);

  if (showEndgame && state.status !== "playing") {
    els.endgameSummary.hidden = false;
    els.endgameStatus.textContent =
      state.status === "won"
        ? `¡Acertaste en ${state.guesses.length} de ${state.maxAttempts} intentos!`
        : "Se agotaron los intentos";
    els.endgameWord.textContent = state.solution;
    loadEndgameInsights(state.solution);
  } else {
    els.endgameSummary.hidden = true;
  }
  document.getElementById("modal-stats").hidden = false;
}

async function submitGuess() {
  if (state.status !== "playing" || state.isCheckingWord) return;
  const word = state.currentChars.join("");
  if (word.length !== state.length || state.currentChars.includes("")) {
    shakeActiveRow();
    showToast(`Completa las ${state.length} letras`);
    return;
  }

  const mustValidateDict = !state.settings.allowAnyWord && state.mode !== "challenge";
  if (mustValidateDict && !isValidDictionaryWord(word, state.length)) {
    state.isCheckingWord = true;
    showToast("Consultando en la RAE...", 3000);
    try {
      const existsInRae = await verifyWordInRae(word);
      if (!existsInRae) {
        shakeActiveRow();
        showToast("Palabra no encontrada en diccionario ni en la RAE");
        return;
      }
    } finally {
      state.isCheckingWord = false;
    }
  }

  const evaluation = evaluateGuess(word, state.solution);
  state.guesses.push({ word, evaluation });
  state.keyStates = mergeKeyStates(state.keyStates, word, evaluation);
  state.currentChars = new Array(state.length).fill("");
  state.cursorCol = 0;

  const won = evaluation.every((s) => s === "correct");
  if (won) {
    state.status = "won";
    recordResult(true);
    saveDailyProgress();
    renderAll();
    setTimeout(() => openStatsModal(true), 480);
    return;
  }

  if (state.guesses.length >= state.maxAttempts) {
    state.status = "lost";
    recordResult(false);
    saveDailyProgress();
    renderAll();
    setTimeout(() => openStatsModal(true), 480);
    return;
  }

  saveDailyProgress();
  renderAll();
}

function inputLetter(letter) {
  if (state.status !== "playing") return;
  state.currentChars[state.cursorCol] = letter;
  const nextEmpty = state.currentChars.findIndex((ch, idx) => idx > state.cursorCol && ch === "");
  if (nextEmpty !== -1) {
    state.cursorCol = nextEmpty;
  } else if (state.cursorCol < state.length - 1) {
    state.cursorCol += 1;
  }
  renderBoard();
}

function deleteLetter() {
  if (state.status !== "playing") return;
  if (state.currentChars[state.cursorCol]) {
    state.currentChars[state.cursorCol] = "";
  } else if (state.cursorCol > 0) {
    state.cursorCol -= 1;
    state.currentChars[state.cursorCol] = "";
  }
  renderBoard();
}

function handleVirtualKey(key) {
  if (key === "INTRO") {
    submitGuess();
  } else if (key === "⌫") {
    deleteLetter();
  } else {
    inputLetter(key);
  }
}

function buildShareText() {
  const modeLabel = state.mode === "daily" ? `Diario ${getLocalDateKey()}` : state.mode === "challenge" ? "Reto" : "Ilimitado";
  const score = state.status === "won" ? `${state.guesses.length}/${state.maxAttempts}` : `X/${state.maxAttempts}`;
  const grid = state.guesses
    .map((g) =>
      g.evaluation
        .map((st) => (st === "correct" ? "🟦" : st === "present" ? "🟧" : "⬛"))
        .join("")
    )
    .join("\n");
  return `Lizzy (${modeLabel} · ${state.length}L) ${score}\n\n${grid}\n\njvargas.com.ar`;
}

function closeAllModals() {
  document.querySelectorAll(".modal-backdrop").forEach((m) => {
    m.hidden = true;
  });
  const vid = document.getElementById("help-tutorial-video");
  if (vid && !vid.paused) vid.pause();
}

// Eventos de teclado físico
window.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const anyModalOpen = [...document.querySelectorAll(".modal-backdrop")].some((m) => !m.hidden);
  if (anyModalOpen) {
    if (e.key === "Escape") {
      closeAllModals();
    }
    return;
  }

  if (e.key === "Enter") {
    e.preventDefault();
    submitGuess();
    return;
  }
  if (e.key === "Backspace") {
    e.preventDefault();
    deleteLetter();
    return;
  }
  if (e.key === "ArrowLeft") {
    state.cursorCol = Math.max(0, state.cursorCol - 1);
    renderBoard();
    return;
  }
  if (e.key === "ArrowRight") {
    state.cursorCol = Math.min(state.length - 1, state.cursorCol + 1);
    renderBoard();
    return;
  }

  const normalized = normalizeSpanishWord(e.key);
  if (normalized.length === 1) {
    inputLetter(normalized);
  }
});

// Selector de modo y longitud
document.querySelectorAll("[data-mode]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const mode = btn.dataset.mode;
    if (mode === "challenge" && !state.challengeMeta) {
      document.getElementById("modal-challenge").hidden = false;
      return;
    }
    startRound({ mode, length: state.length, challenge: mode === "challenge" ? state.challengeMeta : null });
  });
});

document.querySelectorAll("[data-len]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const len = Number(btn.dataset.len);
    const nextMode = state.mode === "challenge" ? "unlimited" : state.mode;
    startRound({ mode: nextMode, length: len });
  });
});

document.getElementById("btn-new-game").addEventListener("click", () => {
  startRound({ mode: "unlimited", length: state.length, forceNew: true });
  showToast(`Nueva palabra de ${state.length} letras`);
});

document.getElementById("btn-create-challenge").addEventListener("click", () => {
  els.chOutput.hidden = true;
  document.getElementById("modal-challenge").hidden = false;
});

document.getElementById("btn-help").addEventListener("click", () => {
  document.getElementById("modal-help").hidden = false;
});

els.btnHint.addEventListener("click", async () => {
  if (!els.hintBox.hidden) {
    els.hintBox.hidden = true;
    els.btnHint.classList.remove("is-active");
    return;
  }

  els.btnHint.classList.add("is-active");
  if (state.mode === "challenge" && state.challengeMeta?.hint) {
    els.hintBox.textContent = `Pista: ${state.challengeMeta.hint}`;
    els.hintBox.hidden = false;
    return;
  }

  const targetWord = state.solution;
  els.hintBox.textContent = "Buscando pista...";
  els.hintBox.hidden = false;
  const info = await fetchWordInsights(targetWord);
  if (state.solution !== targetWord || els.hintBox.hidden) return;
  els.hintBox.textContent = buildWordHint(targetWord, info);
});

document.getElementById("btn-stats").addEventListener("click", () => {
  openStatsModal(state.status !== "playing");
});

document.getElementById("btn-settings").addEventListener("click", () => {
  document.getElementById("modal-settings").hidden = false;
});

document.getElementById("btn-theme").addEventListener("click", () => {
  state.settings.theme = state.settings.theme === "dark" ? "light" : "dark";
  safeWriteJson(STORAGE_KEYS.SETTINGS, state.settings);
  applySettingsToDom();
});

document.querySelectorAll("[data-close]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.getElementById(btn.dataset.close).hidden = true;
    if (btn.dataset.close === "modal-help") {
      const vid = document.getElementById("help-tutorial-video");
      if (vid && !vid.paused) vid.pause();
    }
  });
});

document.querySelectorAll(".modal-backdrop").forEach((backdrop) => {
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) {
      backdrop.hidden = true;
      if (backdrop.id === "modal-help") {
        const vid = document.getElementById("help-tutorial-video");
        if (vid && !vid.paused) vid.pause();
      }
    }
  });
});

els.optAllowAny.addEventListener("change", () => {
  state.settings.allowAnyWord = els.optAllowAny.checked;
  safeWriteJson(STORAGE_KEYS.SETTINGS, state.settings);
});

els.optHighContrast.addEventListener("change", () => {
  state.settings.highContrast = els.optHighContrast.checked;
  safeWriteJson(STORAGE_KEYS.SETTINGS, state.settings);
  applySettingsToDom();
});

els.optLightTheme.addEventListener("change", () => {
  state.settings.theme = els.optLightTheme.checked ? "light" : "dark";
  safeWriteJson(STORAGE_KEYS.SETTINGS, state.settings);
  applySettingsToDom();
});

els.chForm.addEventListener("submit", (e) => {
  e.preventDefault();
  try {
    const token = encodeChallenge({
      word: els.chWord.value,
      hint: els.chHint.value,
      author: els.chAuthor.value,
    });
    const url = `${window.location.origin}${window.location.pathname}?reto=${token}`;
    els.chLink.value = url;
    els.chOutput.hidden = false;
  } catch (err) {
    showToast(err.message);
  }
});

document.getElementById("btn-copy-challenge").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(els.chLink.value);
    showToast("Enlace copiado");
  } catch {
    els.chLink.select();
    showToast("Selecciona y copia el enlace");
  }
});

document.getElementById("btn-share-result").addEventListener("click", async () => {
  const txt = buildShareText();
  try {
    await navigator.clipboard.writeText(txt);
    showToast("Resultado copiado al portapapeles");
  } catch {
    showToast("No se pudo copiar automáticamente");
  }
});

document.getElementById("btn-play-again").addEventListener("click", () => {
  document.getElementById("modal-stats").hidden = true;
  startRound({ mode: "unlimited", length: state.length, forceNew: true });
});

window.addEventListener("resize", renderBoard);

// Inicialización
applySettingsToDom();
const params = new URLSearchParams(window.location.search);
const retoToken = params.get("reto");
const parsedChallenge = retoToken ? decodeChallenge(retoToken) : null;

if (parsedChallenge) {
  startRound({
    mode: "challenge",
    length: parsedChallenge.word.length,
    challenge: parsedChallenge,
  });
} else {
  startRound({ mode: "daily", length: 5 });
}
