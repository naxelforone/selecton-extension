import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import initSqlJs from 'sql.js';
import {
  DEFAULT_DICTIONARY_PROVIDERS,
  parseOxfordLanguagesResponse,
  parseCustomProviderResponse,
  resolveProviderOrder,
  buildCustomProviderRequest,
  getProviderShortLabel,
  raceProvidersByPriority,
} from '../src/background/dict-providers.js';
import {
  DEFAULT_TRANSLATION_PROVIDERS,
  isCloseHeadwordMatch,
  resolveTranslationProviders,
  getTranslationProviderLabel,
  mapDeepLTarget,
  buildDeepLRequest,
} from '../src/background/translate-providers.js';
import {
  AI_DEFAULT_MODELS,
  resolveAiExplainLanguage,
  resolveAiExplainProvider,
  resolveAiExplainProviderChain,
  buildAiExplainPrompt,
  cleanAiResponse,
  hashContextSnippet,
} from '../src/background/ai-explain.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const distDir = path.join(root, 'dist');

// 1. Validate dist/manifest.json (MV3 Brave/Chrome compliance)
const manifestPath = path.join(distDir, 'manifest.json');
assert.ok(fs.existsSync(manifestPath), 'dist/manifest.json missing');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
assert.equal(manifest.manifest_version, 3, 'manifest_version must be 3');
assert.equal(manifest.background?.service_worker, 'background.js', 'service_worker missing');
assert.equal(manifest.background?.scripts, undefined, 'background.scripts must be stripped for Brave/Chrome');
assert.equal(manifest.browser_specific_settings, undefined, 'browser_specific_settings must be stripped for Brave/Chrome');
assert.equal(manifest.content_scripts?.[0]?.run_at, 'document_idle', 'run_at must be document_idle');
assert.ok(
  manifest.content_security_policy?.extension_pages?.includes("'wasm-unsafe-eval'"),
  "CSP must include 'wasm-unsafe-eval'"
);
console.log('✓ manifest.json MV3 Brave validation passed');

// 2. Validate English UI locale (UI intentionally kept in English per user preference)
const enMsg = JSON.parse(fs.readFileSync(path.join(distDir, '_locales/en/messages.json'), 'utf8'));
assert.ok(Object.keys(enMsg).length > 100, 'en locale must be populated');
assert.equal(manifest.default_locale, 'en', 'default_locale must be en');
assert.ok(!fs.existsSync(path.join(distDir, '_locales/id')), 'dist/_locales/id must not exist so UI stays English');
console.log(`✓ English UI locale validated (${Object.keys(enMsg).length} keys, no id UI override)`);

// 3. Validate dist/content.js and dist/background.js safety checks
const contentJs = fs.readFileSync(path.join(distDir, 'content.js'), 'utf8');
const backgroundJs = fs.readFileSync(path.join(distDir, 'background.js'), 'utf8');
assert.ok(!contentJs.includes('new Function('), 'content.js must NOT contain unsafe new Function(');
assert.ok(!contentJs.includes('ctrlSpaceAutoTranslate'), 'content.js must replace ctrlSpaceAutoTranslate with tabKeyAutoTranslate');
assert.ok(contentJs.includes('tabKeyAutoTranslate'), 'content.js must include tabKeyAutoTranslate');
assert.ok(contentJs.includes('displayTranslateImmediately'), 'content.js must include displayTranslateImmediately');
assert.ok(contentJs.includes('selecton-link-trigger'), 'content.js must decouple popup panel from <a> link');
const indexCss = fs.readFileSync(path.join(distDir, 'index.css'), 'utf8');
assert.ok(indexCss.includes('Segoe UI Variable'), 'index.css must use native Segoe UI Variable font stack');
assert.ok(!backgroundJs.includes('window.open('), 'background.js must NOT contain window.open(');
console.log('✓ Security checks passed (no new Function in content.js, no window.open in background.js)');

// 4. Load and test dist/wasm/selecton_core.wasm directly
const wasmPath = path.join(distDir, 'wasm/selecton_core.wasm');
assert.ok(fs.existsSync(wasmPath), 'dist/wasm/selecton_core.wasm missing');
const wasmBytes = fs.readFileSync(wasmPath);
assert.ok(wasmBytes.length < 380 * 1024, `WASM too large: ${wasmBytes.length} bytes`);
const { instance } = await WebAssembly.instantiate(wasmBytes, {});
const ex = instance.exports;
const enc = new TextEncoder();
const dec = new TextDecoder();

function callWasm(fn, payload) {
  let outPacked;
  if (payload === undefined) {
    outPacked = fn();
  } else {
    const bytes = enc.encode(typeof payload === 'string' ? payload : JSON.stringify(payload));
    const ptr = ex.alloc(bytes.length || 1);
    new Uint8Array(ex.memory.buffer, ptr, bytes.length).set(bytes);
    outPacked = fn(ptr, bytes.length);
    ex.dealloc(ptr, bytes.length || 1);
  }
  const outPtr = Number((outPacked >> 32n) & 0xffffffffn);
  const outLen = Number(outPacked & 0xffffffffn);
  const text = dec.decode(new Uint8Array(ex.memory.buffer, outPtr, outLen));
  ex.free_result(outPtr, outLen);
  return JSON.parse(text);
}

const rates = {
  USD: 1.0,
  EUR: 0.92,
  GBP: 0.79,
  AUD: 1.53,
  RUB: 92.0,
  IDR: 15700.0,
};

function analyze(text, overrides = {}) {
  return callWasm(ex.wasm_analyze_and_convert, {
    text,
    preferredMetricsSystem: 'metric',
    bidirectionalUnits: true,
    convertCurrencies: true,
    convertMetrics: true,
    convertTime: true,
    performMath: true,
    primaryCurrency: 'IDR',
    secondaryCurrency: 'USD',
    rates,
    localTzOffsetMinutes: 420, // WIB UTC+7
    ...overrides,
  });
}

