// SelectON MV3 service worker entry point: lifecycle, notifications & message router
import {
  initWasm,
  wasmAnalyzeAndConvert,
  wasmCacheStats,
  wasmCacheClear,
} from '../background/wasm-bridge.js';
import {
  initTechDb,
  getTechDbSummaryAndTerms,
  upsertTechTerm,
  deleteTechTerm,
  exportTechSqliteBytes,
  importTechSqliteBytes,
  resetTechDbToBuiltin,
  upsertTermNote,
  deleteTermNote,
  getTermNotes,
} from '../background/tech-db.js';
import { fetchJsonWithTimeout } from '../background/http-utils.js';
import { testLocalAiConnection } from '../background/local-ai.js';
import { clearProviderMissCache } from '../background/dictionary-engine.js';
import { handleTranslateFast, handleDictionaryLookup } from '../background/lookup-orchestrator.js';
import { handleAiExplain, handleTestAiExplain } from '../background/ai-explain-service.js';
import { fetchCurrencyRates } from '../background/currency-updater.js';
import { registerLookupStreamPort } from '../background/stream-port.js';

// Warm up WASM and SQLite dictionary lazily on startup (non-blocking)
initWasm().catch((e) => console.warn('SelectON WASM init warning:', e));
initTechDb().catch((e) => console.warn('SelectON SQLite DB init warning:', e));
registerLookupStreamPort();

function displayNotification(title, message, link, image) {
  chrome.notifications.create(
    {
      type: 'basic',
      iconUrl: image ?? './assets/icons/logo-new.png',
      title,
      message,
    },
    (notificationId) => {
      if (link) {
        chrome.notifications.onClicked.addListener(function handleClick(id) {
          if (id === notificationId) {
            chrome.tabs.create({ url: link, active: true });
            chrome.notifications.onClicked.removeListener(handleClick);
          }
        });
      }
    }
  );
}

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    chrome.tabs.create({ url: chrome.runtime.getURL('options/test-page.html') });
  } else if (details.reason === 'update' && !details.temporary) {
    chrome.storage.local.get(['showUpdateNotification'], (val) => {
      const shouldShow = val.showUpdateNotification !== false;
      if (shouldShow) {
        const manifest = chrome.runtime.getManifest();
        displayNotification(
          chrome.i18n.getMessage('updateNotificationTitle', manifest.version) ||
            `SelectON updated to ${manifest.version}`,
          chrome.i18n.getMessage('updateNotificationMessage') ||
            'Rust/WASM engine and Brave optimizations active.',
          chrome.runtime.getURL('options/test-page.html')
        );
      }
    });
  }
});

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (!request || !request.type) return false;
  const p = request.payload || {};

  switch (request.type) {
    case 'selecton-open-new-tab': {
      chrome.tabs.create({
        url: request.url,
        active: request.focused !== false,
        index: sender && sender.tab ? sender.tab.index + 1 : undefined,
      });
      sendResponse({ ok: true });
      return false;
    }

    case 'selecton-no-clipboard-permission-message': {
      displayNotification(
        'Clipboard access was not granted',
        'Could not paste to this field without clipboard access'
      );
      sendResponse({ ok: true });
      return false;
    }

    case 'check_currencies':
      fetchCurrencyRates(request.debugMode, request.currenciesList);
      return false;

    case 'background_fetch':
      fetchJsonWithTimeout(request.url, {}, request.timeoutMs || 4500)
        .then((data) => sendResponse(data))
        .catch(() => sendResponse(null));
      return true;

    case 'wasm_analyze':
      wasmAnalyzeAndConvert(p)
        .then((res) => sendResponse({ ok: true, data: res }))
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;

    case 'translate_fast':
      handleTranslateFast(p)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err?.message || 'Translation failed' }));
      return true;

    case 'dictionary_lookup':
      handleDictionaryLookup(p)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err?.message || 'Dictionary lookup failed' }));
      return true;

    case 'cache_stats':
      wasmCacheStats()
        .then((res) => sendResponse({ ok: true, entries: res ? res.entries : 0 }))
        .catch(() => sendResponse({ ok: false, entries: 0 }));
      return true;

    case 'cache_clear':
      wasmCacheClear()
        .then(() => sendResponse({ ok: true, entries: 0 }))
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;

    case 'test_local_ai':
      testLocalAiConnection(p)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, message: err.message }));
      return true;

    case 'ai_explain':
      handleAiExplain(p)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err?.message || 'AI explanation failed' }));
      return true;

    case 'test_ai_explain':
      handleTestAiExplain(p)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, message: err?.message || 'Test failed' }));
      return true;

    case 'tech_db_query':
      getTechDbSummaryAndTerms(p)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err?.message || 'Query failed' }));
      return true;

    case 'tech_db_upsert':
      upsertTechTerm(p)
        .then((res) => { clearProviderMissCache(); sendResponse(res); })
        .catch((err) => sendResponse({ ok: false, error: err?.message || 'Save failed' }));
      return true;

    case 'tech_db_delete':
      deleteTechTerm(p.id ?? p.term)
        .then((res) => { clearProviderMissCache(); sendResponse(res); })
        .catch((err) => sendResponse({ ok: false, error: err?.message || 'Delete failed' }));
      return true;

    case 'tech_db_export':
      exportTechSqliteBytes()
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err?.message || 'Export failed' }));
      return true;

    case 'tech_db_import':
      importTechSqliteBytes(p.bytes || [], p.mode || 'replace')
        .then((res) => { clearProviderMissCache(); sendResponse(res); })
        .catch((err) => sendResponse({ ok: false, error: err?.message || 'Import failed' }));
      return true;

    case 'tech_db_reset':
      resetTechDbToBuiltin()
        .then((res) => { clearProviderMissCache(); sendResponse(res); })
        .catch((err) => sendResponse({ ok: false, error: err?.message || 'Reset failed' }));
      return true;

    case 'tech_note_upsert':
      upsertTermNote(p)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err?.message || 'Save note failed' }));
      return true;

    case 'tech_note_delete':
      deleteTermNote(p.id ?? p.term)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err?.message || 'Delete note failed' }));
      return true;

    case 'tech_note_list':
      getTermNotes(p)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err?.message || 'List notes failed' }));
      return true;

    default:
      return false;
  }
});
