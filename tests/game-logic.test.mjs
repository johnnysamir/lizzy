import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { DICTIONARY, SOLUTIONS, normalizeSpanishWord } from "../public/js/words-es.js";
import { buildWordHint, parseRaeMeanings, parseWiktionaryExtract } from "../public/js/word-info.js";
import { RoomManager } from "../rooms.js";
import { UserStore, calculatePoints, getWeekStartKey } from "../store.js";
import { getWeekRange } from "../db.js";
import { loadEnvFile } from "../env.js";
import {
  SUPPORTED_LENGTHS,
  decodeChallenge,
  encodeChallenge,
  evaluateGuess,
  formatCountdown,
  getDailyWord,
  isValidDictionaryWord,
  maxAttemptsForLength,
  mergeKeyStates,
  validateHardMode,
} from "../public/js/game-core.js";

test("diccionarios tienen palabras válidas para longitudes 4..8", () => {
  for (const len of SUPPORTED_LENGTHS) {
    assert.ok(SOLUTIONS[len].length >= 100, `Longitud ${len} debe tener al menos 100 palabras`);
    for (const w of SOLUTIONS[len]) {
      assert.equal(w.length, len);
      assert.match(w, /^[A-ZÑ]+$/);
      assert.ok(DICTIONARY[len].has(w));
    }
  }
});

test("normalización conserva Ñ y elimina diacríticos", () => {
  assert.equal(normalizeSpanishWord("ñandú"), "ÑANDU");
  assert.equal(normalizeSpanishWord("árbol"), "ARBOL");
  assert.equal(normalizeSpanishWord("pingüino"), "PINGUINO");
});

test("evaluateGuess maneja letras repetidas correctamente", () => {
  // Solución: CASAS (2 A, 2 S)
  assert.deepEqual(evaluateGuess("SALAS", "CASAS"), [
    "present", // S en col 0 (S solo en col 2 y 4)
    "correct", // A en col 1
    "absent",  // L no existe
    "correct", // A en col 3
    "correct", // S en col 4
  ]);

  // Letra repetida en intento cuando solo hay una en solución
  assert.deepEqual(evaluateGuess("MAMAS", "MESAS"), [
    "correct", // M
    "absent",  // A (la única A está en col 3)
    "absent",  // M extra
    "correct", // A
    "correct", // S
  ]);
});

test("mergeKeyStates respeta prioridad correct > present > absent", () => {
  let states = mergeKeyStates({}, "CASAS", ["absent", "present", "absent", "absent", "correct"]);
  assert.equal(states.A, "present");
  assert.equal(states.S, "correct");
  states = mergeKeyStates(states, "SAUCE", ["absent", "correct", "absent", "absent", "absent"]);
  assert.equal(states.S, "correct");
  assert.equal(states.A, "correct");
});

test("getDailyWord es determinista por fecha y longitud", () => {
  for (const len of SUPPORTED_LENGTHS) {
    const w1 = getDailyWord(len, "2026-12-11");
    const w2 = getDailyWord(len, "2026-12-11");
    assert.equal(w1, w2);
    assert.equal(w1.length, len);
    assert.ok(isValidDictionaryWord(w1, len));
  }
});

test("maxAttemptsForLength asigna 6 para 4-6 y 7 para 7-8", () => {
  assert.equal(maxAttemptsForLength(4), 6);
  assert.equal(maxAttemptsForLength(5), 6);
  assert.equal(maxAttemptsForLength(6), 6);
  assert.equal(maxAttemptsForLength(7), 7);
  assert.equal(maxAttemptsForLength(8), 7);
});

test("encodeChallenge y decodeChallenge preservan Ñ, pista y autor", () => {
  const token = encodeChallenge({ word: "españa", hint: "País europeo", author: "Johnny" });
  const decoded = decodeChallenge(token);
  assert.deepEqual(decoded, {
    word: "ESPAÑA",
    hint: "País europeo",
    author: "Johnny",
  });
  assert.equal(decodeChallenge("invalid-token-@@@"), null);
});

test("parseWiktionaryExtract extrae definiciones, sinónimos y antónimos del bloque Español", () => {
  const sample = `
== Inglés ==
1
Ignore this section.

== Español ==
==== Adjetivo ====
1
Que siente alegría o satisfacción.
Sinónimos: alegre, contento, dichoso.
Antónimos: triste, infeliz.
2
Afortunado o propicio.
Sinónimo: venturoso.
`;
  const parsed = parseWiktionaryExtract(sample);
  assert.deepEqual(parsed.definitions, [
    "Que siente alegría o satisfacción.",
    "Afortunado o propicio.",
  ]);
  assert.deepEqual(parsed.synonyms, ["alegre", "contento", "dichoso", "venturoso"]);
  assert.deepEqual(parsed.antonyms, ["triste", "infeliz"]);
});