// Screenshot & test-page unit conversions
assert.equal(analyze('205lbs').unit.targetUnit, 'kg');
assert.ok(Math.abs(analyze('205lbs').unit.convertedValue - 92.99) < 0.05);
assert.equal(analyze('93kg').unit.targetUnit, 'lbs');
assert.ok(Math.abs(analyze('93kg').unit.convertedValue - 205.03) < 0.1);
assert.equal(analyze('102.2°F').unit.targetUnit, '°C');
assert.ok(Math.abs(analyze('102.2°F').unit.convertedValue - 39.0) < 0.05);
assert.equal(analyze('39°C').unit.targetUnit, '°F');
assert.ok(Math.abs(analyze('39°C').unit.convertedValue - 102.2) < 0.05);
assert.equal(analyze('-40°F').unit.convertedValue, -40);
assert.equal(analyze('62.14mph — 100km/h').unit.targetUnit, 'km/h');
assert.ok(Math.abs(analyze('62.14mph — 100km/h').unit.convertedValue - 100) < 0.05);
assert.equal(analyze('60 miles').unit.targetUnit, 'km');
assert.ok(Math.abs(analyze('60 miles').unit.convertedValue - 96.56) < 0.05);
assert.equal(analyze('2.5 gal').unit.targetUnit, 'L');
assert.equal(analyze('4 qt').unit.targetUnit, 'L');
assert.equal(analyze('3.79 L').unit.targetUnit, 'gal');
assert.equal(analyze(`5'10"`).unit.targetUnit, 'cm');
// Regression: bare "in" in prose must NOT match inches
assert.equal(analyze('2026 in review').unit, null);
assert.equal(analyze('3 in 1').unit, null);
assert.equal(analyze('12 in').unit.targetUnit, 'cm');

// Indonesian units
assert.equal(analyze('5 ons').unit.targetUnit, 'g');
assert.equal(analyze('5 ons').unit.convertedValue, 500);
assert.equal(analyze('10 inci').unit.targetUnit, 'cm');
assert.equal(analyze('10 inci').unit.convertedValue, 25.4);

// Currencies (including Indonesian formats & screenshot 7 fix)
assert.equal(analyze('71,52 AUD').currency.targetCurrency, 'IDR');
assert.equal(analyze('$71,52').currency.targetCurrency, 'IDR');
assert.ok(analyze('$71,52').currency.formattedAmount.includes('.'), 'IDR must use dot thousands separator');
assert.ok(!analyze('$71,52').currency.formattedAmount.includes(','), 'IDR formatted integer expected');
assert.ok(!analyze('$71,52').currency.formattedAmount.includes(' '), 'IDR must not use space separator');
assert.equal(analyze('$71,52', { primaryCurrency: 'USD', secondaryCurrency: '—' }).currency.targetCurrency, 'EUR');
assert.equal(analyze('248 dollars').currency.fromCurrency, 'USD');
assert.equal(analyze('248 dollars').currency.formattedAmount, '3.893.600');
assert.equal(analyze('205lbs').unit.formattedValue, '92,99');
assert.equal(analyze('3334,29 RUB').currency.fromCurrency, 'RUB');
assert.equal(analyze('2 million euros').currency.originalAmount, 2_000_000);
assert.equal(analyze('5,000.99 GBP').currency.originalAmount, 5000.99);
assert.equal(analyze('Rp 50.000,-').currency.targetCurrency, 'USD');
assert.equal(analyze('Rp 50.000,-').currency.originalAmount, 50_000);
assert.equal(analyze('Rp 150rb').currency.originalAmount, 150_000);
assert.equal(analyze('2,5 jt IDR').currency.originalAmount, 2_500_000);

// Time (WIB UTC+7)
assert.equal(analyze('10:00 UTC').time.converted, '17:00');
assert.equal(analyze('3:30 PM').time.converted, '15:30');
assert.equal(analyze('19:00', { preferredMetricsSystem: 'imperial' }).time.converted, '7:00 PM');

// Safe Math
assert.equal(analyze('(12 + 8) * 3 / 2').math.value, 30);
assert.equal(analyze('2^10').math.formatted, '1.024');
assert.equal(analyze('+628123456789').math, null);

// Classification
assert.equal(analyze('ephemeral').classification.isSingleWord, true);
assert.equal(analyze('ephemeral').classification.isLikelyIndonesian, false);
assert.equal(analyze('sementara').classification.isSingleWord, true);
assert.equal(analyze('sementara').classification.isLikelyIndonesian, true);
assert.equal(analyze('fana').classification.isLikelyIndonesian, true);

// Cache exact + Indonesian stem + export/import
callWasm(ex.wasm_cache_clear);
callWasm(ex.wasm_cache_put, {
  kind: 'translate',
  text: 'makan',
  targetLang: 'en',
  entry: { translation: 'eat', srcLang: 'id', provider: 'Google Translate', timestampMs: Date.now() },
  maxEntries: 2000,
});
const exactHit = callWasm(ex.wasm_cache_get, { kind: 'translate', text: 'MAKAN', targetLang: 'en', nowMs: Date.now(), allowFuzzy: true });
assert.equal(exactHit.hit, true);
assert.equal(exactHit.fuzzy, false);
assert.equal(exactHit.entry.translation, 'eat');

const stemHit = callWasm(ex.wasm_cache_get, { kind: 'translate', text: 'makannya', targetLang: 'en', nowMs: Date.now(), allowFuzzy: true });
assert.equal(stemHit.hit, true);
assert.equal(stemHit.fuzzy, true);
assert.equal(stemHit.entry.translation, 'eat');

// Punctuation-trimmed single-word cache hit
callWasm(ex.wasm_cache_put, {
  kind: 'translate',
  text: 'ephemeral',
  targetLang: 'id',
  entry: { translation: 'sementara', srcLang: 'en', provider: 'Google Translate', timestampMs: Date.now() },
  maxEntries: 2000,
});
const punctHit = callWasm(ex.wasm_cache_get, { kind: 'translate', text: 'ephemeral.', targetLang: 'id', nowMs: Date.now(), allowFuzzy: false });
assert.equal(punctHit.hit, true);
assert.equal(punctHit.fuzzy, false);
assert.equal(punctHit.entry.translation, 'sementara');

const exported = callWasm(ex.wasm_cache_export);
callWasm(ex.wasm_cache_clear);
assert.equal(callWasm(ex.wasm_cache_stats).entries, 0);
callWasm(ex.wasm_cache_import, JSON.stringify(exported));
assert.equal(callWasm(ex.wasm_cache_stats).entries, 2);

