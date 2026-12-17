import { normalizeSpanishWord } from "./words-es.js";
import { buildWordHint, fetchWordInsights, verifyWordInRae } from "./word-info.js";
import { launchConfetti, playSound } from "./effects.js";
import {
  SUPPORTED_LENGTHS,
  decodeChallenge,
  encodeChallenge,
  evaluateGuess,
  formatCountdown,
  getDailyWord,
  getLocalDateKey,
  getRandomWord,
  isValidDictionaryWord,
  maxAttemptsForLength,
  mergeKeyStates,
  validateHardMode,
} from "./game-core.js";

const STORAGE_KEYS = {
  STATS: "lizzy_stats_v1",
  DAILY: "lizzy_daily_v1",
  SETTINGS: "lizzy_settings_v1",
  PLAYER_NAME: "lizzy_player_name_v1",
  AUTH_TOKEN: "lizzy_auth_token_v1",
  AUTH_GUEST: "lizzy_auth_guest_v1",
  GUEST_POINTS: "lizzy_guest_points_v1",
};

const KEYBOARD_ROWS = [
  ["Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P"],
  ["A", "S", "D", "F", "G", "H", "J", "K", "L", "Ñ"],
  ["INTRO", "Z", "X", "C", "V", "B", "N", "M", "⌫"],
];

const DEFAULT_SETTINGS = {
  allowAnyWord: false,
  highContrast: false,
  hardMode: false,
  soundEnabled: true,
  theme: "dark",
};

const DEFAULT_STATS = {
  played: 0,
  won: 0,
  streak: 0,
  bestStreak: 0,
  dist: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 },
};

function safeReadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return structuredClone(fallback);
    const parsed = JSON.parse(raw);
    return {
      ...structuredClone(fallback),
      ...parsed,
      ...(fallback.dist ? { dist: { ...fallback.dist, ...(parsed.dist || {}) } } : {}),
    };
  } catch {
    return structuredClone(fallback);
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
  mode: "daily", // "daily" | "unlimited" | "timed" | "challenge" | "room"
  length: 5,
  solution: "",
  maxAttempts: 6,
  guesses: [],
  currentChars: [],
  cursorCol: 0,
  keyStates: {},
  status: "playing", // "playing" | "won" | "lost"
  isCheckingWord: false,
  hintLevel: 0, // 0 = oculto, 1 = texto, 2 = letra revelada
  hintsUsed: 0,
  challengeMeta: null,
  room: null, // estado serializado desde el servidor
  roomPlayerId: null,
  roomSource: null, // EventSource
  timedSecondsLeft: 90,
  timedInterval: null,
  dailyCountdownInterval: null,
  authToken: localStorage.getItem(STORAGE_KEYS.AUTH_TOKEN) || "",
  user: null,
  guestPoints: Number(localStorage.getItem(STORAGE_KEYS.GUEST_POINTS) || "0"),
  lastPointsEarned: 0,
  settings: safeReadJson(STORAGE_KEYS.SETTINGS, DEFAULT_SETTINGS),
  stats: safeReadJson(STORAGE_KEYS.STATS, DEFAULT_STATS),
};

const els = {
  board: document.getElementById("board"),
  keyboard: document.getElementById("keyboard"),
  btnHint: document.getElementById("btn-hint"),
  hintBox: document.getElementById("hint-box"),
  toast: document.getElementById("toast"),
  timerPill: document.getElementById("timer-pill"),
  challengeBanner: document.getElementById("challenge-banner"),
  challengeBannerText: document.getElementById("challenge-banner-text"),
  roomPanel: document.getElementById("room-panel"),
  roomModeTag: document.getElementById("room-mode-tag"),
  roomCodeLabel: document.getElementById("room-code-label"),
  roomTurn: document.getElementById("room-turn"),
  roomPlayers: document.getElementById("room-players"),
  btnRoomRematch: document.getElementById("btn-room-rematch"),
  hudModeLabel: document.getElementById("hud-mode-label"),
  hudAttempts: document.getElementById("hud-attempts"),
  hudStreak: document.getElementById("hud-streak"),
  hudWinrate: document.getElementById("hud-winrate"),
  endgameSummary: document.getElementById("endgame-summary"),
  endgameStatus: document.getElementById("endgame-status"),
  endgameWord: document.getElementById("endgame-word"),
  dailyCountdown: document.getElementById("daily-countdown"),
  guessDist: document.getElementById("guess-dist"),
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
  optHardMode: document.getElementById("opt-hard-mode"),
  optSound: document.getElementById("opt-sound"),
  optAllowAny: document.getElementById("opt-allow-any"),
  optHighContrast: document.getElementById("opt-high-contrast"),
  optLightTheme: document.getElementById("opt-light-theme"),
  chForm: document.getElementById("challenge-form"),
  chWord: document.getElementById("ch-word"),
  chHint: document.getElementById("ch-hint"),
  chAuthor: document.getElementById("ch-author"),
  chOutput: document.getElementById("challenge-output"),
  chLink: document.getElementById("ch-link"),
  rmName: document.getElementById("rm-name"),
  rmMode: document.getElementById("rm-mode"),
  rmLen: document.getElementById("rm-len"),
  rmRounds: document.getElementById("rm-rounds"),
  rmCode: document.getElementById("rm-code"),
  studioShell: document.querySelector(".studio-shell"),
  roomScoreboard: document.getElementById("room-scoreboard"),
  sbRoundProgress: document.getElementById("sb-round-progress"),
  sbChampion: document.getElementById("sb-champion"),
  sbScores: document.getElementById("sb-scores"),
  sbHistory: document.getElementById("sb-history"),
  hudUsername: document.getElementById("hud-username"),
  hudUserPts: document.getElementById("hud-user-pts"),
  authTabs: document.getElementById("auth-tabs"),
  authNotice: document.getElementById("auth-notice"),
  authLoginForm: document.getElementById("auth-login-form"),
  authLoginId: document.getElementById("auth-login-id"),
  authLoginPass: document.getElementById("auth-login-pass"),
  authRegisterForm: document.getElementById("auth-register-form"),
  authRegUser: document.getElementById("auth-reg-user"),
  authRegEmail: document.getElementById("auth-reg-email"),
  authRegPass: document.getElementById("auth-reg-pass"),
  authForgotForm: document.getElementById("auth-forgot-form"),
  authForgotEmail: document.getElementById("auth-forgot-email"),
  authResetForm: document.getElementById("auth-reset-form"),
  authResetPass: document.getElementById("auth-reset-pass"),
  authLoggedBox: document.getElementById("auth-logged-box"),
  authLoggedName: document.getElementById("auth-logged-name"),
  authLoggedPts: document.getElementById("auth-logged-pts"),
  lbWeekLabel: document.getElementById("lb-week-label"),
  lbWeekSelect: document.getElementById("lb-week-select"),
  lbTop10Body: document.getElementById("lb-top10-body"),
  lbBody: document.getElementById("lb-body"),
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
  els.optHardMode.checked = Boolean(state.settings.hardMode);
  els.optSound.checked = Boolean(state.settings.soundEnabled);
  els.optAllowAny.checked = Boolean(state.settings.allowAnyWord);
  els.optHighContrast.checked = Boolean(state.settings.highContrast);
  els.optLightTheme.checked = state.settings.theme === "light";
}

