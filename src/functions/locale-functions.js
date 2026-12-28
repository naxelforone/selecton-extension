function setDefaultLocales() {
    /// Optimized defaults for Indonesian users (Brave/WASM fork):
    /// Target language: Bahasa Indonesia (id), auto-reverses to English (en) for Indonesian text.
    /// Currency: IDR (primary) <-> USD (secondary). Metric system.
    chrome.storage.local.set({
        'convertToCurrency': 'IDR',
        'convertToCurrencySecondary': 'USD',
        'languageToTranslate': 'id',
        'preferredMetricsSystem': 'metric',
    });
}