// HTML stripper & id.wiktionary KBBI extractor
const stripped = callWasm(ex.wasm_strip_html, { html: '<b>Hello</b> &amp; <i>world</i>&nbsp;!' });
assert.equal(stripped.text, 'Hello & world !');
const kbbi = callWasm(ex.wasm_extract_id_wiktionary, {
  extract: '\n== Bahasa Indonesia ==\n\ndapat rusak (hilang, mati); tidak kekal\n\n“fana” di Kamus Besar Bahasa Indonesia, edisi VI.\n\n== Bahasa Nias ==\n\nsenapan\n',
});
assert.equal(kbbi.definitions.length, 1);
assert.ok(kbbi.definitions[0].includes('tidak kekal'));

console.log(`✓ ALL WASM assertions passed! (${(wasmBytes.length / 1024).toFixed(2)} KB)`);

// 5. Verify wasm_dict_query_keys export
const qkPhrase = callWasm(ex.wasm_dict_query_keys, { text: '  Zero-Day. ' });
assert.equal(qkPhrase.norm, 'zero-day');
assert.equal(qkPhrase.compact, 'zeroday');
const qkSpace = callWasm(ex.wasm_dict_query_keys, { text: 'zero day' });
assert.equal(qkSpace.compact, 'zeroday');
const qkEnStem = callWasm(ex.wasm_dict_query_keys, { text: 'exploits' });
assert.ok(qkEnStem.stems.includes('exploit'), 'expected exploit stem for exploits');
const qkIdStem = callWasm(ex.wasm_dict_query_keys, { text: 'enkripsinya' });
assert.ok(qkIdStem.stems.includes('enkripsi'), 'expected enkripsi stem for enkripsinya');
console.log('✓ wasm_dict_query_keys normalization & stemming passed');

// 6. Verify SQLite assets & content.js isolation (no leaked binary/JSON bytes)
const sqlWasmPath = path.join(distDir, 'wasm/sql-wasm.wasm');
assert.ok(fs.existsSync(sqlWasmPath), 'dist/wasm/sql-wasm.wasm missing');
assert.ok(fs.statSync(sqlWasmPath).size > 100 * 1024, 'dist/wasm/sql-wasm.wasm looks unexpectedly small');

const sqlitePath = path.join(distDir, 'data/tech-dictionary.sqlite');
assert.ok(fs.existsSync(sqlitePath), 'dist/data/tech-dictionary.sqlite missing');
const sqliteBytes = fs.readFileSync(sqlitePath);
assert.equal(
  sqliteBytes.subarray(0, 16).toString('latin1'),
  'SQLite format 3\0',
  'dist/data/tech-dictionary.sqlite must start with SQLite format 3 header'
);

assert.ok(contentJs.includes('techDictionaryEnabled'), 'content.js must include techDictionaryEnabled');
assert.ok(contentJs.includes('selecton-dict-category'), 'content.js must include selecton-dict-category');
assert.ok(!contentJs.includes('SQLite format 3'), 'content.js must NOT contain leaked SQLite bytes');
assert.ok(!contentJs.includes('luapan penyangga'), 'content.js must NOT contain leaked dictionary JSON entries');
console.log('✓ SQLite assets and content.js isolation verified');

// 7. Open dist/data/tech-dictionary.sqlite with sql.js and verify schema, lookups, override priority & round-trip
const SQL = await initSqlJs();
const db = new SQL.Database(sqliteBytes);
db.run('PRAGMA foreign_keys = ON;');

const totalRows = db.exec('SELECT COUNT(*) FROM terms;')[0].values[0][0];
assert.ok(totalRows >= 150, `Expected >= 150 terms, got ${totalRows}`);

const catRows = db.exec('SELECT category, COUNT(*) FROM terms GROUP BY category;')[0].values;
const catMap = Object.fromEntries(catRows.map(([k, v]) => [k, v]));
for (const requiredCat of ['Computers', 'Programming', 'Security', 'Physics', 'Tech & AI']) {
  assert.ok((catMap[requiredCat] || 0) > 0, `Missing category in SQLite DB: ${requiredCat}`);
}

function sqlLookup(query) {
  const keys = callWasm(ex.wasm_dict_query_keys, { text: query });
  const runTier = (sql, params) => {
    const stmt = db.prepare(sql);
    stmt.bind(params);
    const out = stmt.step() ? stmt.getAsObject() : null;
    stmt.free();
    return out;
  };
  let row = runTier(
    `SELECT t.term, t.definition, t.category, t.is_user, 0 AS r FROM terms t WHERE t.term_norm = ?
     UNION ALL
     SELECT t.term, t.definition, t.category, t.is_user, 1 AS r FROM aliases a JOIN terms t ON t.id = a.term_id WHERE a.alias_norm = ?
     ORDER BY is_user DESC, r ASC LIMIT 1;`,
    [keys.norm, keys.norm]
  );
  if (!row && keys.compact) {
    row = runTier(
      `SELECT t.term, t.definition, t.category, t.is_user, 0 AS r FROM terms t WHERE t.term_compact = ?
       UNION ALL
       SELECT t.term, t.definition, t.category, t.is_user, 1 AS r FROM aliases a JOIN terms t ON t.id = a.term_id WHERE a.alias_compact = ?
       ORDER BY is_user DESC, r ASC LIMIT 1;`,
      [keys.compact, keys.compact]
    );
  }
  if (!row) {
    for (const s of keys.stems) {
      row = runTier(
        `SELECT t.term, t.definition, t.category, t.is_user, 0 AS r FROM terms t WHERE t.term_norm = ?
         UNION ALL
         SELECT t.term, t.definition, t.category, t.is_user, 1 AS r FROM aliases a JOIN terms t ON t.id = a.term_id WHERE a.alias_norm = ?
         ORDER BY is_user DESC, r ASC LIMIT 1;`,
        [s, s]
      );
      if (row) break;
    }
  }
  return row;
}