function stopTimedCountdown() {
  if (state.timedInterval) {
    clearInterval(state.timedInterval);
    state.timedInterval = null;
  }
  els.timerPill.hidden = true;
  els.timerPill.classList.remove("is-urgent");
}

function startTimedCountdown() {
  stopTimedCountdown();
  state.timedSecondsLeft = 90;
  els.timerPill.hidden = false;
  const renderTimer = () => {
    els.timerPill.textContent = `⏱ ${formatCountdown(state.timedSecondsLeft * 1000).slice(3)}`;
    els.timerPill.classList.toggle("is-urgent", state.timedSecondsLeft <= 15);
  };
  renderTimer();

  state.timedInterval = setInterval(() => {
    if (state.status !== "playing" || state.mode !== "timed") {
      stopTimedCountdown();
      return;
    }
    state.timedSecondsLeft -= 1;
    renderTimer();
    if (state.timedSecondsLeft <= 0) {
      stopTimedCountdown();
      state.status = "lost";
      recordResult(false);
      playSound("error", state.settings.soundEnabled);
      renderAll();
      openStatsModal(true);
    }
  }, 1000);
}

function disconnectRoomStream() {
  if (state.roomSource) {
    state.roomSource.close();
    state.roomSource = null;
  }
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
  if (mode !== "room") {
    disconnectRoomStream();
    state.room = null;
    els.roomPanel.hidden = true;
    els.roomScoreboard.hidden = true;
    els.studioShell.classList.remove("has-scoreboard");
  }
  stopTimedCountdown();

  state.mode = mode;
  state.length = SUPPORTED_LENGTHS.includes(length) ? length : 5;
  state.maxAttempts = maxAttemptsForLength(state.length);
  state.guesses = [];
  state.currentChars = new Array(state.length).fill("");
  state.cursorCol = 0;
  state.keyStates = {};
  state.status = "playing";
  state.hintLevel = 0;
  state.hintsUsed = 0;
  state.challengeMeta = challenge;
  els.hintBox.hidden = true;
  els.hintBox.textContent = "";
  els.btnHint.classList.remove("is-active");
  els.btnHint.hidden = mode === "room";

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
    } else if (mode === "timed") {
      state.solution = getRandomWord(state.length, state.solution);
      startTimedCountdown();
    } else if (mode !== "room") {
      state.solution = getRandomWord(state.length, state.solution);
    }
  }

  renderAll();
}

function applyRoomSnapshot(room) {
  const prevStatus = state.status;
  const prevRound = state.room?.round;
  state.room = room;
  state.mode = "room";
  state.length = room.length;
  state.maxAttempts = room.maxAttempts;
  state.guesses = room.selfGuesses || [];
  state.keyStates = room.selfKeyStates || {};
  state.status = room.selfStatus || "playing";
  state.solution = room.solution || "";
  els.btnHint.hidden = true;
  els.challengeBanner.hidden = true;
  stopTimedCountdown();

  if (prevRound !== undefined && prevRound !== room.round) {
    state.currentChars = new Array(state.length).fill("");
    state.cursorCol = 0;
    document.getElementById("modal-stats").hidden = true;
    showToast(`Ronda ${room.round} iniciada`);
  }

  renderRoomPanel();
  renderAll();

  if (prevStatus === "playing" && state.status !== "playing") {
    recordResult(state.status === "won", state.guesses.length);
    if (state.status === "won") {
      launchConfetti();
      playSound("win", state.settings.soundEnabled);
    } else {
      playSound("error", state.settings.soundEnabled);
    }
    setTimeout(() => openStatsModal(true), 450);
  }
}

