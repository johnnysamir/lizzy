import test from "node:test";
import assert from "node:assert/strict";

import { DICTIONARY, SOLUTIONS, normalizeSpanishWord } from "../public/js/words-es.js";
import { buildWordHint, parseRaeMeanings, parseWiktionaryExtract } from "../public/js/word-info.js";
import {
  SUPPORTED_LENGTHS,
  decodeChallenge,
  encodeChallenge,
  evaluateGuess,
  getDailyWord,
  isValidDictionaryWord,
  maxAttemptsForLength,
  mergeKeyStates,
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