assert.equal(sqlLookup('buffer overflow').term, 'buffer overflow');
assert.equal(sqlLookup('BOF').term, 'buffer overflow');
assert.equal(sqlLookup('XSS').term, 'XSS');
assert.equal(sqlLookup('zero day').term, 'zero-day');
assert.equal(sqlLookup('exploits').term, 'exploit');
assert.equal(sqlLookup('ciphers').term, 'cipher');
assert.equal(sqlLookup('ciphertext').term, 'ciphertext');
assert.equal(sqlLookup('encryption').term, 'encryption');
for (const cleanedWord of ['lock', 'dictionary', 'momentum', 'interference', 'service', 'ping', 'docker', 'version control']) {
  assert.equal(sqlLookup(cleanedWord), null, `Cleaned overbroad alias "${cleanedWord}" should not hijack Tech DB lookup`);
}
assert.equal(sqlLookup('ephemeral'), null);
assert.equal(sqlLookup('nonexistenttermxyz'), null);

// User override priority test (is_user = 1 beats is_user = 0)
db.run(
  `INSERT INTO terms (term, term_norm, term_compact, category, pos, id_gloss, definition, synonyms, example, is_user, updated_at)
   VALUES ('Buffer Overflow (Custom)', 'buffer overflow', 'bufferoverflow', 'Custom', 'noun', 'overflow kustom', 'User override def.', '', '', 1, ?);`,
  [Date.now()]
);
const overridden = sqlLookup('buffer overflow');
assert.equal(overridden.is_user, 1);
assert.equal(overridden.definition, 'User override def.');

// Export -> re-import round-trip preserves custom row
const exportedBytes = db.export();
db.close();
const db2 = new SQL.Database(exportedBytes);
const checkCustom = db2.exec("SELECT definition FROM terms WHERE term_norm = 'buffer overflow' AND is_user = 1;");
assert.equal(checkCustom[0].values[0][0], 'User override def.');
db2.close();

console.log(`✓ SQLite dictionary verified (${totalRows} terms across ${Object.keys(catMap).length} categories, override + export/import OK)`);

// 8. Verify Oxford Languages parser, custom provider parsers & priority resolution
const oxfordSaas = parseOxfordLanguagesResponse({
  src: 'en',
  definitions: [
    {
      pos: 'noun',
      base_form: 'SaaS',
      entry: [
        {
          gloss: 'a method of software delivery and licensing in which software is accessed online via a subscription.',
          label_info: { subject: ['Computing'] },
        },
      ],
    },
  ],
}, 'SaaS');
assert.equal(oxfordSaas.source, 'Oxford Languages');
assert.equal(oxfordSaas.category, 'Computing');
assert.equal(oxfordSaas.meanings[0].partOfSpeech, 'noun');
assert.ok(oxfordSaas.meanings[0].definitions[0].includes('software delivery'));

const oxfordEph = parseOxfordLanguagesResponse({
  sentences: [{ src_translit: 'əˈfem(ə)rəl' }],
  definitions: [
    { pos: 'adjective', base_form: 'ephemeral', entry: [{ gloss: 'lasting for a very short time.' }] },
    { pos: 'noun', base_form: 'ephemeral', entry: [{ gloss: 'an ephemeral plant.' }] },
  ],
  synsets: [
    { pos: 'adjective', entry: [{ synonym: ['transitory', 'fleeting', 'brief'] }] },
  ],
}, 'ephemeral');
assert.equal(oxfordEph.phonetic, 'əˈfem(ə)rəl');
assert.equal(oxfordEph.meanings.length, 2);
assert.deepEqual(oxfordEph.synonyms, ['transitory', 'fleeting', 'brief']);

// Custom provider parsers
const fdV1 = parseCustomProviderResponse({
  word: 'SaaS',
  entries: [{
    partOfSpeech: 'noun',
    pronunciations: [{ text: '/sæs/' }],
    senses: [{ definition: '(computing) Acronym of software as a service.' }],
  }],
}, { name: 'FreeDictionaryAPI.com' }, 'SaaS');
assert.equal(fdV1.source, 'FreeDictionaryAPI.com');
assert.equal(fdV1.phonetic, '/sæs/');

const oxV2 = parseCustomProviderResponse({
  results: [{
    word: 'ace',
    lexicalEntries: [{
      lexicalCategory: { text: 'Noun' },
      entries: [{ senses: [{ definitions: ['a playing card with a single spot'] }] }],
    }],
  }],
}, { name: 'Oxford Official' }, 'ace');
assert.equal(oxV2.source, 'Oxford Official');
assert.ok(oxV2.meanings[0].definitions[0].includes('playing card'));

const mw = parseCustomProviderResponse([
  { meta: { id: 'test:1' }, fl: 'noun', shortdef: ['a critical examination'] },
], { name: 'Merriam-Webster' }, 'test');
assert.equal(mw.meanings[0].partOfSpeech, 'noun');
assert.equal(mw.meanings[0].definitions[0], 'a critical examination');

const dot = parseCustomProviderResponse(
  { data: { def: 'custom path value' } },
  { name: 'MyAPI', jsonPath: 'data.def' },
  'foo'
);
assert.equal(dot.meanings[0].definitions[0], 'custom path value');

const oxReq = buildCustomProviderRequest(
  { type: 'oxford_official', url: 'https://od-api-sandbox.oxforddictionaries.com/api/v2/entries/en-gb/%s', appId: 'abc', apiKey: 'xyz' },
  'buffer overflow'
);
assert.ok(oxReq.url.includes('buffer%20overflow'));
assert.equal(oxReq.headers.app_id, 'abc');
assert.equal(oxReq.headers.app_key, 'xyz');

// Priority resolver tests
const customOrder = [
  { id: 'oxford', name: 'Oxford Languages', type: 'builtin', enabled: true },
  { id: 'tech_sqlite', name: 'Technical Dictionary (SQLite)', type: 'builtin', enabled: true },
  { id: 'free_dict', name: 'Free Dictionary API', type: 'builtin', enabled: false },
  { id: 'kbbi', name: 'KBBI (Wiktionary ID)', type: 'builtin', enabled: true },
];
const resolvedEn = resolveProviderOrder(customOrder, { isLikelyIndonesian: false, techDictionaryEnabled: true, isEligibleForTech: true });
assert.equal(resolvedEn[0].id, 'oxford');
assert.ok(!resolvedEn.some((p) => p.id === 'free_dict'));

const resolvedId = resolveProviderOrder(DEFAULT_DICTIONARY_PROVIDERS, { isLikelyIndonesian: true, techDictionaryEnabled: true, isEligibleForTech: true });
assert.equal(resolvedId[0].id, 'tech_sqlite');
assert.equal(resolvedId[1].id, 'kbbi');

