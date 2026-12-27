    function buildFormRenderKey(cfg) {
      const packs = Array.isArray(lastStatus?.i18nPack?.packs) ? lastStatus.i18nPack.packs : null;
      const nativeContextRingEnabled =
        typeof lastStatus?.nativeContextRingEnabled === 'boolean' ? lastStatus.nativeContextRingEnabled : null;
      return JSON.stringify({
        cfg: cfg || {},
        packs,
        officialHostLocale: lastStatus?.officialHostLocale || '',
        officialI18nAutoDisabled: Boolean(lastStatus?.officialI18nAutoDisabled),
        nativeContextRingEnabled,
      });
    }

    function isContainedIn(root, node) {
      if (!root || !node) return false;
      if (typeof root.contains === 'function') return root.contains(node);
      let cur = node;
      while (cur) {
        if (cur === root) return true;
        cur = cur.parentElement;
      }
      return false;
    }

    function closestRowKey(node) {
      if (!node) return '';
      if (typeof node.closest === 'function') {
        return node.closest('[data-row-key]')?.getAttribute?.('data-row-key') || '';
      }
      let cur = node;
      while (cur) {
        const rk = cur.getAttribute?.('data-row-key');
        if (rk) return rk;
        cur = cur.parentElement;
      }
      return '';
    }

    function createClusterWrapper(parentKey) {
      const cluster = document.createElement('div');
      cluster.className = 'setting-cluster';
      cluster.setAttribute('data-cluster-parent', parentKey);
      return cluster;
    }

    function toggleClusterExpanded(clusterKey) {
      if (expandedClusters.has(clusterKey)) expandedClusters.delete(clusterKey);
      else expandedClusters.add(clusterKey);
      const latestCfg = typeof getEffectiveConfig === 'function' ? getEffectiveConfig() : currentConfig;
      renderForm(latestCfg, { force: true, preserveCompactDraft: true });
    }

    function buildClusterSummaryBtn(clusterKey, summaryText, isOpen, actionLabel, collapseLabel) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cluster-summary-btn' + (isOpen ? ' is-open' : '');
      btn.setAttribute('data-cluster-key', clusterKey);
      btn.setAttribute('aria-expanded', String(isOpen));
      const txt = document.createElement('span');
      txt.className = 'cluster-summary-text';
      txt.textContent = summaryText;
      const right = document.createElement('span');
      right.className = 'cluster-summary-right';
      const lbl = document.createElement('span');
      lbl.textContent = isOpen ? collapseLabel : actionLabel;
      const chev = document.createElement('span');
      chev.className = 'cluster-summary-chev';
      chev.setAttribute('aria-hidden', 'true');
      chev.innerHTML = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';
      right.append(lbl, chev);
      btn.append(txt, right);
      btn.addEventListener('click', () => toggleClusterExpanded(clusterKey));
      return btn;
    }

    const MASCOT_ICONS = {
      crab: '<g transform="translate(1 3)"><path fill="#d97757" d="M4 0h16v4h4v4h-4v8h-2v-4h-2v4h-2v-4h-4v4H8v-4H6v4H4V8H0V4h4z"/><path fill="#141413" d="M6 2h2v2H6zm10 0h2v2h-2z"/></g>',
      gemini: '<path fill="#947fd5" d="M1 0h2v2h2v1h10V2h2V0h2v14H1zM2 16h2v3H2zm14 0h2v3h-2z"/>' +
        '<path fill="#846bc6" d="M1 14h18v1H1zM5 16h2v3H5zm8 0h2v3h-2z"/>' +
        '<path fill="#7660b6" d="M2 15h2v1H2zm3 0h2v1H5zm8 0h2v1h-2zm3 0h2v1h-2zM19 12h2v2h-2z"/>' +
        '<path fill="#aa94e0" d="M22 8h2v4h-1v1h-2v-2h1z"/><path fill="#cab7f3" d="M22 6h2v2h-2z"/>' +
        '<path fill="#21162f" d="M4 7h2v3H4zm10 0h2v3h-2z"/>',
      off: '<g stroke="currentColor" stroke-width="1.5" fill="none"><circle cx="13" cy="9.5" r="6.5"/><path d="m8.5 5 9 9"/></g>',
    };

    function buildSubSegControl(key, options, currentVal, ariaLabel, { disabled = false } = {}) {
      const wrap = document.createElement('div');
      wrap.className = 'sub-seg-control' + (options.length === 3 ? ' is-3col' : '');
      wrap.setAttribute('role', 'group');
      if (ariaLabel) wrap.setAttribute('aria-label', ariaLabel);
      for (const [val, label] of options) {
        const btn = document.createElement('button');
        btn.type = 'button';
        const isActive = currentVal === val;
        btn.className = 'sub-seg-btn' + (isActive ? ' is-active' : '');
        btn.setAttribute('data-seg-key', key);
        btn.setAttribute('data-seg-val', val);
        btn.setAttribute('aria-pressed', String(isActive));
        btn.disabled = Boolean(disabled);
        btn.title = label;
        if (key === 'mascot') {
          btn.innerHTML = `<svg aria-hidden="true" width="26" height="19" viewBox="0 0 26 19">${MASCOT_ICONS[val]}</svg>`;
          const caption = document.createElement('span');
          caption.textContent = label;
          btn.appendChild(caption);
        } else btn.textContent = label;
        btn.addEventListener('click', () => {
          if (disabled || btn.disabled) return;
          const latestCfg = typeof getEffectiveConfig === 'function' ? getEffectiveConfig() : currentConfig;
          if ((latestCfg?.[key] ?? currentVal) === val) return;
          void saveOne(key, val);
        });
        wrap.appendChild(btn);
      }
      return wrap;
    }

    function formatInlineStatsSummary(cfg, t) {
      const subT = t.subCluster || {};
      const ringMode = ['quota', 'quota-used', 'context', 'context-used', 'off'].includes(cfg?.ringMode) ? cfg.ringMode : 'quota';
      const parts = [subT.ringModeShort?.[ringMode] || getOptionLabel(t.items, 'ringMode', ringMode)];
      if (ringMode === 'quota' || ringMode === 'quota-used') {
        const cycleMode = cfg?.quotaCycleMode === '5h' || cfg?.quotaCycleMode === 'weekly' ? cfg.quotaCycleMode : 'auto';
        if (cycleMode !== 'auto') {
          parts.push(subT.quotaCycleShort?.[cycleMode] || getOptionLabel(t.items, 'quotaCycleMode', cycleMode));
        } else {
          const qStyle = cfg?.quotaRingStyle === 'apple'
            ? 'apple'
            : cfg?.quotaRingStyle === 'single'
            ? 'single'
            : 'claude';
          parts.push(subT.quotaStyleShort?.[qStyle] || getOptionLabel(t.items, 'quotaRingStyle', qStyle));
        }
      }
      if (ringMode !== 'off' && cfg?.nativeContextRing !== 'hide' && cfg?.nativeContextRing !== false) {
        parts.push(subT.nativeRingShort || t.items?.nativeContextRing?.[0] || 'Native Ring');
      }
      return parts.filter(Boolean).join(' · ');
    }

    function formatTurnBadgesSummary(cfg, t) {
      const subT = t.subCluster || {};
      const heatShort = subT.turnBadgeHeatShort || t.items?.turnBadgeHeatBar?.[0] || 'Heat Bar';
      if (cfg?.turnBadgeHeatBar !== true) {
        return subT.turnBadgeHeatOff || `${heatShort}: Off`;
      }
      const heatMode = cfg?.turnBadgeHeatMode === 'context' ? 'context' : 'default';
      const modeShort = subT.turnBadgeHeatModeShort?.[heatMode] || getOptionLabel(t.items, 'turnBadgeHeatMode', heatMode);
      return [heatShort, modeShort].filter(Boolean).join(' · ');
    }

    function formatCompactPresetSummary(cfg, t) {
      const subT = t.subCluster || {};
      const presetMode = cfg?.compactPreset || 'clean';
      const presetLabel = getOptionLabel(t.items, 'compactPreset', presetMode);
      return `${subT.presetPrefix || ''}${presetLabel}`;
    }

    function buildSwitchControl(key, checked, disabled, { small = false, ariaLabel = '', onChange = null } = {}) {
      const sw = document.createElement('label');
      sw.className = small ? 'switch is-sub-sm' : 'switch';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = Boolean(checked);
      cb.disabled = Boolean(disabled);
      if (ariaLabel) cb.setAttribute('aria-label', ariaLabel);
      cb.addEventListener('change', () => {
        if (cb.disabled) return;
        if (typeof onChange === 'function') {
          onChange(cb);
          return;
        }
        if ((key === 'inlineStats' || key === 'usageStatsEnabled') && !cb.checked) {
          expandedClusters.delete('inlineStats');
        }
        if ((key === 'turnBadges' || key === 'usageStatsEnabled') && !cb.checked) {
          expandedClusters.delete('turnBadges');
        }
        if (key === 'compactEnhance' && !cb.checked) {
          expandedClusters.delete('compactEnhance');
          compactDraftDirty = false;
          compactDraftValue = null;
        }
        void saveOne(
          key,
          key === 'pinRightPane'
            ? (cb.checked ? 'studio' : 'off')
            : key === 'nativeContextRing'
            ? (cb.checked ? 'auto' : 'hide')
            : cb.checked
        );
      });
      const track = document.createElement('span');
      track.className = 'switch-track';
      sw.append(cb, track);
      return sw;
    }

    function isSwitchChecked(key, cfg, statsOn) {
      if (
        key === 'glassEffect' || key === 'orchestratorSwitch' || key === 'hostUiTranslation' || key === 'pluginPageTranslate' ||
        key === 'thoughtTranslate' || key === 'toolbarPluginPin' || key === 'workedForSummary' ||
        key === 'conversationFork' || key === 'quotaAutoRetry' || key === 'compactEnhance' ||
        key === 'geminiLoader' || key === 'workingDots' || key === 'turnBadges' || key === 'hudTopBarQuota' ||
        key === 'smartRenameMenu' || key === 'hudPolish' || key === 'sidebarPolish' || key === 'windowUnreadBadge' ||
        key === 'effortDockPill' || key === 'orchestratorCompactIcon' || key === 'compactChatLayout' || key === 'sidebarEmptyCollapse'
      ) return cfg[key] !== false;
      if (key === 'pinRightPane') return getEffectivePinRightPane(cfg) === 'studio';
      if (key === 'nativeContextRing') return cfg[key] !== 'hide' && cfg[key] !== false;
      if (key === 'usageStatsEnabled') return statsOn;
      return Boolean(cfg[key]);
    }

    function getSelectCurrentValue(key, cfg) {
      if (key === 'palette') return paletteFamily(cfg.palette);
      if (key === 'paletteMode') return paletteMode(cfg.palette, cfg.paletteFollowSystem);
      if (key === 'mascot') return cfg.mascot || 'crab';
      if (key === 'compactPreset') return cfg.compactPreset || 'clean';
      if (key === 'stepTimelineStyle') return cfg.stepTimelineStyle || 'card';
      if (key === 'footerLayout') return cfg.footerLayout === 'centered' ? 'centered' : 'compact';
      if (key === 'ringOrder') return cfg.ringOrder === 'studio-left' ? 'studio-left' : 'native-left';
      if (key === 'quotaCycleMode') return ['auto', '5h', 'weekly'].includes(cfg.quotaCycleMode) ? cfg.quotaCycleMode : 'auto';
      if (key === 'hudTopBarMode') return cfg.hudTopBarMode || 'used';
      if (key === 'hudTopBarQuotaLabel') return cfg.hudTopBarQuotaLabel === 'reset' ? 'reset' : 'window';
      if (key === 'turnBadgeHeatMode') return cfg.turnBadgeHeatMode === 'context' ? 'context' : 'default';
      if (key === 'ringMode') {
        return ['quota', 'quota-used', 'context', 'context-used', 'off'].includes(cfg.ringMode) ? cfg.ringMode : 'quota';
      }
      if (key === 'quotaRingStyle') return ['claude', 'apple', 'single'].includes(cfg.quotaRingStyle) ? cfg.quotaRingStyle : 'claude';
      return cfg[key];
    }

    function buildStandardRow(key, cfg, t, statsOn, {
      attached = false, smallSwitch = false, segmented = false, hideDesc = undefined, onSelect = null,
    } = {}) {
      const itemDef = t.items?.[key];
      if (!itemDef) return null;
      const [labelText, rawDescText, options] = itemDef;
      const crossDepHint =
        (key === 'footerLayout' || key === 'ringOrder' || key === 'placeholderStyle') && cfg?.composerRestyle === false
          ? t.subCluster?.requiresComposerRestyle || ''
          : key === 'effortAccent' && cfg?.effortSliderStyle !== 'claude'
          ? t.subCluster?.requiresClaudeEffort || ''
          : key === 'hudPolish' && !isUsageStatsOn(cfg)
          ? t.subCluster?.requiresUsageStats || ''
          : '';
      const descText = crossDepHint || rawDescText;
      const dimmed = isRowDimmed(key, cfg);
      const shouldHideDesc = crossDepHint ? false : (typeof hideDesc === 'boolean' ? hideDesc : HIDE_DESC_KEYS.has(key));
      const row = document.createElement('div');
      row.className = 'row';
      row.setAttribute('data-row-key', key);
      if (SUB_ROW_KEYS.has(key)) row.classList.add('is-sub-row');
      if (attached || ATTACHED_SUB_KEYS.has(key)) row.classList.add('is-attached-sub');
      if (shouldHideDesc || !descText) row.classList.add('is-compact-row');
      if (dimmed) row.classList.add('is-dimmed');

      const label = document.createElement('div');
      label.className = 'row-label';
      const name = document.createElement('div');
      name.className = 'row-name';
      name.textContent = labelText;
      if (key === 'sidebarExtensionsSection' && t.sidebarChatRisk?.rowBadge) {
        const riskBadge = document.createElement('span');
        riskBadge.className = 'row-risk-badge';
        riskBadge.textContent = t.sidebarChatRisk.rowBadge;
        name.appendChild(riskBadge);
      }
      label.appendChild(name);
      if (descText && !shouldHideDesc) {
        const desc = document.createElement('div');
        desc.className = 'row-desc';
        desc.textContent = descText;
        label.appendChild(desc);
      } else if (descText) {
        label.title = descText;
      }
      row.appendChild(label);

      if (key === 'translationDepth') {
        row.classList.add('is-stacked');
        row.appendChild(buildDepthControl(options, cfg.translationDepth || 'full', labelText));
      } else if (segmented && Array.isArray(options)) {
        row.classList.add('is-stacked');
        row.appendChild(buildSubSegControl(key, options, getSelectCurrentValue(key, cfg), labelText, { disabled: dimmed }));
      } else if (!options) {
        const customOnChange = key === 'sidebarExtensionsSection'
          ? (cb) => {
            if (!cb.checked) {
              void saveOne('sidebarExtensionsSection', false);
              return;
            }
            cb.checked = false;
            openSidebarChatRiskModal(cb);
          }
          : null;
        row.appendChild(buildSwitchControl(key, isSwitchChecked(key, cfg, statsOn), dimmed, {
          small: smallSwitch,
          ariaLabel: labelText,
          onChange: customOnChange,
        }));
      } else {
        const sel = document.createElement('select');
        if (onSelect) sel.setAttribute('aria-label', labelText);
        sel.disabled = dimmed;
        const currentVal = getSelectCurrentValue(key, cfg);
        const langPacks = Array.isArray(lastStatus?.i18nPack?.packs) ? lastStatus.i18nPack.packs : [];
        for (const [val, text] of options) {
          const opt = document.createElement('option');
          opt.value = val;
          const langPackMeta = key === 'language' ? langPacks.find((p) => p.lang === val) : null;
          const isMissingLangPack = Boolean(key === 'language' && val !== 'en' && langPackMeta && !langPackMeta.installed);
          if (isMissingLangPack) {
            opt.textContent = `${text} (${currentConfig.language === 'en' ? 'Download Below' : currentConfig.language === 'ja' ? '未ダウンロード' : '未下载'})`;
            if (currentVal !== val) opt.disabled = true;
          } else {
            opt.textContent = text;
          }
          if (currentVal === val) opt.selected = true;
          sel.appendChild(opt);
        }
        sel.addEventListener('change', () => onSelect ? onSelect(sel.value) : saveOne(key, sel.value));
        row.appendChild(sel);
      }
      return row;
    }

    // Keep the existing fixed palette IDs in config. Following the system never
    // overwrites the user's manual appearance, even while changing families.
    function appendPaletteRows(body, cfg, t, statsOn) {
      const native = cfg.palette === 'host';
      const paletteId = (family, mode) => family !== 'host' && mode === 'dark' ? family + '-dark' : family;
      body.appendChild(buildStandardRow('palette', cfg, t, statsOn, {
        hideDesc: !native,
        onSelect: family => {
          const latest = getEffectiveConfig();
          const mode = latest.palette === 'host' ? document.documentElement.getAttribute('data-theme') : paletteMode(latest.palette);
          const next = paletteId(family, mode);
          if (next !== latest.palette) void saveOne('palette', next);
        },
      }));
      if (native) return;
      body.appendChild(buildStandardRow('paletteMode', cfg, t, statsOn, {
        onSelect: mode => {
          const latest = getEffectiveConfig();
          if (latest.palette === 'host') return;
          const currentMode = paletteMode(latest.palette, latest.paletteFollowSystem);
          if (mode === currentMode) return;
          if (mode === 'system') {
            void saveMany({ paletteFollowSystem: true }, 'paletteMode');
            return;
          }
          if (mode === 'light' || mode === 'dark') {
            void saveMany({
              palette: paletteId(paletteFamily(latest.palette), mode),
              paletteFollowSystem: false,
            }, 'paletteMode');
          }
        },
      }));
    }

    let activeRiskModalTrigger = null;
    let riskModalKeyHandler = null;
    let riskModalBound = false;
    let riskModalInertNodes = [];

    function isNodeConnected(node) {
      if (!node) return false;
      if (typeof node.isConnected === 'boolean') return node.isConnected;
      if (typeof document.contains === 'function') return document.contains(node);
      return Boolean(node.parentElement);
    }

    function restoreRiskModalBackgroundInert() {
      for (const item of riskModalInertNodes) {
        try {
          if (item.hadAttr) {
            item.node.setAttribute?.('inert', item.prevAttr ?? '');
          } else {
            item.node.removeAttribute?.('inert');
          }
          if ('inert' in item.node) item.node.inert = item.prevProp;
        } catch {}
      }
      riskModalInertNodes = [];
    }

    function applyRiskModalBackgroundInert(modal) {
      restoreRiskModalBackgroundInert();
      const parent = modal?.parentElement;
      const siblings = parent?.children ? Array.from(parent.children) : [];
      for (const sib of siblings) {
        if (!sib || sib === modal || sib.id === 'toast') continue;
        const hadAttr = Boolean(sib.hasAttribute?.('inert'));
        const prevAttr = hadAttr ? sib.getAttribute?.('inert') : null;
        const prevProp = Boolean(sib.inert);
        riskModalInertNodes.push({ node: sib, hadAttr, prevAttr, prevProp });
        try {
          sib.setAttribute?.('inert', '');
          sib.inert = true;
        } catch {}
      }
    }

    function isRiskModalFocusable(el, modal) {
      if (!el || el.disabled) return false;
      if (el.getAttribute?.('tabindex') === '-1') return false;
      if (el.getAttribute?.('aria-hidden') === 'true') return false;
      let cur = el;
      while (cur && cur !== modal) {
        if (cur.hidden || cur.hasAttribute?.('hidden') || cur.hasAttribute?.('inert') || cur.inert) return false;
        if (cur.style?.display === 'none' || cur.style?.visibility === 'hidden') return false;
        cur = cur.parentElement;
      }
      if (typeof getComputedStyle === 'function' && typeof el.getBoundingClientRect === 'function') {
        try {
          const cs = getComputedStyle(el);
          if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
        } catch {}
      }
      return typeof el.focus === 'function';
    }

    function getRiskModalFocusableElements(modal) {
      if (!modal || typeof modal.querySelectorAll !== 'function') return [];
      const candidates = Array.from(modal.querySelectorAll('input, button, select, textarea, a[href], [tabindex]'));
      return candidates.filter((el) => isRiskModalFocusable(el, modal));
    }

    async function saveSidebarExtensionsSectionEnabled() {
      await saveOne('sidebarExtensionsSection', true);
      if (currentConfig?.sidebarExtensionsSection === true) return;
      const t = getT();
      const risk = t.sidebarChatRisk || TEXTS['zh-CN'].sidebarChatRisk;
      const toastEl = document.getElementById('toast');
      const label = getSettingDisplayName('sidebarExtensionsSection', t);
      const invalidMsg = typeof t.invalidToast === 'function' ? t.invalidToast(label) : '';
      const rejectedByBackend = Boolean(toastEl && invalidMsg && toastEl.textContent === invalidMsg);
      const backendMissingKey = Boolean(
        lastStatus?.defaults && !Object.prototype.hasOwnProperty.call(lastStatus.defaults, 'sidebarExtensionsSection')
      );
      if (rejectedByBackend || backendMissingKey) {
        showToast(risk.restartRequired || t.upgradeNeedsRestart, 'err');
      }
    }

    function closeSidebarChatRiskModal({ restoreFocus = true } = {}) {
      const modal = document.getElementById('sidebar-chat-risk-modal');
      if (modal) modal.hidden = true;
      restoreRiskModalBackgroundInert();
      if (riskModalKeyHandler) {
        document.removeEventListener?.('keydown', riskModalKeyHandler, true);
        riskModalKeyHandler = null;
      }
      const trigger = activeRiskModalTrigger;
      activeRiskModalTrigger = null;
      if (restoreFocus && isNodeConnected(trigger) && typeof trigger.focus === 'function') {
        try { trigger.focus(); } catch {}
      }
    }

    function openSidebarChatRiskModal(triggerCb) {
      if (triggerCb) triggerCb.checked = false;
      const t = getT();
      const risk = t.sidebarChatRisk || TEXTS['zh-CN'].sidebarChatRisk;
      const modal = document.getElementById('sidebar-chat-risk-modal');
      const badgeEl = document.getElementById('chat-risk-badge');
      const titleEl = document.getElementById('chat-risk-title');
      const subEl = document.getElementById('chat-risk-subtitle');
      const listEl = document.getElementById('chat-risk-list');
      const footEl = document.getElementById('chat-risk-footnote');
      const cancelBtn = document.getElementById('btn-chat-risk-cancel');
      const confirmBtn = document.getElementById('btn-chat-risk-confirm');
      const riskItems = Array.isArray(risk?.items) ? risk.items : [];
      if (!modal || !listEl || !cancelBtn || !confirmBtn || !riskItems.length) {
        showToast(risk?.modalUnavailable || t.upgradeNeedsRestart, 'err');
        return;
      }

      if (badgeEl) badgeEl.textContent = risk.modalBadge || '';
      if (titleEl) titleEl.textContent = risk.title || '';
      if (subEl) subEl.textContent = risk.subtitle || '';
      if (footEl) footEl.textContent = risk.footnote || '';
      cancelBtn.textContent = risk.cancel || 'Cancel';
      confirmBtn.textContent = risk.confirm || 'Confirm';
      confirmBtn.disabled = true;

      listEl.innerHTML = '';
      const checkboxes = [];
      const syncConfirmState = () => {
        confirmBtn.disabled = checkboxes.length === 0 || checkboxes.some((box) => !box.checked);
      };
      for (let i = 0; i < riskItems.length; i += 1) {
        const itemLabel = document.createElement('label');
        itemLabel.className = 'risk-check-item';
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = false;
        box.setAttribute('data-risk-idx', String(i));
        box.addEventListener('change', syncConfirmState);
        const textSpan = document.createElement('span');
        textSpan.textContent = riskItems[i];
        itemLabel.append(box, textSpan);
        listEl.appendChild(itemLabel);
        checkboxes.push(box);
      }

      if (!riskModalBound) {
        riskModalBound = true;
        cancelBtn.addEventListener('click', () => closeSidebarChatRiskModal({ restoreFocus: true }));
        modal.addEventListener('click', (ev) => {
          if (ev.target === modal) closeSidebarChatRiskModal({ restoreFocus: true });
        });
        confirmBtn.addEventListener('click', () => {
          if (confirmBtn.disabled) return;
          const allChecked = Array.from(listEl.querySelectorAll('input[type="checkbox"]'));
          if (!allChecked.length || allChecked.some((box) => !box.checked)) return;
          closeSidebarChatRiskModal({ restoreFocus: false });
          void saveSidebarExtensionsSectionEnabled();
        });
      }

      activeRiskModalTrigger = triggerCb || null;
      modal.hidden = false;
      applyRiskModalBackgroundInert(modal);
      if (riskModalKeyHandler) {
        document.removeEventListener?.('keydown', riskModalKeyHandler, true);
      }
      riskModalKeyHandler = (ev) => {
        if (modal.hidden) return;
        if (ev.key === 'Escape') {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          closeSidebarChatRiskModal({ restoreFocus: true });
          return;
        }
        if (ev.key === 'Tab') {
          const focusables = getRiskModalFocusableElements(modal);
          if (!focusables.length) {
            ev.preventDefault?.();
            return;
          }
          const active = document.activeElement;
          const idx = focusables.indexOf(active);
          if (ev.shiftKey) {
            if (idx <= 0) {
              ev.preventDefault?.();
              try { focusables[focusables.length - 1].focus(); } catch {}
            }
          } else if (idx < 0 || idx >= focusables.length - 1) {
            ev.preventDefault?.();
            try { focusables[0].focus(); } catch {}
          }
        }
      };
      document.addEventListener?.('keydown', riskModalKeyHandler, true);
      if (checkboxes[0] && typeof checkboxes[0].focus === 'function') {
        try { checkboxes[0].focus(); } catch {}
      }
    }

    function buildSidebarGlassOpacityRow(cfg, t) {
      const itemDef = t.items?.sidebarGlassOpacity;
      if (!itemDef) return null;
      const [labelText, descText] = itemDef;
      const isLegacyV2Solid =
        cfg.sidebarGlass === false &&
        (!Number.isInteger(cfg.configSchemaVersion) || cfg.configSchemaVersion < 3);
      const rawOp = isLegacyV2Solid ? 100 : Number(cfg.sidebarGlassOpacity);
      const curOpacity = Number.isInteger(rawOp) ? Math.max(0, Math.min(100, rawOp)) : 0;
      const shouldHideDesc = HIDE_DESC_KEYS.has('sidebarGlassOpacity');
      const rangeRow = document.createElement('div');
      rangeRow.className = 'row is-stacked is-attached-sub' + (shouldHideDesc ? ' is-compact-row' : '');
      rangeRow.setAttribute('data-row-key', 'sidebarGlassOpacity');

      const rangeLabel = document.createElement('div');
      rangeLabel.className = 'row-label';
      const rangeHead = document.createElement('div');
      rangeHead.className = 'range-head';
      const rangeName = document.createElement('div');
      rangeName.className = 'row-name';
      rangeName.textContent = labelText;
      const valBadge = document.createElement('span');
      valBadge.className = 'range-val';
      valBadge.textContent = `${curOpacity}%`;
      rangeHead.append(rangeName, valBadge);
      rangeLabel.appendChild(rangeHead);
      if (descText && !shouldHideDesc) {
        const rangeDesc = document.createElement('div');
        rangeDesc.className = 'row-desc';
        rangeDesc.textContent = descText;
        rangeLabel.appendChild(rangeDesc);
      } else if (descText) {
        rangeLabel.title = descText;
      }

      const rangeCtrl = document.createElement('div');
      rangeCtrl.className = 'range-control';
      const slider = document.createElement('input');
      slider.type = 'range';
      slider.className = 'claude-range';
      slider.min = '0';
      slider.max = '100';
      slider.step = '1';
      slider.value = String(curOpacity);
      slider.setAttribute('aria-label', labelText);
      slider.style.setProperty('--range-pct', `${curOpacity}%`);
      slider.addEventListener('pointerdown', () => {
        sidebarGlassDragging = true;
        sidebarGlassDraftOpacity = Math.max(0, Math.min(100, Math.round(Number(slider.value) || 0)));
      });
      slider.addEventListener('pointerup', () => {
        sidebarGlassDragging = false;
        const v = Math.max(0, Math.min(100, Math.round(Number(slider.value) || 0)));
        if (v === curOpacity) sidebarGlassDraftOpacity = null;
      });
      slider.addEventListener('pointercancel', () => {
        sidebarGlassDragging = false;
        sidebarGlassDraftOpacity = null;
        valBadge.textContent = `${curOpacity}%`;
        slider.value = String(curOpacity);
        slider.style.setProperty('--range-pct', `${curOpacity}%`);
        syncHostThemeAttr();
      });
      slider.addEventListener('blur', () => {
        if (!sidebarGlassDragging && Math.max(0, Math.min(100, Math.round(Number(slider.value) || 0))) === curOpacity) {
          sidebarGlassDraftOpacity = null;
        }
      });
      slider.addEventListener('input', () => {
        const v = Math.max(0, Math.min(100, Math.round(Number(slider.value) || 0)));
        sidebarGlassDraftOpacity = v;
        valBadge.textContent = `${v}%`;
        slider.style.setProperty('--range-pct', `${v}%`);
        syncHostThemeAttr();
      });
      slider.addEventListener('change', () => {
        sidebarGlassDragging = false;
        const v = Math.max(0, Math.min(100, Math.round(Number(slider.value) || 0)));
        sidebarGlassDraftOpacity = v;
        void saveOne('sidebarGlassOpacity', v);
      });
      rangeCtrl.appendChild(slider);
      rangeRow.append(rangeLabel, rangeCtrl);
      return rangeRow;
    }

    function buildCompactPresetBox(cfg) {
      const presetMode = cfg.compactPreset || 'clean';
      if (cfg.compactEnhance === false || presetMode === 'empty') return null;
      const cpCopy = COMPACT_PRESET_COPY[currentConfig.language] || COMPACT_PRESET_COPY['zh-CN'];
      const initialText =
        presetMode === 'clean'
          ? cpCopy.clean
          : presetMode === 'dev'
          ? cpCopy.dev
          : presetMode === 'continue'
          ? cpCopy.continue
          : presetMode === 'handoff'
          ? cpCopy.handoff
          : presetMode === 'ai'
          ? cpCopy.ai
          : String(cfg.compactCustomText || '');
      const box = document.createElement('div');
      box.className = 'compact-preset-box';
      const ta = document.createElement('textarea');
      ta.className = 'compact-preset-input';
      ta.rows = 3;
      ta.maxLength = 600;
      ta.placeholder = cpCopy.placeholder;
      ta.value = compactDraftDirty && compactDraftValue !== null ? compactDraftValue : initialText;
      const foot = document.createElement('div');
      foot.className = 'compact-preset-foot';
      const hint = document.createElement('span');
      hint.className = 'compact-preset-hint';
      hint.textContent = cpCopy.hint;
      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'compact-preset-save';
      saveBtn.textContent = cpCopy.saveBtn;
      saveBtn.disabled =
        (presetMode !== 'custom' && !compactDraftDirty) ||
        (presetMode === 'custom' && ta.value.trim() === String(cfg.compactCustomText || '').trim());
      const commitCustom = () => {
        const nextText = ta.value.trim();
        if (presetMode === 'custom' && nextText === String(cfg.compactCustomText || '').trim()) return;
        compactDraftDirty = false;
        compactDraftValue = null;
        saveMany({ compactPreset: 'custom', compactCustomText: nextText }, 'compactPreset');
      };
      ta.addEventListener('input', () => {
        compactDraftDirty = ta.value.trim() !== initialText.trim();
        compactDraftValue = compactDraftDirty ? ta.value : null;
        saveBtn.disabled = ta.value.trim() === initialText.trim() && presetMode === 'custom';
      });
      ta.addEventListener('keydown', (ev) => {
        if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
          ev.preventDefault();
          commitCustom();
        }
      });
      saveBtn.addEventListener('click', commitCustom);
      foot.append(hint, saveBtn);
      box.append(ta, foot);
      return box;
    }

    const STUDIO_FONT_GENERIC_SET = new Set([
      'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui',
      'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'math', 'emoji', 'fangsong',
    ]);
    const STUDIO_MONOSPACE_FONT_RE = /(?:^|[\s_-])(?:mono|code|consolas|cascadia|fira|jetbrains|maple|sarasa|iosevka|menlo|monaco|hack|meslo|nerd|nf|inconsolata|courier|victor|fantasque|monaspace|0xproto|lilex|agave|berkeley|dank|operator|commit|martian|sf mono|ibm plex|source code|lucida console|dejavu sans mono|liberation mono|droid sans mono|ubuntu mono|roboto mono)(?:$|[\s_-])/i;

    function isMonospaceFontName(name) {
      return STUDIO_MONOSPACE_FONT_RE.test(String(name || ''));
    }

    function unwrapFontQuotes(seg) {
      const s = String(seg || '').trim();
      if (s.length >= 2 && ((s[0] === '"' && s[s.length - 1] === '"') || (s[0] === "'" && s[s.length - 1] === "'"))) {
        return s.slice(1, -1).trim();
      }
      return s;
    }

    function parseTrailingFontSegment(raw) {
      const text = String(raw || '');
      const lastComma = text.lastIndexOf(',');
      const seg = lastComma < 0 ? text : text.slice(lastComma + 1);
      const unwrapped = unwrapFontQuotes(seg).replace(/^["']/, '').trim();
      return {
        prefix: lastComma < 0 ? '' : text.slice(0, lastComma + 1),
        query: unwrapped,
      };
    }

    function replaceTrailingFontSegment(raw, picked) {
      const text = String(raw || '');
      const lastComma = text.lastIndexOf(',');
      if (lastComma < 0) return String(picked || '');
      const prefix = text.slice(0, lastComma + 1).replace(/\s*$/, '');
      return `${prefix} ${String(picked || '')}`.trim();
    }

    function rankAndFilterSystemFonts(fonts, query, { preferMonospace = false, limit = 60 } = {}) {
      if (!Array.isArray(fonts) || fonts.length === 0) return [];
      const q = String(query || '').trim().toLowerCase();
      const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
      const scored = [];
      for (let i = 0; i < fonts.length; i += 1) {
        const name = String(fonts[i] || '');
        if (!name) continue;
        const lower = name.toLowerCase();
        let score = 0;
        if (tokens.length > 0) {
          let allMatch = true;
          let boundaryHits = 0;
          for (let j = 0; j < tokens.length; j += 1) {
            const tok = tokens[j];
            const idx = lower.indexOf(tok);
            if (idx < 0) {
              allMatch = false;
              break;
            }
            if (idx === 0 || /[\s._+-]/.test(lower[idx - 1])) boundaryHits += 1;
          }
          if (!allMatch) continue;
          if (lower === q) score += 1000;
          else if (lower.startsWith(q)) score += 500;
          else if (lower.includes(q)) score += 300;
          else score += 80 + boundaryHits * 40;
        }
        if (preferMonospace && isMonospaceFontName(name)) {
          score += 200;
        }
        scored.push({ name, score });
      }
      scored.sort((a, b) => (
        b.score - a.score ||
        a.name.length - b.name.length ||
        a.name.localeCompare(b.name, 'en', { sensitivity: 'base' })
      ));
      return scored.slice(0, limit).map((item) => item.name);
    }

    function evaluateFontMatchStatus(raw, fonts, { preferMonospace = false } = {}) {
      const text = String(raw || '').trim();
      if (!text || !Array.isArray(fonts) || fonts.length === 0) return null;
      const rawParts = text.split(',');
      const exactMap = new Map();
      const compactMap = new Map();
      for (const f of fonts) {
        const lower = String(f).toLowerCase();
        if (!exactMap.has(lower)) exactMap.set(lower, f);
        const compact = lower.replace(/[\s._+-]+/g, '');
        if (compact && !compactMap.has(compact)) compactMap.set(compact, f);
      }

      for (let i = 0; i < rawParts.length; i += 1) {
        const seg = unwrapFontQuotes(rawParts[i]).replace(/ {2,}/g, ' ');
        if (!seg) continue;
        const lower = seg.toLowerCase();
        if (STUDIO_FONT_GENERIC_SET.has(lower)) continue;
        if (exactMap.has(lower)) continue;

        let suggestion = rankAndFilterSystemFonts(fonts, seg, { preferMonospace, limit: 1 })[0] || '';
        if (!suggestion) {
          const compact = lower.replace(/[\s._+-]+/g, '');
          if (compact.length >= 4) {
            suggestion = compactMap.get(compact) || '';
            if (!suggestion) {
              for (const [ck, name] of compactMap.entries()) {
                if (ck.length < 4) continue;
                const minLen = Math.min(compact.length, ck.length);
                const maxLen = Math.max(compact.length, ck.length);
                if (ck.startsWith(compact) || ((ck.includes(compact) || compact.includes(ck)) && minLen / maxLen >= 0.45)) {
                  suggestion = name;
                  break;
                }
              }
            }
          }
        }
        if (suggestion) {
          const nextParts = rawParts.map((p, idx) => (idx === i ? suggestion : p.trim())).filter(Boolean);
          return {
            kind: 'suggestion',
            segment: seg,
            suggestion,
            applyValue: nextParts.join(', '),
          };
        }
        return { kind: 'unmatched', segment: seg };
      }
      return { kind: 'exact' };
    }

    function formatFontPreviewCss(name) {
      const s = String(name || '').trim();
      if (!s || /["'\\;{}()\r\n\0]/.test(s)) return '';
      return `"${s}", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif`;
    }

    function notifyFontRowsUpdated() {
      for (const fn of fontRowUpdaters.values()) {
        try { fn(); } catch {}
      }
    }

    const SYSTEM_FONTS_CLIENT_RETRY_COOLDOWN_MS = 30_000;

    function ensureSystemFontsLoaded({ refresh = false } = {}) {
      if (!refresh && systemFontsState.status === 'ready') {
        return Promise.resolve(systemFontsState.fonts);
      }
      if (!refresh && systemFontsState.status === 'unavailable' && Date.now() < (systemFontsState.retryAt || 0)) {
        return Promise.resolve(systemFontsState.fonts);
      }
      if (systemFontsState.promise) return systemFontsState.promise;
      systemFontsState.status = 'loading';
      notifyFontRowsUpdated();
      const run = (async () => {
        try {
          const res = await apiFetch('/api/system-fonts', {
            body: JSON.stringify({ refresh: Boolean(refresh) }),
          });
          const data = await res.json();
          const list = Array.isArray(data?.fonts) ? data.fonts.filter((f) => typeof f === 'string' && f.trim()) : [];
          systemFontsState.fonts = list;
          const isUnavailable = Boolean(data?.unavailable && list.length === 0);
          systemFontsState.status = isUnavailable ? 'unavailable' : 'ready';
          systemFontsState.retryAt = isUnavailable ? Date.now() + SYSTEM_FONTS_CLIENT_RETRY_COOLDOWN_MS : 0;
        } catch {
          systemFontsState.fonts = [];
          systemFontsState.status = 'unavailable';
          systemFontsState.retryAt = Date.now() + SYSTEM_FONTS_CLIENT_RETRY_COOLDOWN_MS;
        } finally {
          if (systemFontsState.promise === run) systemFontsState.promise = null;
          notifyFontRowsUpdated();
        }
        return systemFontsState.fonts;
      })();
      systemFontsState.promise = run;
      return run;
    }

    function closeOpenFontDropdown() {
      if (!systemFontsState.openKey) return;
      systemFontsState.openKey = '';
      systemFontsState.activeIndex = -1;
      notifyFontRowsUpdated();
    }

    function ensureFontOutsideClickListener() {
      if (fontOutsideClickBound || typeof document?.addEventListener !== 'function') return;
      fontOutsideClickBound = true;
      const closeIfOutside = (ev) => {
        if (!systemFontsState.openKey) return;
        const target = ev?.target;
        const openRow = target?.closest?.(`[data-row-key="${systemFontsState.openKey}"]`);
        if (!openRow) closeOpenFontDropdown();
      };
      document.addEventListener('mousedown', closeIfOutside);
      document.addEventListener('focusin', closeIfOutside);
    }

    function hasDirtyFontDraft() {
      return Object.values(fontDrafts).some((d) => Boolean(d && d.dirty));
    }

    function buildFontFamilyRow(key, cfg, t) {
      const itemDef = t.items?.[key];
      if (!itemDef) return null;
      ensureFontOutsideClickListener();
      const [labelText, descText] = itemDef;
      const fontUi = {
        placeholder: 'Maple Mono NF CN',
        apply: 'Apply',
        clear: 'Clear font',
        toggleList: 'Toggle local font list',
        hostDefault: 'Use host default (blank)',
        loading: 'Loading local fonts…',
        unavailable: 'Local font list unavailable — enter any installed font name directly',
        noMatch: 'No matching local font — you can still apply manually',
        statusExact: 'Installed locally',
        statusSuggestion: (name) => `Did you mean ${name}?`,
        statusUnmatched: 'Not detected locally — falls back to host default if unavailable',
        ...(t.fontInput || {}),
      };
      const preferMonospace = key === 'codeFontFamily';
      const savedVal = String(cfg?.[key] || '').trim();
      const draft = fontDrafts[key];
      const initialVal = draft && draft.dirty ? String(draft.value ?? '') : savedVal;
      const listboxId = `font-listbox-${key}`;

      const row = document.createElement('div');
      row.className = 'row is-stacked font-family-row';
      row.setAttribute('data-row-key', key);

      const label = document.createElement('div');
      label.className = 'row-label';
      const name = document.createElement('div');
      name.className = 'row-name';
      name.textContent = labelText;
      label.appendChild(name);
      if (descText) {
        const desc = document.createElement('div');
        desc.className = 'row-desc';
        desc.textContent = descText;
        label.appendChild(desc);
      }
      row.appendChild(label);

      const ctrlRow = document.createElement('div');
      ctrlRow.className = 'font-input-row';

      const wrap = document.createElement('div');
      wrap.className = 'font-input-wrap';

      const inp = document.createElement('input');
      inp.type = 'text';
      inp.className = 'font-family-input';
      inp.maxLength = 120;
      inp.autocomplete = 'off';
      inp.spellcheck = false;
      inp.placeholder = fontUi.placeholder || 'Maple Mono NF CN';
      inp.value = initialVal;
      inp.setAttribute('role', 'combobox');
      inp.setAttribute('aria-autocomplete', 'list');
      inp.setAttribute('aria-expanded', 'false');
      inp.setAttribute('aria-controls', listboxId);
      inp.setAttribute('aria-label', labelText);
      inp.setAttribute('data-font-key', key);

      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'font-clear-btn';
      clearBtn.setAttribute('data-font-clear', key);
      clearBtn.setAttribute('aria-label', fontUi.clear);
      clearBtn.title = fontUi.clear;
      clearBtn.innerHTML = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';

      const pickerBtn = document.createElement('button');
      pickerBtn.type = 'button';
      pickerBtn.className = 'font-picker-btn';
      pickerBtn.setAttribute('data-font-toggle', key);
      pickerBtn.setAttribute('aria-label', fontUi.toggleList);
      pickerBtn.setAttribute('aria-expanded', 'false');
      pickerBtn.title = fontUi.toggleList;
      pickerBtn.innerHTML = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';

      const applyBtn = document.createElement('button');
      applyBtn.type = 'button';
      applyBtn.className = 'font-apply-btn';
      applyBtn.textContent = fontUi.apply;
      applyBtn.setAttribute('data-font-apply', key);

      const matchHint = document.createElement('div');
      matchHint.className = 'font-match-hint';
      matchHint.setAttribute('data-font-hint', key);
      matchHint.hidden = true;

      const dropdown = document.createElement('div');
      dropdown.id = listboxId;
      dropdown.className = 'font-dropdown';
      dropdown.setAttribute('role', 'listbox');
      dropdown.setAttribute('data-font-dropdown', key);
      dropdown.hidden = true;

      let currentOptions = [];

      const commitFont = () => {
        const raw = String(inp.value || '');
        const nextVal = raw.trim();
        if (systemFontsState.openKey === key) {
          systemFontsState.openKey = '';
          systemFontsState.activeIndex = -1;
        }
        if (nextVal === savedVal) {
          delete fontDrafts[key];
          syncControls();
          return;
        }
        fontDrafts[key] = { dirty: true, value: raw };
        void saveOne(key, nextVal);
      };

      const selectFontOption = (val) => {
        const nextVal = val === '' ? '' : replaceTrailingFontSegment(inp.value, val);
        inp.value = nextVal;
        systemFontsState.openKey = '';
        systemFontsState.activeIndex = -1;
        if (nextVal.trim() === savedVal) {
          delete fontDrafts[key];
          syncControls();
          return;
        }
        fontDrafts[key] = { dirty: true, value: nextVal };
        syncControls();
        void saveOne(key, nextVal.trim());
      };

      const renderMatchHint = () => {
        matchHint.innerHTML = '';
        matchHint.className = 'font-match-hint';
        const raw = String(inp.value || '').trim();
        if (!raw || systemFontsState.status !== 'ready' || systemFontsState.fonts.length === 0) {
          matchHint.hidden = true;
          return;
        }
        const status = evaluateFontMatchStatus(raw, systemFontsState.fonts, { preferMonospace });
        if (!status) {
          matchHint.hidden = true;
          return;
        }
        matchHint.hidden = false;
        if (status.kind === 'exact') {
          matchHint.classList.add('is-exact');
          matchHint.textContent = fontUi.statusExact;
        } else if (status.kind === 'suggestion') {
          matchHint.classList.add('is-suggestion');
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'font-suggest-btn';
          btn.setAttribute('data-font-suggest', status.suggestion);
          btn.textContent = typeof fontUi.statusSuggestion === 'function'
            ? fontUi.statusSuggestion(status.suggestion)
            : `Did you mean ${status.suggestion}?`;
          btn.addEventListener('click', () => {
            inp.value = status.applyValue;
            systemFontsState.openKey = '';
            systemFontsState.activeIndex = -1;
            fontDrafts[key] = { dirty: true, value: status.applyValue };
            syncControls();
            void saveOne(key, status.applyValue);
          });
          matchHint.appendChild(btn);
        } else {
          matchHint.classList.add('is-unmatched');
          matchHint.textContent = fontUi.statusUnmatched;
        }
      };

      const renderDropdown = () => {
        const isOpen = systemFontsState.openKey === key;
        dropdown.hidden = !isOpen;
        inp.setAttribute('aria-expanded', String(isOpen));
        pickerBtn.setAttribute('aria-expanded', String(isOpen));
        pickerBtn.classList.toggle('is-open', isOpen);
        if (!isOpen) {
          currentOptions = [];
          inp.removeAttribute?.('aria-activedescendant');
          return;
        }
        dropdown.innerHTML = '';
        currentOptions = [];

        if (systemFontsState.status === 'loading') {
          const loadingEl = document.createElement('div');
          loadingEl.className = 'font-dropdown-note';
          loadingEl.textContent = fontUi.loading;
          dropdown.appendChild(loadingEl);
          return;
        }

        if (systemFontsState.status === 'unavailable') {
          const note = document.createElement('div');
          note.className = 'font-dropdown-note';
          note.textContent = fontUi.unavailable;
          dropdown.appendChild(note);
          return;
        }

        const { query } = parseTrailingFontSegment(inp.value);
        const matches = rankAndFilterSystemFonts(systemFontsState.fonts, query, { preferMonospace, limit: 60 });
        const activeLower = query.toLowerCase();

        // Top quick option: reset to host default
        const items = [{ value: '', label: fontUi.hostDefault, isDefault: true }];
        for (const fontName of matches) {
          items.push({ value: fontName, label: fontName, isDefault: false });
        }

        if (systemFontsState.activeIndex >= items.length) {
          systemFontsState.activeIndex = items.length - 1;
        }

        items.forEach((item, idx) => {
          const optBtn = document.createElement('button');
          optBtn.type = 'button';
          optBtn.id = `${listboxId}-opt-${idx}`;
          optBtn.className = 'font-option-btn' + (item.isDefault ? ' is-default-opt' : '');
          optBtn.setAttribute('role', 'option');
          optBtn.setAttribute('data-font-option', item.value);
          const isSelected = item.isDefault ? savedVal === '' && String(inp.value || '').trim() === '' : item.value.toLowerCase() === activeLower;
          const isActive = idx === systemFontsState.activeIndex;
          optBtn.setAttribute('aria-selected', String(isSelected));
          if (isSelected) optBtn.classList.add('is-selected');
          if (isActive) optBtn.classList.add('is-active');
          const lbl = document.createElement('span');
          lbl.className = 'font-option-name';
          lbl.textContent = item.label;
          if (!item.isDefault) {
            const previewCss = formatFontPreviewCss(item.value);
            if (previewCss) lbl.style.fontFamily = previewCss;
          }
          optBtn.appendChild(lbl);
          optBtn.addEventListener('mousedown', (ev) => {
            ev.preventDefault();
          });
          optBtn.addEventListener('click', () => {
            selectFontOption(item.value);
          });
          dropdown.appendChild(optBtn);
          currentOptions.push({ value: item.value, el: optBtn });
        });

        if (matches.length === 0 && query) {
          const emptyEl = document.createElement('div');
          emptyEl.className = 'font-dropdown-note';
          emptyEl.textContent = fontUi.noMatch;
          dropdown.appendChild(emptyEl);
        }

        if (systemFontsState.activeIndex >= 0 && currentOptions[systemFontsState.activeIndex]) {
          inp.setAttribute('aria-activedescendant', currentOptions[systemFontsState.activeIndex].el.id);
        } else {
          inp.removeAttribute?.('aria-activedescendant');
        }
      };

      const syncControls = () => {
        const raw = String(inp.value || '');
        const trimmed = raw.trim();
        const dirty = trimmed !== savedVal;
        if (dirty) fontDrafts[key] = { dirty: true, value: raw };
        else delete fontDrafts[key];
        applyBtn.disabled = !dirty;
        const showClear = raw.length > 0;
        clearBtn.hidden = !showClear;
        wrap.classList.toggle('has-clear', showClear);
        renderMatchHint();
        renderDropdown();
      };

      const openDropdown = () => {
        if (systemFontsState.openKey !== key) {
          systemFontsState.openKey = key;
          systemFontsState.activeIndex = -1;
        }
        void ensureSystemFontsLoaded();
        notifyFontRowsUpdated();
      };

      inp.addEventListener('focus', () => {
        if (systemFontsState.suppressFocusOpen) return;
        openDropdown();
      });
      inp.addEventListener('input', () => {
        if (systemFontsState.openKey !== key) {
          systemFontsState.openKey = key;
        }
        systemFontsState.activeIndex = -1;
        void ensureSystemFontsLoaded();
        syncControls();
      });
      const updateActiveOptionDom = () => {
        for (let i = 0; i < currentOptions.length; i += 1) {
          currentOptions[i].el.classList.toggle('is-active', i === systemFontsState.activeIndex);
        }
        if (systemFontsState.activeIndex >= 0 && currentOptions[systemFontsState.activeIndex]) {
          const activeEl = currentOptions[systemFontsState.activeIndex].el;
          inp.setAttribute('aria-activedescendant', activeEl.id);
          activeEl.scrollIntoView?.({ block: 'nearest' });
        } else {
          inp.removeAttribute?.('aria-activedescendant');
        }
      };

      inp.addEventListener('keydown', (ev) => {
        if (ev.key === 'ArrowDown') {
          ev.preventDefault();
          if (systemFontsState.openKey !== key) {
            openDropdown();
            if (currentOptions.length > 0) {
              systemFontsState.activeIndex = 0;
              updateActiveOptionDom();
            }
            return;
          }
          if (currentOptions.length > 0) {
            systemFontsState.activeIndex = (systemFontsState.activeIndex + 1) % currentOptions.length;
            updateActiveOptionDom();
          }
        } else if (ev.key === 'ArrowUp') {
          ev.preventDefault();
          if (systemFontsState.openKey !== key) {
            openDropdown();
            return;
          }
          if (currentOptions.length > 0) {
            systemFontsState.activeIndex = systemFontsState.activeIndex <= 0
              ? currentOptions.length - 1
              : systemFontsState.activeIndex - 1;
            updateActiveOptionDom();
          }
        } else if (ev.key === 'Enter') {
          ev.preventDefault();
          if (systemFontsState.openKey === key && systemFontsState.activeIndex >= 0 && currentOptions[systemFontsState.activeIndex]) {
            selectFontOption(currentOptions[systemFontsState.activeIndex].value);
            return;
          }
          commitFont();
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          if (systemFontsState.openKey === key) {
            closeOpenFontDropdown();
            return;
          }
          inp.value = savedVal;
          delete fontDrafts[key];
          syncControls();
        }
      });

      pickerBtn.addEventListener('mousedown', (ev) => {
        ev.preventDefault();
      });
      pickerBtn.addEventListener('click', () => {
        if (systemFontsState.openKey === key) {
          closeOpenFontDropdown();
        } else {
          openDropdown();
          inp.focus?.();
        }
      });

      clearBtn.addEventListener('click', () => {
        inp.value = '';
        if (systemFontsState.openKey === key) {
          systemFontsState.openKey = '';
          systemFontsState.activeIndex = -1;
        }
        if (savedVal !== '') {
          fontDrafts[key] = { dirty: true, value: '' };
          void saveOne(key, '');
        } else {
          delete fontDrafts[key];
          syncControls();
          systemFontsState.suppressFocusOpen = true;
          try { inp.focus?.(); } finally { systemFontsState.suppressFocusOpen = false; }
        }
      });

      applyBtn.addEventListener('click', commitFont);

      fontRowUpdaters.set(key, () => {
        renderMatchHint();
        renderDropdown();
      });

      syncControls();
      wrap.append(inp, clearBtn, pickerBtn);
      ctrlRow.append(wrap, applyBtn);
      row.append(ctrlRow, matchHint, dropdown);
      return row;
    }

    function renderForm(cfg, { force = false, preserveCompactDraft = false } = {}) {
      document.documentElement.toggleAttribute('data-sidebar-compact', Boolean(cfg?.sidebarCompact));
      const t = getT();
      const statsOn = isUsageStatsOn(cfg);
      const container = document.getElementById('sections');
      const nextKey = buildFormRenderKey(cfg);
      if (!force && container.childElementCount > 0) {
        if (nextKey === lastFormRenderKey) return;
        const activeCompactInput = container.querySelector('[data-cluster-parent="compactEnhance"] .compact-preset-input');
        if (activeCompactInput && (document.activeElement === activeCompactInput || compactDraftDirty)) {
          return;
        }
        if (document.activeElement?.classList?.contains?.('smart-rename-input')) return;
        if (document.activeElement?.classList?.contains?.('font-family-input') || hasDirtyFontDraft() || Boolean(systemFontsState.openKey)) return;
        if (document.activeElement?.closest?.('.ai-tr-card') || aiTrState.dirty) {
          return;
        }
        if (sidebarGlassDragging || sidebarGlassDraftOpacity !== null || document.activeElement?.classList?.contains?.('claude-range')) {
          return;
        }
      }
      const activeEl = document.activeElement;
      let focusTarget = null;
      if (activeEl && isContainedIn(container, activeEl)) {
        const ctxKey = activeEl.getAttribute?.('data-ctx-key');
        const clusterKey = activeEl.getAttribute?.('data-cluster-key');
        const subKey = activeEl.getAttribute?.('data-sub-key');
        const segKey = activeEl.getAttribute?.('data-seg-key');
        const segVal = activeEl.getAttribute?.('data-seg-val');
        const fontKey = activeEl.getAttribute?.('data-font-key')
          || activeEl.getAttribute?.('data-font-apply')
          || activeEl.getAttribute?.('data-font-clear')
          || activeEl.getAttribute?.('data-font-toggle')
          || activeEl.closest?.('[data-font-hint]')?.getAttribute?.('data-font-hint')
          || activeEl.closest?.('[data-font-dropdown]')?.getAttribute?.('data-font-dropdown');
        const clusterParent = activeEl.closest?.('[data-cluster-parent]')?.getAttribute?.('data-cluster-parent') || '';
        if (activeEl.id === 'btn-fine-tune-back') {
          focusTarget = { kind: 'fine-tune-back' };
        } else if (fontKey) {
          focusTarget = { kind: 'font-input', key: fontKey };
        } else if (ctxKey) {
          focusTarget = { kind: 'ctx-pill', key: ctxKey };
        } else if (clusterKey) {
          focusTarget = { kind: 'cluster-toggle', key: clusterKey };
        } else if (subKey) {
          focusTarget = { kind: 'sub-chip', key: subKey, parentKey: clusterParent };
        } else if (segKey && segVal) {
          focusTarget = { kind: 'sub-seg', key: segKey, val: segVal, clusterParent };
        } else {
          const rowKey = closestRowKey(activeEl);
          if (rowKey) {
            focusTarget = { kind: 'row-control', rowKey, tag: activeEl.tagName, clusterParent };
          }
        }
      }
      lastFormRenderKey = nextKey;
      if (!preserveCompactDraft) {
        compactDraftDirty = false;
        compactDraftValue = null;
      }
      if (!statsOn || cfg?.inlineStats === false) {
        expandedClusters.delete('inlineStats');
      }
      if (!statsOn || cfg?.turnBadges === false) {
        expandedClusters.delete('turnBadges');
      }
      if (cfg?.compactEnhance === false) {
        expandedClusters.delete('compactEnhance');
        compactDraftDirty = false;
        compactDraftValue = null;
      }
      fontRowUpdaters.clear();
      container.innerHTML = '';
      for (const group of GROUP_DEFS) {
        const isFineTuneGroup = group.id === FINE_TUNE_GROUP_ID;
        const isCollapsed = typeof isSettingsGroupCollapsed === 'function'
          ? isSettingsGroupCollapsed(group.id)
          : (isFineTuneGroup ? !fineTuneOpen : (fineTuneOpen || collapsedGroups.has(group.id)));
        const sec = document.createElement('div');
        sec.className = isCollapsed ? 'section is-collapsed' : 'section';
        sec.setAttribute('data-group-id', group.id);

        if (isFineTuneGroup) {
          const ftBar = document.createElement('div');
          ftBar.className = 'fine-tune-bar';
          const backBtn = document.createElement('button');
          backBtn.type = 'button';
          backBtn.className = 'fine-tune-back-btn';
          backBtn.id = 'btn-fine-tune-back';
          backBtn.textContent = t.fineTuneBack || '← 返回';
          backBtn.addEventListener('click', () => {
            if (typeof closeFineTuneView === 'function') closeFineTuneView({ focusTrigger: true });
          });
          const cntSpan = document.createElement('span');
          cntSpan.className = 'fine-tune-count';
          cntSpan.textContent = typeof t.countBadge === 'function' ? t.countBadge(group.keys.length) : String(group.keys.length);
          ftBar.append(backBtn, cntSpan);
          sec.appendChild(ftBar);
        }

        const head = document.createElement(isFineTuneGroup ? 'div' : 'button');
        if (!isFineTuneGroup) head.type = 'button';
        head.className = 'section-head';
        if (!isFineTuneGroup) head.setAttribute('aria-expanded', String(!isCollapsed));
        const h = document.createElement('span');
        h.className = 'section-title';
        setSectionTitle(h, group.iconKey, t[group.titleKey]);

        const headRight = document.createElement('span');
        headRight.className = 'section-head-right';
        const badge = document.createElement('span');
        const badgeInfo = getGroupBadgeInfo(group.id, cfg, t, statsOn);
        badge.className = `section-badge${badgeInfo.cls ? ' ' + badgeInfo.cls : ''}`;
        badge.textContent = badgeInfo.text;

        const chevron = document.createElement('span');
        chevron.className = 'section-chevron';
        chevron.setAttribute('aria-hidden', 'true');
        chevron.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';

        headRight.appendChild(badge);
        headRight.appendChild(chevron);
        head.appendChild(h);
        head.appendChild(headRight);
        if (!isFineTuneGroup) {
          head.addEventListener('click', () => toggleGroupCollapse(group.id, sec, head));
        }
        sec.appendChild(head);

        const body = document.createElement('div');
        body.className = 'section-body';

        if (isFineTuneGroup && t.fineTuneIntro) {
          const intro = document.createElement('div');
          intro.className = 'fine-tune-intro';
          intro.textContent = t.fineTuneIntro;
          body.appendChild(intro);
        }

        let renderKeys = group.keys;
        if (group.id === 'labs') {
          const betaEnabled = Boolean(cfg?.receivePrerelease);
          if (!betaEnabled) {
            renderKeys = [];
            const gate = document.createElement('div');
            gate.className = 'labs-empty labs-gate';
            const ico = document.createElement('span');
            ico.className = 'labs-empty-ico';
            ico.setAttribute('aria-hidden', 'true');
            ico.innerHTML = SECTION_ICONS.labs;
            const title = document.createElement('div');
            title.className = 'labs-empty-title';
            title.textContent = t.labsGateTitle || '';
            const desc = document.createElement('div');
            desc.className = 'labs-empty-desc';
            desc.textContent = t.labsGateDesc || '';
            const actions = document.createElement('div');
            actions.className = 'labs-empty-actions';
            const enableBtn = document.createElement('button');
            enableBtn.type = 'button';
            enableBtn.className = 'labs-enable-btn';
            enableBtn.textContent = t.labsGateBtn || '';
            enableBtn.addEventListener('click', async () => {
              enableBtn.disabled = true;
              try {
                await saveOne('receivePrerelease', true);
                await checkUpdateSilently({ force: true });
              } finally {
                enableBtn.disabled = false;
              }
            });
            const goUpdateBtn = document.createElement('button');
            goUpdateBtn.type = 'button';
            goUpdateBtn.className = 'labs-link-btn';
            goUpdateBtn.textContent = t.labsGateLink || '';
            goUpdateBtn.addEventListener('click', () => {
              setSettingsAccordionOpen('updates');
            });
            actions.append(enableBtn, goUpdateBtn);
            gate.append(ico, title, desc, actions);
            body.appendChild(gate);
          } else if (group.keys.length > 0 && t.labsIntro) {
            const intro = document.createElement('div');
            intro.className = 'labs-intro';
            intro.textContent = t.labsIntro;
            body.appendChild(intro);
          } else if (group.keys.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'labs-empty';
            const ico = document.createElement('span');
            ico.className = 'labs-empty-ico';
            ico.setAttribute('aria-hidden', 'true');
            ico.innerHTML = SECTION_ICONS.labs;
            const title = document.createElement('div');
            title.className = 'labs-empty-title';
            title.textContent = t.labsEmptyTitle || '';
            const desc = document.createElement('div');
            desc.className = 'labs-empty-desc';
            desc.textContent = t.labsEmptyDesc || '';
            empty.append(ico, title, desc);
            body.appendChild(empty);
          }
        }

        const subgroupMap = new Map(
          Array.isArray(group.subgroups)
            ? group.subgroups.map((s) => [s.beforeKey, s.titleKey])
            : []
        );
        if (group.id === 'translation' && t.officialI18nNote) {
          const banner = document.createElement('div');
          banner.className = 'i18n-sunset-banner';
          banner.setAttribute('data-role', 'official-i18n-note');
          banner.setAttribute('role', 'note');
          const headRow = document.createElement('div');
          headRow.className = 'i18n-sunset-banner-head';
          const icon = document.createElement('span');
          icon.className = 'i18n-sunset-banner-icon';
          icon.setAttribute('aria-hidden', 'true');
          icon.innerHTML =
            '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 8v5"/><path d="M12 16h.01"/></svg>';
          const titleEl = document.createElement('span');
          titleEl.className = 'i18n-sunset-banner-title';
          titleEl.textContent = t.officialI18nBannerTitle || '';
          headRow.append(icon, titleEl);
          const descEl = document.createElement('div');
          descEl.className = 'i18n-sunset-banner-desc';
          descEl.textContent = t.officialI18nNote;
          banner.append(headRow, descEl);
          body.appendChild(banner);
        }
        const consumedKeys = new Set();
        const subT = t.subCluster || {};

        for (const key of renderKeys) {
          if (
            consumedKeys.has(key) ||
            key === 'thoughtAutoTranslate' ||
            key === 'imageContextMenu' ||
            key === 'pluginCardContextMenu' ||
            key === 'fileTreeContextMenu'
          ) continue;
          const itemDef = t.items[key];
          if (!itemDef) continue;
          const subTitleKey = subgroupMap.get(key);
          if (subTitleKey && t[subTitleKey]) {
            const subEl = document.createElement('div');
            subEl.className = 'settings-subhead';
            subEl.setAttribute('data-subgroup', subTitleKey);
            subEl.textContent = t[subTitleKey];
            body.appendChild(subEl);
          }
          if (isRowCollapsedByParent(key, cfg)) continue;
          const [labelText, rawDescText] = itemDef;
          const descText = rawDescText;

          if (key === 'thoughtTranslate') {
            const uiLang = currentConfig.language || 'zh-CN';
            const mode = cfg.thoughtTranslate === false ? 'off' : (cfg.thoughtAutoTranslate ? 'auto' : 'manual');
            const segMeta = uiLang === 'en'
              ? {
                  title: 'Translation Mode',
                  descs: {
                    off: 'Keep original text and hide translate controls',
                    manual: 'Click the button beside a thought header to translate',
                    auto: 'Automatically translate expanded thought summaries',
                  },
                  opts: [['off', 'Off'], ['manual', 'On Demand'], ['auto', 'Auto']],
                  warn: 'In Auto mode, each expanded summary is sent to your translation provider.',
                }
              : uiLang === 'ja'
              ? {
                  title: '翻訳モード',
                  descs: {
                    off: '原文のみを表示し、翻訳ボタンを隠します',
                    manual: '思考見出し横のボタンを押したときに翻訳します',
                    auto: '展開された思考サマリーを自動で翻訳します',
                  },
                  opts: [['off', 'オフ'], ['manual', '手動'], ['auto', '自動']],
                  warn: '自動モードでは、展開した思考サマリーを翻訳サービスに送信します。',
                }
              : uiLang === 'zh-TW'
              ? {
                  title: '翻譯模式',
                  descs: {
                    off: '僅保留原文，不顯示翻譯入口',
                    manual: '點擊思考標題旁的按鈕後再翻譯',
                    auto: '展開思考過程時自動呈現譯文',
                  },
                  opts: [['off', '關閉'], ['manual', '按需'], ['auto', '自動']],
                  warn: '自動模式會將展開的思考摘要送到翻譯服務。',
                }
              : uiLang === 'yue'
              ? {
                  title: '翻譯模式',
                  descs: {
                    off: '只保留原文，唔顯示翻譯掣',
                    manual: '撳思考標題隔籬個掣先至翻譯',
                    auto: '展開思考過程時自動顯示譯文',
                  },
                  opts: [['off', '關閉'], ['manual', '按需'], ['auto', '自動']],
                  warn: '自動模式會將展開咗嘅思考摘要傳去翻譯服務。',
                }
              : {
                  title: '翻译模式',
                  descs: {
                    off: '仅保留原文，不显示翻译入口',
                    manual: '点击思考标题旁的按钮后再翻译',
                    auto: '展开思考过程时自动呈现译文',
                  },
                  opts: [['off', '关闭'], ['manual', '按需'], ['auto', '自动']],
                  warn: '自动模式会将展开的思考摘要发送给翻译服务。',
                };

            const segRow = document.createElement('div');
            segRow.className = 'row is-stacked';
            segRow.setAttribute('data-row-key', 'thoughtTranslate');
            const segLabel = document.createElement('div');
            segLabel.className = 'row-label';
            const segName = document.createElement('div');
            segName.className = 'row-name';
            segName.textContent = segMeta.title;
            const segDesc = document.createElement('div');
            segDesc.className = 'row-desc';
            segDesc.textContent = [segMeta.descs[mode] || segMeta.descs.manual, descText].join(' · ');
            segLabel.append(segName, segDesc);

            const segCtrl = document.createElement('div');
            segCtrl.className = 'seg-control';
            segCtrl.setAttribute('role', 'radiogroup');
            segCtrl.setAttribute('aria-label', segMeta.title);
            for (const [mVal, mLbl] of segMeta.opts) {
              const b = document.createElement('button');
              b.type = 'button';
              b.className = 'seg-btn' + (mode === mVal ? ' is-active' : '') + (mVal === 'auto' ? ' is-warn-mode' : '');
              b.setAttribute('role', 'radio');
              b.setAttribute('aria-checked', String(mode === mVal));
              b.textContent = mLbl;
              b.addEventListener('click', () => {
                if (mVal === mode) return;
                if (mVal === 'off') {
                  void saveMany({ thoughtTranslate: false, thoughtAutoTranslate: false }, 'thoughtTranslate');
                } else if (mVal === 'auto') {
                  void saveMany({ thoughtTranslate: true, thoughtAutoTranslate: true }, 'thoughtAutoTranslate');
                } else {
                  void saveMany({ thoughtTranslate: true, thoughtAutoTranslate: false }, 'thoughtTranslate');
                }
              });
              segCtrl.appendChild(b);
            }
            segRow.append(segLabel, segCtrl);

            if (mode === 'auto' && !isRowCollapsedByParent('thoughtAutoExpand', cfg)) {
              consumedKeys.add('thoughtAutoExpand');
              const cluster = createClusterWrapper('thoughtTranslate');
              cluster.appendChild(segRow);
              const warn = document.createElement('div');
              warn.className = 'ai-tr-warn-banner';
              const icon = document.createElement('span');
              icon.className = 'ai-tr-warn-banner-icon';
              icon.setAttribute('aria-hidden', 'true');
              icon.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><line x1="12" y1="8" x2="12" y2="12.5"/><circle cx="12" cy="16" r="0.6" fill="currentColor"/></svg>';
              const msg = document.createElement('span');
              msg.textContent = segMeta.warn;
              warn.append(icon, msg);
              cluster.appendChild(warn);
              const subExpandRow = buildStandardRow('thoughtAutoExpand', cfg, t, statsOn, { attached: true, smallSwitch: true });
              if (subExpandRow) cluster.appendChild(subExpandRow);
              body.appendChild(cluster);
            } else {
              body.appendChild(segRow);
            }
            continue;
          }

          if (key === 'fileLinkContextMenu') {
            const ctxOn = isAnyContextMenuOn(cfg);
            const ctxItem = t.items?.contextMenus;
            const ctxTitle = ctxItem?.[0] || labelText;
            const ctxDesc = ctxItem?.[1] || descText;

            const mainRow = document.createElement('div');
            mainRow.className = 'row' + (ctxOn ? ' is-compact-row' : '');
            mainRow.setAttribute('data-row-key', 'contextMenus');

            const mainLabel = document.createElement('div');
            mainLabel.className = 'row-label';
            const mainName = document.createElement('div');
            mainName.className = 'row-name';
            mainName.textContent = ctxTitle;
            mainLabel.appendChild(mainName);
            if (ctxDesc && !ctxOn) {
              const mainDesc = document.createElement('div');
              mainDesc.className = 'row-desc';
              mainDesc.textContent = ctxDesc;
              mainLabel.appendChild(mainDesc);
            } else if (ctxDesc) {
              mainLabel.title = ctxDesc;
            }

            const sw = buildSwitchControl('contextMenus', ctxOn, false, {
              ariaLabel: ctxTitle,
              onChange: (cb) => {
                const latestCfg = typeof getEffectiveConfig === 'function' ? getEffectiveConfig() : currentConfig;
                const nextVal = !isAnyContextMenuOn(latestCfg);
                cb.checked = nextVal;
                const updates = Object.fromEntries(CONTEXT_MENU_KEYS.map((k) => [k, nextVal]));
                void saveMany(updates, 'contextMenus');
              },
            });
            mainRow.append(mainLabel, sw);

            if (ctxOn) {
              const cluster = createClusterWrapper('contextMenus');
              cluster.appendChild(mainRow);

              const subRow = document.createElement('div');
              subRow.className = 'row is-stacked is-attached-sub';
              subRow.setAttribute('data-row-key', 'contextMenuTypes');

              const grid = document.createElement('div');
              grid.className = 'ctx-menu-grid';
              grid.setAttribute('role', 'group');
              grid.setAttribute('aria-label', ctxTitle);

              for (const subKey of CONTEXT_MENU_KEYS) {
                const subOn = cfg?.[subKey] !== false;
                const pillLabel = t.contextMenuPills?.[subKey] || t.items?.[subKey]?.[0] || subKey;
                const fullLabel = t.items?.[subKey]?.[0] || pillLabel;
                const pillBtn = document.createElement('button');
                pillBtn.type = 'button';
                pillBtn.className = 'ctx-menu-pill' + (subOn ? ' is-on' : '');
                pillBtn.setAttribute('role', 'switch');
                pillBtn.setAttribute('aria-checked', String(subOn));
                pillBtn.setAttribute('data-ctx-key', subKey);
                pillBtn.title = fullLabel;

                const dot = document.createElement('span');
                dot.className = 'ctx-menu-pill-dot';
                dot.setAttribute('aria-hidden', 'true');

                const lbl = document.createElement('span');
                lbl.className = 'ctx-menu-pill-lbl';
                lbl.textContent = pillLabel;

                pillBtn.append(dot, lbl);
                pillBtn.addEventListener('click', () => {
                  const latestCfg = typeof getEffectiveConfig === 'function' ? getEffectiveConfig() : currentConfig;
                  const nextSubOn = !(latestCfg?.[subKey] !== false);
                  void saveOne(subKey, nextSubOn);
                });
                grid.appendChild(pillBtn);
              }
              subRow.appendChild(grid);
              cluster.appendChild(subRow);
              body.appendChild(cluster);
            } else {
              body.appendChild(mainRow);
            }
            continue;
          }

          if (key === 'palette') {
            appendPaletteRows(body, cfg, t, statsOn);
            continue;
          }

          if (key === 'glassEffect') {
            consumedKeys.add('sidebarGlassOpacity');
            const mainRow = buildStandardRow('glassEffect', cfg, t, statsOn);
            if (cfg.glassEffect !== false) {
              const cluster = createClusterWrapper('glassEffect');
              if (mainRow) cluster.appendChild(mainRow);
              const opacityRow = buildSidebarGlassOpacityRow(cfg, t);
              if (opacityRow) cluster.appendChild(opacityRow);
              body.appendChild(cluster);
            } else if (mainRow) {
              body.appendChild(mainRow);
            }
            continue;
          }

          if (key === 'placeholderStyle') {
            const segRow = buildStandardRow('placeholderStyle', cfg, t, statsOn, { segmented: true });
            if (segRow) body.appendChild(segRow);
            continue;
          }

          if (key === 'chatFontFamily' || key === 'codeFontFamily') {
            const fontRow = buildFontFamilyRow(key, cfg, t);
            if (fontRow) body.appendChild(fontRow);
            continue;
          }

          if (key === 'effortSliderStyle') {
            consumedKeys.add('effortDockPill');
            const mainRow = buildStandardRow('effortSliderStyle', cfg, t, statsOn);
            const showDockPill = !isRowCollapsedByParent('effortDockPill', cfg);
            if (showDockPill) {
              const cluster = createClusterWrapper('effortSliderStyle');
              if (mainRow) cluster.appendChild(mainRow);
              const dockRow = buildStandardRow('effortDockPill', cfg, t, statsOn, { attached: true, smallSwitch: true });
              if (dockRow) cluster.appendChild(dockRow);
              body.appendChild(cluster);
            } else if (mainRow) {
              body.appendChild(mainRow);
            }
            continue;
          }

          if (key === 'orchestratorSwitch') {
            consumedKeys.add('orchestratorCompactIcon');
            const mainRow = buildStandardRow('orchestratorSwitch', cfg, t, statsOn);
            if (!isRowCollapsedByParent('orchestratorCompactIcon', cfg)) {
              const cluster = createClusterWrapper('orchestratorSwitch');
              if (mainRow) cluster.appendChild(mainRow);
              const iconRow = buildStandardRow('orchestratorCompactIcon', cfg, t, statsOn, { attached: true, smallSwitch: true });
              if (iconRow) cluster.appendChild(iconRow);
              body.appendChild(cluster);
            } else if (mainRow) {
              body.appendChild(mainRow);
            }
            continue;
          }

          if (key === 'compactEnhance') {
            consumedKeys.add('compactPill');
            consumedKeys.add('compactPreset');
            const mainRow = buildStandardRow('compactEnhance', cfg, t, statsOn);
            if (cfg.compactEnhance !== false) {
              const isOpen = expandedClusters.has('compactEnhance');
              const cluster = createClusterWrapper('compactEnhance');
              if (mainRow) {
                const lbl = mainRow.querySelector('.row-label');
                if (lbl) {
                  lbl.classList.add('cluster-parent-trigger');
                  lbl.addEventListener('click', () => toggleClusterExpanded('compactEnhance'));
                }
                cluster.appendChild(mainRow);
              }
              cluster.appendChild(
                buildClusterSummaryBtn(
                  'compactEnhance',
                  formatCompactPresetSummary(cfg, t),
                  isOpen,
                  subT.edit || '编辑',
                  subT.collapse || '收起'
                )
              );
              if (isOpen) {
                const drawer = document.createElement('div');
                drawer.className = 'cluster-drawer';
                const pillRow = buildStandardRow('compactPill', cfg, t, statsOn, { attached: true, smallSwitch: true });
                if (pillRow) drawer.appendChild(pillRow);
                const presetRow = buildStandardRow('compactPreset', cfg, t, statsOn, { attached: true });
                if (presetRow) drawer.appendChild(presetRow);
                if (cfg.compactPreset === 'ai') {
                  const cpCopy = COMPACT_PRESET_COPY[currentConfig.language] || COMPACT_PRESET_COPY['zh-CN'];
                  if (cpCopy?.aiNotice) {
                    const notice = document.createElement('div');
                    notice.className = 'ai-tr-warn-banner';
                    notice.setAttribute('data-compact-ai-notice', '1');
                    const icon = document.createElement('span');
                    icon.className = 'ai-tr-warn-banner-icon';
                    icon.setAttribute('aria-hidden', 'true');
                    icon.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><line x1="12" y1="8" x2="12" y2="12.5"/><circle cx="12" cy="16" r="0.6" fill="currentColor"/></svg>';
                    const msg = document.createElement('span');
                    msg.textContent = cpCopy.aiNotice;
                    notice.append(icon, msg);
                    drawer.appendChild(notice);
                  }
                }
                const presetBox = buildCompactPresetBox(cfg);
                if (presetBox) drawer.appendChild(presetBox);
                cluster.appendChild(drawer);
              }
              body.appendChild(cluster);
            } else {
              expandedClusters.delete('compactEnhance');
              if (mainRow) body.appendChild(mainRow);
            }
            continue;
          }

          if (key === 'smartRenameMenu') {
            if (typeof hasSmartRenameControls !== 'function' || !hasSmartRenameControls()) continue;
            const mainRow = buildStandardRow('smartRenameMenu', cfg, t, statsOn);
            const isOpen = expandedClusters.has('smartRenameMenu');
            const cluster = createClusterWrapper('smartRenameMenu');
            if (mainRow) {
              const lbl = mainRow.querySelector('.row-label');
              if (lbl) {
                lbl.classList.add('cluster-parent-trigger');
                lbl.addEventListener('click', () => toggleClusterExpanded('smartRenameMenu'));
              }
              cluster.appendChild(mainRow);
            }
            cluster.appendChild(
              buildClusterSummaryBtn(
                'smartRenameMenu',
                formatSmartRenameSummary(cfg, t),
                isOpen,
                subT.edit || '编辑',
                subT.collapse || '收起'
              )
            );
            if (isOpen) {
              const drawer = document.createElement('div');
              drawer.className = 'cluster-drawer';
              drawer.append(...buildSmartRenameControls(cfg, t, statsOn));
              cluster.appendChild(drawer);
            }
            syncSmartRenameCluster(cluster, cfg, t);
            body.appendChild(cluster);
            continue;
          }

          if (key === 'inlineStats') {
            consumedKeys.add('footerLayout');
            consumedKeys.add('cacheTtlHint');
            consumedKeys.add('ringMode');
            consumedKeys.add('quotaCycleMode');
            consumedKeys.add('quotaRingStyle');
            consumedKeys.add('nativeContextRing');
            consumedKeys.add('ringOrder');
            const mainRow = buildStandardRow('inlineStats', cfg, t, statsOn);
            if (cfg.inlineStats !== false) {
              const isOpen = expandedClusters.has('inlineStats');
              const cluster = createClusterWrapper('inlineStats');
              if (mainRow) {
                const lbl = mainRow.querySelector('.row-label');
                if (lbl) {
                  lbl.classList.add('cluster-parent-trigger');
                  lbl.addEventListener('click', () => toggleClusterExpanded('inlineStats'));
                }
                cluster.appendChild(mainRow);
              }
              cluster.appendChild(
                buildClusterSummaryBtn(
                  'inlineStats',
                  formatInlineStatsSummary(cfg, t),
                  isOpen,
                  subT.configure || '配置',
                  subT.collapse || '收起'
                )
              );
              if (statsOn && lastStatus?.nativeContextRingEnabled === false) {
                const guideT = t.nativeRingGuide || TEXTS['zh-CN']?.nativeRingGuide || {};
                const guide = document.createElement('div');
                guide.className = 'native-ring-guide';
                guide.setAttribute('data-role', 'native-ring-guide');
                guide.setAttribute('role', 'note');
                const guideTxt = document.createElement('div');
                guideTxt.className = 'native-ring-guide-text';
                guideTxt.textContent = guideT.hint || '';
                const guideBtn = document.createElement('button');
                guideBtn.type = 'button';
                guideBtn.className = 'native-setting-jump-btn';
                guideBtn.setAttribute('data-open-native-setting', 'contextUsageIndicatorEnabled');
                guideBtn.textContent = guideT.btn || '前往原生设置 ↗';
                guideBtn.addEventListener('click', (ev) => {
                  ev.stopPropagation();
                  if (guideBtn.disabled) return;
                  if (typeof triggerOpenNativeSetting === 'function') {
                    void triggerOpenNativeSetting('contextUsageIndicatorEnabled', guideBtn);
                  }
                });
                guide.append(guideTxt, guideBtn);
                cluster.appendChild(guide);
              }
              if (isOpen) {
                const drawer = document.createElement('div');
                drawer.className = 'cluster-drawer';
                const layoutRow = buildStandardRow('footerLayout', cfg, t, statsOn, { attached: true, segmented: true });
                if (layoutRow) drawer.appendChild(layoutRow);
                const cacheTtlRow = buildStandardRow('cacheTtlHint', cfg, t, statsOn, { attached: true, smallSwitch: true });
                if (cacheTtlRow) drawer.appendChild(cacheTtlRow);
                const ringRow = buildStandardRow('ringMode', cfg, t, statsOn, { attached: true });
                if (ringRow) drawer.appendChild(ringRow);
                if (!isRowCollapsedByParent('quotaCycleMode', cfg)) {
                  const cycleRow = buildStandardRow('quotaCycleMode', cfg, t, statsOn, { attached: true, segmented: true });
                  if (cycleRow) drawer.appendChild(cycleRow);
                }
                if (!isRowCollapsedByParent('quotaRingStyle', cfg)) {
                  const styleRow = buildStandardRow('quotaRingStyle', cfg, t, statsOn, { attached: true, segmented: true });
                  if (styleRow) drawer.appendChild(styleRow);
                }
                if (!isRowCollapsedByParent('nativeContextRing', cfg)) {
                  const nativeRow = buildStandardRow('nativeContextRing', cfg, t, statsOn, { attached: true, smallSwitch: true });
                  if (nativeRow) drawer.appendChild(nativeRow);
                }
                if (!isRowCollapsedByParent('ringOrder', cfg)) {
                  const orderRow = buildStandardRow('ringOrder', cfg, t, statsOn, { attached: true, segmented: true });
                  if (orderRow) drawer.appendChild(orderRow);
                }
                cluster.appendChild(drawer);
              }
              body.appendChild(cluster);
            } else {
              expandedClusters.delete('inlineStats');
              if (mainRow) body.appendChild(mainRow);
            }
            continue;
          }

          if (key === 'turnBadges') {
            consumedKeys.add('turnBadgeHeatBar');
            consumedKeys.add('turnBadgeHeatMode');
            const mainRow = buildStandardRow('turnBadges', cfg, t, statsOn);
            if (cfg.turnBadges !== false) {
              const isOpen = expandedClusters.has('turnBadges');
              const cluster = createClusterWrapper('turnBadges');
              if (mainRow) {
                const lbl = mainRow.querySelector('.row-label');
                if (lbl) {
                  lbl.classList.add('cluster-parent-trigger');
                  lbl.addEventListener('click', () => toggleClusterExpanded('turnBadges'));
                }
                cluster.appendChild(mainRow);
              }
              cluster.appendChild(
                buildClusterSummaryBtn(
                  'turnBadges',
                  formatTurnBadgesSummary(cfg, t),
                  isOpen,
                  subT.configure || '配置',
                  subT.collapse || '收起'
                )
              );
              if (isOpen) {
                const drawer = document.createElement('div');
                drawer.className = 'cluster-drawer';
                const heatBarRow = buildStandardRow('turnBadgeHeatBar', cfg, t, statsOn, { attached: true, smallSwitch: true });
                if (heatBarRow) drawer.appendChild(heatBarRow);
                if (!isRowCollapsedByParent('turnBadgeHeatMode', cfg)) {
                  const heatModeRow = buildStandardRow('turnBadgeHeatMode', cfg, t, statsOn, { attached: true, segmented: true });
                  if (heatModeRow) drawer.appendChild(heatModeRow);
                }
                cluster.appendChild(drawer);
              }
              body.appendChild(cluster);
            } else {
              expandedClusters.delete('turnBadges');
              if (mainRow) body.appendChild(mainRow);
            }
            continue;
          }

          if (key === 'hudTopBar') {
            consumedKeys.add('hudTopBarMode');
            consumedKeys.add('hudTopBarQuota');
            consumedKeys.add('hudTopBarQuotaLabel');
            const mainRow = buildStandardRow('hudTopBar', cfg, t, statsOn);
            if (cfg.hudTopBar === true) {
              const cluster = createClusterWrapper('hudTopBar');
              if (mainRow) cluster.appendChild(mainRow);

              const subRow = document.createElement('div');
              subRow.className = 'row is-stacked is-attached-sub';
              subRow.setAttribute('data-row-key', 'hudTopBarControls');

              const chipRow = document.createElement('div');
              chipRow.className = 'sub-chip-row';
              chipRow.setAttribute('role', 'group');
              chipRow.setAttribute('aria-label', labelText);

              // Chip 1: Cycle hudTopBarMode (remaining <-> used)
              const curMode = cfg.hudTopBarMode === 'remaining' ? 'remaining' : 'used';
              const modeDef = t.items?.hudTopBarMode;
              const modeTitle = modeDef?.[0] || 'hudTopBarMode';
              const modeDesc = modeDef?.[1] || '';
              const modeBtn = document.createElement('button');
              modeBtn.type = 'button';
              modeBtn.className = 'sub-chip-btn is-cycle';
              modeBtn.setAttribute('data-sub-key', 'hudTopBarMode');
              modeBtn.setAttribute('aria-label', `${modeTitle}: ${getOptionLabel(t.items, 'hudTopBarMode', curMode)}`);
              modeBtn.title = modeDesc ? `${modeTitle} — ${modeDesc}` : modeTitle;
              const modeLbl = document.createElement('span');
              modeLbl.className = 'sub-chip-lbl';
              modeLbl.textContent = subT.topBarModeShort?.[curMode] || getOptionLabel(t.items, 'hudTopBarMode', curMode);
              modeBtn.appendChild(modeLbl);
              const modeIcon = document.createElement('span');
              modeIcon.setAttribute('aria-hidden', 'true');
              modeIcon.innerHTML = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>';
              modeBtn.appendChild(modeIcon);
              modeBtn.addEventListener('click', () => {
                const latestCfg = typeof getEffectiveConfig === 'function' ? getEffectiveConfig() : currentConfig;
                const latestMode = latestCfg?.hudTopBarMode === 'remaining' ? 'remaining' : 'used';
                void saveOne('hudTopBarMode', latestMode === 'used' ? 'remaining' : 'used');
              });
              chipRow.appendChild(modeBtn);

              // Chip 2: Toggle hudTopBarQuota
              const quotaOn = cfg.hudTopBarQuota !== false;
              const quotaDef = t.items?.hudTopBarQuota;
              const quotaTitle = quotaDef?.[0] || 'hudTopBarQuota';
              const quotaDesc = quotaDef?.[1] || '';
              const quotaBtn = document.createElement('button');
              quotaBtn.type = 'button';
              quotaBtn.className = 'sub-chip-btn is-toggle' + (quotaOn ? ' is-on' : '');
              quotaBtn.setAttribute('role', 'switch');
              quotaBtn.setAttribute('aria-checked', String(quotaOn));
              quotaBtn.setAttribute('data-sub-key', 'hudTopBarQuota');
              quotaBtn.title = quotaDesc ? `${quotaTitle} — ${quotaDesc}` : quotaTitle;
              const qDot = document.createElement('span');
              qDot.className = 'sub-chip-dot';
              qDot.setAttribute('aria-hidden', 'true');
              const qLbl = document.createElement('span');
              qLbl.className = 'sub-chip-lbl';
              qLbl.textContent = subT.topBarQuotaShort || quotaTitle;
              quotaBtn.append(qDot, qLbl);
              quotaBtn.addEventListener('click', () => {
                const latestCfg = typeof getEffectiveConfig === 'function' ? getEffectiveConfig() : currentConfig;
                const nextQuotaOn = !(latestCfg?.hudTopBarQuota !== false);
                void saveOne('hudTopBarQuota', nextQuotaOn);
              });
              chipRow.appendChild(quotaBtn);

              // Chip 3: Cycle hudTopBarQuotaLabel (window <-> reset) when top bar quota is enabled
              if (!isRowCollapsedByParent('hudTopBarQuotaLabel', cfg)) {
                const curLabel = cfg.hudTopBarQuotaLabel === 'reset' ? 'reset' : 'window';
                const labelDef = t.items?.hudTopBarQuotaLabel;
                const labelTitle = labelDef?.[0] || 'hudTopBarQuotaLabel';
                const labelDesc = labelDef?.[1] || '';
                const labelBtn = document.createElement('button');
                labelBtn.type = 'button';
                labelBtn.className = 'sub-chip-btn is-cycle';
                labelBtn.setAttribute('data-sub-key', 'hudTopBarQuotaLabel');
                labelBtn.setAttribute('aria-label', `${labelTitle}: ${getOptionLabel(t.items, 'hudTopBarQuotaLabel', curLabel)}`);
                labelBtn.title = labelDesc ? `${labelTitle} — ${labelDesc}` : labelTitle;
                const qLabelSpan = document.createElement('span');
                qLabelSpan.className = 'sub-chip-lbl';
                qLabelSpan.textContent = subT.topBarQuotaLabelShort?.[curLabel] || getOptionLabel(t.items, 'hudTopBarQuotaLabel', curLabel);
                labelBtn.appendChild(qLabelSpan);
                const qLabelIcon = document.createElement('span');
                qLabelIcon.setAttribute('aria-hidden', 'true');
                qLabelIcon.innerHTML = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>';
                labelBtn.appendChild(qLabelIcon);
                labelBtn.addEventListener('click', () => {
                  const latestCfg = typeof getEffectiveConfig === 'function' ? getEffectiveConfig() : currentConfig;
                  const latestLabel = latestCfg?.hudTopBarQuotaLabel === 'reset' ? 'reset' : 'window';
                  void saveOne('hudTopBarQuotaLabel', latestLabel === 'reset' ? 'window' : 'reset');
                });
                chipRow.appendChild(labelBtn);
              }

              subRow.appendChild(chipRow);
              cluster.appendChild(subRow);
              body.appendChild(cluster);
            } else if (mainRow) {
              body.appendChild(mainRow);
            }
            continue;
          }

          const row = buildStandardRow(
            key,
            cfg,
            t,
            statsOn,
            key === 'usageStatsEnabled' ? { hideDesc: statsOn } : { segmented: key === 'mascot' }
          );
          if (!row) continue;
          body.appendChild(row);

          if (key === 'hostUiTranslation') {
            const officialLocale = typeof lastStatus?.officialHostLocale === 'string' ? lastStatus.officialHostLocale.trim() : '';
            const noticeFns = t.hostUiTranslationNotice;
            if (officialLocale && noticeFns) {
              const hostEnabled = cfg.hostUiTranslation !== false;
              const autoDisabled = !hostEnabled && Boolean(lastStatus?.officialI18nAutoDisabled);
              const noteText = hostEnabled
                ? noticeFns.onStillYielding?.(officialLocale)
                : autoDisabled
                ? noticeFns.autoDisabled?.(officialLocale)
                : noticeFns.offWithOfficial?.(officialLocale);
              if (noteText) {
                const noteEl = document.createElement('div');
                noteEl.className = 'host-i18n-status-note' + (hostEnabled ? ' is-yielding' : ' is-off');
                noteEl.setAttribute('data-role', 'host-ui-translation-status');
                noteEl.setAttribute('data-state', hostEnabled ? 'yielding' : autoDisabled ? 'auto-disabled' : 'off');
                noteEl.setAttribute('role', 'status');
                noteEl.textContent = noteText;
                body.appendChild(noteEl);
              }
            }
          }

          const shouldShowPacksBox =
            Array.isArray(lastStatus?.i18nPack?.packs) &&
            lastStatus.i18nPack.packs.length > 0 &&
            ((key === 'hostUiTranslation' && cfg.language !== 'en' && cfg.hostUiTranslation !== false) ||
              (key === 'language' && cfg.language === 'en'));
          if (shouldShowPacksBox) {
            const uiLang = currentConfig.language || 'zh-CN';
            const isEnUi = uiLang === 'en';
            const isJaUi = uiLang === 'ja';
            const isTradUi = uiLang === 'zh-TW' || uiLang === 'yue';
            const packsArr = lastStatus.i18nPack.packs;
            const installedCnt = packsArr.filter((p) => p.installed).length;
            const hasPackUpdate = packsArr.some((p) => p.installed && p.hasRemoteUpdate);

            const box = document.createElement('div');
            box.className = 'i18n-packs-box' + (i18nPacksExpanded ? ' is-open' : '');

            const toggleBtn = document.createElement('button');
            toggleBtn.type = 'button';
            toggleBtn.className = 'i18n-packs-toggle';
            toggleBtn.setAttribute('aria-expanded', String(i18nPacksExpanded));

            const sumSpan = document.createElement('span');
            sumSpan.className = 'i18n-packs-summary';
            const sumTitle = document.createElement('span');
            sumTitle.textContent = isEnUi ? 'Language Packs' : isJaUi ? '言語パック' : isTradUi ? '多語種詞庫' : '多语种词库';
            const sumCount = document.createElement('span');
            sumCount.className = 'i18n-packs-summary-count';
            sumCount.textContent = `${installedCnt}/${packsArr.length}`;
            sumSpan.append(sumTitle, sumCount);
            if (hasPackUpdate) {
              const updTag = document.createElement('span');
              updTag.className = 'i18n-pack-tag is-update';
              updTag.textContent = isEnUi ? 'Update' : isJaUi ? '更新あり' : '可更新';
              sumSpan.appendChild(updTag);
            }

            const rightSpan = document.createElement('span');
            rightSpan.className = 'i18n-packs-toggle-right';
            const rightLbl = document.createElement('span');
            const syncToggleLbl = () => {
              rightLbl.textContent = i18nPacksExpanded
                ? (isEnUi ? 'Hide' : isJaUi ? '閉じる' : '收起')
                : (isEnUi ? 'Manage' : isJaUi ? '管理' : '管理');
            };
            syncToggleLbl();
            const chev = document.createElement('span');
            chev.className = 'i18n-packs-chev';
            chev.setAttribute('aria-hidden', 'true');
            chev.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';
            rightSpan.append(rightLbl, chev);
            toggleBtn.append(sumSpan, rightSpan);
            toggleBtn.addEventListener('click', () => {
              i18nPacksExpanded = !i18nPacksExpanded;
              box.classList.toggle('is-open', i18nPacksExpanded);
              toggleBtn.setAttribute('aria-expanded', String(i18nPacksExpanded));
              syncToggleLbl();
            });
            box.appendChild(toggleBtn);

            const listEl = document.createElement('div');
            listEl.className = 'i18n-packs-list';
            const head = document.createElement('div');
            head.className = 'i18n-packs-head';
            head.textContent = isEnUi
              ? 'Simplified Chinese & English built-in; others download on demand from GitHub.'
              : isJaUi
              ? '簡体中国語・英語は内蔵。その他は GitHub からオンデマンド取得できます。'
              : isTradUi
              ? '預設內建簡中 + 英文，其他語言按需從 GitHub 下載。'
              : '默认内置简中 + 英文，其他语种按需从 GitHub 手动下载。';
            listEl.appendChild(head);

            for (const pack of packsArr) {
              const pRow = document.createElement('div');
              pRow.className = 'i18n-pack-row';
              const info = document.createElement('div');
              info.className = 'i18n-pack-info';

              const titleLine = document.createElement('div');
              titleLine.className = 'i18n-pack-title';
              titleLine.appendChild(document.createTextNode(`${pack.label} (${pack.lang})`));

              const tag = document.createElement('span');
              tag.className = 'i18n-pack-tag';
              if (pack.installed && pack.hasRemoteUpdate) {
                tag.classList.add('is-update');
                tag.textContent = isEnUi
                  ? 'Cloud Updated'
                  : isJaUi
                  ? 'クラウド更新あり'
                  : isTradUi
                  ? '雲端已更新'
                  : '云端已更新';
              } else if (pack.hasCloudOverride) {
                tag.classList.add('is-cloud');
                tag.textContent = isEnUi ? 'Cloud' : isJaUi ? 'クラウド' : isTradUi ? '雲端' : '云端';
              } else if (pack.bundled) {
                tag.textContent = isEnUi ? 'Built-in' : isJaUi ? '内蔵' : isTradUi ? '內建' : '内置';
              } else {
                tag.classList.add('is-missing');
                tag.textContent = isEnUi ? 'Not Downloaded' : isJaUi ? '未導入' : isTradUi ? '未下載' : '未下载';
              }
              titleLine.appendChild(tag);

              const metaLine = document.createElement('div');
              metaLine.className = 'i18n-pack-meta';
              const sizeKb = pack.bytes ? `${Math.max(1, Math.round(pack.bytes / 1024))} KB` : '';
              const cntStr = pack.dictCount
                ? (isEnUi ? `${pack.dictCount} entries` : isJaUi ? `${pack.dictCount} 語` : isTradUi ? `${pack.dictCount} 詞條` : `${pack.dictCount} 词条`)
                : '';
              const agyStr = pack.agyVersion ? `AGY v${pack.agyVersion}` : '';
              metaLine.textContent = [cntStr, agyStr, sizeKb].filter(Boolean).join(' · ');

              info.appendChild(titleLine);
              info.appendChild(metaLine);

              const btns = document.createElement('div');
              btns.className = 'i18n-pack-btns';

              const syncBtn = document.createElement('button');
              syncBtn.type = 'button';
              syncBtn.className =
                'i18n-pack-btn' +
                (!pack.installed ? ' primary' : pack.hasRemoteUpdate ? ' is-update' : '');
              syncBtn.textContent = pack.installed
                ? (isEnUi ? 'Update' : isJaUi ? '更新' : '更新')
                : (isEnUi ? 'Download' : isJaUi ? 'ダウンロード' : isTradUi ? '下載' : '下载');
              syncBtn.addEventListener('click', () => triggerSyncI18nPack(pack.lang, syncBtn));
              btns.appendChild(syncBtn);

              if (pack.hasCloudOverride) {
                const delBtn = document.createElement('button');
                delBtn.type = 'button';
                delBtn.className = 'i18n-pack-btn';
                delBtn.textContent = pack.bundled
                  ? (isEnUi ? 'Reset' : isJaUi ? '戻す' : isTradUi ? '恢復內建' : '恢复内置')
                  : (isEnUi ? 'Remove' : isJaUi ? '削除' : isTradUi ? '刪除' : '删除');
                delBtn.addEventListener('click', () => triggerResetI18nPack(pack.lang, delBtn));
                btns.appendChild(delBtn);
              }

              pRow.appendChild(info);
              pRow.appendChild(btns);
              listEl.appendChild(pRow);
            }
            box.appendChild(listEl);
            body.appendChild(box);
          }
        }
        if (group.id === 'thought') {
          if (cfg.thoughtTranslate !== false) {
            body.appendChild(buildAiTranslateCard());
          } else if (hasClearableAiTrKey()) {
            body.appendChild(buildAiTranslateClearKeyRow());
          }
        }
        sec.appendChild(body);
        container.appendChild(sec);
      }
      if (focusTarget) {
        let restoreEl = null;
        if (focusTarget.kind === 'fine-tune-back') {
          restoreEl = fineTuneOpen ? container.querySelector?.('#btn-fine-tune-back') : null;
        } else if (focusTarget.kind === 'font-input') {
          restoreEl = container.querySelector?.(`input.font-family-input[data-font-key="${focusTarget.key}"]`);
        } else if (focusTarget.kind === 'ctx-pill') {
          restoreEl = container.querySelector?.(`button.ctx-menu-pill[data-ctx-key="${focusTarget.key}"]`)
            || container.querySelector?.('[data-row-key="contextMenus"] input[type="checkbox"]')
            || container.querySelector?.('[data-row-key="contextMenus"] input');
        } else if (focusTarget.kind === 'cluster-toggle') {
          restoreEl = container.querySelector?.(`button.cluster-summary-btn[data-cluster-key="${focusTarget.key}"]`)
            || container.querySelector?.(`[data-row-key="${focusTarget.key}"] input`);
        } else if (focusTarget.kind === 'sub-chip') {
          restoreEl = container.querySelector?.(`button.sub-chip-btn[data-sub-key="${focusTarget.key}"]`)
            || (focusTarget.key === 'hudTopBarQuotaLabel' ? container.querySelector?.('button.sub-chip-btn[data-sub-key="hudTopBarQuota"]') : null)
            || (focusTarget.parentKey ? container.querySelector?.(`[data-row-key="${focusTarget.parentKey}"] input`) : null);
        } else if (focusTarget.kind === 'sub-seg') {
          restoreEl = container.querySelector?.(`button.sub-seg-btn[data-seg-key="${focusTarget.key}"][data-seg-val="${focusTarget.val}"]`)
            || container.querySelector?.(`[data-row-key="${focusTarget.key}"] button.sub-seg-btn`)
            || (focusTarget.key === 'turnBadgeHeatMode' ? container.querySelector?.('[data-row-key="turnBadgeHeatBar"] input') : null)
            || (focusTarget.clusterParent
              ? (container.querySelector?.(`button.cluster-summary-btn[data-cluster-key="${focusTarget.clusterParent}"]`)
                || container.querySelector?.(`[data-row-key="${focusTarget.clusterParent}"] input, [data-row-key="${focusTarget.clusterParent}"] select`))
              : null);
        } else if (focusTarget.kind === 'row-control') {
          const rowNode = container.querySelector?.(`[data-row-key="${focusTarget.rowKey}"]`);
          if (rowNode) {
            const tagSel = focusTarget.tag.toLowerCase();
            restoreEl = rowNode.querySelector?.(tagSel) || rowNode.querySelector?.('input, select, button');
            if (restoreEl?.disabled || restoreEl?.hidden) restoreEl = rowNode.querySelector?.('input:not(:disabled), textarea:not(:disabled)') || null;
          } else if (focusTarget.clusterParent) {
            restoreEl = container.querySelector?.(`button.cluster-summary-btn[data-cluster-key="${focusTarget.clusterParent}"]`)
              || container.querySelector?.(`[data-row-key="${focusTarget.clusterParent}"] input, [data-row-key="${focusTarget.clusterParent}"] select`);
          }
        }
        if (restoreEl && typeof restoreEl.focus === 'function') {
          const suppressFontOpen = focusTarget.kind === 'font-input';
          if (suppressFontOpen) systemFontsState.suppressFocusOpen = true;
          try {
            restoreEl.focus({ preventScroll: true });
          } catch {
            restoreEl.focus();
          } finally {
            if (suppressFontOpen) systemFontsState.suppressFocusOpen = false;
          }
        }
      }
      renderNotifySection({ rebuildCreds: !notifyDirty });
      renderSettingsRail();
    }