test("diccionario acepta palabras comunes como SALUDO, CASAS, TIEMPO, ESPAÑA", () => {
  assert.equal(isValidDictionaryWord("CASA", 4), true);
  assert.equal(isValidDictionaryWord("CASAS", 5), true);
  assert.equal(isValidDictionaryWord("CAMPO", 5), true);
  assert.equal(isValidDictionaryWord("SALUDO", 6), true);
  assert.equal(isValidDictionaryWord("TIEMPO", 6), true);
  assert.equal(isValidDictionaryWord("ESPAÑA", 6), true);
  assert.equal(isValidDictionaryWord("VENTANA", 7), true);
  assert.equal(isValidDictionaryWord("AVENTURA", 8), true);
});

test("buildWordHint enmascara la palabra objetivo y hace fallback seguro", () => {
  const hint1 = buildWordHint("ARBOL", {
    definitions: ["Un árbol es una planta de tronco leñoso."],
    english: "tree",
  });
  assert.equal(hint1, "Pista: Un _____ es una planta de tronco leñoso. (Inglés: tree)");

  const hint2 = buildWordHint("CAMPO", { definitions: [], english: "" });
  assert.equal(hint2, 'Pista: empieza por "C" y termina en "O"');
});

test("parseRaeMeanings extrae hasta 2 definiciones limpias desde la respuesta de la RAE", () => {
  const sampleRae = {
    data: {
      word: "saludo",
      meanings: [
        {
          lemma: "saludo",
          senses: [
            { raw: "1. m. Acción y efecto de saludar." },
            { raw: "2. m. Expresión cortés al encontrarse." },
            { raw: "3. m. Tercera acepción omitida." },
          ],
        },
      ],
    },
  };
  assert.deepEqual(parseRaeMeanings(sampleRae), [
    "1. m. Acción y efecto de saludar.",
    "2. m. Expresión cortés al encontrarse.",
  ]);
  assert.deepEqual(parseRaeMeanings(null), []);
});

test("validateHardMode exige mantener letras correctas y presentes", () => {
  const prev = [
    { word: "CARRO", evaluation: ["correct", "present", "absent", "absent", "absent"] },
  ];
  assert.match(validateHardMode("MESAS", prev), /posición 1 debe ser "C"/);
  assert.match(validateHardMode("CONOS", prev), /incluir la letra "A"/);
  assert.equal(validateHardMode("CASAS", prev), null);
});

test("formatCountdown formatea milisegundos en HH:MM:SS", () => {
  assert.equal(formatCountdown(3661000), "01:01:01");
  assert.equal(formatCountdown(0), "00:00:00");
});

test("RoomManager soporta modo competitivo (versus) y cooperativo (coop) con revancha", () => {
  const rm = new RoomManager();
  // Modo competitivo
  const { room: r1, playerId: p1 } = rm.createRoom({ mode: "versus", length: 5, hostName: "Ana" });
  const { playerId: p2 } = rm.joinRoom(r1.code, "Luis");
  assert.equal(r1.solution, null);

  const internal = rm.rooms.get(r1.code);
  internal.solution = "CAMPO";

  const after1 = rm.submitGuess({ code: r1.code, playerId: p1, word: "CASAS" });
  assert.equal(after1.selfGuesses.length, 1);
  assert.equal(after1.players.find((p) => p.id === p2).attempts, 0);

  const won1 = rm.submitGuess({ code: r1.code, playerId: p1, word: "CAMPO" });
  assert.equal(won1.selfStatus, "won");
  assert.equal(won1.solution, "CAMPO");

  // Modo cooperativo por turnos
  const { room: rc, playerId: c1 } = rm.createRoom({ mode: "coop", length: 5, hostName: "Sol" });
  const { playerId: c2 } = rm.joinRoom(rc.code, "Mar");
  rm.rooms.get(rc.code).solution = "MONTE";

  assert.throws(() => rm.submitGuess({ code: rc.code, playerId: c2, word: "CASAS" }), /turno de Sol/);
  const coopAfter1 = rm.submitGuess({ code: rc.code, playerId: c1, word: "CASAS" });
  assert.equal(coopAfter1.coopGuesses.length, 1);
  assert.equal(coopAfter1.currentTurnPlayerId, c2);

  const coopWon = rm.submitGuess({ code: rc.code, playerId: c2, word: "MONTE" });
  assert.equal(coopWon.coopStatus, "won");
  assert.equal(coopWon.solution, "MONTE");

  const rematch = rm.rematch(rc.code, c1);
  assert.equal(rematch.round, 2);
  assert.equal(rematch.coopGuesses.length, 0);
  assert.equal(rematch.coopStatus, "playing");
  assert.equal(rematch.roundHistory.length, 1);
  assert.equal(rematch.roundHistory[0].word, "MONTE");
  assert.deepEqual(rematch.roundHistory[0].winnerNames, ["Mar"]);

  // Límite de rondas (maxRounds = 3)
  const { room: limited, playerId: l1 } = rm.createRoom({ mode: "versus", length: 5, maxRounds: 3, hostName: "Leo" });
  assert.equal(limited.maxRounds, 3);
  for (let r = 1; r <= 3; r++) {
    rm.rooms.get(limited.code).solution = "CAMPO";
    const done = rm.submitGuess({ code: limited.code, playerId: l1, word: "CAMPO" });
    if (r < 3) {
      assert.equal(done.seriesFinished, false);
      rm.rematch(limited.code, l1);
    } else {
      assert.equal(done.seriesFinished, true);
      assert.throws(() => rm.rematch(limited.code, l1), /límite de 3 palabras/);
      const reset = rm.rematch(limited.code, l1, { newSeries: true });
      assert.equal(reset.round, 1);
      assert.equal(reset.roundHistory.length, 0);
    }
  }
});