// Verify "popup" wording, compact CSS, and background wiring
assert.ok(!enMsg.dictionaryButtonWordsAmount.message.toLowerCase().includes('button'), 'dictionaryButtonWordsAmount should say popup, not button');
assert.ok(enMsg.dictionaryButtonWordsAmount.message.toLowerCase().includes('popup'));
assert.ok(indexCss.includes('selecton-dict-headrow'), 'index.css must include selecton-dict-headrow');
assert.ok(indexCss.includes('font-weight:400!important') || indexCss.includes('font-weight: 400'), 'index.css must explicitly normalize dictionary definition weight');
assert.ok(contentJs.includes('dictionaryProviders'), 'content.js must include dictionaryProviders');
assert.ok(backgroundJs.includes('Oxford Languages'), 'background.js must include Oxford Languages');
assert.ok(!backgroundJs.includes('window.open('), 'background.js must NOT contain window.open(');

console.log('✓ Dictionary-first flow, Oxford Languages, custom providers, priority & compact UI checks passed');

// 9. Verify parallel priority racer, abort behavior, hedge fallback, and streaming multi-source assets
assert.equal(getProviderShortLabel({ id: 'oxford' }), 'Oxford');
assert.equal(getProviderShortLabel({ id: 'tech_sqlite' }), 'Tech DB');
assert.equal(getProviderShortLabel({ id: 'custom_1', name: 'VeryLongDictionaryName' }), 'VeryLongDicti…');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Case A: #1 hits fast -> returns #1 and aborts #2
let aborted2 = false;
const raceA = await raceProvidersByPriority([
  { id: 'p1', run: async () => { await sleep(10); return 'one'; } },
  {
    id: 'p2',
    run: (sig) => new Promise((resolve) => {
      sig.addEventListener('abort', () => { aborted2 = true; resolve(null); });
      setTimeout(() => resolve('two'), 200);
    }),
  },
], { hedgeDelayMs: 120 });
assert.equal(raceA.id, 'p1');
assert.equal(raceA.result, 'one');
assert.equal(aborted2, true, 'expected lower-priority slot to be aborted when #1 wins');

// Case B: #1 misses -> already-running #2 wins cleanly
const raceB = await raceProvidersByPriority([
  { id: 'p1', run: async () => { await sleep(20); return null; } },
  { id: 'p2', run: async () => { await sleep(10); return 'two'; } },
], { hedgeDelayMs: 120 });
assert.equal(raceB.id, 'p2');
assert.equal(raceB.result, 'two');

// Case C: #1 stalls past hedgeDelayMs while #2 already hit -> hedge picks #2 and aborts #1
let aborted1 = false;
const raceC = await raceProvidersByPriority([
  {
    id: 'p1',
    run: (sig) => new Promise((resolve) => {
      sig.addEventListener('abort', () => { aborted1 = true; resolve(null); });
      setTimeout(() => resolve('one-late'), 500);
    }),
  },
  { id: 'p2', run: async () => { await sleep(10); return 'two-fast'; } },
], { hedgeDelayMs: 40 });
assert.equal(raceC.id, 'p2');
assert.equal(raceC.result, 'two-fast');
assert.equal(aborted1, true, 'expected stalled #1 slot to be aborted after hedge fallback');

assert.ok(contentJs.includes('selecton-lookup-stream'), 'content.js must include streaming port name');
assert.ok(contentJs.includes('selecton-source-tabs'), 'content.js must include source tabs UI');
assert.ok(contentJs.includes('addHoverPopupTooltipButton'), 'content.js must include non-redirect popup button');
assert.ok(contentJs.includes('localOnly'), 'content.js must use localOnly speculative prefetch');
assert.ok(contentJs.includes('selecton-link-trigger'), 'content.js must keep selecton-link-trigger class');
assert.ok(backgroundJs.includes('selecton-lookup-stream'), 'background.js must include streaming port name');
assert.ok(backgroundJs.includes('onConnect'), 'background.js must wire chrome.runtime.onConnect');
assert.ok(backgroundJs.includes('AbortController'), 'background.js must use AbortController');
assert.ok(indexCss.includes('selecton-source-tabs'), 'index.css must style selecton-source-tabs');
assert.ok(indexCss.includes('selecton-source-pill'), 'index.css must style selecton-source-pill');
assert.ok(!backgroundJs.includes('window.open('), 'background.js must NOT contain window.open(');

console.log('✓ Parallel priority race, hedge abort, non-redirect buttons & streaming multi-source pills verified');

// 10. Verify Rust/WASM dict parser, preflight, miss cache, unified button & button priority order
const wOx = callWasm(ex.wasm_parse_dict_response, {
  provider: 'oxford',
  word: 'SaaS',
  rawJson: JSON.stringify({
    src: 'en',
    definitions: [{
      pos: 'noun',
      base_form: 'SaaS',
      entry: [{ gloss: 'software accessed online via subscription.', label_info: { subject: ['Computing'] } }],
    }],
  }),
});
assert.equal(wOx.ok, true);
assert.equal(wOx.dictionary.source, 'Oxford Languages');
assert.equal(wOx.dictionary.category, 'Computing');

const wWk = callWasm(ex.wasm_parse_dict_response, {
  provider: 'wiktionary',
  word: 'SaaS',
  lang: 'en',
  rawJson: JSON.stringify({
    en: [{ partOfSpeech: 'Noun', definitions: [{ definition: '<span>Acronym</span> of <a href="/w">software &amp; service</a>.' }] }],
  }),
});
assert.equal(wWk.ok, true);
assert.equal(wWk.dictionary.meanings[0].definitions[0], 'Acronym of software & service.');

const wKb = callWasm(ex.wasm_parse_dict_response, {
  provider: 'id_wiktionary',
  word: 'fana',
  lang: 'id',
  preferIdSection: true,
  rawJson: JSON.stringify({
    query: { pages: [{ title: 'fana', extract: '\n== Bahasa Indonesia ==\n\ntidak kekal\n\n“fana” di Kamus Besar Bahasa Indonesia.\n' }] },
  }),
});
assert.equal(wKb.ok, true);
assert.ok(wKb.dictionary.meanings[0].definitions[0].includes('tidak kekal'));

