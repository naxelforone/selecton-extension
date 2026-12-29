/// Functions used for buttons with on-hover functionality
/// First of all, Live translate, Dictionary, Search and More buttons

function addAstrixToHoverButton(button) {
    if (configs.showDotForHoverButtons == false) return;

    const astrix = document.createElement('span');
    astrix.className = 'selecton-hover-button-indicator';
    button.appendChild(astrix);
    return astrix;
}

function showHoverIndicator(indicator) {
    if (!indicator || configs.showDotForHoverButtons == false) return;
    indicator.style.opacity = 0.3;
}

function hideHoverIndicator(indicator) {
    if (!indicator || configs.showDotForHoverButtons == false) return;
    indicator.style.opacity = 0;
}

function getSafeSelectionRect(fallbackRect) {
    try {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
            const range = sel.getRangeAt(0);
            const rects = range.getClientRects();
            if (rects && rects.length > 0) {
                let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
                for (let i = 0; i < rects.length; i++) {
                    const cr = rects[i];
                    if (cr.width === 0 && cr.height === 0) continue;
                    if (cr.left < left) left = cr.left;
                    if (cr.top < top) top = cr.top;
                    if (cr.right > right) right = cr.right;
                    if (cr.bottom > bottom) bottom = cr.bottom;
                }
                if (left < right && top < bottom) {
                    return { left, top, right, bottom, width: right - left, height: bottom - top };
                }
            }
            const r = range.getBoundingClientRect();
            if (r && (r.width > 0 || r.height > 0)) {
                return r;
            }
        }
    } catch (_) {}
    return fallbackRect;
}

function getRestingButtonRect(button) {
    const raw = button.getBoundingClientRect();
    let ty = 0;
    try {
        const hostTooltip = button.closest && button.closest('.selecton-tooltip');
        if (hostTooltip) {
            const tf = getComputedStyle(hostTooltip).transform;
            if (tf && tf !== 'none' && typeof DOMMatrixReadOnly !== 'undefined') {
                ty = new DOMMatrixReadOnly(tf).m42 || 0;
            }
        }
    } catch (_) {}
    if (!ty) return raw;
    return {
        left: raw.left,
        right: raw.right,
        top: raw.top - ty,
        bottom: raw.bottom - ty,
        width: raw.width,
        height: raw.height,
    };
}

