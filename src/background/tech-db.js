import initSqlJs from 'sql.js';
import { wasmDictQueryKeys } from './wasm-bridge.js';

const IDB_NAME = 'selecton_tech_sqlite';
const IDB_VERSION = 1;
const IDB_STORE = 'db_files';
const IDB_KEY = 'main';
const SQLITE_HEADER = 'SQLite format 3\0';
const BUNDLE_PATH = 'data/tech-dictionary.sqlite';
const SQL_WASM_PATH = 'wasm/sql-wasm.wasm';

const EDGE_PUNCT_RE = /^[.,!?;:"'()«»“”—–]+|[.,!?;:"'()«»“”—–]+$/g;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS terms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  term TEXT UNIQUE NOT NULL,
  term_norm TEXT NOT NULL,
  term_compact TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Tech',
  pos TEXT NOT NULL DEFAULT 'noun',
  id_gloss TEXT NOT NULL DEFAULT '',
  definition TEXT NOT NULL,
  synonyms TEXT NOT NULL DEFAULT '',
  example TEXT NOT NULL DEFAULT '',
  is_user INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS aliases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  term_id INTEGER NOT NULL REFERENCES terms(id) ON DELETE CASCADE,
  alias TEXT NOT NULL,
  alias_norm TEXT NOT NULL,
  alias_compact TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  term TEXT UNIQUE NOT NULL,
  term_norm TEXT NOT NULL,
  term_compact TEXT NOT NULL,
  note TEXT NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_terms_norm ON terms(term_norm);
CREATE INDEX IF NOT EXISTS idx_terms_compact ON terms(term_compact);
CREATE INDEX IF NOT EXISTS idx_terms_category ON terms(category);
CREATE INDEX IF NOT EXISTS idx_aliases_norm ON aliases(alias_norm);
CREATE INDEX IF NOT EXISTS idx_aliases_compact ON aliases(alias_compact);
CREATE INDEX IF NOT EXISTS idx_notes_norm ON notes(term_norm);
CREATE INDEX IF NOT EXISTS idx_notes_compact ON notes(term_compact);
`;

let sqlPromise = null;
let dbInstance = null;
let dbInitPromise = null;
let currentBuiltinSig = '';

function normKey(raw) {
  return String(raw || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .replace(EDGE_PUNCT_RE, '')
    .trim();
}

function compactKey(norm) {
  return String(norm || '').replace(/[-_\s]+/g, '');
}

function pushUnique(out, base, cand) {
  if (cand && cand !== base && !out.includes(cand)) {
    out.push(cand);
  }
}

function jsDictQueryKeys(text) {
  const norm = normKey(text);
  const compact = compactKey(norm);
  const stems = [];

  if (norm.length > 3 && !norm.includes(' ')) {
    if (norm.endsWith('ies') && norm.length >= 5) {
      pushUnique(stems, norm, `${norm.slice(0, -3)}y`);
    }
    if (norm.endsWith('ing') && norm.length >= 6) {
      const s = norm.slice(0, -3);
      pushUnique(stems, norm, s);
      pushUnique(stems, norm, `${s}e`);
      if (s.length >= 2 && s[s.length - 1] === s[s.length - 2]) {
        pushUnique(stems, norm, s.slice(0, -1));
      }
    }
    if (norm.endsWith('ied') && norm.length >= 5) {
      pushUnique(stems, norm, `${norm.slice(0, -3)}y`);
    }
    if (norm.endsWith('ed') && norm.length >= 5) {
      const s = norm.slice(0, -2);
      pushUnique(stems, norm, s);
      pushUnique(stems, norm, `${s}e`);
      if (s.length >= 2 && s[s.length - 1] === s[s.length - 2]) {
        pushUnique(stems, norm, s.slice(0, -1));
      }
    }
    if (norm.endsWith('es') && norm.length >= 5) {
      pushUnique(stems, norm, norm.slice(0, -2));
    }
    if (norm.endsWith('s') && !norm.endsWith('ss') && norm.length >= 3) {
      pushUnique(stems, norm, norm.slice(0, -1));
    }

    const idSuf = ['nya', 'lah', 'kah', 'kan', 'an'];
    const idPre = ['meng', 'mem', 'men', 'ber', 'ter', 'me', 'di'];
    for (const suf of idSuf) {
      if (norm.endsWith(suf) && norm.length - suf.length >= 4) {
        const s = norm.slice(0, -suf.length);
        pushUnique(stems, norm, s);
        for (const pre of idPre) {
          if (s.startsWith(pre) && s.length - pre.length >= 4) {
            pushUnique(stems, norm, s.slice(pre.length));
          }
        }
      }
    }
    for (const pre of idPre) {
      if (norm.startsWith(pre) && norm.length - pre.length >= 4) {
        pushUnique(stems, norm, norm.slice(pre.length));
      }
    }
  }

  return { norm, compact, stems };
}

async function getQueryKeys(text) {
  try {
    const res = await wasmDictQueryKeys(text);
    if (res && typeof res.norm === 'string' && typeof res.compact === 'string') {
      return {
        norm: res.norm,
        compact: res.compact,
        stems: Array.isArray(res.stems) ? res.stems : [],
      };
    }
  } catch (_) {}
  return jsDictQueryKeys(text);
}

function isEligibleText(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 64) return false;
  const words = t.split(/\s+/).filter(Boolean);
  return words.length >= 1 && words.length <= 4;
}

function fnv1a32(bytes) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function computeSig(bytes) {
  return `${bytes.length}:${fnv1a32(bytes)}`;
}

function hasSqliteHeader(bytes) {
  if (!bytes || bytes.length < SQLITE_HEADER.length) return false;
  for (let i = 0; i < SQLITE_HEADER.length; i += 1) {
    if (bytes[i] !== SQLITE_HEADER.charCodeAt(i)) return false;
  }
  return true;
}

function openIdb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const idb = req.result;
      if (!idb.objectStoreNames.contains(IDB_STORE)) {
        idb.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

async function idbGetDbRecord() {
  let idb;
  try {
    idb = await openIdb();
    return await new Promise((resolve) => {
      const tx = idb.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch (_) {
    return null;
  } finally {
    if (idb) idb.close();
  }
}

async function idbSaveDbRecord(bytes, builtinSig) {
  let idb;
  try {
    idb = await openIdb();
    await new Promise((resolve, reject) => {
      const tx = idb.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(
        {
          bytes: bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes),
          builtinSig: builtinSig || '',
          savedAt: Date.now(),
        },
        IDB_KEY
      );
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('IndexedDB write failed'));
    });
  } finally {
    if (idb) idb.close();
  }
}

async function persistDb(db = dbInstance, sig = currentBuiltinSig) {
  if (!db) return;
  const exported = db.export();
  await idbSaveDbRecord(exported, sig);
}

async function getSql() {
  if (!sqlPromise) {
    sqlPromise = (async () => {
      const wasmUrl = chrome.runtime.getURL(SQL_WASM_PATH);
      const res = await fetch(wasmUrl);
      if (!res.ok) throw new Error(`Failed to fetch sql-wasm.wasm: HTTP ${res.status}`);
      const wasmBinary = await res.arrayBuffer();
      return initSqlJs({
        wasmBinary,
        locateFile: () => wasmUrl,
      });
    })().catch((err) => {
      sqlPromise = null;
      throw err;
    });
  }
  return sqlPromise;
}

async function fetchBundledBytes() {
  const url = chrome.runtime.getURL(BUNDLE_PATH);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch bundled SQLite DB: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

function getTableColumns(db, tableName) {
  const cols = new Set();
  const res = db.exec(`PRAGMA table_info(${tableName});`);
  if (res.length > 0 && Array.isArray(res[0].values)) {
    for (const row of res[0].values) {
      cols.add(String(row[1]).toLowerCase());
    }
  }
  return cols;
}

function ensureSchemaAndBackfill(db) {
  db.run('PRAGMA foreign_keys = ON;');
  const termCols = getTableColumns(db, 'terms');
  if (!termCols.has('term') || !termCols.has('definition')) {
    throw new Error('Invalid SQLite schema: table "terms" must contain "term" and "definition" columns.');
  }

  // Add optional columns if an externally created DB omitted them
  const optionalCols = [
    ['term_norm', "TEXT NOT NULL DEFAULT ''"],
    ['term_compact', "TEXT NOT NULL DEFAULT ''"],
    ['category', "TEXT NOT NULL DEFAULT 'Tech'"],
    ['pos', "TEXT NOT NULL DEFAULT 'noun'"],
    ['id_gloss', "TEXT NOT NULL DEFAULT ''"],
    ['synonyms', "TEXT NOT NULL DEFAULT ''"],
    ['example', "TEXT NOT NULL DEFAULT ''"],
    ['is_user', 'INTEGER NOT NULL DEFAULT 0'],
    ['updated_at', 'INTEGER NOT NULL DEFAULT 0'],
  ];
  for (const [col, def] of optionalCols) {
    if (!termCols.has(col)) {
      db.run(`ALTER TABLE terms ADD COLUMN ${col} ${def};`);
    }
  }

  // Backfill empty term_norm / term_compact
  const missing = db.exec(
    "SELECT id, term FROM terms WHERE term_norm = '' OR term_norm IS NULL OR term_compact = '' OR term_compact IS NULL;"
  );
  if (missing.length > 0 && missing[0].values.length > 0) {
    const upd = db.prepare('UPDATE terms SET term_norm = ?, term_compact = ? WHERE id = ?;');
    try {
      for (const [id, term] of missing[0].values) {
        const tn = normKey(term);
        upd.run([tn, compactKey(tn), id]);
      }
    } finally {
      upd.free();
    }
  }

  db.run(SCHEMA_SQL);

  // Backfill empty alias_norm / alias_compact
  const missingAliases = db.exec(
    "SELECT id, alias FROM aliases WHERE alias_norm = '' OR alias_norm IS NULL OR alias_compact = '' OR alias_compact IS NULL;"
  );
  if (missingAliases.length > 0 && missingAliases[0].values.length > 0) {
    const updA = db.prepare('UPDATE aliases SET alias_norm = ?, alias_compact = ? WHERE id = ?;');
    try {
      for (const [id, alias] of missingAliases[0].values) {
        const an = normKey(alias);
        updA.run([an, compactKey(an), id]);
      }
    } finally {
      updA.free();
    }
  }

  // Backfill empty term_norm / term_compact on notes table
  const missingNotes = db.exec(
    "SELECT id, term FROM notes WHERE term_norm = '' OR term_norm IS NULL OR term_compact = '' OR term_compact IS NULL;"
  );
  if (missingNotes.length > 0 && missingNotes[0].values.length > 0) {
    const updN = db.prepare('UPDATE notes SET term_norm = ?, term_compact = ? WHERE id = ?;');
    try {
      for (const [id, term] of missingNotes[0].values) {
        const tn = normKey(term);
        updN.run([tn, compactKey(tn), id]);
      }
    } finally {
      updN.free();
    }
  }
}

function readAllRows(db, sql, params = []) {
  const stmt = db.prepare(sql);
  const rows = [];
  try {
    if (params.length > 0) stmt.bind(params);
    while (stmt.step()) {
      rows.push(stmt.getAsObject());
    }
  } finally {
    stmt.free();
  }
  return rows;
}

function parseListField(val) {
  if (Array.isArray(val)) return val.map((v) => String(v).trim()).filter(Boolean);
  if (typeof val === 'string') return val.split(',').map((v) => v.trim()).filter(Boolean);
  return [];
}

function replaceAliasesForTerm(db, termId, termNorm, aliasList) {
  db.run('DELETE FROM aliases WHERE term_id = ?;', [termId]);
  const seen = new Set([termNorm]);
  const ins = db.prepare(
    'INSERT INTO aliases (term_id, alias, alias_norm, alias_compact) VALUES (?, ?, ?, ?);'
  );
  try {
    for (const raw of aliasList) {
      const alias = String(raw || '').trim();
      const aliasNorm = normKey(alias);
      if (!alias || !aliasNorm || seen.has(aliasNorm)) continue;
      seen.add(aliasNorm);
      ins.run([termId, alias, aliasNorm, compactKey(aliasNorm)]);
    }
  } finally {
    ins.free();
  }
}

function mergeBuiltinIntoDb(targetDb, bundleDb) {
  const bundleTerms = readAllRows(
    bundleDb,
    'SELECT id, term, term_norm, term_compact, category, pos, id_gloss, definition, synonyms, example, updated_at FROM terms WHERE is_user = 0;'
  );
  if (bundleTerms.length === 0) return;

  const aliasesByTermId = new Map();
  const bundleAliases = readAllRows(bundleDb, 'SELECT term_id, alias FROM aliases;');
  for (const a of bundleAliases) {
    if (!aliasesByTermId.has(a.term_id)) aliasesByTermId.set(a.term_id, []);
    aliasesByTermId.get(a.term_id).push(a.alias);
  }

  targetDb.run('BEGIN TRANSACTION;');
  try {
    for (const row of bundleTerms) {
      const tNorm = row.term_norm || normKey(row.term);
      const tCompact = row.term_compact || compactKey(tNorm);
      const existing = readAllRows(
        targetDb,
        'SELECT id, is_user FROM terms WHERE term_norm = ? ORDER BY is_user DESC, id ASC;',
        [tNorm]
      );

      // Never overwrite user-edited/custom rows
      if (existing.some((e) => Number(e.is_user) === 1)) {
        continue;
      }

      let targetId;
      if (existing.length > 0) {
        targetId = existing[0].id;
        targetDb.run(
          `UPDATE terms
             SET term = ?, term_norm = ?, term_compact = ?, category = ?, pos = ?,
                 id_gloss = ?, definition = ?, synonyms = ?, example = ?, is_user = 0, updated_at = ?
           WHERE id = ?;`,
          [
            row.term,
            tNorm,
            tCompact,
            row.category || 'Tech',
            row.pos || 'noun',
            row.id_gloss || '',
            row.definition || '',
            row.synonyms || '',
            row.example || '',
            row.updated_at || Date.now(),
            targetId,
          ]
        );
      } else {
        targetDb.run(
          `INSERT INTO terms (term, term_norm, term_compact, category, pos, id_gloss, definition, synonyms, example, is_user, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?);`,
          [
            row.term,
            tNorm,
            tCompact,
            row.category || 'Tech',
            row.pos || 'noun',
            row.id_gloss || '',
            row.definition || '',
            row.synonyms || '',
            row.example || '',
            row.updated_at || Date.now(),
          ]
        );
        targetId = targetDb.exec('SELECT last_insert_rowid();')[0].values[0][0];
      }

      replaceAliasesForTerm(targetDb, targetId, tNorm, aliasesByTermId.get(row.id) || []);
    }
    targetDb.run('COMMIT;');
  } catch (err) {
    targetDb.run('ROLLBACK;');
    throw err;
  }
}

export async function initTechDb() {
  if (dbInstance) return dbInstance;
  if (dbInitPromise) return dbInitPromise;

  dbInitPromise = (async () => {
    const SQL = await getSql();
    let bundleBytes = null;
    let bundleSig = '';

    try {
      bundleBytes = await fetchBundledBytes();
      bundleSig = computeSig(bundleBytes);
    } catch (err) {
      console.warn('SelectON bundled tech-dictionary.sqlite fetch warning:', err);
    }

    const stored = await idbGetDbRecord();
    if (stored && stored.bytes && hasSqliteHeader(stored.bytes)) {
      try {
        const db = new SQL.Database(new Uint8Array(stored.bytes));
        ensureSchemaAndBackfill(db);
        if (bundleBytes && stored.builtinSig !== bundleSig) {
          let bundleDb = null;
          try {
            bundleDb = new SQL.Database(bundleBytes);
            ensureSchemaAndBackfill(bundleDb);
            mergeBuiltinIntoDb(db, bundleDb);
          } finally {
            if (bundleDb) bundleDb.close();
          }
          currentBuiltinSig = bundleSig;
          await persistDb(db, currentBuiltinSig);
        } else {
          currentBuiltinSig = stored.builtinSig || bundleSig;
        }
        dbInstance = db;
        return dbInstance;
      } catch (err) {
        console.warn('SelectON IndexedDB SQLite corrupt, resetting to bundled DB:', err);
      }
    }

    if (bundleBytes && hasSqliteHeader(bundleBytes)) {
      const db = new SQL.Database(bundleBytes);
      ensureSchemaAndBackfill(db);
      currentBuiltinSig = bundleSig;
      await persistDb(db, currentBuiltinSig);
      dbInstance = db;
      return dbInstance;
    }

    // Last-resort empty DB so runtime stays healthy
    const db = new SQL.Database();
    db.run('PRAGMA foreign_keys = ON;');
    db.run(SCHEMA_SQL);
    dbInstance = db;
    currentBuiltinSig = '';
    return dbInstance;
  })().catch((err) => {
    dbInitPromise = null;
    throw err;
  });

  return dbInitPromise;
}

function rowToPayload(row, matchType = 'exact', matchedQuery = '') {
  const category = String(row.category || 'Tech').trim() || 'Tech';
  const isUser = Number(row.is_user) === 1;
  const synonyms = parseListField(row.synonyms);
  const pos = String(row.pos || 'noun').trim() || 'noun';
  const idGloss = String(row.id_gloss || '').trim();
  const example = String(row.example || '').trim();
  return {
    word: String(row.term || ''),
    phonetic: null,
    audioUrl: null,
    meanings: [
      {
        partOfSpeech: pos,
        definitions: [String(row.definition || '')],
        synonyms,
      },
    ],
    synonyms,
    source: isUser ? `My SQLite DB · ${category}` : `Tech DB · ${category}`,
    sourceUrl: null,
    category,
    idGloss: idGloss || null,
    example: example || null,
    isUser,
    matchType,
    matchedQuery: matchedQuery || null,
  };
}

function queryTier(db, sql, params) {
  const rows = readAllRows(db, sql, params);
  return rows.length > 0 ? rows[0] : null;
}

export async function lookupTechTerm(text, precomputedKeys = null) {
  if (!isEligibleText(text)) return null;
  const db = await initTechDb();
  const keys = (precomputedKeys && typeof precomputedKeys.norm === 'string')
    ? precomputedKeys
    : await getQueryKeys(text);
  const { norm, compact, stems = [] } = keys;
  if (!norm) return null;

  // Tier 1: exact normalized term or alias (user overrides always win)
  let matchType = null;
  let row = queryTier(
    db,
    `SELECT t.id, t.term, t.category, t.pos, t.id_gloss, t.definition, t.synonyms, t.example, t.is_user, 0 AS match_rank
       FROM terms t WHERE t.term_norm = ?
     UNION ALL
     SELECT t.id, t.term, t.category, t.pos, t.id_gloss, t.definition, t.synonyms, t.example, t.is_user, 1 AS match_rank
       FROM aliases a JOIN terms t ON t.id = a.term_id WHERE a.alias_norm = ?
     ORDER BY is_user DESC, match_rank ASC, id ASC
     LIMIT 1;`,
    [norm, norm]
  );
  if (row) {
    matchType = Number(row.match_rank) === 0 ? 'exact' : 'alias';
  }

  // Tier 2: hyphen/underscore/whitespace-insensitive compact match
  if (!row && compact) {
    row = queryTier(
      db,
      `SELECT t.id, t.term, t.category, t.pos, t.id_gloss, t.definition, t.synonyms, t.example, t.is_user, 0 AS match_rank
         FROM terms t WHERE t.term_compact = ?
       UNION ALL
       SELECT t.id, t.term, t.category, t.pos, t.id_gloss, t.definition, t.synonyms, t.example, t.is_user, 1 AS match_rank
         FROM aliases a JOIN terms t ON t.id = a.term_id WHERE a.alias_compact = ?
       ORDER BY is_user DESC, match_rank ASC, id ASC
       LIMIT 1;`,
      [compact, compact]
    );
    if (row) {
      matchType = Number(row.match_rank) === 0 ? 'compact' : 'alias_compact';
    }
  }

  // Tier 3: English & Indonesian morphological stems
  if (!row && Array.isArray(stems)) {
    for (const stem of stems) {
      row = queryTier(
        db,
        `SELECT t.id, t.term, t.category, t.pos, t.id_gloss, t.definition, t.synonyms, t.example, t.is_user, 0 AS match_rank
           FROM terms t WHERE t.term_norm = ?
         UNION ALL
         SELECT t.id, t.term, t.category, t.pos, t.id_gloss, t.definition, t.synonyms, t.example, t.is_user, 1 AS match_rank
           FROM aliases a JOIN terms t ON t.id = a.term_id WHERE a.alias_norm = ?
         ORDER BY is_user DESC, match_rank ASC, id ASC
         LIMIT 1;`,
        [stem, stem]
      );
      if (row) {
        matchType = Number(row.match_rank) === 0 ? 'stem' : 'alias_stem';
        break;
      }
    }
  }

  return row ? rowToPayload(row, matchType || 'exact', String(text || '').trim()) : null;
}

function getStats(db) {
  const counts = readAllRows(
    db,
    `SELECT
       COUNT(*) AS total,
       COALESCE(SUM(CASE WHEN is_user = 0 THEN 1 ELSE 0 END), 0) AS builtin,
       COALESCE(SUM(CASE WHEN is_user = 1 THEN 1 ELSE 0 END), 0) AS user_count
     FROM terms;`
  )[0] || { total: 0, builtin: 0, user_count: 0 };

  const aliasCountRow = readAllRows(db, 'SELECT COUNT(*) AS cnt FROM aliases;')[0] || { cnt: 0 };
  const noteCountRow = readAllRows(db, 'SELECT COUNT(*) AS cnt FROM notes;')[0] || { cnt: 0 };
  const cats = readAllRows(
    db,
    'SELECT DISTINCT category FROM terms WHERE category != "" ORDER BY category ASC;'
  ).map((r) => String(r.category));

  return {
    builtinCount: Number(counts.builtin) || 0,
    userCount: Number(counts.user_count) || 0,
    totalTerms: Number(counts.total) || 0,
    totalAliases: Number(aliasCountRow.cnt) || 0,
    noteCount: Number(noteCountRow.cnt) || 0,
    categories: cats,
  };
}

export async function getTechDbSummaryAndTerms(opts = {}) {
  const db = await initTechDb();
  const query = String(opts.query || '').trim().toLowerCase();
  const category = String(opts.category || '').trim();
  const onlyUser = Boolean(opts.onlyUser);
  const limit = Math.max(1, Math.min(500, Number(opts.limit) || 200));

  const where = [];
  const params = [];

  if (onlyUser) {
    where.push('t.is_user = 1');
  }
  if (category) {
    where.push('t.category = ?');
    params.push(category);
  }
  if (query) {
    const like = `%${query}%`;
    where.push(
      `(t.term_norm LIKE ? OR LOWER(t.definition) LIKE ? OR LOWER(t.id_gloss) LIKE ? OR EXISTS (SELECT 1 FROM aliases a2 WHERE a2.term_id = t.id AND a2.alias_norm LIKE ?))`
    );
    params.push(like, like, like, like);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const rows = readAllRows(
    db,
    `SELECT t.id, t.term, t.category, t.pos, t.id_gloss, t.definition, t.synonyms, t.example, t.is_user, t.updated_at,
            (SELECT GROUP_CONCAT(a.alias, ', ') FROM aliases a WHERE a.term_id = t.id) AS aliases_str
       FROM terms t
       ${whereSql}
      ORDER BY t.is_user DESC, t.term_norm ASC
      LIMIT ?;`,
    [...params, limit]
  );

  const terms = rows.map((r) => ({
    id: Number(r.id),
    term: String(r.term || ''),
    aliases: parseListField(r.aliases_str),
    category: String(r.category || 'Tech'),
    pos: String(r.pos || 'noun'),
    idGloss: String(r.id_gloss || ''),
    definition: String(r.definition || ''),
    synonyms: parseListField(r.synonyms),
    example: String(r.example || ''),
    isUser: Number(r.is_user) === 1,
    updatedAt: Number(r.updated_at) || 0,
  }));

  return {
    ok: true,
    stats: getStats(db),
    terms,
  };
}

export async function upsertTechTerm(entry = {}) {
  const db = await initTechDb();
  const term = String(entry.term || '').trim();
  const definition = String(entry.definition || '').trim();
  if (!term || !definition) {
    return { ok: false, error: 'Term and definition are required.' };
  }

  const termNorm = normKey(term);
  if (!termNorm) {
    return { ok: false, error: 'Term is invalid.' };
  }
  const termCompact = compactKey(termNorm);
  const category = String(entry.category || 'Tech').trim() || 'Tech';
  const pos = String(entry.pos || 'noun').trim() || 'noun';
  const idGloss = String(entry.idGloss ?? entry.id_gloss ?? '').trim();
  const synonyms = parseListField(entry.synonyms).join(', ');
  const example = String(entry.example || '').trim();
  const aliases = parseListField(entry.aliases);
  const now = Date.now();

  let targetId = null;
  if (entry.id !== undefined && entry.id !== null && entry.id !== '') {
    const numId = Number(entry.id);
    if (Number.isInteger(numId) && numId > 0) {
      const check = readAllRows(db, 'SELECT id FROM terms WHERE id = ?;', [numId]);
      if (check.length > 0) targetId = numId;
    }
  }
  if (targetId === null) {
    const existing = readAllRows(
      db,
      'SELECT id FROM terms WHERE term_norm = ? ORDER BY is_user DESC, id ASC LIMIT 1;',
      [termNorm]
    );
    if (existing.length > 0) targetId = existing[0].id;
  }

  db.run('BEGIN TRANSACTION;');
  try {
    if (targetId !== null) {
      // Remove any duplicate row with the same exact term text (different id)
      const clash = readAllRows(db, 'SELECT id FROM terms WHERE term = ? AND id != ?;', [term, targetId]);
      if (clash.length > 0) {
        db.run('DELETE FROM terms WHERE id = ?;', [clash[0].id]);
      }
      db.run(
        `UPDATE terms
            SET term = ?, term_norm = ?, term_compact = ?, category = ?, pos = ?,
                id_gloss = ?, definition = ?, synonyms = ?, example = ?, is_user = 1, updated_at = ?
          WHERE id = ?;`,
        [term, termNorm, termCompact, category, pos, idGloss, definition, synonyms, example, now, targetId]
      );
    } else {
      db.run(
        `INSERT INTO terms (term, term_norm, term_compact, category, pos, id_gloss, definition, synonyms, example, is_user, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?);`,
        [term, termNorm, termCompact, category, pos, idGloss, definition, synonyms, example, now]
      );
      targetId = db.exec('SELECT last_insert_rowid();')[0].values[0][0];
    }

    replaceAliasesForTerm(db, targetId, termNorm, aliases);
    db.run('COMMIT;');
  } catch (err) {
    db.run('ROLLBACK;');
    return { ok: false, error: err && err.message ? err.message : 'Failed to save term.' };
  }

  await persistDb(db);
  return {
    ok: true,
    term: {
      id: targetId,
      term,
      aliases,
      category,
      pos,
      idGloss,
      definition,
      synonyms: parseListField(synonyms),
      example,
      isUser: true,
      updatedAt: now,
    },
    stats: getStats(db),
  };
}

export async function deleteTechTerm(termOrId) {
  const db = await initTechDb();
  let deleted = false;

  if (typeof termOrId === 'number' || (typeof termOrId === 'string' && /^\d+$/.test(termOrId.trim()))) {
    const id = Number(termOrId);
    const exists = readAllRows(db, 'SELECT id FROM terms WHERE id = ?;', [id]);
    if (exists.length > 0) {
      db.run('DELETE FROM terms WHERE id = ?;', [id]);
      deleted = true;
    }
  } else {
    const tNorm = normKey(termOrId);
    if (tNorm) {
      const exists = readAllRows(db, 'SELECT id FROM terms WHERE term_norm = ?;', [tNorm]);
      if (exists.length > 0) {
        db.run('DELETE FROM terms WHERE term_norm = ?;', [tNorm]);
        deleted = true;
      }
    }
  }

  if (deleted) {
    await persistDb(db);
  }
  return { ok: true, deleted, stats: getStats(db) };
}

export async function exportTechSqliteBytes() {
  const db = await initTechDb();
  const bytes = db.export();
  return {
    ok: true,
    bytes: Array.from(bytes),
    filename: 'selecton-tech-dictionary.sqlite',
  };
}

export async function importTechSqliteBytes(rawBytes, mode = 'replace') {
  const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes || []);
  if (!hasSqliteHeader(bytes)) {
    return { ok: false, error: 'Invalid file: not a SQLite 3 database.' };
  }

  const SQL = await getSql();
  let incomingDb;
  try {
    incomingDb = new SQL.Database(bytes);
    ensureSchemaAndBackfill(incomingDb);
  } catch (err) {
    if (incomingDb) incomingDb.close();
    return { ok: false, error: err && err.message ? err.message : 'Invalid SQLite database.' };
  }

  const incomingTerms = readAllRows(
    incomingDb,
    'SELECT id, term, term_norm, term_compact, category, pos, id_gloss, definition, synonyms, example, is_user, updated_at FROM terms;'
  );

  if (mode === 'replace') {
    const oldDb = dbInstance;
    dbInstance = incomingDb;
    if (oldDb) {
      try { oldDb.close(); } catch (_) {}
    }
    await persistDb(dbInstance, currentBuiltinSig);
    return { ok: true, importedCount: incomingTerms.length, stats: getStats(dbInstance) };
  }

  // Merge mode: upsert incoming terms and aliases into current DB
  const currentDb = await initTechDb();
  const aliasesByTermId = new Map();
  const incomingAliases = readAllRows(incomingDb, 'SELECT term_id, alias FROM aliases;');
  for (const a of incomingAliases) {
    if (!aliasesByTermId.has(a.term_id)) aliasesByTermId.set(a.term_id, []);
    aliasesByTermId.get(a.term_id).push(a.alias);
  }

  let importedCount = 0;
  currentDb.run('BEGIN TRANSACTION;');
  try {
    for (const row of incomingTerms) {
      const term = String(row.term || '').trim();
      const definition = String(row.definition || '').trim();
      const tNorm = normKey(term);
      if (!term || !definition || !tNorm) continue;

      const tCompact = compactKey(tNorm);
      const isUser = Number(row.is_user) === 1 ? 1 : 0;
      const existing = readAllRows(
        currentDb,
        'SELECT id, is_user FROM terms WHERE term_norm = ? ORDER BY is_user DESC, id ASC LIMIT 1;',
        [tNorm]
      );

      let targetId;
      if (existing.length > 0) {
        // Don't let an imported built-in row overwrite an existing user override
        if (Number(existing[0].is_user) === 1 && isUser === 0) {
          continue;
        }
        targetId = existing[0].id;
        currentDb.run(
          `UPDATE terms
              SET term = ?, term_norm = ?, term_compact = ?, category = ?, pos = ?,
                  id_gloss = ?, definition = ?, synonyms = ?, example = ?, is_user = ?, updated_at = ?
            WHERE id = ?;`,
          [
            term,
            tNorm,
            tCompact,
            row.category || 'Tech',
            row.pos || 'noun',
            row.id_gloss || '',
            definition,
            row.synonyms || '',
            row.example || '',
            isUser,
            row.updated_at || Date.now(),
            targetId,
          ]
        );
      } else {
        currentDb.run(
          `INSERT INTO terms (term, term_norm, term_compact, category, pos, id_gloss, definition, synonyms, example, is_user, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
          [
            term,
            tNorm,
            tCompact,
            row.category || 'Tech',
            row.pos || 'noun',
            row.id_gloss || '',
            definition,
            row.synonyms || '',
            row.example || '',
            isUser,
            row.updated_at || Date.now(),
          ]
        );
        targetId = currentDb.exec('SELECT last_insert_rowid();')[0].values[0][0];
      }

      replaceAliasesForTerm(currentDb, targetId, tNorm, aliasesByTermId.get(row.id) || []);
      importedCount += 1;
    }

    // Also merge personal term notes (upsert by term_norm)
    const incomingNotes = readAllRows(
      incomingDb,
      'SELECT term, term_norm, term_compact, note, updated_at FROM notes;'
    );
    for (const nr of incomingNotes) {
      const term = String(nr.term || '').trim();
      const note = String(nr.note || '').trim();
      const tNorm = normKey(term);
      if (!term || !note || !tNorm) continue;
      const tCompact = compactKey(tNorm);
      const existingNote = readAllRows(
        currentDb,
        'SELECT id FROM notes WHERE term_norm = ? ORDER BY updated_at DESC, id ASC LIMIT 1;',
        [tNorm]
      );
      if (existingNote.length > 0) {
        currentDb.run(
          'UPDATE notes SET term = ?, term_norm = ?, term_compact = ?, note = ?, updated_at = ? WHERE id = ?;',
          [term, tNorm, tCompact, note, nr.updated_at || Date.now(), existingNote[0].id]
        );
      } else {
        currentDb.run(
          'INSERT INTO notes (term, term_norm, term_compact, note, updated_at) VALUES (?, ?, ?, ?, ?);',
          [term, tNorm, tCompact, note, nr.updated_at || Date.now()]
        );
      }
    }

    currentDb.run('COMMIT;');
  } catch (err) {
    currentDb.run('ROLLBACK;');
    incomingDb.close();
    return { ok: false, error: err && err.message ? err.message : 'Merge failed.' };
  }

  incomingDb.close();
  await persistDb(currentDb, currentBuiltinSig);
  return { ok: true, importedCount, stats: getStats(currentDb) };
}

