// Inline personal term note editor UI (saved in SQLite, global scope)

function attachInlineNoteUI({ panel, headerActions, container, term, currentNote, onNoteUpdated }) {
    const noteTerm = String(term || '').trim();
    if (!noteTerm || !headerActions || !container) return;

    let noteObj = currentNote && currentNote.note ? currentNote : null;
    let isEditing = false;

    const noteBtn = document.createElement('button');
    noteBtn.type = 'button';
    noteBtn.className = 'selecton-panel-action-btn' + (noteObj ? ' has-note' : '');
    noteBtn.textContent = noteObj ? '✎ Note' : '+ Note';
    noteBtn.title = noteObj ? 'Edit note for this term' : 'Add personal note (saved in SQLite)';

    let noteBoxEl = null;
    let editorEl = null;

    function syncButtonLabel() {
        noteBtn.className = 'selecton-panel-action-btn' + (noteObj ? ' has-note' : '');
        noteBtn.textContent = noteObj ? '✎ Note' : '+ Note';
        noteBtn.title = noteObj ? 'Edit note for this term' : 'Add personal note (saved in SQLite)';
    }

    function removeNoteElements() {
        if (noteBoxEl && noteBoxEl.parentNode) noteBoxEl.remove();
        noteBoxEl = null;
        if (editorEl && editorEl.parentNode) editorEl.remove();
        editorEl = null;
    }

    function renderDisplayBox() {
        removeNoteElements();
        isEditing = false;
        syncButtonLabel();
        if (noteObj && noteObj.note) {
            noteBoxEl = document.createElement('div');
            noteBoxEl.className = 'selecton-note-box';
            noteBoxEl.textContent = `📝 ${noteObj.note}`;
            noteBoxEl.title = 'Click to edit note';
            noteBoxEl.onmousedown = (e) => { e.stopPropagation(); e.preventDefault(); };
            noteBoxEl.onmouseup = (e) => {
                e.stopPropagation();
                e.preventDefault();
                openEditor();
            };
            container.appendChild(noteBoxEl);
        }
        if (panel && panel._reposition) {
            requestAnimationFrame(() => panel._reposition());
        }
    }

    function openEditor() {
        if (isEditing) return;
        isEditing = true;
        if (panel && panel._revealAndPin) {
            panel._revealAndPin();
        }
        if (noteBoxEl && noteBoxEl.parentNode) noteBoxEl.remove();
        noteBoxEl = null;
        if (editorEl && editorEl.parentNode) editorEl.remove();

        editorEl = document.createElement('div');
        editorEl.className = 'selecton-note-editor';

        const stopAll = (e) => { e.stopPropagation(); };
        ['mousedown', 'mouseup', 'click', 'keypress', 'keyup'].forEach((evt) => {
            editorEl.addEventListener(evt, stopAll);
        });

        const ta = document.createElement('textarea');
        ta.className = 'selecton-note-input';
        ta.rows = 2;
        ta.placeholder = 'Personal note (saved in SQLite)...';
        ta.value = noteObj ? noteObj.note : '';

        function doSave() {
            const val = ta.value.trim();
            chrome.runtime.sendMessage(
                { type: 'tech_note_upsert', payload: { id: noteObj ? noteObj.id : undefined, term: noteTerm, note: val } },
                (res) => {
                    if (chrome.runtime.lastError || !res || !res.ok) return;
                    noteObj = res.note && res.note.note ? res.note : null;
                    if (typeof onNoteUpdated === 'function') onNoteUpdated(noteObj);
                    renderDisplayBox();
                }
            );
        }

        function doDelete() {
            if (!noteObj) {
                renderDisplayBox();
                return;
            }
            chrome.runtime.sendMessage(
                { type: 'tech_note_delete', payload: { id: noteObj.id, term: noteTerm } },
                (res) => {
                    if (chrome.runtime.lastError || !res || !res.ok) return;
                    noteObj = null;
                    if (typeof onNoteUpdated === 'function') onNoteUpdated(null);
                    renderDisplayBox();
                }
            );
        }

        ta.addEventListener('keydown', (e) => {
            e.stopPropagation();
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                doSave();
            } else if (e.key === 'Escape') {
                e.preventDefault();
                renderDisplayBox();
            }
        });

        const actionsRow = document.createElement('div');
        actionsRow.className = 'selecton-note-actions';

        if (noteObj) {
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'selecton-panel-action-btn selecton-note-delete-btn';
            delBtn.textContent = 'Delete';
            delBtn.onmousedown = (e) => { e.stopPropagation(); e.preventDefault(); };
            delBtn.onclick = (e) => { e.stopPropagation(); e.preventDefault(); doDelete(); };
            actionsRow.appendChild(delBtn);
        }

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'selecton-panel-action-btn';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.onmousedown = (e) => { e.stopPropagation(); e.preventDefault(); };
        cancelBtn.onclick = (e) => { e.stopPropagation(); e.preventDefault(); renderDisplayBox(); };
        actionsRow.appendChild(cancelBtn);

        const saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = 'selecton-panel-action-btn selecton-note-save-btn';
        saveBtn.textContent = 'Save';
        saveBtn.title = 'Save note (Ctrl+Enter)';
        saveBtn.onmousedown = (e) => { e.stopPropagation(); e.preventDefault(); };
        saveBtn.onclick = (e) => { e.stopPropagation(); e.preventDefault(); doSave(); };
        actionsRow.appendChild(saveBtn);

        editorEl.appendChild(ta);
        editorEl.appendChild(actionsRow);
        container.appendChild(editorEl);

        requestAnimationFrame(() => {
            ta.focus();
            if (panel && panel._reposition) panel._reposition();
        });
    }

    noteBtn.onmousedown = (e) => { e.stopPropagation(); e.preventDefault(); };
    noteBtn.onmouseup = (e) => {
        e.stopPropagation();
        e.preventDefault();
        if (isEditing) renderDisplayBox();
        else openEditor();
    };

    headerActions.appendChild(noteBtn);
    if (noteObj && noteObj.note) {
        renderDisplayBox();
    }
}