test("calculatePoints asigna 6..1 puntos según intento y 0 en derrota", () => {
  assert.equal(calculatePoints(1, true), 6);
  assert.equal(calculatePoints(2, true), 5);
  assert.equal(calculatePoints(3, true), 4);
  assert.equal(calculatePoints(4, true), 3);
  assert.equal(calculatePoints(5, true), 2);
  assert.equal(calculatePoints(6, true), 1);
  assert.equal(calculatePoints(7, true), 1);
  assert.equal(calculatePoints(4, false), 0);
});

test("getWeekStartKey inicia las semanas los lunes", () => {
  // 2026-12-14 es lunes; 2026-12-17 es jueves; 2026-12-20 es domingo
  assert.equal(getWeekStartKey(new Date(2026, 11, 14)), "2026-12-14");
  assert.equal(getWeekStartKey(new Date(2026, 11, 17)), "2026-12-14");
  assert.equal(getWeekStartKey(new Date(2026, 11, 20)), "2026-12-14");
  // 2026-12-21 es el lunes siguiente
  assert.equal(getWeekStartKey(new Date(2026, 11, 21)), "2026-12-21");
});

test("UserStore registra, autentica, acumula puntos semanales/totales y ordena ranking", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lizzy-store-"));
  const store = new UserStore(path.join(tmpDir, "users.json"));

  const ana = store.register("Ana", "1234");
  assert.throws(() => store.register("ana", "9999"), /ya existe/);
  assert.throws(() => store.login("Ana", "wrong"), /incorrectos/);
  assert.equal(store.login("Ana", "1234").user.username, "Ana");

  const luis = store.register("Luis", "abcd");
  const thursday = new Date(2026, 11, 17);
  const nextMonday = new Date(2026, 11, 21);

  store.recordGame(ana.token, { attempts: 1, won: true }, thursday); // +6
  store.recordGame(ana.token, { attempts: 6, won: false }, thursday); // +0
  store.recordGame(luis.token, { attempts: 3, won: true }, thursday); // +4
  store.recordGame(luis.token, { attempts: 2, won: true }, nextMonday); // +5 nueva semana

  const lbWeek2 = store.getLeaderboard(nextMonday);
  assert.equal(lbWeek2.weekStart, "2026-12-21");
  assert.equal(lbWeek2.players[0].username, "Luis");
  assert.equal(lbWeek2.players[0].week.points, 5);
  assert.equal(lbWeek2.players[0].total.points, 9);
  assert.equal(lbWeek2.players[0].total.played, 2);
  assert.equal(lbWeek2.players[0].total.won, 2);
  assert.equal(lbWeek2.players[1].username, "Ana");
  assert.equal(lbWeek2.players[1].week.points, 0);
  assert.equal(lbWeek2.players[1].total.points, 6);
  assert.equal(lbWeek2.players[1].total.lost, 1);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("getWeekRange devuelve lunes a domingo exactos", () => {
  const range = getWeekRange(new Date(2026, 11, 17)); // Jueves
  assert.deepEqual(range, { weekStart: "2026-12-14", weekEnd: "2026-12-20" });
});

test("loadEnvFile carga claves desde archivo .env sin sobrescribir existentes", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lizzy-env-"));
  const envPath = path.join(tmpDir, ".env");
  fs.writeFileSync(envPath, "LIZZY_TEST_A=hello\n# comment\nLIZZY_TEST_B='world'\n", "utf8");
  process.env.LIZZY_TEST_A = "preset";
  delete process.env.LIZZY_TEST_B;
  loadEnvFile(envPath);
  assert.equal(process.env.LIZZY_TEST_A, "preset");
  assert.equal(process.env.LIZZY_TEST_B, "world");
  delete process.env.LIZZY_TEST_A;
  delete process.env.LIZZY_TEST_B;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
