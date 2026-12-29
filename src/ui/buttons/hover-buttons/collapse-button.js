function collapseButtons() {
    const maxButtons = Math.max(1, Number(configs.maxTooltipButtonsToShow ?? 3) || 3);
    const buttonsCount = tooltip.children.length - 1; /// subtract the arrow

    if (buttonsCount > maxButtons) {
       
        let collapsedButtonsPanel, moreButton;
        if (configs.collapseAsSecondPanel){
            /// Show as secondary panel
            collapsedButtonsPanel = createHoverPanelForButton(undefined, undefined, undefined, false, false, true, false, true);
            collapsedButtonsPanel.style.right = '2px';
            
            setTimeout(()=> {
                collapsedButtonsPanel.style.transform = returnTooltipRevealTransform(false, '2px');
                collapsedButtonsPanel.style.zIndex = '-1';
                if(tooltip) tooltip.appendChild(collapsedButtonsPanel);
            }, 2)

        } else {
            /// Create 'more' button
            moreButton = document.createElement('button');
            moreButton.setAttribute('class', configs.showButtonBorders ? 'selection-popup-button button-with-border' : 'selection-popup-button');
            moreButton.classList.add('more-button');
            moreButton.innerText = configs.verticalLayoutTooltip ? '⋯' : '⋮';

            /// Show as hover button
            tooltip.appendChild(moreButton);
            collapsedButtonsPanel = createHoverPanelForButton(moreButton, undefined, undefined, false, true, true, false);

            /// Show buttons count
            const buttonsCountSpan = moreButton.querySelector('.selecton-hover-button-indicator');
            if (buttonsCountSpan){
                buttonsCountSpan.innerText = buttonsCount - maxButtons;
                buttonsCountSpan.classList.add('selecton-more-button-child-count')
            }
        }
        
        collapsedButtonsPanel.style.maxWidth = 'unset';
        collapsedButtonsPanel.style.zIndex = '2';
        collapsedButtonsPanel.classList.add('default-padding-tooltip');
        
        /// Preserve left-to-right priority order inside overflow panel (never collapse pinned/auto-opened Translate button)
        const overflowButtons = Array.from(tooltip.children).slice(maxButtons + 1, buttonsCount + 1);
        for (let i = 0; i < overflowButtons.length; i++) {
            const button = overflowButtons[i];
            if (button && button.id === 'selecton-translate-button' && (configs.tabKeyAutoTranslate || configs.displayTranslateImmediately)) continue;
            collapsedButtonsPanel.appendChild(button);
        }

        if (!configs.collapseAsSecondPanel)
            moreButton.appendChild(collapsedButtonsPanel);
        setBorderRadiusForSideButtons(collapsedButtonsPanel, false);
    }
}