function renderRoomPanel() {
  const room = state.room;
  if (!room || state.mode !== "room") {
    els.roomPanel.hidden = true;
    els.roomScoreboard.hidden = true;
    els.studioShell.classList.remove("has-scoreboard");
    return;
  }
  els.roomPanel.hidden = false;
  els.roomScoreboard.hidden = false;
  els.studioShell.classList.add("has-scoreboard");

  els.roomModeTag.textContent = room.mode === "coop" ? "COOPERATIVO" : "COMPETITIVO";
  els.roomCodeLabel.textContent = `SALA ${room.code} · R${room.round}/${room.maxRounds || 5}`;

  if (room.mode === "coop" && room.coopStatus === "playing") {
    const isMyTurn = room.currentTurnPlayerId === state.roomPlayerId;
    els.roomTurn.hidden = false;
    els.roomTurn.textContent = isMyTurn
      ? "¡Es TU turno de escribir una palabra!"
      : `Turno de ${room.currentTurnPlayerName || "..."}`;
  } else {
    els.roomTurn.hidden = true;
  }

  els.btnRoomRematch.hidden = state.status === "playing";
  els.btnRoomRematch.textContent = room.seriesFinished ? "Nueva serie" : "Siguiente ronda";
  els.roomPlayers.innerHTML = "";
  for (const p of room.players) {
    const chip = document.createElement("span");
    chip.className = "room-player-chip";
    if (p.isSelf) chip.classList.add("is-self");
    if (p.status === "won") chip.classList.add("is-won");
    const badge = p.status === "won" ? "✓" : p.status === "lost" ? "✕" : "•";
    chip.textContent = `${p.name} ${p.attempts}/${room.maxAttempts} ${badge}`;
    els.roomPlayers.appendChild(chip);
  }

  // Tablero derecho de rondas y puntajes
  els.sbRoundProgress.textContent = `Ronda ${room.round} / ${room.maxRounds || 5}`;
  const sortedPlayers = [...room.players].sort((a, b) => (b.score || 0) - (a.score || 0));

  if (room.seriesFinished) {
    const topScore = sortedPlayers[0]?.score || 0;
    const leaders = sortedPlayers.filter((p) => (p.score || 0) === topScore && topScore > 0);
    els.sbChampion.hidden = false;
    els.sbChampion.textContent =
      leaders.length > 0
        ? `🏆 ${leaders.length > 1 ? "Empate" : "Campeón"}: ${leaders.map((l) => l.name).join(", ")} (${topScore})`
        : "Serie finalizada sin puntos";
  } else {
    els.sbChampion.hidden = true;
  }

  els.sbScores.innerHTML = "";
  for (const p of sortedPlayers) {
    const row = document.createElement("div");
    row.className = "sb-score-row";
    const nameEl = document.createElement("span");
    nameEl.textContent = p.isSelf ? `${p.name} (tú)` : p.name;
    const scoreEl = document.createElement("strong");
    scoreEl.className = "mono";
    scoreEl.textContent = `${p.score || 0} pts`;
    row.appendChild(nameEl);
    row.appendChild(scoreEl);
    els.sbScores.appendChild(row);
  }

  els.sbHistory.innerHTML = "";
  const history = Array.isArray(room.roundHistory) ? room.roundHistory : [];
  if (history.length === 0) {
    const empty = document.createElement("div");
    empty.className = "sb-empty";
    empty.textContent = "Aún no termina ninguna ronda";
    els.sbHistory.appendChild(empty);
  } else {
    for (const h of [...history].reverse()) {
      const row = document.createElement("div");
      row.className = "sb-hist-row";
      const left = document.createElement("span");
      left.innerHTML = "";
      const num = document.createElement("span");
      num.className = "mono";
      num.textContent = `#${h.round} `;
      const word = document.createElement("span");
      word.className = "sb-hist-word";
      word.textContent = h.word;
      left.appendChild(num);
      left.appendChild(word);

      const winner = document.createElement("span");
      winner.textContent =
        h.winnerNames?.length > 0 ? `🏆 ${h.winnerNames.join(", ")}` : "Sin ganador";
      row.appendChild(left);
      row.appendChild(winner);
      els.sbHistory.appendChild(row);
    }
  }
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
  const modeNames = {
    daily: "Diario",
    unlimited: "Ilimitado",
    timed: "90s",
    challenge: "Reto",
    room: "Sala",
  };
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
  renderRoomPanel();
}

function shakeActiveRow() {
  const rows = els.board.querySelectorAll(".board-row");
  const row = rows[state.guesses.length];
  if (!row) return;
  row.classList.remove("is-shake");
  void row.offsetWidth;
  row.classList.add("is-shake");
}

function pointsForAttempt(attempts, won) {
  if (!won) return 0;
  const n = Number(attempts);
  if (!Number.isFinite(n) || n < 1) return 0;
  return n <= 6 ? 7 - n : 1;
}

