# AGENT.md — SelectON (Brave Optimized, Rust/WASM)

Guide for AI coding agents and contributors working in this repository (`branch: brave-optimized`, `origin: git@github.com:naxelforone/selecton-extension.git`).

## 0. Rust/WebAssembly-First Policy (CRITICAL)

**Always prefer Rust/WebAssembly (`rust-core/`) over JavaScript for logic and data processing.**

- **Must live in Rust/WASM (`rust-core/src/`):** parsing (JSON, HTML, wikitext, API responses), regex-heavy text transforms, normalization, stemming, fuzzy/headword matching, hashing, ranking/scoring, caching (LRU & negative miss caches), currency/unit/timezone/math conversions, language classification, and AI response sanitization.
- **Keep JavaScript thin:** `src/background/`, `src/ui/`, and `src/options/` should exist primarily as glue around Chrome/Brave Extension APIs (`chrome.*`), DOM rendering, IndexedDB/`sql.js` bindings, and network `fetch()` I/O. Do **not** add new heavy parsers, regex pipelines, or in-memory caches in JS when they can run in `rust-core/`.
- **Standard workflow for every new capability or optimization:**
  1. Implement the logic in `rust-core/src/` using existing crates only (`serde`, `serde_json` — avoid adding heavy crates).
  2. Export a minimal C ABI function (`#[no_mangle] pub extern "C"`) in `rust-core/src/lib.rs` with Rust unit tests in `#[cfg(test)] mod tests`.
  3. Add a typed wrapper in `src/background/wasm-bridge.js` (keep JS fallbacks tiny and only for unexpected WASM load failures).
  4. Run `cargo test --manifest-path rust-core/Cargo.toml` and `npm run build.wasm` — keep `src/wasm/selecton_core.wasm` under **380 KB**.
  5. Verify the exported WASM function directly in `scripts/verify-extension.mjs`.

## 1. Environment & Commands

- **OS / Shell:** Windows PowerShell 5.1 — use `;` (not `&&`/`||`) and check `$LASTEXITCODE`.
- **Portable Toolchain:** Always source `. .\.toolchain\env.ps1` before running `cargo`, `node`, `npm`, or `git`. Contains Node v26 LTS, Rust `x86_64-pc-windows-gnu` + `wasm32-unknown-unknown`, and MinGit. Do **not** assume MSVC is installed.
- **Git push:** Use WSL Debian SSH:
  ```powershell
  wsl -d Debian --cd "E:\SelectON-extension" -- git push origin brave-optimized
  ```
- **Common commands:**
  - `cargo test --manifest-path rust-core/Cargo.toml` — run Rust unit tests (10 tests).
  - `npm run build.wasm` — compile `rust-core` to `src/wasm/selecton_core.wasm`.
  - `npm run seed.dict` — rebuild `src/data/tech-dictionary.sqlite` from `scripts/seed-data/*.json`.
  - `npm run build.chrome` / `npm run build.brave` — build MV3 bundle into `dist/` (strips Firefox-only keys).
  - `node scripts/verify-extension.mjs` — full automated verification suite (MV3, CSP, locales, security, WASM, SQLite, providers, AI Explain).
- **Windows note:** If `webpack` fails transiently with `EPERM: operation not permitted, mkdir ...`, retry once. `git commit` requires running outside restricted sandboxes if `.git/index.lock` is blocked.

## 2. Modular Architecture Map

