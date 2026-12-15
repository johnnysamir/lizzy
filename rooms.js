import crypto from "node:crypto";
import {
  SUPPORTED_LENGTHS,
  evaluateGuess,
  getRandomWord,
  isValidDictionaryWord,
  maxAttemptsForLength,
  mergeKeyStates,
} from "./public/js/game-core.js";
import { normalizeSpanishWord } from "./public/js/words-es.js";

const ROOM_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_ROOMS = 200;
const MAX_PLAYERS_PER_ROOM = 12;

export class RoomManager {
  constructor() {
    this.rooms = new Map();
    this.listeners = new Map(); // code -> Set<res>
  }

  cleanupExpired(now = Date.now()) {
    for (const [code, room] of this.rooms.entries()) {
      if (now - room.updatedAt > ROOM_TTL_MS) {
        this.rooms.delete(code);
        this.listeners.delete(code);
      }
    }
  }

  generateCode() {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    for (let attempt = 0; attempt < 10; attempt++) {
      let code = "";
      for (let i = 0; i < 5; i++) {
        code += alphabet[crypto.randomInt(alphabet.length)];
      }
      if (!this.rooms.has(code)) return code;
    }
    throw new Error("No se pudo generar código de sala.");
  }

  createRoom({ mode = "versus", length = 5, hostName = "Anfitrión" } = {}) {
    this.cleanupExpired();
    if (this.rooms.size >= MAX_ROOMS) {
      // Expulsar la sala más antigua
      const oldestKey = this.rooms.keys().next().value;
      if (oldestKey) {
        this.rooms.delete(oldestKey);
        this.listeners.delete(oldestKey);
      }
    }

    const roomMode = mode === "coop" ? "coop" : "versus";
    const cleanLen = SUPPORTED_LENGTHS.includes(Number(length)) ? Number(length) : 5;
    const code = this.generateCode();
    const solution = getRandomWord(cleanLen);
    const maxAttempts = maxAttemptsForLength(cleanLen);
    const hostId = crypto.randomUUID();
    const cleanHost = String(hostName || "Anfitrión").trim().slice(0, 20) || "Anfitrión";

    const room = {
      code,
      mode: roomMode,
      length: cleanLen,
      maxAttempts,
      solution,
      round: 1,
      turnIndex: 0,
      coopGuesses: [], // { word, evaluation, playerId, playerName }
      coopKeyStates: {},
      coopStatus: "playing", // "playing" | "won" | "lost"
      players: [
        {
          id: hostId,
          name: cleanHost,
          guesses: [], // { word, evaluation }
          keyStates: {},
          status: "playing",
          finishedAt: null,
        },
      ],
      updatedAt: Date.now(),
    };

    this.rooms.set(code, room);
    return { room: this.serializeFor(room, hostId), playerId: hostId };
  }

  joinRoom(codeRaw, playerName = "Jugador") {
    const code = String(codeRaw || "").trim().toUpperCase();
    const room = this.rooms.get(code);
    if (!room) return null;
    if (room.players.length >= MAX_PLAYERS_PER_ROOM) {
      throw new Error("La sala está llena.");
    }

    const cleanName = String(playerName || "Jugador").trim().slice(0, 20) || "Jugador";
    const playerId = crypto.randomUUID();
    room.players.push({
      id: playerId,
      name: cleanName,
      guesses: [],
      keyStates: {},
      status: "playing",
      finishedAt: null,
    });
    room.updatedAt = Date.now();
    this.broadcast(code);
    return { room: this.serializeFor(room, playerId), playerId };
  }

  getRoomState(codeRaw, playerId) {
    const code = String(codeRaw || "").trim().toUpperCase();
    const room = this.rooms.get(code);
    if (!room) return null;
    return this.serializeFor(room, playerId);
  }

