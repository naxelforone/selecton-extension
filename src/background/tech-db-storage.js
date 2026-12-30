// SQLite 3 storage, schema, IndexedDB persistence & query-key helpers (sql.js)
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

export const SCHEMA_SQL = `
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

export function getDbState() {
  return { dbInstance, currentBuiltinSig };
}

export function setDbInstance(nextDb, nextSig = currentBuiltinSig) {
  const prev = dbInstance;
  dbInstance = nextDb;
  currentBuiltinSig = nextSig;
  if (prev && prev !== nextDb) {
    try { prev.close(); } catch (_) {}
  }
}

export function normKey(raw) {
  return String(raw || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .replace(EDGE_PUNCT_RE, '')
    .trim();
}

export function compactKey(norm) {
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
    if (norm.endsWith('ies') && norm.length >= 5) pushUnique(stems, norm, `${norm.slice(0, -3)}y`);
    if (norm.endsWith('ing') && norm.length >= 6) {
      const s = norm.slice(0, -3);
      pushUnique(stems, norm, s);
      pushUnique(stems, norm, `${s}e`);
      if (s.length >= 2 && s[s.length - 1] === s[s.length - 2]) pushUnique(stems, norm, s.slice(0, -1));
    }
    if (norm.endsWith('ied') && norm.length >= 5) pushUnique(stems, norm, `${norm.slice(0, -3)}y`);
    if (norm.endsWith('ed') && norm.length >= 5) {
      const s = norm.slice(0, -2);
      pushUnique(stems, norm, s);
      pushUnique(stems, norm, `${s}e`);
      if (s.length >= 2 && s[s.length - 1] === s[s.length - 2]) pushUnique(stems, norm, s.slice(0, -1));
    }
    if (norm.endsWith('es') && norm.length >= 5) pushUnique(stems, norm, norm.slice(0, -2));
    if (norm.endsWith('s') && !norm.endsWith('ss') && norm.length >= 3) pushUnique(stems, norm, norm.slice(0, -1));

    const idSuf = ['nya', 'lah', 'kah', 'kan', 'an'];
    const idPre = ['meng', 'mem', 'men', 'ber', 'ter', 'me', 'di'];
    for (const suf of idSuf) {
      if (norm.endsWith(suf) && norm.length - suf.length >= 4) {
        const s = norm.slice(0, -suf.length);
        pushUnique(stems, norm, s);
        for (const pre of idPre) {
          if (s.startsWith(pre) && s.length - pre.length >= 4) pushUnique(stems, norm, s.slice(pre.length));
        }
      }
    }
    for (const pre of idPre) {
      if (norm.startsWith(pre) && norm.length - pre.length >= 4) pushUnique(stems, norm, norm.slice(pre.length));
    }
  }

  return { norm, compact, stems };
}

export async function getQueryKeys(text) {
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

export function isEligibleText(text) {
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

export function computeSig(bytes) {
  return `${bytes.length}:${fnv1a32(bytes)}`;
}

export function hasSqliteHeader(bytes) {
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
      if (!idb.objectStoreNames.contains(IDB_STORE)) idb.createObjectStore(IDB_STORE);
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

export async function persistDb(db = dbInstance, sig = currentBuiltinSig) {
  if (!db) return;
  await idbSaveDbRecord(db.export(), sig);
}

export async function getSql() {
  if (!sqlPromise) {
    sqlPromise = (async () => {
      const wasmUrl = chrome.runtime.getURL(SQL_WASM_PATH);
      const res = await fetch(wasmUrl);
      if (!res.ok) throw new Error(`Failed to fetch sql-wasm.wasm: HTTP ${res.status}`);
      const wasmBinary = await res.arrayBuffer();
      return initSqlJs({ wasmBinary, locateFile: () => wasmUrl });
    })().catch((err) => {
      sqlPromise = null;
      throw err;
    });
  }
  return sqlPromise;
}

export async function fetchBundledBytes() {
  const res = await fetch(chrome.runtime.getURL(BUNDLE_PATH));
  if (!res.ok) throw new Error(`Failed to fetch bundled SQLite DB: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

