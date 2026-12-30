const CACHE_STORAGE_KEY = 'selectonTranslationCacheV1';
const PERSIST_DEBOUNCE_MS = 2000;

let wasmExports = null;
let wasmInitPromise = null;
let cacheHydrated = false;
let cacheHydratePromise = null;
let persistTimer = null;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function unpackPtrLen(packedBigInt) {
  const ptr = Number((packedBigInt >> 32n) & 0xffffffffn);
  const len = Number(packedBigInt & 0xffffffffn);
  return { ptr, len };
}

function callWasmRawString(fn, payload) {
  const exports = wasmExports;
  if (!exports) return null;

  let outPacked;
  if (payload === undefined) {
    outPacked = fn();
  } else {
    const encoded = textEncoder.encode(
      typeof payload === 'string' ? payload : JSON.stringify(payload)
    );
    const inLen = encoded.length || 1;
    const inPtr = exports.alloc(inLen);
    const memIn = new Uint8Array(exports.memory.buffer, inPtr, encoded.length);
    memIn.set(encoded);
    try {
      outPacked = fn(inPtr, encoded.length);
    } finally {
      exports.dealloc(inPtr, inLen);
    }
  }

  const { ptr: outPtr, len: outLen } = unpackPtrLen(outPacked);
  if (!outPtr || outLen === 0) {
    return null;
  }
  const memOut = new Uint8Array(exports.memory.buffer, outPtr, outLen);
  const text = textDecoder.decode(memOut);
  exports.free_result(outPtr, outLen);
  return text;
}

function callWasmJson(fn, payload) {
  const jsonText = callWasmRawString(fn, payload);
  if (jsonText === null) return null;
  try {
    return JSON.parse(jsonText);
  } catch (e) {
    return jsonText;
  }
}

