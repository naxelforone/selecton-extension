import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import initSqlJs from 'sql.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const seedDir = path.join(root, 'scripts', 'seed-data');
const outPath = path.join(root, 'src', 'data', 'tech-dictionary.sqlite');
const ifMissing = process.argv.includes('--if-missing');

if (ifMissing && fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
  console.log(
    `✓ Keeping existing SQLite dictionary: ${path.relative(root, outPath)} (${(
      fs.statSync(outPath).size / 1024
    ).toFixed(1)} KB)`
  );
  process.exit(0);
}

if (!fs.existsSync(seedDir)) {
  throw new Error(`Seed data directory missing: ${seedDir}`);
}

const EDGE_PUNCT_RE = /^[.,!?;:"'()«»“”—–]+|[.,!?;:"'()«»“”—–]+$/g;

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

const SCHEMA_SQL = `
PRAGMA foreign_keys = ON;

CREATE TABLE terms (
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

CREATE TABLE aliases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  term_id INTEGER NOT NULL REFERENCES terms(id) ON DELETE CASCADE,
  alias TEXT NOT NULL,
  alias_norm TEXT NOT NULL,
  alias_compact TEXT NOT NULL
);

CREATE TABLE notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  term TEXT UNIQUE NOT NULL,
  term_norm TEXT NOT NULL,
  term_compact TEXT NOT NULL,
  note TEXT NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_terms_norm ON terms(term_norm);
CREATE INDEX idx_terms_compact ON terms(term_compact);
CREATE INDEX idx_terms_category ON terms(category);
CREATE INDEX idx_aliases_norm ON aliases(alias_norm);
CREATE INDEX idx_aliases_compact ON aliases(alias_compact);
CREATE INDEX idx_notes_norm ON notes(term_norm);
CREATE INDEX idx_notes_compact ON notes(term_compact);
`;

const files = fs
  .readdirSync(seedDir)
  .filter((f) => f.toLowerCase().endsWith('.json'))
  .sort();

const SQL = await initSqlJs();
const db = new SQL.Database();
db.run(SCHEMA_SQL);

const now = Date.now();
const seenTerms = new Set();
const categoryCounts = {};
let termCount = 0;
let aliasCount = 0;

db.run('BEGIN TRANSACTION;');
const insertTerm = db.prepare(`
  INSERT INTO terms (term, term_norm, term_compact, category, pos, id_gloss, definition, synonyms, example, is_user, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
`);
const insertAlias = db.prepare(`
  INSERT INTO aliases (term_id, alias, alias_norm, alias_compact)
  VALUES (?, ?, ?, ?)
`);

try {
  for (const file of files) {
    const fullPath = path.join(seedDir, file);
    const raw = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
    if (!Array.isArray(raw)) {
      throw new Error(`${file} must export a JSON array`);
    }
    const fallbackCategory = path.basename(file, '.json');

    for (const item of raw) {
      if (!item || typeof item.term !== 'string' || typeof item.definition !== 'string') {
        throw new Error(`Invalid entry in ${file}: missing term or definition`);
      }
      const term = item.term.trim();
      const definition = item.definition.trim();
      if (!term || !definition) continue;

      const termNorm = normKey(term);
      if (!termNorm || seenTerms.has(termNorm)) {
        if (seenTerms.has(termNorm)) {
          console.warn(`⚠ Duplicate term skipped (${file}): "${term}"`);
        }
        continue;
      }
      seenTerms.add(termNorm);

      const termCompact = compactKey(termNorm);
      const category = String(item.category || fallbackCategory).trim() || 'Tech';
      const pos = typeof item.pos === 'string' && item.pos.trim() ? item.pos.trim() : 'noun';
      const idGloss = typeof item.id === 'string' ? item.id.trim() : (typeof item.id_gloss === 'string' ? item.id_gloss.trim() : '');
      const synonyms = Array.isArray(item.synonyms)
        ? item.synonyms.map((s) => String(s).trim()).filter(Boolean).join(', ')
        : typeof item.synonyms === 'string'
          ? item.synonyms.trim()
          : '';
      const example = typeof item.example === 'string' ? item.example.trim() : '';

      insertTerm.run([
        term,
        termNorm,
        termCompact,
        category,
        pos,
        idGloss,
        definition,
        synonyms,
        example,
        now,
      ]);

      const rowIdRes = db.exec('SELECT last_insert_rowid()');
      const termId = rowIdRes[0].values[0][0];

      termCount += 1;
      categoryCounts[category] = (categoryCounts[category] || 0) + 1;

      const aliases = Array.isArray(item.aliases) ? item.aliases : [];
      const seenAliases = new Set([termNorm]);
      for (const rawAlias of aliases) {
        const alias = String(rawAlias || '').trim();
        const aliasNorm = normKey(alias);
        if (!alias || !aliasNorm || seenAliases.has(aliasNorm)) continue;
        seenAliases.add(aliasNorm);
        insertAlias.run([termId, alias, aliasNorm, compactKey(aliasNorm)]);
        aliasCount += 1;
      }
    }
  }
  db.run('COMMIT;');
} catch (err) {
  db.run('ROLLBACK;');
  throw err;
} finally {
  insertTerm.free();
  insertAlias.free();
}

const bytes = db.export();
db.close();

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, Buffer.from(bytes));

console.log(
  `✓ Seeded SQLite dictionary: ${termCount} terms, ${aliasCount} aliases from ${files.length} files (${(
    bytes.length / 1024
  ).toFixed(1)} KB)`
);
console.log('  Output:', path.relative(root, outPath));
console.log('  Categories:', categoryCounts);