| Layer | Path | Purpose |
|---|---|---|
| **Rust/WASM Core** | `rust-core/src/lib.rs` | C ABI exports, `alloc`/`dealloc`/`free_result`, `wasm_dict_preflight` |
| | `rust-core/src/cache.rs` | `LruCache` (2,000 entries, 30d TTL, `explanation`/`model` fields), `MissCache`, `DictionaryPayload` |
| | `rust-core/src/text_ops.rs` | `clean_ai_response`, `is_close_headword_match`, `parse_translation_response` (5 providers) |
| | `rust-core/src/dict_parse.rs` | WASM JSON parsers for Oxford, Free Dict, Wiktionary, KBBI, Wikipedia, custom APIs |
| | `rust-core/src/tech_dict.rs` | `dict_query_keys` normalization + EN/ID morphological stemming |
| | `rust-core/src/classify.rs` | Text classification & Indonesian detection |
| | `rust-core/src/currency.rs` | Currency & crypto conversion (dot `.` thousands, comma `,` decimal) |
| | `rust-core/src/units.rs` | Bidirectional metric/imperial + Indonesian units (`ons`, `inci`) |
| | `rust-core/src/time.rs` | Timezone conversion (WIB default) |
| | `rust-core/src/math.rs` | Safe recursive-descent math evaluator (no `eval`/`new Function`) |
| | `rust-core/src/html.rs` | HTML stripping & `id.wiktionary.org` MediaWiki extractor |
| **Background (ES Modules)** | `src/functions/background.js` | Thin MV3 service worker entry point, lifecycle & message router |
| | `src/background/wasm-bridge.js` | WASM loader, debounced cache persistence, typed FFI wrappers |
| | `src/background/tech-db-storage.js` | `sql.js` loader, IndexedDB (`selecton_tech_sqlite`), schema & built-in merge |
| | `src/background/tech-notes-db.js` | Personal term notes CRUD (`notes` table) |
| | `src/background/tech-db.js` | Tech dictionary lookup (`matchType`), CRUD, `.sqlite` export/import/reset |
| | `src/background/http-utils.js` | Timeouts, `AbortSignal` linking, lang helpers, `gtx` cooldown circuit breaker |
| | `src/background/local-ai.js` | Opt-in Browser AI / Ollama fallback (disabled by default) |
| | `src/background/translate-providers.js` | Multi-provider config, DeepL/LibreTranslate builders, `isCloseHeadwordMatch` |
| | `src/background/translation-engine.js` | Google `clients5`/`gtx`, MyMemory, DeepL, LibreTranslate + WASM JSON parsing |
| | `src/background/dict-providers.js` | Dictionary priority resolver, `raceProvidersByPriority` hedge racer, custom parsers |
| | `src/background/dictionary-engine.js` | Dictionary fetches, WASM preflight, miss cache, parallel race |
| | `src/background/lookup-orchestrator.js` | Combined dictionary-first + inline translation backfill (`translateOnly`, `needsTranslation`) |
| | `src/background/ai-explain.js` | Free cloud AI Explain providers (`openai/gpt-oss-20b`, `gemini-3.5-flash-lite`, `openrouter/free`, Pollinations) + auto fallback chain |
| | `src/background/ai-explain-service.js` | Reads API keys solely inside background worker + WASM cleanup & LRU cache |
| | `src/background/stream-port.js` | `selecton-lookup-stream` parallel multi-source port with `AbortController` |
| | `src/background/currency-updater.js` | Periodic fiat/crypto rate updater |
| **Content UI (Global Scope)** | `src/ui/buttons/hover-buttons/popup-dictionary-view.js` | Dictionary section renderer, headword match, context snippet extractor |
| | `src/ui/buttons/hover-buttons/popup-note-editor.js` | Inline SQLite personal note editor (`+ Note` / `✎ Note`) |
| | `src/ui/buttons/hover-buttons/popup-stream-view.js` | Multi-source pill bar + on-demand `✦ AI` Explain panel |
| | `src/ui/buttons/hover-buttons/translate-button.js` | Unified Translate+Dictionary button, hover card, `fillMissingInlineTranslation` |
| | `src/ui/buttons/hover-buttons/dictionary-button.js` | Standalone dictionary button (preserves inline translation) |
| | `src/ui/buttons/contextual-buttons.js` | Button priority order (`Search → Copy → Translate → Dictionary → Highlight → Expand → Copy Link → Quote`) |
| **Options Page** | `src/options/options.html` | Organized collapsible settings page |
| | `src/options/options.js` | Core settings binding, import/export, markers, diagnostics |
| | `src/options/providers-manager.js` | Dictionary & Translation provider priority managers |
| | `src/options/tech-dict-manager.js` | SQLite Technical Dictionary + Saved Notes managers |
| **Data & Scripts** | `scripts/seed-data/*.json` | Curated seed entries (158 terms, 166 aliases across 5 categories) |
| | `scripts/seed-tech-db.mjs` | Generates `src/data/tech-dictionary.sqlite` (`--if-missing` safe on build) |
| | `scripts/verify-extension.mjs` | Automated build, MV3, security, WASM & SQLite verification |

## 3. Non-Negotiable Engineering Rules

1. **Use Rust/WebAssembly first:** Always implement compute-intensive, parsing, normalization, stemming, caching, conversion, ranking, and sanitization logic in `rust-core/` (see Section 0). JavaScript should stay a thin extension-API, DOM, SQLite/IndexedDB, and network layer.
2. **English-only UI:** Keep all extension UI labels strictly in `src/_locales/en/messages.json`. **Never** create `src/_locales/id/`.
3. **Preserve Indonesian (`id`) optimizations:** `id ↔ en` reverse translation (without mislabeling English acronyms), `IDR`/`USD`, dot `.` thousands / comma `,` decimal formatting, KBBI via `id.wiktionary.org` MediaWiki API, Indonesian units (`ons`, `inci`), WIB timezone, and Indonesian default for `✦ AI` explanations (`aiExplainLanguage: "id"`).
4. **Global-scope content script bundling:** `@mcler/webpack-concat-plugin` concatenates `./src/data/*.js`, `./src/functions/**` (excluding `background.js`), `./src/ui/**/**`, and `./src/index.js` into `dist/content.js`.
   - **Never** use `import`/`export` in content scripts.
   - Keep `ConcatPlugin` glob at `./src/data/*.js` so `.sqlite`/`.md`/`.json` files never leak into `dist/content.js`.
   - End files cleanly with newlines and semicolons on expression statements so Terser minification never collides across concatenated files.
5. **MV3 Brave compliance:**
   - No `new Function()` or `eval()` in `dist/content.js`.
   - No `window.open()` in `dist/background.js`.
   - Preserve `'wasm-unsafe-eval'` in `content_security_policy.extension_pages` and `output: { clean: true }` in `webpack.config.js`.
   - Read API keys strictly inside the background service worker from `chrome.storage.local`; never pass keys through content scripts.
6. **Cloud-first AI Explain:** `aiExplainProvider: "auto"` must **never** invoke Local AI. Local AI (`localAiEnabled`) defaults to `false`.
7. **Keep inline translation on dictionary popups:** Do not drop secondary translation with overly aggressive abort timers; keep `translateOnly` backfill and `needsTranslation` intact.
8. **WASM size budget:** Keep `src/wasm/selecton_core.wasm` under `380 * 1024` bytes (checked by `verify-extension.mjs`).
9. **Git hygiene:** Never commit `*.pem`, `*.crx`, `desktop.ini`, `node_modules/`, `dist/`, `rust-core/target/`, or `.toolchain/`.

## 4. Verification Checklist (Before Every Push)

1. `cargo test --manifest-path rust-core/Cargo.toml`
2. `npm run build.wasm` *(if `rust-core/` changed)*
3. `npm run build.chrome`
4. `node scripts/verify-extension.mjs`
