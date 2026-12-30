// ====================================
// Dictionary Providers & Priority UI
// ====================================

const DEFAULT_DICT_PROVIDERS_UI = [
    { id: 'tech_sqlite', name: 'Technical Dictionary (SQLite)', type: 'builtin', enabled: true },
    { id: 'oxford', name: 'Oxford Languages', type: 'builtin', enabled: true },
    { id: 'kbbi', name: 'KBBI (Wiktionary ID)', type: 'builtin', enabled: true },
    { id: 'free_dict', name: 'Free Dictionary API', type: 'builtin', enabled: true },
    { id: 'wiktionary', name: 'Wiktionary (EN)', type: 'builtin', enabled: true },
    { id: 'wikipedia', name: 'Wikipedia', type: 'builtin', enabled: true },
];

const DICT_PROVIDER_PRESETS = {
    custom_json: {
        name: '',
        url: '',
        appId: '',
        jsonPath: '',
    },
    freedictionaryapi: {
        name: 'FreeDictionaryAPI.com',
        url: 'https://freedictionaryapi.com/api/v1/entries/en/%s',
        appId: '',
        jsonPath: '',
    },
    oxford_official: {
        name: 'Oxford Official API v2',
        url: 'https://od-api-sandbox.oxforddictionaries.com/api/v2/entries/en-gb/%s',
        appId: '',
        jsonPath: '',
    },
    merriam_webster: {
        name: 'Merriam-Webster Collegiate',
        url: 'https://www.dictionaryapi.com/api/v3/references/collegiate/json/%s?key=%k',
        appId: '',
        jsonPath: '',
    },
    api_ninjas: {
        name: 'API Ninjas Dictionary',
        url: 'https://api.api-ninjas.com/v1/dictionary?word=%s',
        appId: '',
        jsonPath: '',
    },
};

function mergeWithDefaultDictProviders(rawList) {
    const builtins = new Set(DEFAULT_DICT_PROVIDERS_UI.map((p) => p.id));
    const list = Array.isArray(rawList) ? rawList : [];
    const seen = new Set();
    const out = [];
    for (const item of list) {
        if (!item || !item.id || seen.has(item.id)) continue;
        seen.add(item.id);
        out.push({ ...item, enabled: item.enabled !== false });
    }
    for (const def of DEFAULT_DICT_PROVIDERS_UI) {
        if (!seen.has(def.id)) out.push({ ...def });
    }
    return out.map((p) => (builtins.has(p.id) ? { ...p, type: 'builtin' } : p));
}