export async function initWasm() {
  if (wasmExports) return wasmExports;
  if (wasmInitPromise) return wasmInitPromise;

  wasmInitPromise = (async () => {
    const url = chrome.runtime.getURL('wasm/selecton_core.wasm');
    let instance;
    try {
      if (WebAssembly.instantiateStreaming) {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        ({ instance } = await WebAssembly.instantiateStreaming(res, {}));
      } else {
        throw new Error('instantiateStreaming unavailable');
      }
    } catch (_) {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Failed to fetch WASM: ${res.status}`);
      const buf = await res.arrayBuffer();
      ({ instance } = await WebAssembly.instantiate(buf, {}));
    }
    wasmExports = instance.exports;
    return wasmExports;
  })();

  try {
    return await wasmInitPromise;
  } catch (err) {
    wasmInitPromise = null;
    throw err;
  }
}

export async function ensureCacheHydrated() {
  await initWasm();
  if (cacheHydrated) return;
  if (cacheHydratePromise) return cacheHydratePromise;

  cacheHydratePromise = new Promise((resolve) => {
    chrome.storage.local.get([CACHE_STORAGE_KEY], (data) => {
      try {
        const raw = data && data[CACHE_STORAGE_KEY];
        if (raw && typeof raw === 'string') {
          callWasmJson(wasmExports.wasm_cache_import, raw);
        } else if (Array.isArray(raw)) {
          callWasmJson(wasmExports.wasm_cache_import, JSON.stringify(raw));
        }
      } catch (e) {
        // Ignore corrupt cache and start clean
      }
      cacheHydrated = true;
      resolve();
    });
  });

  return cacheHydratePromise;
}

function scheduleCachePersist() {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    if (!wasmExports) return;
    try {
      // Read raw JSON directly from WASM — avoids redundant JSON.parse + JSON.stringify
      const rawJson = callWasmRawString(wasmExports.wasm_cache_export);
      if (rawJson !== null && rawJson !== undefined) {
        chrome.storage.local.set({ [CACHE_STORAGE_KEY]: rawJson });
      }
    } catch (e) {
      // Non-fatal
    }
  }, PERSIST_DEBOUNCE_MS);
}

export async function wasmAnalyzeAndConvert(payload) {
  await initWasm();
  return callWasmJson(wasmExports.wasm_analyze_and_convert, payload);
}

export async function wasmCacheGet(kind, text, targetLang, allowFuzzy = false) {
  await ensureCacheHydrated();
  return callWasmJson(wasmExports.wasm_cache_get, {
    kind,
    text,
    targetLang,
    nowMs: Date.now(),
    allowFuzzy,
  });
}

export async function wasmCachePut(kind, text, targetLang, entry, maxEntries = 2000) {
  await ensureCacheHydrated();
  const res = callWasmJson(wasmExports.wasm_cache_put, {
    kind,
    text,
    targetLang,
    entry: {
      ...entry,
      timestampMs: entry.timestampMs || Date.now(),
    },
    maxEntries,
  });
  scheduleCachePersist();
  return res;
}

export async function wasmCacheStats() {
  await ensureCacheHydrated();
  return callWasmJson(wasmExports.wasm_cache_stats);
}

export async function wasmCacheClear() {
  await ensureCacheHydrated();
  const res = callWasmJson(wasmExports.wasm_cache_clear);
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  await new Promise((resolve) => {
    chrome.storage.local.remove([CACHE_STORAGE_KEY], resolve);
  });
  return res;
}

export async function wasmStripHtml(html) {
  await initWasm();
  const res = callWasmJson(wasmExports.wasm_strip_html, { html: String(html || '') });
  return res && typeof res.text === 'string' ? res.text : String(html || '');
}

export async function wasmExtractIdWiktionary(extract) {
  await initWasm();
  const res = callWasmJson(wasmExports.wasm_extract_id_wiktionary, {
    extract: String(extract || ''),
  });
  return res && Array.isArray(res.definitions) ? res.definitions : [];
}

export async function wasmDictQueryKeys(text) {
  await initWasm();
  return callWasmJson(wasmExports.wasm_dict_query_keys, { text: String(text || '') });
}

export async function wasmParseDictResponse(req) {
  await initWasm();
  const res = callWasmJson(wasmExports.wasm_parse_dict_response, req);
  return res && res.ok && res.dictionary ? res.dictionary : null;
}

export async function wasmDictPreflight(req) {
  await ensureCacheHydrated();
  return callWasmJson(wasmExports.wasm_dict_preflight, {
    text: String((req && req.text) || ''),
    targetLang: String((req && req.targetLang) || ''),
    nowMs: (req && req.nowMs) || Date.now(),
    cacheEnabled: req && req.cacheEnabled !== false,
    providers: Array.isArray(req && req.providers) ? req.providers : [],
    translationProviders: Array.isArray(req && req.translationProviders) ? req.translationProviders : [],
  });
}

export async function wasmCleanAiResponse(text) {
  await initWasm();
  const res = callWasmJson(wasmExports.wasm_clean_ai_response, { text: String(text || '') });
  return res && typeof res.text === 'string' ? res.text : String(text || '');
}

export async function wasmMatchHeadword(query, dictWord) {
  await initWasm();
  const res = callWasmJson(wasmExports.wasm_match_headword, {
    query: String(query || ''),
    dictWord: String(dictWord || ''),
  });
  return Boolean(res && res.close);
}

export async function wasmParseTranslationResponse(req) {
  await initWasm();
  const res = callWasmJson(wasmExports.wasm_parse_translation_response, req);
  return res && res.ok ? res : null;
}

export async function wasmMissPut(providerKey, normTerm) {
  await initWasm();
  return callWasmJson(wasmExports.wasm_miss_put, {
    providerKey: String(providerKey || ''),
    normTerm: String(normTerm || ''),
    nowMs: Date.now(),
  });
}

export async function wasmMissClear() {
  await initWasm();
  return callWasmJson(wasmExports.wasm_miss_clear);
}
