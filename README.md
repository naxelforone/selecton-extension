# SelectON — Brave Optimized (Rust/WASM)

A fast, privacy-focused **Manifest V3** browser extension fork of [SelectON](https://github.com/emvaized/selecton-extension), rebuilt with a **Rust/WebAssembly core**, an editable offline **SQLite 3 Technical Dictionary + Personal Notes**, unified **Dictionary-first + Translate** popups, optional **multi-provider translation**, and on-demand **`✦ AI` Explain**.

> Built and tuned for Brave / Chromium MV3 with **English UI** and **Indonesian (`id`)** translation/conversion optimizations.

---

## Key Features

- **Rust/WebAssembly Engine (`rust-core/` → `selecton_core.wasm`, ~335 KB)**
  - Zero-`eval` safe math evaluator, currency/crypto converter, bidirectional metric/imperial + Indonesian unit converter (`ons`, `inci`), WIB timezone converter, HTML stripper, and Indonesian detection.
  - High-speed **LRU cache** (2,000 entries, 30-day TTL) + negative **miss cache** + single-call **preflight** across dictionary & multi-provider translation caches.
  - In-WASM JSON parsing for Oxford Languages, Free Dictionary, Wiktionary, KBBI, Wikipedia, Google Translate (`clients5`/`gtx`), MyMemory, DeepL Free, and LibreTranslate.
  - Linear-time AI explanation sanitizer (`<think>` block & markdown stripping) and alphanumeric headword-inflection matching.
- **Offline SQLite 3 Technical Dictionary + Personal Notes (`sql.js` + IndexedDB)**
  - Ships with **158 curated terms / 166 aliases** across **Computers, Programming, Security, Physics, and Tech & AI** (stored in `src/data/tech-dictionary.sqlite`, persisted in IndexedDB `selecton_tech_sqlite`).
  - Editable via **Options → Technical Dictionary (SQLite)** or any external SQLite tool (DB Browser for SQLite, DBeaver, `sqlite3`). Supports `.sqlite` export/import/merge/reset. See [TECH_DICTIONARY.md](./src/data/TECH_DICTIONARY.md).
  - **Personal Term Notes:** click `+ Note` / `✎ Note` in any popup header to attach searchable notes saved inside SQLite.
- **Unified Dictionary-First + Inline Translation Popup**
  - Combines Translate and Dictionary into one clean popup ordered **`Search → Copy → Translate → Dictionary → Highlight → Expand → Copy Link → Quote`**.
  - Parallel priority racing with 900 ms hedge fallback + click-to-stream multi-source pill bar (`Tech DB`, `Oxford`, `KBBI`, `Free Dict`, `Wiktionary`, `Wikipedia`, `Translate`).
  - Always preserves the **inline translation** (`incorporate → menggabungkan`) alongside dictionary definitions using automatic background backfill.
  - Smart **match-quality detection** (`matchType`) prevents loose alias matches from hijacking distinct words and shows `≈ matched for "<query>"` when headwords differ.
- **Optional Multi-Provider Translation**
  - Default: **Google Translate** (fast, keyless, `id ↔ en` auto-reverse).
  - Optional toggles in **Options → Translation & AI Explain**: **MyMemory** (free; optional email boosts quota 5k → 50k chars/day), **DeepL API Free** (500k chars/mo free tier with `:fx` key), and **LibreTranslate** (self-hosted/custom URL).
  - Hover queries only your #1 provider (cached); clicking compares all enabled providers in parallel.
- **On-Demand `✦ AI` Explain (Free Cloud APIs)**
  - Click **`✦ AI`** in the popup header to get a context-aware explanation (captures ~160 chars of surrounding sentence, toggleable in Options) **in Bahasa Indonesia by default** (configurable).
  - Zero calls until clicked; results are cached in Rust/WASM LRU memory.
  - Cloud-only `Auto` fallback chain: **Groq** (`openai/gpt-oss-20b` → `qwen/qwen3.8-27b`) → **Google Gemini** (`gemini-3.5-flash-lite` → `gemini-3.1-flash-lite`) → **OpenRouter** (`openrouter/free`) → keyless **Pollinations.ai**.
  - API keys stay exclusively in `chrome.storage.local` and are read only by the background service worker.
- **Brave MV3 & Indonesian Optimizations**
  - Strict MV3 CSP (`script-src 'self' 'wasm-unsafe-eval'`), no `new Function()` / `eval()` in content scripts, no `window.open()` in background.
  - Indonesian number formatting (dot `.` thousands, comma `,` decimal), `IDR`/`USD` defaults, `Rp 50.000,-`, `Rp 150rb`, `2,5 jt IDR`, KBBI via `id.wiktionary.org`, and WIB timezone conversion.
  - Local AI (Ollama / Browser AI) is **disabled by default** and strictly opt-in.

---

## Architecture Overview

| Component | Entry / Directory | Bundling |
|---|---|---|
| Rust/WASM Core | `rust-core/src/` → `src/wasm/selecton_core.wasm` | `cargo build --release --target wasm32-unknown-unknown` |
| Background Service Worker | `src/functions/background.js` + `src/background/*.js` | Webpack ES module bundle (`dist/background.js`) |
| Content Script UI | `src/data/*.js`, `src/functions/**`, `src/ui/**`, `src/index.js` | Concatenated global scope (`dist/content.js`) |
| Options & Managers | `src/options/{options,providers-manager,tech-dict-manager}.js` | Copied static assets (`dist/options/`) |
| Technical Dictionary DB | `scripts/seed-data/*.json` → `src/data/tech-dictionary.sqlite` | `sql.js` + IndexedDB (`dist/data/`) |

For contributor and AI agent conventions, see [AGENT.md](./AGENT.md).

---

## Building & Verifying

### Prerequisites
- Node.js (v20+ / v26 LTS) & npm
- Rust with `wasm32-unknown-unknown` target *(only required when modifying `rust-core/`)*
  - On Windows with the project's portable toolchain: run `. .\.toolchain\env.ps1` first.

### Commands
```powershell
# Install dependencies
npm install

# Run Rust unit tests & rebuild WASM core
cargo test --manifest-path rust-core/Cargo.toml
npm run build.wasm

# Rebuild SQLite dictionary from scripts/seed-data/*.json
npm run seed.dict

# Build Brave / Chrome MV3 extension into dist/
npm run build.chrome

# Run full automated verification suite
node scripts/verify-extension.mjs
```

### Load in Brave / Chrome
1. Open `brave://extensions` (or `chrome://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select the `dist/` folder.
4. Click **Test page** in extension settings to try conversions, SQLite terms, inline translation, notes, and `✦ AI` Explain.

---

## Credits
Based on upstream [SelectON](https://github.com/emvaized/selecton-extension) by emvaized. Currency rates powered by [fawazahmed0/exchange-api](https://github.com/fawazahmed0/exchange-api) and CryptoCompare.