function setAuthTab(tabName) {
  document.querySelectorAll("[data-auth-tab]").forEach((b) => {
    b.classList.toggle("is-active", b.dataset.authTab === tabName);
  });
  els.authLoginForm.hidden = tabName !== "login";
  els.authRegisterForm.hidden = tabName !== "register";
  els.authForgotForm.hidden = tabName !== "forgot";
  els.authResetForm.hidden = tabName !== "reset";
  els.authTabs.hidden = tabName === "reset" || Boolean(state.user);
}

function showAuthNotice(msg) {
  if (!msg) {
    els.authNotice.hidden = true;
    els.authNotice.textContent = "";
  } else {
    els.authNotice.textContent = msg;
    els.authNotice.hidden = false;
  }
}

function renderUserBar() {
  if (state.user) {
    els.hudUsername.textContent = state.user.username;
    els.hudUserPts.textContent = `${state.user.total.points} pts (Sem: ${state.user.week.points})`;
    els.authTabs.hidden = true;
    els.authLoginForm.hidden = true;
    els.authRegisterForm.hidden = true;
    els.authForgotForm.hidden = true;
    els.authResetForm.hidden = true;
    els.authLoggedBox.hidden = false;
    els.authLoggedName.textContent = `Sesión iniciada: ${state.user.username}`;
    els.authLoggedPts.textContent = `Puntos totales: ${state.user.total.points} · Esta semana: ${state.user.week.points}`;
  } else {
    els.hudUsername.textContent = "Invitado";
    els.hudUserPts.textContent = `${state.guestPoints} pts (local)`;
    els.authLoggedBox.hidden = true;
    els.authTabs.hidden = false;
    setAuthTab("login");
  }
}