const wCustom = callWasm(ex.wasm_parse_dict_response, {
  provider: 'custom',
  word: 'foo',
  sourceName: 'DotAPI',
  jsonPath: 'data.def',
  rawJson: JSON.stringify({ data: { def: 'from rust dot path' } }),
});
assert.equal(wCustom.ok, true);
assert.equal(wCustom.dictionary.meanings[0].definitions[0], 'from rust dot path');

// Test wasm_dict_preflight + wasm_miss_put + wasm_miss_clear
callWasm(ex.wasm_cache_clear);
callWasm(ex.wasm_cache_put, {
  kind: 'dict_prov',
  text: 'fana',
  targetLang: 'kbbi',
  entry: { translation: null, srcLang: 'id', dictionary: wKb.dictionary, provider: 'Wiktionary ID (KBBI)', timestampMs: Date.now() },
  maxEntries: 2000,
});
callWasm(ex.wasm_miss_put, { providerKey: 'oxford', normTerm: 'fana', nowMs: Date.now() });
const pre = callWasm(ex.wasm_dict_preflight, {
  text: 'fana',
  targetLang: 'id',
  nowMs: Date.now(),
  cacheEnabled: true,
  providers: [
    { id: 'kbbi', cacheKey: 'kbbi' },
    { id: 'oxford', cacheKey: 'oxford' },
  ],
});
assert.equal(pre.isLikelyIndonesian, true);
assert.ok(pre.providerStates.kbbi.cached, 'expected kbbi cached hit from preflight');
assert.equal(pre.providerStates.oxford.missed, true, 'expected oxford miss flag from preflight');
callWasm(ex.wasm_miss_clear);
const preAfterClear = callWasm(ex.wasm_dict_preflight, {
  text: 'fana',
  targetLang: 'id',
  nowMs: Date.now(),
  cacheEnabled: true,
  providers: [{ id: 'oxford', cacheKey: 'oxford' }],
});
assert.equal(preAfterClear.providerStates.oxford.missed, false);

// Verify unified button & exact button priority order in contextual-buttons.js
assert.ok(contentJs.includes('combineTranslateAndDictionary'), 'content.js must include combineTranslateAndDictionary');
const ctxSrc = fs.readFileSync(path.join(root, 'src/ui/buttons/contextual-buttons.js'), 'utf8');
const iDict = ctxSrc.indexOf('addDictionaryButton(');
const iMarker = ctxSrc.indexOf('addMarkerButton()');
const iExpand = ctxSrc.indexOf("extendSelectionIcon");
const iLink = ctxSrc.indexOf("linkToTextLabel");
const iQuote = ctxSrc.indexOf("configs.addQuoteButton");
assert.ok(iDict > 0 && iDict < iMarker && iMarker < iExpand && iExpand < iLink && iLink < iQuote,
  'contextual-buttons.js must order Dictionary -> Highlight -> Expand -> Copy Link -> Quote');
const collapseSrc = fs.readFileSync(path.join(root, 'src/ui/buttons/hover-buttons/collapse-button.js'), 'utf8');
assert.ok(collapseSrc.includes('Number(configs.maxTooltipButtonsToShow'),
  'collapse-button.js must coerce maxTooltipButtonsToShow with Number()');

console.log(`✓ Rust/WASM dict parser, preflight, miss cache, unified button & priority order verified (${(wasmBytes.length / 1024).toFixed(2)} KB)`);

// 11. Verify SQLite notes table round-trip, MyMemory pill hidden, and inline note UI guards
const noteDb = new SQL.Database(fs.readFileSync(sqlitePath));
const noteTableInfo = noteDb.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='notes';");
assert.equal(noteTableInfo.length, 1, 'tech-dictionary.sqlite must contain notes table');
const noteIdxRows = noteDb.exec("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='notes';")[0].values.map((r) => r[0]);
assert.ok(noteIdxRows.includes('idx_notes_norm'), 'missing idx_notes_norm index');
assert.ok(noteIdxRows.includes('idx_notes_compact'), 'missing idx_notes_compact index');

noteDb.run(
  "INSERT INTO notes (term, term_norm, term_compact, note, updated_at) VALUES ('brute force', 'brute force', 'bruteforce', 'Try rate limiting + Argon2id.', ?);",
  [Date.now()]
);
const exportedWithNote = noteDb.export();
noteDb.close();
const reimportedNoteDb = new SQL.Database(exportedWithNote);
const queriedNote = reimportedNoteDb.exec("SELECT note FROM notes WHERE term_norm = 'brute force';");
assert.equal(queriedNote[0].values[0][0], 'Try rate limiting + Argon2id.');
reimportedNoteDb.close();

// Ensure MyMemory is disabled by default (silent fallback only unless user explicitly enables it)
const configsCheck = fs.readFileSync(path.join(root, 'src/data/configs.js'), 'utf8');
assert.ok(configsCheck.includes('"id": "mymemory", "name": "MyMemory (Free)", "enabled": false'),
  'MyMemory must be disabled by default in configs.js');
assert.ok(backgroundJs.includes('mymemory.translated.net'),
  'background.js should preserve MyMemory as silent fallback');

// Ensure inline note UI & focus/keypress guards exist in content.js
assert.ok(contentJs.includes('tech_note_upsert'), 'content.js must wire tech_note_upsert');
assert.ok(contentJs.includes('selecton-note-box'), 'content.js must render selecton-note-box');
assert.ok(contentJs.includes('selecton-note-editor'), 'content.js must render selecton-note-editor');
assert.ok(contentJs.includes('closest(".selecton-entity")') || contentJs.includes("closest('.selecton-entity')"),
  'content.js must guard focus/keypress inside .selecton-entity');
assert.ok(indexCss.includes('selecton-note-box') && indexCss.includes('selecton-note-editor'),
  'index.css must style inline note box and editor');

console.log('✓ Hidden MyMemory pill, deduplicated Translate pill & inline SQLite term notes verified');

// 12. Verify mismatch detection, multi-provider translation & free cloud AI Explain
assert.equal(isCloseHeadwordMatch('ciphers', 'cipher'), true);
assert.equal(isCloseHeadwordMatch('zero day', 'zero-day'), true);
assert.equal(isCloseHeadwordMatch('exploits', 'exploit'), true);
assert.equal(isCloseHeadwordMatch('ciphers', 'encryption'), false);
assert.equal(isCloseHeadwordMatch('BOF', 'buffer overflow'), false);

