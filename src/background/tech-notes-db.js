// Personal Term Notes CRUD backed by the `notes` table inside selecton_tech_sqlite
import {
  initTechDb,
  normKey,
  compactKey,
  getQueryKeys,
  readAllRows,
  queryTier,
  persistDb,
  getStats,
} from './tech-db-storage.js';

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
  if (!note) return deleteTermNote(entry.id ?? term);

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

  if (deleted) await persistDb(db);
  return { ok: true, deleted, stats: getStats(db) };
}

export async function getTermNotes(opts = {}) {
  const db = await initTechDb();
  const query = String(opts.query || '').trim().toLowerCase();
  const limit = Math.max(1, Math.min(500, Number(opts.limit) || 200));

  const rows = query
    ? readAllRows(
        db,
        'SELECT id, term, note, updated_at FROM notes WHERE term_norm LIKE ? OR LOWER(note) LIKE ? ORDER BY updated_at DESC LIMIT ?;',
        [`%${query}%`, `%${query}%`, limit]
      )
    : readAllRows(
        db,
        'SELECT id, term, note, updated_at FROM notes ORDER BY updated_at DESC LIMIT ?;',
        [limit]
      );

  return {
    ok: true,
    notes: rows.map(rowToNote),
    stats: getStats(db),
  };
}