  submitGuess({ code, playerId, word, allowAny = false }) {
    const roomCode = String(code || "").trim().toUpperCase();
    const room = this.rooms.get(roomCode);
    if (!room) throw new Error("Sala no encontrada.");

    const player = room.players.find((p) => p.id === playerId);
    if (!player) throw new Error("Jugador no pertenece a la sala.");

    const cleanWord = normalizeSpanishWord(word);
    if (cleanWord.length !== room.length) {
      throw new Error(`La palabra debe tener ${room.length} letras.`);
    }
    if (!allowAny && !isValidDictionaryWord(cleanWord, room.length)) {
      throw new Error("Palabra no encontrada en el diccionario.");
    }

    const evaluation = evaluateGuess(cleanWord, room.solution);
    const won = evaluation.every((s) => s === "correct");

    if (room.mode === "coop") {
      if (room.coopStatus !== "playing") {
        throw new Error("La ronda cooperativa ya finalizó.");
      }
      const currentTurnPlayer = room.players[room.turnIndex % room.players.length];
      if (currentTurnPlayer && currentTurnPlayer.id !== playerId) {
        throw new Error(`Es el turno de ${currentTurnPlayer.name}.`);
      }

      room.coopGuesses.push({
        word: cleanWord,
        evaluation,
        playerId: player.id,
        playerName: player.name,
      });
      room.coopKeyStates = mergeKeyStates(room.coopKeyStates, cleanWord, evaluation);

      if (won) {
        room.coopStatus = "won";
      } else if (room.coopGuesses.length >= room.maxAttempts) {
        room.coopStatus = "lost";
      } else {
        room.turnIndex = (room.turnIndex + 1) % room.players.length;
      }
    } else {
      if (player.status !== "playing") {
        throw new Error("Ya terminaste esta ronda.");
      }
      player.guesses.push({ word: cleanWord, evaluation });
      player.keyStates = mergeKeyStates(player.keyStates, cleanWord, evaluation);
      if (won) {
        player.status = "won";
        player.finishedAt = Date.now();
      } else if (player.guesses.length >= room.maxAttempts) {
        player.status = "lost";
        player.finishedAt = Date.now();
      }
    }

    room.updatedAt = Date.now();
    this.broadcast(roomCode);
    return this.serializeFor(room, playerId);
  }

  rematch(codeRaw, playerId) {
    const code = String(codeRaw || "").trim().toUpperCase();
    const room = this.rooms.get(code);
    if (!room) throw new Error("Sala no encontrada.");
    if (!room.players.some((p) => p.id === playerId)) {
      throw new Error("Jugador no pertenece a la sala.");
    }

    room.solution = getRandomWord(room.length, room.solution);
    room.round += 1;
    room.turnIndex = 0;
    room.coopGuesses = [];
    room.coopKeyStates = {};
    room.coopStatus = "playing";
    for (const p of room.players) {
      p.guesses = [];
      p.keyStates = {};
      p.status = "playing";
      p.finishedAt = null;
    }
    room.updatedAt = Date.now();
    this.broadcast(code);
    return this.serializeFor(room, playerId);
  }

  serializeFor(room, viewerId) {
    const viewer = room.players.find((p) => p.id === viewerId);
    const allVersusFinished =
      room.mode === "versus" && room.players.every((p) => p.status !== "playing");
    const revealSolution =
      room.mode === "coop"
        ? room.coopStatus !== "playing"
        : (viewer && viewer.status !== "playing") || allVersusFinished;

    const currentTurnPlayer =
      room.mode === "coop" && room.players.length > 0
        ? room.players[room.turnIndex % room.players.length]
        : null;

    return {
      code: room.code,
      mode: room.mode,
      length: room.length,
      maxAttempts: room.maxAttempts,
      round: room.round,
      solution: revealSolution ? room.solution : null,
      coopGuesses: room.mode === "coop" ? room.coopGuesses : [],
      coopKeyStates: room.mode === "coop" ? room.coopKeyStates : {},
      coopStatus: room.coopStatus,
      currentTurnPlayerId: currentTurnPlayer ? currentTurnPlayer.id : null,
      currentTurnPlayerName: currentTurnPlayer ? currentTurnPlayer.name : null,
      players: room.players.map((p) => ({
        id: p.id,
        name: p.name,
        attempts: room.mode === "coop" ? room.coopGuesses.length : p.guesses.length,
        status: room.mode === "coop" ? room.coopStatus : p.status,
        finishedAt: p.finishedAt,
        isSelf: p.id === viewerId,
      })),
      selfGuesses:
        room.mode === "coop"
          ? room.coopGuesses
          : viewer
            ? viewer.guesses
            : [],
      selfKeyStates:
        room.mode === "coop"
          ? room.coopKeyStates
          : viewer
            ? viewer.keyStates
            : {},
      selfStatus:
        room.mode === "coop"
          ? room.coopStatus
          : viewer
            ? viewer.status
            : "playing",
    };
  }

  addListener(codeRaw, res, playerId) {
    const code = String(codeRaw || "").trim().toUpperCase();
    if (!this.rooms.has(code)) return false;
    if (!this.listeners.has(code)) this.listeners.set(code, new Set());
    const entry = { res, playerId };
    this.listeners.get(code).add(entry);

    const initial = this.serializeFor(this.rooms.get(code), playerId);
    res.write(`data: ${JSON.stringify(initial)}\n\n`);

    res.on("close", () => {
      this.listeners.get(code)?.delete(entry);
    });
    return true;
  }

  broadcast(code) {
    const subs = this.listeners.get(code);
    const room = this.rooms.get(code);
    if (!subs || !room) return;
    for (const entry of subs) {
      try {
        const payload = this.serializeFor(room, entry.playerId);
        entry.res.write(`data: ${JSON.stringify(payload)}\n\n`);
      } catch {
        subs.delete(entry);
      }
    }
  }
}