// Translation providers resolution & DeepL mapping
const trDefault = resolveTranslationProviders(DEFAULT_TRANSLATION_PROVIDERS);
assert.equal(trDefault.length, 1);
assert.equal(trDefault[0].id, 'google');
assert.equal(getTranslationProviderLabel(trDefault[0]), 'Google');
const trWithDeepLNoKey = resolveTranslationProviders([
  { id: 'google', enabled: true },
  { id: 'deepl_free', enabled: true, apiKey: '' },
  { id: 'mymemory', enabled: true, email: 'u@example.com' },
]);
assert.deepEqual(trWithDeepLNoKey.map((p) => p.id), ['google', 'mymemory']);
const trWithDeepLKey = resolveTranslationProviders([
  { id: 'google', enabled: true },
  { id: 'deepl_free', enabled: true, apiKey: 'abc:fx' },
]);
assert.deepEqual(trWithDeepLKey.map((p) => p.id), ['google', 'deepl_free']);
assert.equal(mapDeepLTarget('id'), 'ID');
assert.equal(mapDeepLTarget('en'), 'EN-US');
assert.equal(mapDeepLTarget('zh-CN'), 'ZH-HANS');
const dlReq = buildDeepLRequest('cipher', 'en', 'id', 'abc:fx');
assert.equal(dlReq.url, 'https://api-free.deepl.com/v2/translate');
assert.equal(dlReq.options.headers.Authorization, 'DeepL-Auth-Key abc:fx');

// AI Explain rules: Indonesian default, context included, NEVER picks local in auto mode
assert.equal(resolveAiExplainLanguage('id', 'en'), 'id');
assert.equal(resolveAiExplainLanguage('en', 'id'), 'en');
assert.equal(resolveAiExplainLanguage('target', 'id'), 'id');
assert.equal(resolveAiExplainProvider({ aiExplainProvider: 'auto' }), 'pollinations');
assert.equal(resolveAiExplainProvider({ aiExplainProvider: 'auto', aiExplainGeminiKey: 'AIzaTest' }), 'gemini');
assert.equal(resolveAiExplainProvider({ aiExplainProvider: 'auto', aiExplainGroqKey: 'gsk_test', aiExplainGeminiKey: 'AIzaTest' }), 'groq');
assert.equal(resolveAiExplainProvider({ aiExplainProvider: 'auto', aiExplainOpenRouterKey: 'sk-or-test' }), 'openrouter');
assert.equal(resolveAiExplainProvider({ aiExplainProvider: 'local' }), 'local');
assert.notEqual(resolveAiExplainProvider({ aiExplainProvider: 'auto', localAiEnabled: true }), 'local');
assert.equal(AI_DEFAULT_MODELS.groq, 'openai/gpt-oss-20b');
assert.equal(AI_DEFAULT_MODELS.gemini, 'gemini-3.5-flash-lite');
assert.equal(AI_DEFAULT_MODELS.openrouter, 'openrouter/free');
assert.deepEqual(
  resolveAiExplainProviderChain({ aiExplainProvider: 'auto', aiExplainGroqKey: 'k1', aiExplainGeminiKey: 'k2' }),
  ['groq', 'gemini', 'pollinations']
);
assert.equal(
  cleanAiResponse('<think>internal reasoning</think>\n```text\n**Arti:** sandi enkripsi\n```'),
  'Arti: sandi enkripsi'
);

const promptId = buildAiExplainPrompt({
  text: 'ciphers',
  context: 'TLS 1.3 negotiates modern AEAD ciphers.',
  language: 'id',
});
assert.ok(promptId.includes('Bahasa Indonesia'), 'Default AI prompt must request Indonesian');
assert.ok(promptId.includes('TLS 1.3 negotiates modern AEAD ciphers.'), 'AI prompt must include context snippet');
assert.equal(cleanAiResponse('```text\n**Arti:** sandi enkripsi\n```'), 'Arti: sandi enkripsi');
assert.ok(hashContextSnippet('hello world').length > 0);
assert.equal(hashContextSnippet(''), '');

// Host permissions & bundle checks
for (const host of [
  'https://text.pollinations.ai/*',
  'https://api.groq.com/*',
  'https://generativelanguage.googleapis.com/*',
  'https://openrouter.ai/*',
  'https://api-free.deepl.com/*',
]) {
  assert.ok(manifest.host_permissions.includes(host), `manifest.json missing host_permission: ${host}`);
}
assert.ok(contentJs.includes('ai_explain'), 'content.js must wire ai_explain');
assert.ok(contentJs.includes('selecton-ai-btn'), 'content.js must render ✦ AI button');
assert.ok(contentJs.includes('selecton-dict-mismatch'), 'content.js must render mismatch indicator');
assert.ok(backgroundJs.includes('text.pollinations.ai'), 'background.js must include keyless Pollinations fallback');
assert.ok(indexCss.includes('selecton-ai-btn') && indexCss.includes('selecton-dict-mismatch'),
  'index.css must style AI button and mismatch badge');
assert.ok(!fs.existsSync(path.join(distDir, '_locales', 'id')), 'Must NEVER create src/_locales/id/');
const configsSrc = fs.readFileSync(path.join(root, 'src/data/configs.js'), 'utf8');
assert.ok(configsSrc.includes('"localAiEnabled": false'), 'localAiEnabled must default to false');
assert.ok(configsSrc.includes('"aiExplainLanguage": "id"'), 'aiExplainLanguage must default to "id"');

console.log('✓ Mismatch detection, multi-provider translation & free cloud AI Explain verified');

// Verify inline translation is preserved on dictionary cards (no 200ms abort cutoff)
assert.ok(backgroundJs.includes('translateOnly'), 'background.js must support translateOnly backfill mode');
assert.ok(backgroundJs.includes('needsTranslation'), 'background.js must emit needsTranslation when secondary translation is still in flight');
assert.ok(contentJs.includes('fillMissingInlineTranslation'), 'content.js must define fillMissingInlineTranslation');
console.log('✓ Dictionary inline translation preservation verified');

