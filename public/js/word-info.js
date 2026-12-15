/**
 * Consulta definición, sinónimos, antónimos (Wikcionario ES)
 * y traducción al inglés (MyMemory) para la palabra de Lizzy.
 */

import { DICTIONARY, normalizeSpanishWord } from "./words-es.js";

const insightsCache = new Map();
const raeRecordCache = new Map();

function extractSpanishSection(text) {
  if (!text) return "";
  const startMatch = text.match(/==\s*Español\s*==/i);
  if (!startMatch) return text;
  const afterStart = text.slice(startMatch.index + startMatch[0].length);
  const nextLang = afterStart.match(/\n==\s*[^=\n]+\s*==\s*\n/);
  return nextLang ? afterStart.slice(0, nextLang.index) : afterStart;
}

function splitTerms(raw) {
  return raw
    .replace(/\.$/, "")
    .split(/[,;]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !s.includes("("));
}

export function parseWiktionaryExtract(extract) {
  const section = extractSpanishSection(extract);
  const lines = section.split(/\r?\n/);

  const definitions = [];
  const synonyms = [];
  const antonyms = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    // Definición numerada: línea "1" seguida de la descripción
    if (/^\d{1,2}$/.test(line) && i + 1 < lines.length) {
      const next = lines[i + 1].trim();
      if (
        next &&
        !next.startsWith("=") &&
        !/^(Sinónimo|Antónimo|Ejemplo|Uso|Hipónimo|Hiperónimo|Derivado)/i.test(next) &&
        definitions.length < 2
      ) {
        definitions.push(next);
      }
    }

    const synMatch = line.match(/^Sinónimos?:\s*(.+)$/i);
    if (synMatch) {
      for (const term of splitTerms(synMatch[1])) {
        if (!synonyms.includes(term) && synonyms.length < 6) synonyms.push(term);
      }
    }

    const antMatch = line.match(/^Antónimos?:\s*(.+)$/i);
    if (antMatch) {
      for (const term of splitTerms(antMatch[1])) {
        if (!antonyms.includes(term) && antonyms.length < 6) antonyms.push(term);
      }
    }
  }

  return { definitions, synonyms, antonyms };
}

async function fetchJsonWithTimeout(url, timeoutMs = 6000, allowNonOk = false) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok && !allowNonOk) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWiktionaryWord(lowerWord) {
  const baseUrl =
    `https://es.wiktionary.org/w/api.php?action=query&titles=${encodeURIComponent(lowerWord)}` +
    `&prop=extracts&explaintext=1&format=json&origin=*`;
  const data = await fetchJsonWithTimeout(baseUrl);
  const pages = data?.query?.pages ? Object.values(data.query.pages) : [];
  let page = pages[0];

  if (!page || page.missing !== undefined || !page.extract) {
    // Buscar variante con tilde si la palabra venía sin acentos (ej. arbol -> árbol)
    const searchUrl =
      `https://es.wiktionary.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(lowerWord)}` +
      `&srlimit=1&format=json&origin=*`;
    const searchData = await fetchJsonWithTimeout(searchUrl);
    const bestTitle = searchData?.query?.search?.[0]?.title;
    if (bestTitle && bestTitle.toLowerCase() !== lowerWord) {
      const retryUrl =
        `https://es.wiktionary.org/w/api.php?action=query&titles=${encodeURIComponent(bestTitle)}` +
        `&prop=extracts&explaintext=1&format=json&origin=*`;
      const retryData = await fetchJsonWithTimeout(retryUrl);
      const retryPages = retryData?.query?.pages ? Object.values(retryData.query.pages) : [];
      page = retryPages[0];
    }
  }

  if (!page || !page.extract) {
    return { lemma: lowerWord, definitions: [], synonyms: [], antonyms: [] };
  }

  return {
    lemma: page.title || lowerWord,
    ...parseWiktionaryExtract(page.extract),
  };
}