function createHoverPanelForButton(
    button,
    initialHtml,
    onHoverCallback,
    reverseOrder = false,
    revealAfterDelay = true,
    pinOnClick = false,
    unknownHeight = true,
    staticPanelMode = false,
    customHoverDelayMs = null
) {
    let timerToRemovePanel, timeoutToRevealPanel;
    const hoverIndicator = revealAfterDelay ? addAstrixToHoverButton(button) : undefined;

    const panel = document.createElement('div');
    panel.className = 'hover-vertical-tooltip selecton-entity';
    panel.style.borderRadius = `${configs.useCustomStyle ? configs.borderRadius : 12}px`;
    panel.style.opacity = '0';
    panel.style.visibility = 'collapse';
    panel.style.width = 'max-content';
    panel.style.pointerEvents = 'none';
    panel.style.transform = 'none';
    panel._reverseOrder = !!reverseOrder;
    panel._panelOnBottom = !!tooltipOnBottom;
    panel._isVisible = false;
    panel._isPinned = false;
    panel._repositioning = false;
    panel._lastMaxHeight = 0;
    panel._staticPanelMode = !!staticPanelMode;
    panel._lockedSide = null;

    if (initialHtml) panel.innerHTML = initialHtml;

    if (tooltipOnBottom) {
        panel.style.top = 'calc(100% + 8px)';
        panel.style.bottom = 'unset';
        panel.classList.add('panel-on-bottom');
        panel.classList.remove('panel-on-top');
    } else {
        panel.style.bottom = 'calc(100% + 8px)';
        panel.style.top = 'unset';
        panel.classList.add('panel-on-top');
        panel.classList.remove('panel-on-bottom');
    }

    if (reverseOrder) {
        panel.style.left = '0px';
        panel.style.right = 'unset';
    } else {
        panel.style.right = '0px';
        panel.style.left = 'unset';
    }

    if (configs.addTooltipShadow) {
        panel.style.boxShadow = `0 2px 7px rgba(0,0,0,${configs.shadowOpacity})`;
    }

    function reposition() {
        repositionHoverPanel(panel, button, staticPanelMode);
    }

    function cancelTimers() {
        try {
            clearTimeout(timerToRemovePanel);
            clearTimeout(timeoutToRevealPanel);
        } catch (_) {}
        timerToRemovePanel = null;
        timeoutToRevealPanel = null;
    }

    function scheduleHide(delayMs = 320) {
        try {
            clearTimeout(timeoutToRevealPanel);
        } catch (_) {}
        timeoutToRevealPanel = null;
        if (panel._isPinned) return;
        try {
            clearTimeout(timerToRemovePanel);
        } catch (_) {}
        timerToRemovePanel = setTimeout(() => {
            if (!panel || !panel.isConnected) return;
            hideNow(false);
        }, delayMs);
    }

    function revealNow(pin = false) {
        cancelTimers();

        if (pin) {
            panel._isPinned = true;
            if (button) button.classList.add('highlighted-popup-button');
        }

        if (panel._isVisible) {
            if (revealAfterDelay) hideHoverIndicator(hoverIndicator);
            if (onHoverCallback) onHoverCallback();
            return;
        }

        if (button) {
            button.classList.remove('button-with-top-hover-panel', 'button-with-bottom-hover-panel');
            button.classList.add('higher-z-index');
        }

        // Ensure only one sub-popup (Search, More, Calendar, Translate, Dictionary) is visible at a time
        if (!panel._staticPanelMode && typeof tooltip !== 'undefined' && tooltip) {
            const others = tooltip.querySelectorAll('.hover-vertical-tooltip');
            for (let i = 0; i < others.length; i++) {
                const other = others[i];
                if (other === panel || other._staticPanelMode || other.contains(panel)) continue;
                if (other._isVisible && other._hide) {
                    other._hide(true);
                }
            }
        }

        revealHoverPanel(panel, reposition);
        if (revealAfterDelay) hideHoverIndicator(hoverIndicator);
        if (onHoverCallback) onHoverCallback();
    }

    function hideNow(force = false) {
        cancelTimers();
        if (!force && panel._isPinned) return;
        panel._isPinned = false;
        if (typeof panel._disconnectStream === 'function') {
            try { panel._disconnectStream(); } catch (_) {}
        }
        if (button) {
            button.classList.remove('highlighted-popup-button');
            button.classList.remove('higher-z-index');
        }
        hideHoverPanel(panel);
        if (revealAfterDelay) showHoverIndicator(hoverIndicator);
    }

    function togglePin() {
        if (panel._isVisible && panel._isPinned) {
            hideNow(true);
        } else {
            revealNow(true);
        }
    }

    panel._reposition = reposition;
    panel._reveal = revealNow;
    panel._revealAndPin = () => revealNow(true);
    panel._hide = hideNow;
    panel._togglePin = togglePin;

    // Prevent clicks/selections inside the popup from bubbling to any parent button or closing tooltip
    ['mousedown', 'mouseup', 'click'].forEach((evtName) => {
        panel.addEventListener(evtName, (e) => {
            e.stopPropagation();
        });
    });

    // Keep panel alive when pointer crosses over the unobstructed selected text into the card
    panel.addEventListener('mouseenter', () => {
        cancelTimers();
    });
    panel.addEventListener('mouseleave', () => {
        scheduleHide(260);
    });

    // Auto-reposition when async content arrives or resizes
    if (typeof ResizeObserver !== 'undefined') {
        try {
            const ro = new ResizeObserver(() => {
                if (panel.isConnected && panel._isVisible && !panel._repositioning) {
                    reposition();
                }
            });
            ro.observe(panel);
            panel._selectonResizeObserver = ro;
        } catch (_) {}
    }

    // Re-verify placement once parent tooltip reveal transition settles
    setTimeout(() => {
        if (!panel.isConnected) return;
        try {
            const hostTooltip = button && button.closest && button.closest('.selecton-tooltip');
            if (hostTooltip && !hostTooltip._selectonTransitionHooked) {
                hostTooltip._selectonTransitionHooked = true;
                hostTooltip.addEventListener('transitionend', (ev) => {
                    if (ev.propertyName === 'transform' && panel.isConnected && panel._isVisible) {
                        reposition();
                    }
                });
            }
        } catch (_) {}
    }, 0);

    if (staticPanelMode) {
        setTimeout(() => {
            if (!panel.isConnected) return;
            revealNow(true);
        }, 40);
    }

    if (button) {
        const delayToRevealOnHover = revealAfterDelay
            ? (customHoverDelayMs !== null && customHoverDelayMs !== undefined
                ? customHoverDelayMs
                : (configs.delayToRevealHoverPanels ?? 700))
            : 3;

        if (pinOnClick) {
            button.addEventListener('mousedown', (e) => {
                e.stopPropagation();
                panel._isPinned = !panel._isPinned;
                button.classList.toggle('highlighted-popup-button', panel._isPinned);
            });
        }

        button.addEventListener('mouseenter', () => {
            cancelTimers();
            if (panel._isVisible) return;
            timeoutToRevealPanel = setTimeout(() => {
                revealNow(false);
            }, delayToRevealOnHover);
        });

        button.addEventListener('mouseleave', () => {
            // Give generous grace time so moving pointer across the visible selected text into the card never closes it
            scheduleHide(320);
        });

        button.addEventListener('mousedown', () => {
            try {
                clearTimeout(timeoutToRevealPanel);
            } catch (_) {}
            timeoutToRevealPanel = null;
        });
    }

    return panel;
}