async function syncScoreToServer(attempts, won) {
  if (!state.authToken) return;
  try {
    const res = await fetch("api/scores", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${state.authToken}`,
      },
      body: JSON.stringify({
        mode: state.mode,
        wordLength: state.length,
        attempts,
        won,
      }),
    });
    if (res.ok) {
      const data = await res.json();
      state.user = data.user;
      renderUserBar();
    }
  } catch {
    // Ignorar fallo transitorio de red
  }
}

function recordResult(won, attemptsCount = 0) {
  const pts = pointsForAttempt(attemptsCount, won);
  state.lastPointsEarned = pts;
  state.stats.played += 1;
  if (won) {
    state.stats.won += 1;
    state.stats.streak += 1;
    if (state.stats.streak > state.stats.bestStreak) {
      state.stats.bestStreak = state.stats.streak;
    }
    if (attemptsCount >= 1 && attemptsCount <= 7) {
      state.stats.dist[attemptsCount] = (state.stats.dist[attemptsCount] || 0) + 1;
    }
  } else {
    state.stats.streak = 0;
  }
  safeWriteJson(STORAGE_KEYS.STATS, state.stats);

  if (state.authToken) {
    syncScoreToServer(attemptsCount, won);
  } else {
    state.guestPoints += pts;
    localStorage.setItem(STORAGE_KEYS.GUEST_POINTS, String(state.guestPoints));
    renderUserBar();
  }
}

function renderGuessDistribution() {
  els.guessDist.innerHTML = "";
  const counts = [1, 2, 3, 4, 5, 6, 7].map((n) => state.stats.dist?.[n] || 0);
  const maxCount = Math.max(1, ...counts);
  const currentWinRow = state.status === "won" ? state.guesses.length : -1;

  for (let n = 1; n <= 7; n++) {
    const row = document.createElement("div");
    row.className = "dist-row";
    const lbl = document.createElement("span");
    lbl.className = "mono";
    lbl.textContent = String(n);

    const track = document.createElement("div");
    track.className = "dist-track";
    const fill = document.createElement("div");
    fill.className = "dist-fill";
    if (n === currentWinRow) fill.classList.add("is-current");
    const count = state.stats.dist?.[n] || 0;
    fill.style.width = `${Math.max(8, Math.round((count / maxCount) * 100))}%`;
    fill.textContent = String(count);

    track.appendChild(fill);
    row.appendChild(lbl);
    row.appendChild(track);
    els.guessDist.appendChild(row);
  }
}

function startDailyCountdown() {
  if (state.dailyCountdownInterval) clearInterval(state.dailyCountdownInterval);
  if (state.mode !== "daily") {
    els.dailyCountdown.hidden = true;
    return;
  }
  els.dailyCountdown.hidden = false;
  const tick = () => {
    const now = new Date();
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    els.dailyCountdown.textContent = `Próxima palabra diaria en ${formatCountdown(tomorrow - now)}`;
  };
  tick();
  state.dailyCountdownInterval = setInterval(tick, 1000);
}

async function loadEndgameInsights(word) {
  if (!word) return;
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
  const defs = info.definitions.length > 0 ? info.definitions : ["Sin definición registrada."];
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
  renderGuessDistribution();
  startDailyCountdown();

  if (showEndgame && state.status !== "playing") {
    els.endgameSummary.hidden = false;
    const ptsTag = state.lastPointsEarned > 0 ? ` (+${state.lastPointsEarned} pts)` : "";
    els.endgameStatus.textContent =
      state.status === "won"
        ? `¡Acertaste en ${state.guesses.length} de ${state.maxAttempts} intentos!${ptsTag}`
        : "Se agotaron los intentos (0 pts)";
    els.endgameWord.textContent = state.solution || "—";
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
    playSound("error", state.settings.soundEnabled);
    showToast(`Completa las ${state.length} letras`);
    return;
  }

  if (state.settings.hardMode && state.guesses.length > 0) {
    const hardErr = validateHardMode(word, state.guesses);
    if (hardErr) {
      shakeActiveRow();
      playSound("error", state.settings.soundEnabled);
      showToast(hardErr);
      return;
    }
  }

  const mustValidateDict = !state.settings.allowAnyWord && state.mode !== "challenge";
  if (mustValidateDict && !isValidDictionaryWord(word, state.length)) {
    state.isCheckingWord = true;
    showToast("Consultando en la RAE...", 3000);
    try {
      const existsInRae = await verifyWordInRae(word);
      if (!existsInRae) {
        shakeActiveRow();
        playSound("error", state.settings.soundEnabled);
        showToast("Palabra no encontrada en diccionario ni en la RAE");
        return;
      }
    } finally {
      state.isCheckingWord = false;
    }
  }

  if (state.mode === "room" && state.room) {
    state.isCheckingWord = true;
    try {
      const res = await fetch(`api/rooms/${encodeURIComponent(state.room.code)}/guess`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          playerId: state.roomPlayerId,
          word,
          allowAny: state.settings.allowAnyWord || isValidDictionaryWord(word, state.length),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        shakeActiveRow();
        playSound("error", state.settings.soundEnabled);
        showToast(data.error || "No se pudo enviar el intento");
        return;
      }
      state.currentChars = new Array(state.length).fill("");
      state.cursorCol = 0;
      applyRoomSnapshot(data.room);
    } catch {
      showToast("Error de conexión con la sala");
    } finally {
      state.isCheckingWord = false;
    }
    return;
  }

  const evaluation = evaluateGuess(word, state.solution);
  state.guesses.push({ word, evaluation });
  state.keyStates = mergeKeyStates(state.keyStates, word, evaluation);
  state.currentChars = new Array(state.length).fill("");
  state.cursorCol = 0;

  const won = evaluation.every((s) => s === "correct");
  if (won) {
    state.status = "won";
    stopTimedCountdown();
    recordResult(true, state.guesses.length);
    saveDailyProgress();
    renderAll();
    launchConfetti();
    playSound("win", state.settings.soundEnabled);
    setTimeout(() => openStatsModal(true), 480);
    return;
  }

  if (state.guesses.length >= state.maxAttempts) {
    state.status = "lost";
    stopTimedCountdown();
    recordResult(false);
    saveDailyProgress();
    renderAll();
    playSound("error", state.settings.soundEnabled);
    setTimeout(() => openStatsModal(true), 480);
    return;
  }

  saveDailyProgress();
  renderAll();
}

function inputLetter(letter) {
  if (state.status !== "playing") return;
  state.currentChars[state.cursorCol] = letter;
  playSound("type", state.settings.soundEnabled);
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
  playSound("delete", state.settings.soundEnabled);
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
  const modeLabel =
    state.mode === "daily"
      ? `Diario ${getLocalDateKey()}`
      : state.mode === "challenge"
        ? "Reto"
        : state.mode === "timed"
          ? "90s"
          : state.mode === "room" && state.room
            ? `Sala ${state.room.code}`
            : "Ilimitado";
  const score = state.status === "won" ? `${state.guesses.length}/${state.maxAttempts}` : `X/${state.maxAttempts}`;
  const hintMark = state.hintsUsed > 0 ? ` 💡${state.hintsUsed}` : "";
  const grid = state.guesses
    .map((g) =>
      g.evaluation
        .map((st) => (st === "correct" ? "🟦" : st === "present" ? "🟧" : "⬛"))
        .join("")
    )
    .join("\n");
  return `Lizzy (${modeLabel} · ${state.length}L) ${score}${hintMark}\n\n${grid}\n\nhttps://jvargas.com.ar/lizzy/`;
}

function connectRoomStream(code, playerId) {
  disconnectRoomStream();
  state.roomPlayerId = playerId;
  const es = new EventSource(`api/rooms/${encodeURIComponent(code)}/events?playerId=${encodeURIComponent(playerId)}`);
  es.onmessage = (evt) => {
    try {
      const room = JSON.parse(evt.data);
      applyRoomSnapshot(room);
    } catch {
      // Ignorar tramas inválidas
    }
  };
  es.addEventListener("room_error", () => {
    showToast("La sala ha expirado");
    disconnectRoomStream();
  });
  state.roomSource = es;
}

function getRoomInviteUrl() {
  if (!state.room) return window.location.href;
  return `${window.location.origin}${window.location.pathname}?sala=${state.room.code}`;
}

function closeAllModals() {
  document.querySelectorAll(".modal-backdrop").forEach((m) => {
    m.hidden = true;
  });
  if (state.dailyCountdownInterval) {
    clearInterval(state.dailyCountdownInterval);
    state.dailyCountdownInterval = null;
  }
  const vid = document.getElementById("help-tutorial-video");
  if (vid && !vid.paused) vid.pause();
}

// Eventos de teclado físico
window.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const anyModalOpen = [...document.querySelectorAll(".modal-backdrop")].some((m) => !m.hidden);
  if (anyModalOpen) {
    if (e.key === "Escape") closeAllModals();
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
    if (mode === "room") {
      document.getElementById("modal-room").hidden = false;
      return;
    }
    startRound({ mode, length: state.length, challenge: mode === "challenge" ? state.challengeMeta : null });
  });
});