async function fetchEnglishTranslation(lowerWord) {
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(lowerWord)}&langpair=es|en`;
  const data = await fetchJsonWithTimeout(url);
  const translated = data?.responseData?.translatedText;
  if (
    !translated ||
    data?.quotaFinished ||
    /MYMEMORY WARNING/i.test(translated) ||
    translated.toLowerCase() === lowerWord
  ) {
    return "";
  }
  return translated;
}

export function parseRaeMeanings(raeData) {
  const meanings = raeData?.data?.meanings;
  if (!Array.isArray(meanings)) return [];
  const defs = [];
  for (const m of meanings) {
    const senses = Array.isArray(m?.senses) ? m.senses : [];
    for (const s of senses) {
      const raw = String(s?.raw || s?.description || "").trim();
      if (raw && defs.length < 2) {
        defs.push(raw);
      }
    }
    if (defs.length >= 2) break;
  }
  return defs;
}

export async function fetchRaeRecord(wordUpper) {
  const clean = normalizeSpanishWord(wordUpper);
  if (!clean) return null;
  if (raeRecordCache.has(clean)) return raeRecordCache.get(clean);

  const lower = clean.toLowerCase();
  let data = await fetchJsonWithTimeout(`api/rae/${encodeURIComponent(lower)}`, 4000, true);

  if (!data?.data?.word) {
    const suggestions = Array.isArray(data?.suggestions) ? data.suggestions : [];
    const exactAccented = suggestions.find((s) => normalizeSpanishWord(s) === clean);
    if (exactAccented) {
      data = await fetchJsonWithTimeout(`api/rae/${encodeURIComponent(exactAccented)}`, 4000, true);
    }
  }

  if (data?.data?.word) {
    const record = {
      exists: true,
      lemma: data.data.word,
      definitions: parseRaeMeanings(data),
    };
    raeRecordCache.set(clean, record);
    DICTIONARY[clean.length]?.add(clean);
    return record;
  }

  const missing = { exists: false, lemma: lower, definitions: [] };
  raeRecordCache.set(clean, missing);
  return missing;
}

export async function fetchWordInsights(wordUpper) {
  const key = String(wordUpper || "").trim().toUpperCase();
  if (!key) return null;
  if (insightsCache.has(key)) return insightsCache.get(key);

  const lower = key.toLowerCase();
  const [wiki, english] = await Promise.all([
    fetchWiktionaryWord(lower),
    fetchEnglishTranslation(lower),
  ]);

  let definitions = wiki.definitions;
  let lemma = wiki.lemma;
  if (definitions.length === 0) {
    const rae = await fetchRaeRecord(key);
    if (rae?.exists && rae.definitions.length > 0) {
      definitions = rae.definitions;
      lemma = rae.lemma || lemma;
    }
  }

  const result = {
    word: key,
    lemma,
    definitions,
    synonyms: wiki.synonyms,
    antonyms: wiki.antonyms,
    english,
  };
  insightsCache.set(key, result);
  return result;
}

export async function verifyWordInRae(wordUpper) {
  const record = await fetchRaeRecord(wordUpper);
  return Boolean(record?.exists);
}

export function buildWordHint(wordUpper, info) {
  const clean = normalizeSpanishWord(wordUpper);
  if (!clean) return "";

  const maskTarget = (text) => {
    // Enmascara apariciones exactas o sin acentos de la palabra objetivo en la definición
    return text.replace(/[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+/g, (tok) =>
      normalizeSpanishWord(tok) === clean ? "_____" : tok
    );
  };

  if (info?.definitions?.length > 0) {
    const def = maskTarget(info.definitions[0]);
    if (info.english && normalizeSpanishWord(info.english) !== clean) {
      return `Pista: ${def} (Inglés: ${info.english})`;
    }
    return `Pista: ${def}`;
  }

  if (info?.english && normalizeSpanishWord(info.english) !== clean) {
    return `Pista: empieza por "${clean[0]}" · En inglés: "${info.english}"`;
  }

  return `Pista: empieza por "${clean[0]}" y termina en "${clean[clean.length - 1]}"`;
}