function movePanelToTop(panel) {
    panel._panelOnBottom = false;
    panel.classList.add('panel-on-top');
    panel.classList.remove('panel-on-bottom');
}

function movePanelToBottom(panel, button) {
    panel._panelOnBottom = true;
    panel.classList.add('panel-on-bottom');
    panel.classList.remove('panel-on-top');
    if (button) button.classList.add('higher-z-index');
    else if (panel.parentNode) panel.parentNode.classList.add('higher-z-index');
}

function checkHoverPanelToOverflowOnTop(panel, button) {
    try {
        if (panel.getBoundingClientRect().top < (SELECTON_EDGE_MARGIN || 8)) {
            movePanelToBottom(panel, button);
            return true;
        }
        return false;
    } catch (_) {
        return false;
    }
}

function repositionHoverPanel(panel, button, staticPanelMode = false) {
    if (!panel || !panel.isConnected || panel._repositioning) return;
    panel._repositioning = true;

    try {
        const margin = typeof SELECTON_EDGE_MARGIN === 'number' ? SELECTON_EDGE_MARGIN : 8;
        const { vw, vh } = typeof getViewportSize === 'function'
            ? getViewportSize()
            : { vw: window.innerWidth, vh: window.innerHeight };

        const isContentCard = panel.classList.contains('selecton-hover-panel-content');
        const maxAllowedW = isContentCard
            ? Math.max(180, Math.min(340, vw - margin * 2))
            : Math.max(140, Math.min(460, vw - margin * 2));
        panel.style.maxWidth = `${maxAllowedW}px`;

        const btnRect = button && button.isConnected
            ? getRestingButtonRect(button)
            : panel.getBoundingClientRect();

        if (!configs.verticalLayoutTooltip) {
            const selRect = getSafeSelectionRect(btnRect);

            // Protected exclusion zone: BOTH the resting toolbar button AND the selected text!
            const zoneTop = Math.min(btnRect.top, selRect.top);
            const zoneBottom = Math.max(btnRect.bottom, selRect.bottom);
            const GAP_ABOVE = 8;
            const GAP_BELOW = 14;

            const spaceAbove = Math.max(0, zoneTop - margin - GAP_ABOVE);
            const spaceBelow = Math.max(0, vh - zoneBottom - margin - GAP_BELOW);

            // Reserve realistic expected height for content cards so "Translating..." never picks a side that flips later!
            const minExpectedH = isContentCard ? (panel._isSingleWordCard ? 230 : 120) : 0;
            const actualH = panel.offsetHeight || 0;
            const effectiveH = Math.max(actualH, minExpectedH);

            let placeBottom;
            if (panel._lockedSide === 'bottom' || panel._lockedSide === 'top') {
                const lockedIsBottom = panel._lockedSide === 'bottom';
                const availLocked = lockedIsBottom ? spaceBelow : spaceAbove;
                const availOther = lockedIsBottom ? spaceAbove : spaceBelow;
                // Only flip an already-visible card if it genuinely overflows and the opposite side has much more room
                if (actualH > availLocked + 24 && availOther > availLocked + 60) {
                    placeBottom = !lockedIsBottom;
                    panel._lockedSide = placeBottom ? 'bottom' : 'top';
                } else {
                    placeBottom = lockedIsBottom;
                }
            } else {
                const preferBottom = !!tooltipOnBottom;
                if (!preferBottom) {
                    placeBottom = effectiveH > spaceAbove && spaceBelow > spaceAbove;
                } else {
                    placeBottom = !(effectiveH > spaceBelow && spaceAbove > spaceBelow);
                }
                panel._lockedSide = placeBottom ? 'bottom' : 'top';
            }

            // Cap inner scrollable container BEFORE anchoring so card always fits cleanly outside selection
            const availSpace = placeBottom ? spaceBelow : spaceAbove;
            const inner = panel.querySelector('.selecton-hover-panel-container');
            if (inner && availSpace > 40) {
                const newMaxH = Math.round(Math.max(64, Math.min(300, availSpace - 42)));
                if (Math.abs((panel._lastMaxHeight || 0) - newMaxH) > 2) {
                    panel._lastMaxHeight = newMaxH;
                    inner.style.maxHeight = `${newMaxH}px`;
                }
            }

            if (placeBottom) {
                movePanelToBottom(panel, button);
                const topOffset = (zoneBottom + GAP_BELOW) - btnRect.top;
                panel.style.top = `${Math.round(topOffset)}px`;
                panel.style.bottom = 'unset';
            } else {
                movePanelToTop(panel);
                const bottomOffset = btnRect.bottom - (zoneTop - GAP_ABOVE);
                panel.style.bottom = `${Math.round(bottomOffset)}px`;
                panel.style.top = 'unset';
            }

            // Horizontal clamping: center content cards over selected text; keep action menus edge-aligned
            const panelWidth = Math.min(maxAllowedW, panel.offsetWidth || maxAllowedW);
            let targetLeft;
            if (isContentCard && !staticPanelMode) {
                const selCenterX = (selRect.left + selRect.right) / 2;
                targetLeft = selCenterX - (panelWidth / 2);
            } else {
                targetLeft = panel._reverseOrder ? btnRect.left : (btnRect.right - panelWidth);
            }

            if (targetLeft + panelWidth > vw - margin) {
                targetLeft = vw - margin - panelWidth;
            }
            if (targetLeft < margin) {
                targetLeft = margin;
            }

            panel.style.right = 'unset';
            panel.style.left = `${Math.round(targetLeft - btnRect.left)}px`;
            panel.style.transform = 'none';
        }
    } catch (_) {
        // Non-fatal
    } finally {
        panel._repositioning = false;
    }
}

function checkHoverPanelHorizontalOverflow(panel) {
    repositionHoverPanel(panel, panel && panel.parentNode ? panel.parentNode : null, false);
}

function revealHoverPanel(panel, reposition) {
    panel._isVisible = true;
    panel.style.width = 'max-content';
    panel.style.visibility = 'visible';
    panel.style.transform = 'none';

    if (reposition) reposition();

    requestAnimationFrame(() => {
        if (!panel || !panel.isConnected || !panel._isVisible) return;
        if (reposition) reposition();
        panel.style.opacity = '1';
        panel.style.pointerEvents = 'all';
    });
}

function hideHoverPanel(panel) {
    panel._isVisible = false;
    panel._lockedSide = null;
    panel.style.opacity = '0';
    panel.style.pointerEvents = 'none';

    setTimeout(() => {
        if (!panel || panel._isVisible) return;
        panel.style.width = '0';
        panel.style.visibility = 'collapse';
    }, Math.min(configs.animationDuration, 140));
}
