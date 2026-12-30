// Technical Dictionary SQLite query, CRUD & import/export facade
import {
  initTechDb,
  getDbState,
  setDbInstance,
  normKey,
  compactKey,
  getQueryKeys,
  isEligibleText,
  computeSig,
  hasSqliteHeader,
  getSql,
  fetchBundledBytes,
  ensureSchemaAndBackfill,
  readAllRows,
  queryTier,
  parseListField,
  replaceAliasesForTerm,
  getStats,
  persistDb,
} from './tech-db-storage.js';

export { initTechDb } from './tech-db-storage.js';
export {
  lookupTermNote,
  upsertTermNote,
  deleteTermNote,
  getTermNotes,
} from './tech-notes-db.js';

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
    meanings: [{ partOfSpeech: pos, definitions: [String(row.definition || '')], synonyms }],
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

export async function lookupTechTerm(text, precomputedKeys = null) {
  if (!isEligibleText(text)) return null;
  const db = await initTechDb();
  const keys = (precomputedKeys && typeof precomputedKeys.norm === 'string')
    ? precomputedKeys
    : await getQueryKeys(text);
  const { norm, compact, stems = [] } = keys;
  if (!norm) return null;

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
  if (row) matchType = Number(row.match_rank) === 0 ? 'exact' : 'alias';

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
    if (row) matchType = Number(row.match_rank) === 0 ? 'compact' : 'alias_compact';
  }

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

export async function getTechDbSummaryAndTerms(opts = {}) {
  const db = await initTechDb();
  const query = String(opts.query || '').trim().toLowerCase();
  const category = String(opts.category || '').trim();
  const onlyUser = Boolean(opts.onlyUser);
  const limit = Math.max(1, Math.min(500, Number(opts.limit) || 200));

  const where = [];
  const params = [];
  if (onlyUser) where.push('t.is_user = 1');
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

  return {
    ok: true,
    stats: getStats(db),
    terms: rows.map((r) => ({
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
    })),
  };
}

export async function upsertTechTerm(entry = {}) {
  const db = await initTechDb();
  const term = String(entry.term || '').trim();
  const definition = String(entry.definition || '').trim();
  if (!term || !definition) return { ok: false, error: 'Term and definition are required.' };

  const termNorm = normKey(term);
  if (!termNorm) return { ok: false, error: 'Term is invalid.' };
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
    const existing = readAllRows(db, 'SELECT id FROM terms WHERE term_norm = ? ORDER BY is_user DESC, id ASC LIMIT 1;', [termNorm]);
    if (existing.length > 0) targetId = existing[0].id;
  }

  db.run('BEGIN TRANSACTION;');
  try {
    if (targetId !== null) {
      const clash = readAllRows(db, 'SELECT id FROM terms WHERE term = ? AND id != ?;', [term, targetId]);
      if (clash.length > 0) db.run('DELETE FROM terms WHERE id = ?;', [clash[0].id]);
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
    term: { id: targetId, term, aliases, category, pos, idGloss, definition, synonyms: parseListField(synonyms), example, isUser: true, updatedAt: now },
    stats: getStats(db),
  };
}

export async function deleteTechTerm(termOrId) {
  const db = await initTechDb();
  let deleted = false;
  if (typeof termOrId === 'number' || (typeof termOrId === 'string' && /^\d+$/.test(termOrId.trim()))) {
    const id = Number(termOrId);
    if (readAllRows(db, 'SELECT id FROM terms WHERE id = ?;', [id]).length > 0) {
      db.run('DELETE FROM terms WHERE id = ?;', [id]);
      deleted = true;
    }
  } else {
    const tNorm = normKey(termOrId);
    if (tNorm && readAllRows(db, 'SELECT id FROM terms WHERE term_norm = ?;', [tNorm]).length > 0) {
      db.run('DELETE FROM terms WHERE term_norm = ?;', [tNorm]);
      deleted = true;
    }
  }
  if (deleted) await persistDb(db);
  return { ok: true, deleted, stats: getStats(db) };
}

export async function exportTechSqliteBytes() {
  const db = await initTechDb();
  return { ok: true, bytes: Array.from(db.export()), filename: 'selecton-tech-dictionary.sqlite' };
}

