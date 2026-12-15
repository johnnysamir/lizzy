import { DICTIONARY, SOLUTIONS, normalizeSpanishWord } from "./words-es.js";

export const SUPPORTED_LENGTHS = [4, 5, 6, 7, 8];

export function maxAttemptsForLength(length) {
  return length >= 7 ? 7 : 6;
}

/**
 * Evalúa un intento frente a la solución en dos pasadas:
 * 1) Coincidencias exactas ("correct")
 * 2) Letras presentes en otra posición ("present") respetando multiplicidad
 * 3) Resto ("absent")
 */
export function evaluateGuess(guessRaw, solutionRaw) {
  const guess = normalizeSpanishWord(guessRaw);
  const solution = normalizeSpanishWord(solutionRaw);
  const len = solution.length;

  if (guess.length !== len) {
    throw new Error(`La palabra debe tener ${len} letras.`);
  }

  const result = new Array(len).fill("absent");
  const remaining = Object.create(null);

  for (let i = 0; i < len; i++) {
    if (guess[i] === solution[i]) {
      result[i] = "correct";
    } else {
      const ch = solution[i];
      remaining[ch] = (remaining[ch] || 0) + 1;
    }
  }

  for (let i = 0; i < len; i++) {
    if (result[i] === "correct") continue;
    const ch = guess[i];
    if (remaining[ch] > 0) {
      result[i] = "present";
      remaining[ch] -= 1;
    }
  }

  return result;
}

const STATE_PRIORITY = { absent: 1, present: 2, correct: 3 };

export function mergeKeyStates(prevStates, guessRaw, evaluation) {
  const next = { ...prevStates };
  const guess = normalizeSpanishWord(guessRaw);
  for (let i = 0; i < guess.length; i++) {
    const ch = guess[i];
    const nextState = evaluation[i];
    const prev = next[ch];
    if (!prev || STATE_PRIORITY[nextState] > STATE_PRIORITY[prev]) {
      next[ch] = nextState;
    }
  }
  return next;
}

export function getLocalDateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function fnv1a32(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function getDailyWord(length, dateKey = getLocalDateKey()) {
  const pool = SOLUTIONS[length];
  if (!pool || pool.length === 0) {
    throw new Error(`Longitud no soportada: ${length}`);
  }
  const seed = fnv1a32(`lizzy-v1:${dateKey}:${length}`);
  const index = seed % pool.length;
  return pool[index];
}

export function getRandomWord(length, exclude = "") {
  const pool = SOLUTIONS[length];
  if (!pool || pool.length === 0) {
    throw new Error(`Longitud no soportada: ${length}`);
  }
  if (pool.length === 1) return pool[0];
  let pick = pool[Math.floor(Math.random() * pool.length)];
  if (pick === exclude) {
    const idx = pool.indexOf(pick);
    pick = pool[(idx + 1) % pool.length];
  }
  return pick;
}

export function isValidDictionaryWord(wordRaw, length) {
  const clean = normalizeSpanishWord(wordRaw);
  if (clean.length !== length) return false;
  return Boolean(DICTIONARY[length]?.has(clean));
}

function toBase64Url(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  const b64 = typeof btoa === "function"
    ? btoa(bin)
    : Buffer.from(bytes).toString("base64");
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(token) {
  const padded = token.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((token.length + 3) % 4);
  if (typeof atob === "function") {
    const bin = atob(padded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  return new Uint8Array(Buffer.from(padded, "base64"));
}

export function encodeChallenge({ word, hint = "", author = "" }) {
  const cleanWord = normalizeSpanishWord(word);
  if (!SUPPORTED_LENGTHS.includes(cleanWord.length)) {
    throw new Error("La palabra del reto debe tener entre 4 y 8 letras.");
  }
  const payload = JSON.stringify({
    w: cleanWord,
    h: String(hint || "").trim().slice(0, 60),
    a: String(author || "").trim().slice(0, 24),
  });
  const bytes = new TextEncoder().encode(payload);
  return toBase64Url(bytes);
}

export function decodeChallenge(token) {
  try {
    if (!token || typeof token !== "string" || token.length > 512) return null;
    const bytes = fromBase64Url(token);
    const json = new TextDecoder().decode(bytes);
    const parsed = JSON.parse(json);
    const word = normalizeSpanishWord(parsed?.w);
    if (!SUPPORTED_LENGTHS.includes(word.length)) return null;
    return {
      word,
      hint: typeof parsed.h === "string" ? parsed.h.slice(0, 60) : "",
      author: typeof parsed.a === "string" ? parsed.a.slice(0, 24) : "",
    };
  } catch {
    return null;
  }
}

/**
 * Valida reglas de Modo Experto:
 * - Las letras ya acertadas ("correct") deben permanecer en esa posición.
 * - Las letras ya encontradas ("present") deben aparecer en el nuevo intento.
 */
export function validateHardMode(guessRaw, previousGuesses) {
  const guess = normalizeSpanishWord(guessRaw);
  for (const prev of previousGuesses) {
    const prevWord = normalizeSpanishWord(prev.word);
    for (let i = 0; i < prev.evaluation.length; i++) {
      if (prev.evaluation[i] === "correct" && guess[i] !== prevWord[i]) {
        return `Modo Experto: la posición ${i + 1} debe ser "${prevWord[i]}"`;
      }
    }
    for (let i = 0; i < prev.evaluation.length; i++) {
      if (prev.evaluation[i] === "present" && !guess.includes(prevWord[i])) {
        return `Modo Experto: debes incluir la letra "${prevWord[i]}"`;
      }
    }
  }
  return null;
}

export function formatCountdown(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = String(Math.floor(totalSec / 3600)).padStart(2, "0");
  const m = String(Math.floor((totalSec % 3600) / 60)).padStart(2, "0");
  const s = String(totalSec % 60).padStart(2, "0");
  return `${h}:${m}:${s}`;
}