document.querySelectorAll("[data-len]").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (state.mode === "room") {
      showToast("En una sala multijugador la longitud es fija");
      return;
    }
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

document.getElementById("btn-open-room").addEventListener("click", () => {
  document.getElementById("modal-room").hidden = false;
});

document.getElementById("btn-help").addEventListener("click", () => {
  document.getElementById("modal-help").hidden = false;
});

// Pista progresiva en 3 niveles:
// 1er clic = definición/traducción, 2do clic = sinónimos/letras clave, 3er+ clic = revela 1 letra
els.btnHint.addEventListener("click", async () => {
  if (state.status !== "playing" || !state.solution) return;

  if (state.hintLevel === 0) {
    state.hintLevel = 1;
    els.btnHint.classList.add("is-active");
    if (state.mode === "challenge" && state.challengeMeta?.hint) {
      els.hintBox.textContent = `Pista 1/3: ${state.challengeMeta.hint} — Pulsa ? de nuevo para más ayuda`;
      els.hintBox.hidden = false;
      return;
    }
    const targetWord = state.solution;
    els.hintBox.textContent = "Buscando pista...";
    els.hintBox.hidden = false;
    const info = await fetchWordInsights(targetWord);
    if (state.solution !== targetWord || state.hintLevel === 0) return;
    els.hintBox.textContent = `${buildWordHint(targetWord, info)} — Pulsa ? de nuevo para más ayuda`;
    return;
  }

  if (state.hintLevel === 1) {
    state.hintLevel = 2;
    const targetWord = state.solution;
    const info = await fetchWordInsights(targetWord);
    if (state.solution !== targetWord) return;
    const syns = info?.synonyms?.length > 0 ? `Sinónimos: ${info.synonyms.slice(0, 3).join(", ")} · ` : "";
    els.hintBox.textContent = `Pista 2/3: ${syns}Empieza por "${targetWord[0]}" y termina en "${targetWord[targetWord.length - 1]}" — Pulsa ? para revelar 1 letra`;
    els.hintBox.hidden = false;
    return;
  }

  const emptyOrWrongIdx = [];
  for (let i = 0; i < state.length; i++) {
    if (state.currentChars[i] !== state.solution[i]) emptyOrWrongIdx.push(i);
  }
  if (emptyOrWrongIdx.length > 0) {
    const pick = emptyOrWrongIdx[Math.floor(Math.random() * emptyOrWrongIdx.length)];
    state.currentChars[pick] = state.solution[pick];
    state.hintsUsed += 1;
    state.hintLevel = 3;
    playSound("type", state.settings.soundEnabled);
    renderBoard();
    const msg = `Pista 3/3: Letra "${state.solution[pick]}" revelada en la posición ${pick + 1}`;
    els.hintBox.textContent = msg;
    els.hintBox.hidden = false;
    showToast(msg);
  } else {
    els.hintBox.hidden = !els.hintBox.hidden;
  }
});

document.getElementById("btn-stats").addEventListener("click", () => {
  openStatsModal(state.status !== "playing");
});

document.getElementById("btn-auth").addEventListener("click", () => {
  showAuthNotice("");
  renderUserBar();
  document.getElementById("modal-auth").hidden = false;
});

document.querySelectorAll("[data-auth-tab]").forEach((btn) => {
  btn.addEventListener("click", () => {
    showAuthNotice("");
    setAuthTab(btn.dataset.authTab);
  });
});

els.authLoginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  showAuthNotice("");
  try {
    const res = await fetch("api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: els.authLoginId.value.trim(),
        password: els.authLoginPass.value,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      showAuthNotice(data.error || "Error al iniciar sesión");
      return;
    }
    state.authToken = data.token;
    state.user = data.user;
    localStorage.setItem(STORAGE_KEYS.AUTH_TOKEN, data.token);
    localStorage.setItem(STORAGE_KEYS.PLAYER_NAME, data.user.username);
    localStorage.removeItem(STORAGE_KEYS.AUTH_GUEST);
    els.rmName.value = data.user.username;
    renderUserBar();
    closeAllModals();
    showToast(`Bienvenido, ${data.user.username}`);
  } catch {
    showAuthNotice("Error de conexión con el servidor");
  }
});

els.authRegisterForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  showAuthNotice("");
  try {
    const res = await fetch("api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: els.authRegUser.value.trim(),
        email: els.authRegEmail.value.trim(),
        password: els.authRegPass.value,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      showAuthNotice(data.error || "No se pudo crear la cuenta");
      return;
    }
    if (data.pendingActivation) {
      showAuthNotice(data.message || "Cuenta creada. Revisa tu correo para activarla.");
      setAuthTab("login");
      return;
    }
    state.authToken = data.token;
    state.user = data.user;
    localStorage.setItem(STORAGE_KEYS.AUTH_TOKEN, data.token);
    localStorage.setItem(STORAGE_KEYS.PLAYER_NAME, data.user.username);
    renderUserBar();
    closeAllModals();
    showToast(`Bienvenido, ${data.user.username}`);
  } catch {
    showAuthNotice("Error de conexión con el servidor");
  }
});