function initTranslationProvidersManager() {
    const section = document.getElementById('translationSection');
    const container = document.getElementById('translationProvidersContainer');
    if (!container) return;

    const defaults = [
        { id: 'google', name: 'Google Translate', enabled: true },
        { id: 'mymemory', name: 'MyMemory (Free)', enabled: false, email: '' },
        { id: 'deepl_free', name: 'DeepL API Free', enabled: false, apiKey: '' },
        { id: 'libretranslate', name: 'LibreTranslate', enabled: false, endpoint: 'http://127.0.0.1:5000/translate', apiKey: '' },
    ];

    let providers = defaults.map((p) => ({ ...p }));

    function mergeList(rawList) {
        const byId = new Map();
        const order = [];
        if (Array.isArray(rawList)) {
            for (const item of rawList) {
                if (!item || !item.id) continue;
                const def = defaults.find((d) => d.id === item.id);
                if (!def || byId.has(item.id)) continue;
                byId.set(item.id, { ...def, ...item });
                order.push(item.id);
            }
        }
        for (const def of defaults) {
            if (!byId.has(def.id)) {
                byId.set(def.id, { ...def });
                order.push(def.id);
            }
        }
        return order.map((id) => byId.get(id));
    }

    function refreshSectionHeight() {
        if (section && section.style.maxHeight && section.style.maxHeight !== '0px') {
            section.style.maxHeight = `${section.scrollHeight + 48}px`;
        }
    }

    function saveProviders() {
        if (userConfigs) userConfigs.translationProviders = providers;
        chrome.storage.local.set({ translationProviders: providers });
    }

    function render() {
        container.innerHTML = '';
        providers.forEach((p, idx) => {
            const row = document.createElement('div');
            row.className = 'dict-provider-row';
            row.style.flexWrap = 'wrap';

            const rank = document.createElement('span');
            rank.className = 'dict-provider-rank';
            rank.textContent = String(idx + 1);
            row.appendChild(rank);

            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = Boolean(p.enabled);
            cb.addEventListener('change', () => {
                p.enabled = cb.checked;
                saveProviders();
                render();
            });
            row.appendChild(cb);

            const info = document.createElement('div');
            info.className = 'dict-provider-info';
            const title = document.createElement('div');
            title.className = 'dict-provider-name';
            title.textContent = p.name;
            info.appendChild(title);

            if (p.id === 'mymemory') {
                const sub = document.createElement('div');
                sub.className = 'dict-provider-meta';
                sub.textContent = 'Keyless (5k/day, or 50k/day with optional email)';
                info.appendChild(sub);
            } else if (p.id === 'deepl_free') {
                const sub = document.createElement('div');
                sub.className = 'dict-provider-meta';
                sub.textContent = '500k chars/mo free tier (requires API key)';
                info.appendChild(sub);
            } else if (p.id === 'libretranslate') {
                const sub = document.createElement('div');
                sub.className = 'dict-provider-meta';
                sub.textContent = 'Self-hosted / custom instance URL';
                info.appendChild(sub);
            }
            row.appendChild(info);

            const ctrls = document.createElement('div');
            ctrls.className = 'dict-provider-actions';
            const upBtn = document.createElement('button');
            upBtn.type = 'button';
            upBtn.textContent = '↑';
            upBtn.disabled = idx === 0;
            upBtn.title = 'Move up';
            upBtn.addEventListener('click', () => {
                const tmp = providers[idx - 1];
                providers[idx - 1] = providers[idx];
                providers[idx] = tmp;
                saveProviders();
                render();
            });
            ctrls.appendChild(upBtn);

            const dnBtn = document.createElement('button');
            dnBtn.type = 'button';
            dnBtn.textContent = '↓';
            dnBtn.disabled = idx === providers.length - 1;
            dnBtn.title = 'Move down';
            dnBtn.addEventListener('click', () => {
                const tmp = providers[idx + 1];
                providers[idx + 1] = providers[idx];
                providers[idx] = tmp;
                saveProviders();
                render();
            });
            ctrls.appendChild(dnBtn);
            row.appendChild(ctrls);

            // Optional inline config inputs only when provider is enabled
            if (p.enabled && p.id === 'mymemory') {
                const emailIn = document.createElement('input');
                emailIn.type = 'email';
                emailIn.placeholder = 'Optional email for 50,000 chars/day quota';
                emailIn.value = p.email || '';
                emailIn.style.cssText = 'width:100%;margin-top:4px;box-sizing:border-box;font-size:11px;';
                emailIn.addEventListener('input', () => {
                    p.email = emailIn.value.trim();
                    saveProviders();
                });
                row.appendChild(emailIn);
            } else if (p.enabled && p.id === 'deepl_free') {
                const keyIn = document.createElement('input');
                keyIn.type = 'password';
                keyIn.placeholder = 'DeepL Free API key (ends with :fx)';
                keyIn.value = p.apiKey || '';
                keyIn.autocomplete = 'off';
                keyIn.style.cssText = 'width:100%;margin-top:4px;box-sizing:border-box;font-size:11px;';
                keyIn.addEventListener('input', () => {
                    p.apiKey = keyIn.value.trim();
                    saveProviders();
                });
                row.appendChild(keyIn);
            } else if (p.enabled && p.id === 'libretranslate') {
                const epIn = document.createElement('input');
                epIn.type = 'text';
                epIn.placeholder = 'http://127.0.0.1:5000/translate';
                epIn.value = p.endpoint || 'http://127.0.0.1:5000/translate';
                epIn.style.cssText = 'width:100%;margin-top:4px;box-sizing:border-box;font-size:11px;';
                epIn.addEventListener('input', () => {
                    p.endpoint = epIn.value.trim();
                    saveProviders();
                });
                row.appendChild(epIn);
                const keyIn = document.createElement('input');
                keyIn.type = 'password';
                keyIn.placeholder = 'Optional LibreTranslate API key';
                keyIn.value = p.apiKey || '';
                keyIn.autocomplete = 'off';
                keyIn.style.cssText = 'width:100%;margin-top:4px;box-sizing:border-box;font-size:11px;';
                keyIn.addEventListener('input', () => {
                    p.apiKey = keyIn.value.trim();
                    saveProviders();
                });
                row.appendChild(keyIn);
            }

            container.appendChild(row);
        });
        refreshSectionHeight();
    }

    chrome.storage.local.get(['translationProviders'], (res) => {
        providers = mergeList(res && res.translationProviders);
        render();
    });
}