export async function resetTechDbToBuiltin() {
  const SQL = await getSql();
  const bundleBytes = await fetchBundledBytes();
  if (!hasSqliteHeader(bundleBytes)) {
    return { ok: false, error: 'Bundled SQLite database is invalid.' };
  }
  const freshDb = new SQL.Database(bundleBytes);
  ensureSchemaAndBackfill(freshDb);
  const oldDb = dbInstance;
  dbInstance = freshDb;
  currentBuiltinSig = computeSig(bundleBytes);
  if (oldDb) {
    try { oldDb.close(); } catch (_) {}
  }
  await persistDb(dbInstance, currentBuiltinSig);
  return { ok: true, stats: getStats(dbInstance) };
}

// =======================
// Personal Term Notes API
// =======================

function rowToNote(row) {
  return {
    id: Number(row.id),
    term: String(row.term || ''),
    note: String(row.note || ''),
    updatedAt: Number(row.updated_at) || 0,
  };
}

export async function lookupTermNote(text, precomputedKeys = null, altWord = null) {
  const t = String(text || '').trim();
  if (!t || t.length > 120) return null;
  const db = await initTechDb();
  const keys = (precomputedKeys && typeof precomputedKeys.norm === 'string')
    ? precomputedKeys
    : await getQueryKeys(t);
  const { norm, compact, stems = [] } = keys;

  if (norm) {
    let row = queryTier(
      db,
      'SELECT id, term, note, updated_at FROM notes WHERE term_norm = ? ORDER BY updated_at DESC, id ASC LIMIT 1;',
      [norm]
    );
    if (row) return rowToNote(row);

    if (compact) {
      row = queryTier(
        db,
        'SELECT id, term, note, updated_at FROM notes WHERE term_compact = ? ORDER BY updated_at DESC, id ASC LIMIT 1;',
        [compact]
      );
      if (row) return rowToNote(row);
    }

    for (const stem of stems) {
      row = queryTier(
        db,
        'SELECT id, term, note, updated_at FROM notes WHERE term_norm = ? ORDER BY updated_at DESC, id ASC LIMIT 1;',
        [stem]
      );
      if (row) return rowToNote(row);
    }
  }

  if (altWord && String(altWord).trim()) {
    const altNorm = normKey(altWord);
    if (altNorm && altNorm !== norm) {
      let row = queryTier(
        db,
        'SELECT id, term, note, updated_at FROM notes WHERE term_norm = ? ORDER BY updated_at DESC, id ASC LIMIT 1;',
        [altNorm]
      );
      if (row) return rowToNote(row);
      const altCompact = compactKey(altNorm);
      if (altCompact) {
        row = queryTier(
          db,
          'SELECT id, term, note, updated_at FROM notes WHERE term_compact = ? ORDER BY updated_at DESC, id ASC LIMIT 1;',
          [altCompact]
        );
        if (row) return rowToNote(row);
      }
    }
  }

  return null;
}