els.authForgotForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  showAuthNotice("");
  try {
    const res = await fetch("api/auth/forgot", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: els.authForgotEmail.value.trim() }),
    });
    const data = await res.json();
    showAuthNotice(data.message || "Revisa tu correo para restablecer tu contraseña.");
  } catch {
    showAuthNotice("Error de conexión con el servidor");
  }
});

let pendingResetToken = "";
els.authResetForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  showAuthNotice("");
  try {
    const res = await fetch("api/auth/reset", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: pendingResetToken,
        password: els.authResetPass.value,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      showAuthNotice(data.error || "No se pudo restablecer la contraseña");
      return;
    }
    pendingResetToken = "";
    setAuthTab("login");
    showAuthNotice(data.message || "Contraseña actualizada. Ya puedes iniciar sesión.");
  } catch {
    showAuthNotice("Error de conexión con el servidor");
  }
});

document.getElementById("btn-guest").addEventListener("click", () => {
  localStorage.setItem(STORAGE_KEYS.AUTH_GUEST, "1");
  renderUserBar();
  closeAllModals();
  showToast("Modo invitado activado");
});

document.getElementById("btn-logout").addEventListener("click", () => {
  state.authToken = "";
  state.user = null;
  localStorage.removeItem(STORAGE_KEYS.AUTH_TOKEN);
  renderUserBar();
  showToast("Sesión cerrada");
});

async function loadLeaderboard(weekStart = "") {
  els.lbTop10Body.innerHTML = "";
  els.lbBody.innerHTML = "";
  try {
    const qs = weekStart ? `?week=${encodeURIComponent(weekStart)}` : "";
    const res = await fetch(`api/leaderboard${qs}`);
    const data = await res.json();
    els.lbWeekLabel.textContent = `Semana: ${data.weekStart} al ${data.weekEnd || ""} (Lun–Dom) · 1.º: 6 pts … 6.º: 1 pt`;

    const weeks = Array.isArray(data.availableWeeks) ? data.availableWeeks : [];
    els.lbWeekSelect.innerHTML = "";
    for (const w of weeks) {
      const opt = document.createElement("option");
      opt.value = w.weekStart;
      opt.textContent = `${w.weekStart} → ${w.weekEnd}`;
      if (w.weekStart === data.weekStart) opt.selected = true;
      els.lbWeekSelect.appendChild(opt);
    }

    const top10 = Array.isArray(data.top10) ? data.top10 : [];
    if (top10.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 6;
      td.textContent = "Aún no hay puntajes registrados en esta semana.";
      tr.appendChild(td);
      els.lbTop10Body.appendChild(tr);
    } else {
      for (const r of top10) {
        const tr = document.createElement("tr");
        const cells = [
          `#${r.rank}`,
          r.username,
          String(r.points),
          String(r.played),
          String(r.won),
          String(r.lost),
        ];
        cells.forEach((txt, idx) => {
          const td = document.createElement("td");
          if (idx !== 1) td.className = "mono";
          td.textContent = txt;
          tr.appendChild(td);
        });
        els.lbTop10Body.appendChild(tr);
      }
    }

    const players = Array.isArray(data.players) ? data.players : [];
    if (players.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 5;
      td.textContent = "Aún no hay jugadores activos.";
      tr.appendChild(td);
      els.lbBody.appendChild(tr);
      return;
    }
    for (const p of players) {
      const tr = document.createElement("tr");
      const cells = [
        p.username,
        String(p.week.points),
        `${p.week.played} / ${p.week.won} / ${p.week.lost}`,
        String(p.total.points),
        `${p.total.played} / ${p.total.won} / ${p.total.lost}`,
      ];
      cells.forEach((txt, idx) => {
        const td = document.createElement("td");
        if (idx > 0) td.className = "mono";
        td.textContent = txt;
        tr.appendChild(td);
      });
      els.lbBody.appendChild(tr);
    }
  } catch {
    showToast("No se pudo cargar el ranking");
  }
}

document.getElementById("btn-leaderboard").addEventListener("click", () => {
  document.getElementById("modal-leaderboard").hidden = false;
  loadLeaderboard();
});

els.lbWeekSelect.addEventListener("change", () => {
  loadLeaderboard(els.lbWeekSelect.value);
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
  btn.addEventListener("click", () => closeAllModals());
});

document.querySelectorAll(".modal-backdrop").forEach((backdrop) => {
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) closeAllModals();
  });
});

els.optHardMode.addEventListener("change", () => {
  state.settings.hardMode = els.optHardMode.checked;
  safeWriteJson(STORAGE_KEYS.SETTINGS, state.settings);
});

els.optSound.addEventListener("change", () => {
  state.settings.soundEnabled = els.optSound.checked;
  safeWriteJson(STORAGE_KEYS.SETTINGS, state.settings);
});