function getTableColumns(db, tableName) {
  const cols = new Set();
  const res = db.exec(`PRAGMA table_info(${tableName});`);
  if (res.length > 0 && Array.isArray(res[0].values)) {
    for (const row of res[0].values) cols.add(String(row[1]).toLowerCase());
  }
  return cols;
}

export function ensureSchemaAndBackfill(db) {
  db.run('PRAGMA foreign_keys = ON;');
  const termCols = getTableColumns(db, 'terms');
  if (!termCols.has('term') || !termCols.has('definition')) {
    throw new Error('Invalid SQLite schema: table "terms" must contain "term" and "definition" columns.');
  }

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
    if (!termCols.has(col)) db.run(`ALTER TABLE terms ADD COLUMN ${col} ${def};`);
  }

  const backfill = (table, srcCol, normCol, compactCol) => {
    const missing = db.exec(
      `SELECT id, ${srcCol} FROM ${table} WHERE ${normCol} = '' OR ${normCol} IS NULL OR ${compactCol} = '' OR ${compactCol} IS NULL;`
    );
    if (missing.length > 0 && missing[0].values.length > 0) {
      const upd = db.prepare(`UPDATE ${table} SET ${normCol} = ?, ${compactCol} = ? WHERE id = ?;`);
      try {
        for (const [id, val] of missing[0].values) {
          const n = normKey(val);
          upd.run([n, compactKey(n), id]);
        }
      } finally {
        upd.free();
      }
    }
  };

  backfill('terms', 'term', 'term_norm', 'term_compact');
  db.run(SCHEMA_SQL);
  backfill('aliases', 'alias', 'alias_norm', 'alias_compact');
  backfill('notes', 'term', 'term_norm', 'term_compact');
}

export function readAllRows(db, sql, params = []) {
  const stmt = db.prepare(sql);
  const rows = [];
  try {
    if (params.length > 0) stmt.bind(params);
    while (stmt.step()) rows.push(stmt.getAsObject());
  } finally {
    stmt.free();
  }
  return rows;
}

export function queryTier(db, sql, params) {
  const rows = readAllRows(db, sql, params);
  return rows.length > 0 ? rows[0] : null;
}

export function parseListField(val) {
  if (Array.isArray(val)) return val.map((v) => String(v).trim()).filter(Boolean);
  if (typeof val === 'string') return val.split(',').map((v) => v.trim()).filter(Boolean);
  return [];
}

export function replaceAliasesForTerm(db, termId, termNorm, aliasList) {
  db.run('DELETE FROM aliases WHERE term_id = ?;', [termId]);
  const seen = new Set([termNorm]);
  const ins = db.prepare('INSERT INTO aliases (term_id, alias, alias_norm, alias_compact) VALUES (?, ?, ?, ?);');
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

export function getStats(db) {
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

export function mergeBuiltinIntoDb(targetDb, bundleDb) {
  const bundleTerms = readAllRows(
    bundleDb,
    'SELECT id, term, term_norm, term_compact, category, pos, id_gloss, definition, synonyms, example, updated_at FROM terms WHERE is_user = 0;'
  );
  if (bundleTerms.length === 0) return;

  const aliasesByTermId = new Map();
  for (const a of readAllRows(bundleDb, 'SELECT term_id, alias FROM aliases;')) {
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
      if (existing.some((e) => Number(e.is_user) === 1)) continue;

      let targetId;
      if (existing.length > 0) {
        targetId = existing[0].id;
        targetDb.run(
          `UPDATE terms
              SET term = ?, term_norm = ?, term_compact = ?, category = ?, pos = ?,
                  id_gloss = ?, definition = ?, synonyms = ?, example = ?, is_user = 0, updated_at = ?
            WHERE id = ?;`,
          [row.term, tNorm, tCompact, row.category || 'Tech', row.pos || 'noun', row.id_gloss || '', row.definition || '', row.synonyms || '', row.example || '', row.updated_at || Date.now(), targetId]
        );
      } else {
        targetDb.run(
          `INSERT INTO terms (term, term_norm, term_compact, category, pos, id_gloss, definition, synonyms, example, is_user, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?);`,
          [row.term, tNorm, tCompact, row.category || 'Tech', row.pos || 'noun', row.id_gloss || '', row.definition || '', row.synonyms || '', row.example || '', row.updated_at || Date.now()]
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