export async function upsertTermNote(entry = {}) {
  const term = String(entry.term || '').trim();
  const note = String(entry.note || '').trim();
  if (!term) return { ok: false, error: 'Term is required.' };
  if (!note) {
    return deleteTermNote(entry.id ?? term);
  }

  const db = await initTechDb();
  const tNorm = normKey(term);
  if (!tNorm) return { ok: false, error: 'Term is invalid.' };
  const tCompact = compactKey(tNorm);
  const now = Date.now();

  let targetId = null;
  if (entry.id !== undefined && entry.id !== null && entry.id !== '') {
    const numId = Number(entry.id);
    if (Number.isInteger(numId) && numId > 0) {
      const check = readAllRows(db, 'SELECT id FROM notes WHERE id = ?;', [numId]);
      if (check.length > 0) targetId = numId;
    }
  }
  if (targetId === null) {
    const existing = readAllRows(
      db,
      'SELECT id FROM notes WHERE term_norm = ? ORDER BY updated_at DESC, id ASC LIMIT 1;',
      [tNorm]
    );
    if (existing.length > 0) targetId = existing[0].id;
  }

  try {
    if (targetId !== null) {
      const clash = readAllRows(db, 'SELECT id FROM notes WHERE term = ? AND id != ?;', [term, targetId]);
      if (clash.length > 0) db.run('DELETE FROM notes WHERE id = ?;', [clash[0].id]);
      db.run(
        'UPDATE notes SET term = ?, term_norm = ?, term_compact = ?, note = ?, updated_at = ? WHERE id = ?;',
        [term, tNorm, tCompact, note, now, targetId]
      );
    } else {
      db.run(
        'INSERT INTO notes (term, term_norm, term_compact, note, updated_at) VALUES (?, ?, ?, ?, ?);',
        [term, tNorm, tCompact, note, now]
      );
      targetId = db.exec('SELECT last_insert_rowid();')[0].values[0][0];
    }
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : 'Failed to save note.' };
  }

  await persistDb(db);
  return {
    ok: true,
    note: { id: Number(targetId), term, note, updatedAt: now },
    stats: getStats(db),
  };
}