els.optAllowAny.addEventListener("change", () => {
  state.settings.allowAnyWord = els.optAllowAny.checked;
  safeWriteJson(STORAGE_KEYS.SETTINGS, state.settings);
  updateIntroButtonState();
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

document.getElementById("btn-share-whatsapp").addEventListener("click", () => {
  const txt = buildShareText();
  window.open(`https://wa.me/?text=${encodeURIComponent(txt)}`, "_blank", "noopener,noreferrer");
});

document.getElementById("btn-play-again").addEventListener("click", () => {
  closeAllModals();
  if (state.mode === "room" && state.room) {
    els.btnRoomRematch.click();
  } else {
    startRound({ mode: state.mode === "timed" ? "timed" : "unlimited", length: state.length, forceNew: true });
  }
});

// Eventos de Sala Multijugador
document.getElementById("room-create-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const hostName = els.rmName.value.trim() || "Anfitrión";
  localStorage.setItem(STORAGE_KEYS.PLAYER_NAME, hostName);
  try {
    const res = await fetch("api/rooms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: els.rmMode.value,
        length: Number(els.rmLen.value),
        maxRounds: Number(els.rmRounds.value),
        hostName,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || "No se pudo crear la sala");
      return;
    }
    closeAllModals();
    state.currentChars = new Array(data.room.length).fill("");
    state.cursorCol = 0;
    connectRoomStream(data.room.code, data.playerId);
    applyRoomSnapshot(data.room);
    showToast(`Sala ${data.room.code} creada`);
  } catch {
    showToast("Error al conectar con el servidor de salas");
  }
});

document.getElementById("room-join-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const code = els.rmCode.value.trim().toUpperCase();
  const playerName = els.rmName.value.trim() || "Jugador";
  if (!code) return;
  localStorage.setItem(STORAGE_KEYS.PLAYER_NAME, playerName);
  try {
    const res = await fetch(`api/rooms/${encodeURIComponent(code)}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ playerName }),
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || "No se pudo unir a la sala");
      return;
    }
    closeAllModals();
    state.currentChars = new Array(data.room.length).fill("");
    state.cursorCol = 0;
    connectRoomStream(data.room.code, data.playerId);
    applyRoomSnapshot(data.room);
    showToast(`Te uniste a la sala ${data.room.code}`);
  } catch {
    showToast("Error al conectar con la sala");
  }
});

document.getElementById("btn-room-copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(getRoomInviteUrl());
    showToast("Enlace de sala copiado");
  } catch {
    showToast("No se pudo copiar el enlace");
  }
});

document.getElementById("btn-room-wa").addEventListener("click", () => {
  const modeLabel = state.room?.mode === "coop" ? "Cooperativo" : "Competitivo";
  const msg = `¡Únete a mi sala de Lizzy (${modeLabel} · ${state.length} letras)!\nCódigo: ${state.room?.code}\n${getRoomInviteUrl()}`;
  window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, "_blank", "noopener,noreferrer");
});

els.btnRoomRematch.addEventListener("click", async () => {
  if (!state.room) return;
  try {
    const res = await fetch(`api/rooms/${encodeURIComponent(state.room.code)}/rematch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        playerId: state.roomPlayerId,
        newSeries: Boolean(state.room.seriesFinished),
      }),
    });
    const data = await res.json();
    if (!res.ok) showToast(data.error || "No se pudo reiniciar");
  } catch {
    showToast("Error de conexión");
  }
});

window.addEventListener("resize", renderBoard);

// Inicialización
applySettingsToDom();
renderUserBar();
els.rmName.value = localStorage.getItem(STORAGE_KEYS.PLAYER_NAME) || "";

if (state.authToken) {
  fetch("api/auth/me", { headers: { Authorization: `Bearer ${state.authToken}` } })
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (data?.user) {
        state.user = data.user;
        localStorage.setItem(STORAGE_KEYS.PLAYER_NAME, data.user.username);
        els.rmName.value = data.user.username;
      } else {
        state.authToken = "";
        localStorage.removeItem(STORAGE_KEYS.AUTH_TOKEN);
      }
      renderUserBar();
    })
    .catch(() => {});
} else if (!localStorage.getItem(STORAGE_KEYS.AUTH_GUEST)) {
  document.getElementById("modal-auth").hidden = false;
}
const params = new URLSearchParams(window.location.search);
const retoToken = params.get("reto");
const salaCode = params.get("sala");
const activateToken = params.get("activar");
const recoverToken = params.get("recuperar");
const parsedChallenge = retoToken ? decodeChallenge(retoToken) : null;

if (activateToken) {
  fetch("api/auth/activate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: activateToken }),
  })
    .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
    .then(({ ok, d }) => {
      document.getElementById("modal-auth").hidden = false;
      setAuthTab("login");
      showAuthNotice(ok ? `¡Cuenta ${d.username} activada! Ya puedes iniciar sesión.` : (d.error || "No se pudo activar."));
      window.history.replaceState({}, "", window.location.pathname);
    })
    .catch(() => {});
} else if (recoverToken) {
  pendingResetToken = recoverToken;
  document.getElementById("modal-auth").hidden = false;
  setAuthTab("reset");
  showAuthNotice("Ingresa tu nueva contraseña.");
  window.history.replaceState({}, "", window.location.pathname);
}

if (salaCode) {
  startRound({ mode: "daily", length: 5 });
  els.rmCode.value = salaCode.toUpperCase();
  document.getElementById("modal-room").hidden = false;
} else if (parsedChallenge) {
  startRound({
    mode: "challenge",
    length: parsedChallenge.word.length,
    challenge: parsedChallenge,
  });
} else {
  startRound({ mode: "daily", length: 5 });
}
