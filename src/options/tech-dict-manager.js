// ====================================
// Technical Dictionary (SQLite) Manager
// ====================================

function initTechDictionaryManager() {
    const section = document.getElementById('techDictionarySection');
    const statsEl = document.getElementById('techDictStatsText');
    const searchEl = document.getElementById('techDictSearch');
    const catFilterEl = document.getElementById('techDictCategoryFilter');
    const onlyUserEl = document.getElementById('techDictOnlyUser');
    const listEl = document.getElementById('techDictList');
    const statusEl = document.getElementById('techDictStatus');

    const editIdEl = document.getElementById('techDictEditId');
    const editorTitleEl = document.getElementById('techDictEditorTitle');
    const termEl = document.getElementById('techDictTerm');
    const aliasesEl = document.getElementById('techDictAliases');
    const categoryEl = document.getElementById('techDictCategory');
    const posEl = document.getElementById('techDictPos');
    const idGlossEl = document.getElementById('techDictIdGloss');
    const synonymsEl = document.getElementById('techDictSynonyms');
    const definitionEl = document.getElementById('techDictDefinition');
    const exampleEl = document.getElementById('techDictExample');

    const saveBtn = document.getElementById('techDictSaveBtn');
    const clearFormBtn = document.getElementById('techDictClearFormBtn');
    const exportBtn = document.getElementById('techDictExportBtn');
    const importFileEl = document.getElementById('techDictImportFile');
    const importModeEl = document.getElementById('techDictImportMode');
    const importBtn = document.getElementById('techDictImportBtn');
    const resetBtn = document.getElementById('techDictResetBtn');

    if (!section || !listEl || !saveBtn) return;

    let searchTimer = null;
    let resetConfirmTimer = null;
    let resetArmed = false;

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

    function updateStatsUI(stats) {
        if (!stats) return;
        if (statsEl) {
            statsEl.textContent = `Built-in: ${stats.builtinCount || 0} · Custom: ${stats.userCount || 0} · Notes: ${stats.noteCount || 0} · Total: ${stats.totalTerms || 0} (${stats.totalAliases || 0} aliases)`;
        }
        if (catFilterEl && Array.isArray(stats.categories)) {
            const prev = catFilterEl.value;
            catFilterEl.innerHTML = '';
            const allOpt = document.createElement('option');
            allOpt.value = '';
            allOpt.textContent = 'All categories';
            catFilterEl.appendChild(allOpt);
            for (const cat of stats.categories) {
                const opt = document.createElement('option');
                opt.value = cat;
                opt.textContent = cat;
                if (cat === prev) opt.selected = true;
                catFilterEl.appendChild(opt);
            }
        }
    }

    function clearForm() {
        editIdEl.value = '';
        editorTitleEl.textContent = 'Add / Edit Term';
        termEl.value = '';
        aliasesEl.value = '';
        categoryEl.value = 'Custom';
        posEl.value = 'noun';
        idGlossEl.value = '';
        synonymsEl.value = '';
        definitionEl.value = '';
        exampleEl.value = '';
    }

    function populateForm(item) {
        editIdEl.value = item.id ? String(item.id) : '';
        editorTitleEl.textContent = `Editing: ${item.term}`;
        termEl.value = item.term || '';
        aliasesEl.value = Array.isArray(item.aliases) ? item.aliases.join(', ') : '';
        categoryEl.value = item.category || 'Custom';
        posEl.value = item.pos || 'noun';
        idGlossEl.value = item.idGloss || '';
        synonymsEl.value = Array.isArray(item.synonyms) ? item.synonyms.join(', ') : '';
        definitionEl.value = item.definition || '';
        exampleEl.value = item.example || '';
        termEl.focus();
        refreshSectionHeight();
    }

    function renderTerms(terms) {
        listEl.innerHTML = '';
        if (!Array.isArray(terms) || terms.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'tech-dict-empty';
            empty.textContent = 'No matching terms found.';
            listEl.appendChild(empty);
            refreshSectionHeight();
            return;
        }

        for (const item of terms) {
            const row = document.createElement('div');
            row.className = 'tech-dict-row';

            const main = document.createElement('div');
            main.className = 'tech-dict-row-main';

            const title = document.createElement('div');
            title.className = 'tech-dict-row-title';

            const name = document.createElement('strong');
            name.textContent = item.term;
            title.appendChild(name);

            const catBadge = document.createElement('span');
            catBadge.className = 'tech-dict-badge';
            catBadge.textContent = item.category || 'Tech';
            title.appendChild(catBadge);

            if (item.isUser) {
                const userBadge = document.createElement('span');
                userBadge.className = 'tech-dict-badge tech-dict-badge-user';
                userBadge.textContent = 'Custom';
                title.appendChild(userBadge);
            }

            main.appendChild(title);

            const def = document.createElement('div');
            def.className = 'tech-dict-row-def';
            def.textContent = item.definition || '';
            main.appendChild(def);

            const actions = document.createElement('div');
            actions.className = 'tech-dict-row-actions';

            const editBtn = document.createElement('button');
            editBtn.type = 'button';
            editBtn.textContent = 'Edit';
            editBtn.addEventListener('click', () => populateForm(item));
            actions.appendChild(editBtn);

            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.textContent = 'Delete';
            delBtn.addEventListener('click', () => {
                chrome.runtime.sendMessage(
                    { type: 'tech_db_delete', payload: { id: item.id, term: item.term } },
                    (res) => {
                        if (chrome.runtime.lastError || !res || !res.ok) {
                            setStatus('Failed to delete term.', true);
                            return;
                        }
                        setStatus(`Deleted "${item.term}".`);
                        if (editIdEl.value === String(item.id)) clearForm();
                        loadTerms();
                    }
                );
            });
            actions.appendChild(delBtn);

            row.appendChild(main);
            row.appendChild(actions);
            listEl.appendChild(row);
        }
        refreshSectionHeight();
    }

    function loadTerms() {
        chrome.runtime.sendMessage(
            {
                type: 'tech_db_query',
                payload: {
                    query: searchEl ? searchEl.value.trim() : '',
                    category: catFilterEl ? catFilterEl.value : '',
                    onlyUser: Boolean(onlyUserEl && onlyUserEl.checked),
                    limit: 200,
                },
            },
            (res) => {
                if (chrome.runtime.lastError || !res || !res.ok) {
                    if (statsEl) statsEl.textContent = 'Built-in: — · Custom: — · Total: —';
                    return;
                }
                updateStatsUI(res.stats);
                renderTerms(res.terms || []);
            }
        );
    }

    const notesListEl = document.getElementById('techNotesList');

    function renderNotes(notes) {
        if (!notesListEl) return;
        notesListEl.innerHTML = '';
        if (!Array.isArray(notes) || notes.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'tech-dict-empty';
            empty.textContent = 'No saved term notes yet. Click "+ Note" inside any popup to add one.';
            notesListEl.appendChild(empty);
            refreshSectionHeight();
            return;
        }

        for (const item of notes) {
            const row = document.createElement('div');
            row.className = 'tech-dict-row';

            const main = document.createElement('div');
            main.className = 'tech-dict-row-main';

            const title = document.createElement('div');
            title.className = 'tech-dict-row-title';
            const name = document.createElement('strong');
            name.textContent = item.term;
            title.appendChild(name);
            main.appendChild(title);

            const noteText = document.createElement('div');
            noteText.className = 'tech-dict-row-def';
            noteText.textContent = item.note;
            main.appendChild(noteText);

            const actions = document.createElement('div');
            actions.className = 'tech-dict-row-actions';

            const editBtn = document.createElement('button');
            editBtn.type = 'button';
            editBtn.textContent = 'Edit';
            editBtn.addEventListener('click', () => {
                if (main.querySelector('textarea')) return;
                const ta = document.createElement('textarea');
                ta.className = 'tech-note-edit-area';
                ta.rows = 2;
                ta.value = item.note;
                noteText.style.display = 'none';
                main.appendChild(ta);

                const saveNoteBtn = document.createElement('button');
                saveNoteBtn.type = 'button';
                saveNoteBtn.textContent = 'Save';
                saveNoteBtn.addEventListener('click', () => {
                    chrome.runtime.sendMessage(
                        { type: 'tech_note_upsert', payload: { id: item.id, term: item.term, note: ta.value.trim() } },
                        (res) => {
                            if (chrome.runtime.lastError || !res || !res.ok) {
                                setStatus('Failed to update note.', true);
                                return;
                            }
                            setStatus(`Updated note for "${item.term}".`);
                            updateStatsUI(res.stats);
                            loadNotes();
                        }
                    );
                });

                const cancelNoteBtn = document.createElement('button');
                cancelNoteBtn.type = 'button';
                cancelNoteBtn.textContent = 'Cancel';
                cancelNoteBtn.addEventListener('click', () => loadNotes());

                actions.innerHTML = '';
                actions.appendChild(saveNoteBtn);
                actions.appendChild(cancelNoteBtn);
                ta.focus();
                refreshSectionHeight();
            });
            actions.appendChild(editBtn);

            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.textContent = 'Delete';
            delBtn.addEventListener('click', () => {
                chrome.runtime.sendMessage(
                    { type: 'tech_note_delete', payload: { id: item.id, term: item.term } },
                    (res) => {
                        if (chrome.runtime.lastError || !res || !res.ok) {
                            setStatus('Failed to delete note.', true);
                            return;
                        }
                        setStatus(`Deleted note for "${item.term}".`);
                        updateStatsUI(res.stats);
                        loadNotes();
                    }
                );
            });
            actions.appendChild(delBtn);

            row.appendChild(main);
            row.appendChild(actions);
            notesListEl.appendChild(row);
        }
        refreshSectionHeight();
    }

    function loadNotes() {
        if (!notesListEl) return;
        chrome.runtime.sendMessage(
            {
                type: 'tech_note_list',
                payload: { query: searchEl ? searchEl.value.trim() : '', limit: 200 },
            },
            (res) => {
                if (chrome.runtime.lastError || !res || !res.ok) return;
                updateStatsUI(res.stats);
                renderNotes(res.notes || []);
            }
        );
    }

    clearForm();
    loadTerms();
    loadNotes();

    if (searchEl) {
        searchEl.addEventListener('input', () => {
            if (searchTimer) clearTimeout(searchTimer);
            searchTimer = setTimeout(() => {
                loadTerms();
                loadNotes();
            }, 180);
        });
    }
    if (catFilterEl) catFilterEl.addEventListener('change', loadTerms);
    if (onlyUserEl) onlyUserEl.addEventListener('change', loadTerms);

    clearFormBtn.addEventListener('click', () => {
        clearForm();
        setStatus('');
    });

    saveBtn.addEventListener('click', () => {
        const term = termEl.value.trim();
        const definition = definitionEl.value.trim();
        if (!term || !definition) {
            setStatus('Term and definition are required.', true);
            return;
        }
        chrome.runtime.sendMessage(
            {
                type: 'tech_db_upsert',
                payload: {
                    id: editIdEl.value ? Number(editIdEl.value) : undefined,
                    term,
                    aliases: aliasesEl.value,
                    category: categoryEl.value.trim() || 'Custom',
                    pos: posEl.value.trim() || 'noun',
                    idGloss: idGlossEl.value.trim(),
                    synonyms: synonymsEl.value,
                    definition,
                    example: exampleEl.value.trim(),
                },
            },
            (res) => {
                if (chrome.runtime.lastError || !res || !res.ok) {
                    setStatus((res && res.error) || 'Failed to save term.', true);
                    return;
                }
                setStatus(`Saved "${term}" to SQLite DB.`);
                clearForm();
                loadTerms();
            }
        );
    });

    if (exportBtn) {
        exportBtn.addEventListener('click', () => {
            chrome.runtime.sendMessage({ type: 'tech_db_export' }, (res) => {
                if (chrome.runtime.lastError || !res || !res.ok || !Array.isArray(res.bytes)) {
                    setStatus('Failed to export .sqlite file.', true);
                    return;
                }
                const blob = new Blob([new Uint8Array(res.bytes)], { type: 'application/x-sqlite3' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = res.filename || 'selecton-tech-dictionary.sqlite';
                a.style.display = 'none';
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
                setStatus(`Exported ${(res.bytes.length / 1024).toFixed(1)} KB SQLite database.`);
            });
        });
    }

    if (importFileEl && importBtn) {
        importFileEl.addEventListener('change', () => {
            importBtn.disabled = !(importFileEl.files && importFileEl.files.length > 0);
        });

        importBtn.addEventListener('click', () => {
            const file = importFileEl.files && importFileEl.files[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = () => {
                const bytes = Array.from(new Uint8Array(reader.result));
                const mode = importModeEl ? importModeEl.value : 'merge';
                chrome.runtime.sendMessage(
                    { type: 'tech_db_import', payload: { bytes, mode } },
                    (res) => {
                        importFileEl.value = '';
                        importBtn.disabled = true;
                        if (chrome.runtime.lastError || !res || !res.ok) {
                            setStatus((res && res.error) || 'Failed to import SQLite database.', true);
                            return;
                        }
                        setStatus(`Imported ${res.importedCount || 0} terms (${mode}).`);
                        loadTerms();
                        loadNotes();
                    }
                );
            };
            reader.readAsArrayBuffer(file);
        });
    }

    if (resetBtn) {
        resetBtn.addEventListener('click', () => {
            if (!resetArmed) {
                resetArmed = true;
                resetBtn.textContent = 'Confirm Reset';
                setStatus('Click "Confirm Reset" again to restore the built-in SQLite DB.', true);
                if (resetConfirmTimer) clearTimeout(resetConfirmTimer);
                resetConfirmTimer = setTimeout(() => {
                    resetArmed = false;
                    resetBtn.textContent = 'Reset to Built-in';
                }, 4000);
                return;
            }
            resetArmed = false;
            if (resetConfirmTimer) clearTimeout(resetConfirmTimer);
            resetBtn.textContent = 'Reset to Built-in';
            chrome.runtime.sendMessage({ type: 'tech_db_reset' }, (res) => {
                if (chrome.runtime.lastError || !res || !res.ok) {
                    setStatus((res && res.error) || 'Failed to reset SQLite DB.', true);
                    return;
                }
                clearForm();
                setStatus('Restored built-in SQLite technical dictionary.');
                loadTerms();
                loadNotes();
            });
        });
    }
}