export async function deleteTermNote(termOrId) {
  const db = await initTechDb();
  let deleted = false;

  if (typeof termOrId === 'number' || (typeof termOrId === 'string' && /^\d+$/.test(termOrId.trim()))) {
    const id = Number(termOrId);
    const exists = readAllRows(db, 'SELECT id FROM notes WHERE id = ?;', [id]);
    if (exists.length > 0) {
      db.run('DELETE FROM notes WHERE id = ?;', [id]);
      deleted = true;
    }
  } else {
    const tNorm = normKey(termOrId);
    if (tNorm) {
      const exists = readAllRows(db, 'SELECT id FROM notes WHERE term_norm = ?;', [tNorm]);
      if (exists.length > 0) {
        db.run('DELETE FROM notes WHERE term_norm = ?;', [tNorm]);
        deleted = true;
      }
    }
  }

  if (deleted) {
    await persistDb(db);
  }
  return { ok: true, deleted, stats: getStats(db) };
}

export async function getTermNotes(opts = {}) {
  const db = await initTechDb();
  const query = String(opts.query || '').trim().toLowerCase();
  const limit = Math.max(1, Math.min(500, Number(opts.limit) || 200));

  let rows;
  if (query) {
    const like = `%${query}%`;
    rows = readAllRows(
      db,
      'SELECT id, term, note, updated_at FROM notes WHERE term_norm LIKE ? OR LOWER(note) LIKE ? ORDER BY updated_at DESC LIMIT ?;',
      [like, like, limit]
    );
  } else {
    rows = readAllRows(
      db,
      'SELECT id, term, note, updated_at FROM notes ORDER BY updated_at DESC LIMIT ?;',
      [limit]
    );
  }

  return {
    ok: true,
    notes: rows.map(rowToNote),
    stats: getStats(db),
  };
}