function initDictionaryProvidersManager() {
    const section = document.getElementById('dictionarySection');
    const container = document.getElementById('dictionaryProvidersContainer');
    const presetEl = document.getElementById('dictProviderPreset');
    const nameEl = document.getElementById('dictProviderName');
    const urlEl = document.getElementById('dictProviderUrl');
    const appIdEl = document.getElementById('dictProviderAppId');
    const apiKeyEl = document.getElementById('dictProviderApiKey');
    const jsonPathEl = document.getElementById('dictProviderJsonPath');
    const addBtn = document.getElementById('addDictProviderBtn');
    const resetBtn = document.getElementById('resetDictProvidersBtn');
    const statusEl = document.getElementById('dictProvidersStatus');

    if (!container) return;

    let providersList = [];

    function refreshSectionHeight() {
        if (section && section.style.maxHeight) {
            section.style.maxHeight = section.scrollHeight + 'px';
        }
    }

    function setStatus(msg, isError = false) {
        if (!statusEl) return;
        statusEl.style.color = isError ? '#d9534f' : '#2e8b57';
        statusEl.textContent = msg || '';
        refreshSectionHeight();
    }

    function saveProviders() {
        if (userConfigs) userConfigs.dictionaryProviders = providersList;
        chrome.storage.local.set({ dictionaryProviders: providersList });
    }

    function renderProviders() {
        container.innerHTML = '';
        providersList.forEach((prov, idx) => {
            const row = document.createElement('div');
            row.className = 'dict-provider-row' + (prov.enabled === false ? ' is-disabled' : '');

            const main = document.createElement('div');
            main.className = 'dict-provider-main';

            const rank = document.createElement('span');
            rank.className = 'dict-provider-rank';
            rank.textContent = String(idx + 1);
            main.appendChild(rank);

            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = prov.enabled !== false;
            cb.title = 'Enable / disable provider';
            cb.addEventListener('change', () => {
                providersList[idx].enabled = cb.checked;
                saveProviders();
                renderProviders();
            });
            main.appendChild(cb);

            const name = document.createElement('span');
            name.className = 'dict-provider-name';
            name.textContent = prov.name || prov.id;
            if (prov.url) name.title = prov.url;
            main.appendChild(name);

            const badge = document.createElement('span');
            badge.className = 'tech-dict-badge' + (prov.type === 'builtin' ? '' : ' tech-dict-badge-user');
            badge.textContent = prov.type === 'builtin' ? 'Built-in' : 'Custom';
            main.appendChild(badge);

            const actions = document.createElement('div');
            actions.className = 'dict-provider-actions';

            const upBtn = document.createElement('button');
            upBtn.type = 'button';
            upBtn.textContent = '▲';
            upBtn.title = 'Move up (higher priority)';
            upBtn.disabled = idx === 0;
            upBtn.addEventListener('click', () => {
                if (idx === 0) return;
                const tmp = providersList[idx - 1];
                providersList[idx - 1] = providersList[idx];
                providersList[idx] = tmp;
                saveProviders();
                renderProviders();
            });
            actions.appendChild(upBtn);

            const downBtn = document.createElement('button');
            downBtn.type = 'button';
            downBtn.textContent = '▼';
            downBtn.title = 'Move down (lower priority)';
            downBtn.disabled = idx === providersList.length - 1;
            downBtn.addEventListener('click', () => {
                if (idx >= providersList.length - 1) return;
                const tmp = providersList[idx + 1];
                providersList[idx + 1] = providersList[idx];
                providersList[idx] = tmp;
                saveProviders();
                renderProviders();
            });
            actions.appendChild(downBtn);

            if (prov.type !== 'builtin') {
                const delBtn = document.createElement('button');
                delBtn.type = 'button';
                delBtn.textContent = '✕';
                delBtn.title = 'Remove custom provider';
                delBtn.addEventListener('click', () => {
                    providersList.splice(idx, 1);
                    saveProviders();
                    renderProviders();
                    setStatus(`Removed "${prov.name}".`);
                });
                actions.appendChild(delBtn);
            }

            row.appendChild(main);
            row.appendChild(actions);
            container.appendChild(row);
        });
        refreshSectionHeight();
    }

    chrome.storage.local.get(['dictionaryProviders'], (data) => {
        providersList = mergeWithDefaultDictProviders(data && data.dictionaryProviders);
        renderProviders();
    });

    if (presetEl) {
        presetEl.addEventListener('change', () => {
            const p = DICT_PROVIDER_PRESETS[presetEl.value];
            if (!p) return;
            if (presetEl.value !== 'custom_json') {
                nameEl.value = p.name;
                urlEl.value = p.url;
                appIdEl.value = p.appId;
                jsonPathEl.value = p.jsonPath;
            }
            refreshSectionHeight();
        });
    }

    if (addBtn) {
        addBtn.addEventListener('click', () => {
            const name = (nameEl && nameEl.value.trim()) || '';
            const url = (urlEl && urlEl.value.trim()) || '';
            if (!name || !url) {
                setStatus('Provider Name and URL template are required.', true);
                return;
            }
            if (!/^https?:\/\//i.test(url)) {
                setStatus('URL template must start with http:// or https://', true);
                return;
            }
            const type = (presetEl && presetEl.value) || 'custom_json';
            const newProv = {
                id: `custom_${Date.now()}`,
                name,
                type,
                url,
                appId: (appIdEl && appIdEl.value.trim()) || '',
                apiKey: (apiKeyEl && apiKeyEl.value.trim()) || '',
                jsonPath: (jsonPathEl && jsonPathEl.value.trim()) || '',
                enabled: true,
            };
            providersList.push(newProv);
            saveProviders();
            renderProviders();
            nameEl.value = '';
            urlEl.value = '';
            if (appIdEl) appIdEl.value = '';
            if (apiKeyEl) apiKeyEl.value = '';
            if (jsonPathEl) jsonPathEl.value = '';
            setStatus(`Added "${name}" to dictionary providers.`);
        });
    }

    if (resetBtn) {
        resetBtn.addEventListener('click', () => {
            providersList = DEFAULT_DICT_PROVIDERS_UI.map((p) => ({ ...p }));
            saveProviders();
            renderProviders();
            setStatus('Restored default provider order.');
        });
    }
}