// 13. Verify new Rust/WASM text_ops exports, ai_explain cache fields, preflight translationProviderStates & modular refactor
const cleanedWasm = callWasm(ex.wasm_clean_ai_response, {
  text: '<think>hidden</think>\n```text\n## Heading\n**Arti:** sandi\n\n\n\nContoh: AES\n```',
});
assert.equal(cleanedWasm.text, 'Heading\nArti: sandi\n\nContoh: AES');

assert.equal(callWasm(ex.wasm_match_headword, { query: 'ciphers', dictWord: 'cipher' }).close, true);
assert.equal(callWasm(ex.wasm_match_headword, { query: 'incorporating', dictWord: 'incorporate' }).close, true);
assert.equal(callWasm(ex.wasm_match_headword, { query: 'ciphers', dictWord: 'encryption' }).close, false);

const wC5 = callWasm(ex.wasm_parse_translation_response, {
  provider: 'clients5',
  rawJson: JSON.stringify([['menggabungkan', 'en']]),
  sourceLang: 'auto',
});
assert.equal(wC5.ok, true);
assert.equal(wC5.translation, 'menggabungkan');
assert.equal(wC5.srcLang, 'en');

const wGtx = callWasm(ex.wasm_parse_translation_response, {
  provider: 'gtx',
  rawJson: JSON.stringify({ sentences: [{ trans: 'sandi' }], src: 'en' }),
});
assert.equal(wGtx.ok, true);
assert.equal(wGtx.translation, 'sandi');

const wMmOk = callWasm(ex.wasm_parse_translation_response, {
  provider: 'mymemory',
  rawJson: JSON.stringify({ responseStatus: 200, responseData: { translatedText: 'halo' } }),
  sourceLang: 'en',
});
assert.equal(wMmOk.ok, true);
assert.equal(wMmOk.translation, 'halo');
const wMm429 = callWasm(ex.wasm_parse_translation_response, {
  provider: 'mymemory',
  rawJson: JSON.stringify({ responseStatus: 429, responseData: { translatedText: 'quota' } }),
  sourceLang: 'en',
});
assert.equal(wMm429.ok, false);

const wDl = callWasm(ex.wasm_parse_translation_response, {
  provider: 'deepl_free',
  rawJson: JSON.stringify({ translations: [{ detected_source_language: 'EN', text: 'enkripsi' }] }),
});
assert.equal(wDl.ok, true);
assert.equal(wDl.translation, 'enkripsi');
assert.equal(wDl.srcLang, 'en');

const wLt = callWasm(ex.wasm_parse_translation_response, {
  provider: 'libretranslate',
  rawJson: JSON.stringify({ translatedText: 'kriptografi', detectedLanguage: { language: 'en' } }),
});
assert.equal(wLt.ok, true);
assert.equal(wLt.translation, 'kriptografi');

// ai_explain CacheEntry preserves explanation & model
callWasm(ex.wasm_cache_put, {
  kind: 'ai_explain',
  text: 'cipher',
  targetLang: 'groq:id',
  entry: {
    translation: null,
    explanation: 'Arti: algoritma sandi',
    srcLang: 'id',
    dictionary: null,
    provider: 'Groq',
    model: 'openai/gpt-oss-20b',
    timestampMs: Date.now(),
  },
  maxEntries: 2000,
});
const aiHit = callWasm(ex.wasm_cache_get, {
  kind: 'ai_explain',
  text: 'cipher',
  targetLang: 'groq:id',
  nowMs: Date.now(),
  allowFuzzy: false,
});
assert.equal(aiHit.hit, true);
assert.equal(aiHit.entry.explanation, 'Arti: algoritma sandi');
assert.equal(aiHit.entry.model, 'openai/gpt-oss-20b');

// preflight returns translationProviderStates for multi-provider caches
callWasm(ex.wasm_cache_put, {
  kind: 'tr_prov',
  text: 'cipher',
  targetLang: 'deepl_free:id',
  entry: {
    translation: 'sandi',
    srcLang: 'en',
    dictionary: null,
    provider: 'DeepL Free',
    timestampMs: Date.now(),
  },
  maxEntries: 2000,
});
const preTr = callWasm(ex.wasm_dict_preflight, {
  text: 'cipher',
  targetLang: 'id',
  nowMs: Date.now(),
  cacheEnabled: true,
  providers: [],
  translationProviders: [{ id: 'deepl_free', cacheKey: 'deepl_free:id' }],
});
assert.equal(preTr.translationProviderStates.deepl_free.translation, 'sandi');

// Refactored modular files & docs
const expectedModules = [
  'src/background/http-utils.js',
  'src/background/local-ai.js',
  'src/background/translation-engine.js',
  'src/background/dictionary-engine.js',
  'src/background/lookup-orchestrator.js',
  'src/background/ai-explain-service.js',
  'src/background/stream-port.js',
  'src/background/currency-updater.js',
  'src/background/tech-db-storage.js',
  'src/background/tech-notes-db.js',
  'src/ui/buttons/hover-buttons/popup-dictionary-view.js',
  'src/ui/buttons/hover-buttons/popup-note-editor.js',
  'src/ui/buttons/hover-buttons/popup-stream-view.js',
  'src/options/providers-manager.js',
  'src/options/tech-dict-manager.js',
];
for (const rel of expectedModules) {
  assert.ok(fs.existsSync(path.join(root, rel)), `Missing refactored module: ${rel}`);
}
const bgLines = fs.readFileSync(path.join(root, 'src/functions/background.js'), 'utf8').split(/\r?\n/).length;
assert.ok(bgLines < 300, `Expected compact background.js (<300 lines), got ${bgLines}`);

const agentMd = fs.readFileSync(path.join(root, 'AGENT.md'), 'utf8');
assert.ok(agentMd.includes('Rust/WebAssembly-First Policy'), 'AGENT.md must emphasize Rust/WebAssembly-First Policy');
assert.ok(fs.existsSync(path.join(root, 'README.md')), 'README.md must exist');
assert.ok(fs.readFileSync(path.join(root, 'README.md'), 'utf8').includes('Rust/WASM'), 'README.md must describe Rust/WASM');

console.log(`✓ Rust/WASM text_ops, ai_explain cache, preflight tr_prov, modular split (background.js=${bgLines} lines) & AGENT.md/README.md verified`);