export async function importTechSqliteBytes(rawBytes, mode = 'replace') {
  const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes || []);
  if (!hasSqliteHeader(bytes)) return { ok: false, error: 'Invalid file: not a SQLite 3 database.' };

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
    const { currentBuiltinSig } = getDbState();
    setDbInstance(incomingDb, currentBuiltinSig);
    await persistDb(incomingDb, currentBuiltinSig);
    return { ok: true, importedCount: incomingTerms.length, stats: getStats(incomingDb) };
  }

  const currentDb = await initTechDb();
  const aliasesByTermId = new Map();
  for (const a of readAllRows(incomingDb, 'SELECT term_id, alias FROM aliases;')) {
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
      const existing = readAllRows(currentDb, 'SELECT id, is_user FROM terms WHERE term_norm = ? ORDER BY is_user DESC, id ASC LIMIT 1;', [tNorm]);
      let targetId;
      if (existing.length > 0) {
        if (Number(existing[0].is_user) === 1 && isUser === 0) continue;
        targetId = existing[0].id;
        currentDb.run(
          `UPDATE terms SET term = ?, term_norm = ?, term_compact = ?, category = ?, pos = ?, id_gloss = ?, definition = ?, synonyms = ?, example = ?, is_user = ?, updated_at = ? WHERE id = ?;`,
          [term, tNorm, tCompact, row.category || 'Tech', row.pos || 'noun', row.id_gloss || '', definition, row.synonyms || '', row.example || '', isUser, row.updated_at || Date.now(), targetId]
        );
      } else {
        currentDb.run(
          `INSERT INTO terms (term, term_norm, term_compact, category, pos, id_gloss, definition, synonyms, example, is_user, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
          [term, tNorm, tCompact, row.category || 'Tech', row.pos || 'noun', row.id_gloss || '', definition, row.synonyms || '', row.example || '', isUser, row.updated_at || Date.now()]
        );
        targetId = currentDb.exec('SELECT last_insert_rowid();')[0].values[0][0];
      }
      replaceAliasesForTerm(currentDb, targetId, tNorm, aliasesByTermId.get(row.id) || []);
      importedCount += 1;
    }

    for (const nr of readAllRows(incomingDb, 'SELECT term, term_norm, term_compact, note, updated_at FROM notes;')) {
      const term = String(nr.term || '').trim();
      const note = String(nr.note || '').trim();
      const tNorm = normKey(term);
      if (!term || !note || !tNorm) continue;
      const tCompact = compactKey(tNorm);
      const ex = readAllRows(currentDb, 'SELECT id FROM notes WHERE term_norm = ? ORDER BY updated_at DESC, id ASC LIMIT 1;', [tNorm]);
      if (ex.length > 0) {
        currentDb.run('UPDATE notes SET term = ?, term_norm = ?, term_compact = ?, note = ?, updated_at = ? WHERE id = ?;', [term, tNorm, tCompact, note, nr.updated_at || Date.now(), ex[0].id]);
      } else {
        currentDb.run('INSERT INTO notes (term, term_norm, term_compact, note, updated_at) VALUES (?, ?, ?, ?, ?);', [term, tNorm, tCompact, note, nr.updated_at || Date.now()]);
      }
    }
    currentDb.run('COMMIT;');
  } catch (err) {
    currentDb.run('ROLLBACK;');
    incomingDb.close();
    return { ok: false, error: err && err.message ? err.message : 'Merge failed.' };
  }

  incomingDb.close();
  await persistDb(currentDb, getDbState().currentBuiltinSig);
  return { ok: true, importedCount, stats: getStats(currentDb) };
}

export async function resetTechDbToBuiltin() {
  const SQL = await getSql();
  const bundleBytes = await fetchBundledBytes();
  if (!hasSqliteHeader(bundleBytes)) return { ok: false, error: 'Bundled SQLite database is invalid.' };
  const freshDb = new SQL.Database(bundleBytes);
  ensureSchemaAndBackfill(freshDb);
  const sig = computeSig(bundleBytes);
  setDbInstance(freshDb, sig);
  await persistDb(freshDb, sig);
  return { ok: true, stats: getStats(freshDb) };
}
