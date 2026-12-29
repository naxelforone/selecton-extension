# SelectON Technical Dictionary (SQLite 3)

The built-in technical dictionary is a real **SQLite 3** database stored at:

```text
src/data/tech-dictionary.sqlite
```

It is bundled into the extension at `dist/data/tech-dictionary.sqlite`, loaded in the MV3 background service worker with `sql.js`, and persisted in **IndexedDB** (`selecton_tech_sqlite`) so user edits survive reloads and stay well clear of `chrome.storage.local`'s 10 MB cap.

Online dictionaries (**Free Dictionary**, **KBBI via `id.wiktionary.org`**, **Wiktionary**, and **Wikipedia**) remain automatic fallbacks whenever a lookup misses SQLite.

## Database Schema

```sql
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
```

> Personal **Term Notes** added inline from the popup (`+ Note` / `✎ Note`) are stored in the `notes` table inside the same SQLite database, so they stay safe across built-in updates and travel cleanly inside exported/imported `.sqlite` files.

### `is_user` Priority Semantics
- `is_user = 0`: Built-in term seeded from `scripts/seed-data/*.json`. When a newer bundled `tech-dictionary.sqlite` ships, built-in rows are safely merged/updated.
- `is_user = 1`: User-created or user-edited term. Lookup queries sort by `is_user DESC`, so custom rows **always override** built-in terms and are **never overwritten** when built-in data updates.

## Editing in Extension Options (No Rebuild Needed)
1. Open **SelectON Options → Technical Dictionary (SQLite)**.
2. Search, filter by category, or toggle **Custom only**.
3. Use the inline editor to **Add**, **Edit**, or **Delete** terms (saved as `is_user = 1` in IndexedDB).
4. Click **Export `.sqlite`** to download a genuine SQLite 3 database file.
5. Click **Import `.sqlite` / `.db`** to merge or replace your dictionary with an externally edited file.
6. Click **Reset to Built-in** (two-click confirm) to restore the bundled database.

## Editing Externally (DB Browser / DBeaver / `sqlite3` / Python)

You can edit either `src/data/tech-dictionary.sqlite` directly (before rebuilding) or an exported `selecton-tech-dictionary.sqlite` (and re-import it via Options).

### DB Browser for SQLite / DBeaver
1. Open `src/data/tech-dictionary.sqlite` (or your exported `.sqlite` file).
2. Browse or edit rows in `terms` and `aliases`.
3. Write changes and save.
   - Tip: If you leave `term_norm` or `term_compact` out of an external file, importing via Options auto-backfills them and creates missing indexes.

### `sqlite3` CLI Example
```sql
PRAGMA foreign_keys = ON;

INSERT INTO terms (
  term, term_norm, term_compact, category, pos, id_gloss,
  definition, synonyms, example, is_user, updated_at
) VALUES (
  'ring buffer',
  'ring buffer',
  'ringbuffer',
  'Computers',
  'noun',
  'penyangga melingkar',
  'A fixed-size FIFO queue that wraps around to the beginning when reaching the end of its backing array.',
  'circular buffer',
  'Audio drivers use ring buffers to avoid dropouts.',
  1,
  CAST(strftime('%s', 'now') AS INTEGER) * 1000
);

INSERT INTO aliases (term_id, alias, alias_norm, alias_compact)
VALUES (last_insert_rowid(), 'circular buffer', 'circular buffer', 'circularbuffer');
```

### Python `sqlite3` Example
```python
import sqlite3, time

conn = sqlite3.connect("src/data/tech-dictionary.sqlite")
conn.execute("PRAGMA foreign_keys = ON")
cur = conn.execute(
    """
    INSERT OR REPLACE INTO terms
      (term, term_norm, term_compact, category, pos, id_gloss, definition, synonyms, example, is_user, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
    """,
    (
        "spinlock",
        "spinlock",
        "spinlock",
        "Computers",
        "noun",
        "kunci putar",
        "A lock where waiting threads repeatedly poll in a tight loop until the lock becomes available.",
        "",
        "Short kernel critical sections may use a spinlock instead of sleeping.",
        int(time.time() * 1000),
    ),
)
conn.commit()
conn.close()
```

## Re-seeding Built-in Data
Modular JSON seed sources live in `scripts/seed-data/`:
- `computers.json`
- `programming.json`
- `security.json`
- `physics.json`
- `tech-ai.json`

Normal builds (`npm run build`, `npm run build.chrome`, `npm run build.brave`) run `npm run ensure.dict`, which keeps your existing `src/data/tech-dictionary.sqlite` untouched. To intentionally regenerate `src/data/tech-dictionary.sqlite` from `scripts/seed-data/*.json`, run:

```powershell
npm run seed.dict
```
