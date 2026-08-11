(function (scope) {
  "use strict";

  const nativeCaptionsClass = "llm-native-captions-hidden";

  function node(documentRef, tag, className, text) {
    const value = documentRef.createElement(tag);
    if (className) {
      value.className = className;
    }
    if (text !== undefined) {
      value.textContent = text;
    }
    return value;
  }

  function iconButton(documentRef, className, text, label) {
    const button = node(documentRef, "button", className, text);
    button.type = "button";
    button.title = label;
    button.setAttribute("aria-label", label);
    return button;
  }

  function formatTime(milliseconds) {
    const seconds = Math.max(0, Math.floor(Number(milliseconds) / 1000));
    const minutes = Math.floor(seconds / 60);
    return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
  }

  function normalizeDisplayText(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }

  function appendDisplayText(left, right) {
    const current = normalizeDisplayText(left);
    const next = normalizeDisplayText(right);
    if (!current) {
      return next;
    }
    if (!next) {
      return current;
    }
    const currentWords = current.split(" ");
    const nextWords = next.split(" ");
    const limit = Math.min(currentWords.length, nextWords.length);
    for (let size = limit; size > 0; size -= 1) {
      const suffix = currentWords.slice(-size).join(" ").toLocaleLowerCase();
      const prefix = nextWords.slice(0, size).join(" ").toLocaleLowerCase();
      if (suffix === prefix) {
        return `${current} ${nextWords.slice(size).join(" ")}`.trim();
      }
    }
    return `${current} ${next}`;
  }

  function captionStatusText(sourceStatus, targetStatus, errorCode) {
    if (sourceStatus === "loading") {
      return "Original wird geladen";
    }
    if (sourceStatus === "error") {
      return `Original: ${errorCode || "Fehler"}`;
    }
    if (sourceStatus === "ready" && targetStatus === "loading" &&
      errorCode === "TARGET_RETRY_PENDING") {
      return "Original bereit, \u00DCbersetzung wird sp\u00E4ter erneut versucht";
    }
    if (sourceStatus === "ready" && targetStatus === "loading") {
      return "Original bereit, \u00DCbersetzung wird geladen";
    }
    if (sourceStatus === "ready" && targetStatus === "error") {
      return `Original bereit, \u00DCbersetzung: ${errorCode || "Fehler"}`;
    }
    if (sourceStatus === "ready" && targetStatus === "ready") {
      return "Original und \u00DCbersetzung bereit";
    }
    return "Warte auf Untertitel";
  }

  function intervalGap(left, right) {
    if (left.endMs < right.startMs) {
      return right.startMs - left.endMs;
    }
    if (right.endMs < left.startMs) {
      return left.startMs - right.endMs;
    }
    return 0;
  }

  function pairDisplayCues(sourceDisplayCues, targetCues, toleranceMs = 250) {
    const tolerance = Math.max(0, Number(toleranceMs) || 0);
    const sources = (Array.isArray(sourceDisplayCues) ? sourceDisplayCues : [])
      .filter((cue) => cue && cue.endMs > cue.startMs)
      .map((cue) => ({
        startMs: Number(cue.startMs),
        endMs: Number(cue.endMs),
        sourceText: normalizeDisplayText(cue.sourceText ?? cue.text)
      }));
    const targets = (Array.isArray(targetCues) ? targetCues : [])
      .filter((cue) => cue?.text && cue.endMs > cue.startMs)
      .map((cue) => ({
        startMs: Number(cue.startMs),
        endMs: Number(cue.endMs),
        text: normalizeDisplayText(cue.text)
      }))
      .sort((left, right) => left.startMs - right.startMs ||
        left.endMs - right.endMs);
    const assignments = sources.map(() => []);
    let firstCandidate = 0;
    let lastAssigned = 0;

    for (const target of targets) {
      while (firstCandidate < sources.length &&
        sources[firstCandidate].endMs + tolerance < target.startMs) {
        firstCandidate += 1;
      }
      let bestIndex = -1;
      let bestOverlap = -1;
      let bestGap = Number.POSITIVE_INFINITY;
      let bestCenterDistance = Number.POSITIVE_INFINITY;
      for (let index = Math.max(firstCandidate, lastAssigned);
        index < sources.length; index += 1) {
        const source = sources[index];
        if (source.startMs - tolerance > target.endMs) {
          break;
        }
        const gap = intervalGap(source, target);
        if (gap > tolerance) {
          continue;
        }
        const overlap = Math.max(0,
          Math.min(source.endMs, target.endMs) -
          Math.max(source.startMs, target.startMs));
        const centerDistance = Math.abs(
          (source.startMs + source.endMs) -
          (target.startMs + target.endMs)
        );
        if (overlap > bestOverlap ||
          (overlap === bestOverlap && gap < bestGap) ||
          (overlap === bestOverlap && gap === bestGap &&
            centerDistance < bestCenterDistance)) {
          bestIndex = index;
          bestOverlap = overlap;
          bestGap = gap;
          bestCenterDistance = centerDistance;
        }
      }
      if (bestIndex >= 0) {
        assignments[bestIndex].push(target);
        lastAssigned = bestIndex;
      }
    }

    return sources.map((source, index) => {
      const seen = new Set();
      let targetText = "";
      for (const target of assignments[index]) {
        const key = target.text.toLocaleLowerCase();
        if (!target.text || seen.has(key)) {
          continue;
        }
        seen.add(key);
        targetText = appendDisplayText(targetText, target.text);
      }
      return {
        index,
        startMs: source.startMs,
        endMs: source.endMs,
        sourceText: source.sourceText,
        targetText
      };
    });
  }

  function nativeCaptionsShouldBeHidden(state) {
    return Boolean(state?.nativeCaptionMode !== "show" &&
      state?.ccEnabled && state?.sourceStatus === "ready" &&
      Number(state?.sourceCueCount) > 0 && state?.overlayVisible);
  }

  function syncNativeCaptionVisibility(documentRef, state) {
    const hidden = nativeCaptionsShouldBeHidden(state);
    documentRef?.documentElement?.classList.toggle(nativeCaptionsClass, hidden);
    return hidden;
  }

  function stepCaptionSize(value, direction, role = "source") {
    const limits = role === "target" ? [14, 40, 18] : [16, 42, 24];
    const numeric = Number(value);
    const current = Number.isFinite(numeric) ? numeric : limits[2];
    const stepped = Math.round(current / 2) * 2 +
      Math.sign(Number(direction) || 0) * 2;
    return Math.min(limits[1], Math.max(limits[0], stepped));
  }

  function create(documentRef, callbacks = {}) {
    const storage = scope.LLMinimalStorage;
    const root = node(documentRef, "div", "llm-root");
    root.id = "lingualayer-minimal-root";

    const panel = node(documentRef, "aside", "llm-panel");
    panel.setAttribute("aria-label", "LinguaLayer");
    const toolbar = node(documentRef, "header", "llm-toolbar");
    const tabs = node(documentRef, "nav", "llm-tabs");
    tabs.setAttribute("aria-label", "Panelansicht");
    const tabDefinitions = [
      ["transcript", "Untertitel"],
      ["words", "W\u00F6rter"],
      ["saved", "Gespeichert"]
    ];
    const tabButtons = new Map();
    for (const [name, label] of tabDefinitions) {
      const button = node(documentRef, "button", "llm-tab", label);
      button.type = "button";
      button.dataset.tab = name;
      button.setAttribute("aria-selected", String(name === "transcript"));
      tabs.append(button);
      tabButtons.set(name, button);
    }
    const toolbarActions = node(documentRef, "div", "llm-toolbar-actions");
    const settingsButton = iconButton(
      documentRef, "llm-icon", "\u2699", "Einstellungen"
    );
    settingsButton.setAttribute("aria-haspopup", "dialog");
    settingsButton.setAttribute("aria-controls", "llm-settings-dialog");
    const exportButton = iconButton(
      documentRef, "llm-icon", "\u21E9", "Export"
    );
    exportButton.setAttribute("aria-haspopup", "dialog");
    exportButton.setAttribute("aria-controls", "llm-export-dialog");
    const closeButton = iconButton(
      documentRef, "llm-icon", "\u00D7", "Panel schlie\u00DFen"
    );
    toolbarActions.append(settingsButton, exportButton, closeButton);
    toolbar.append(tabs, toolbarActions);

    const settingsLayer = node(documentRef, "div", "llm-dialog-layer");
    settingsLayer.hidden = true;
    const settings = node(
      documentRef, "section", "llm-dialog llm-settings-dialog"
    );
    settings.setAttribute("role", "dialog");
    settings.id = "llm-settings-dialog";
    settings.setAttribute("aria-modal", "true");
    settings.setAttribute("aria-labelledby", "llm-settings-title");
    const settingsHeader = node(documentRef, "header", "llm-dialog-header");
    const settingsTitle = node(
      documentRef, "h2", "llm-dialog-title", "Einstellungen"
    );
    settingsTitle.id = "llm-settings-title";
    const settingsClose = iconButton(
      documentRef, "llm-dialog-close", "\u00D7", "Einstellungen schlie\u00DFen"
    );
    settingsHeader.append(settingsTitle, settingsClose);
    const settingsBody = node(documentRef, "div", "llm-settings-body");
    const settingsAside = node(documentRef, "aside", "llm-settings-aside");
    settingsAside.append(node(
      documentRef, "div", "llm-local-mode", "Lokaler Modus"
    ));
    const localLinks = node(documentRef, "div", "llm-info-links");
    for (const label of [
      "YouTube-Katalog", "Forum", "\u00C4nderungsliste", "Hilfe"
    ]) {
      localLinks.append(node(documentRef, "span", "llm-info-link", label));
    }
    const shortcutTitle = node(
      documentRef, "h3", "llm-settings-subtitle", "Tastaturk\u00FCrzel"
    );
    const shortcutList = node(documentRef, "dl", "llm-shortcuts");
    for (const [label, key] of [
      ["Vorherige", "A"],
      ["Wiederholen", "S"],
      ["N\u00E4chste", "D"],
      ["Abspielen/Pause", "Space"],
      ["Automatisches Pausieren", "Q"],
      ["Aktuellen Untertitel speichern", "R"],
      ["Aktuellen Satz kopieren", "Ctrl/\u2318 + C"],
      ["W\u00F6rterbuch", "-"],
      ["Wort markieren", "-"]
    ]) {
      shortcutList.append(
        node(documentRef, "dt", "", label),
        node(documentRef, "dd", "llm-shortcut-key", key)
      );
    }
    settingsAside.append(localLinks, shortcutTitle, shortcutList);
    const settingsMain = node(documentRef, "div", "llm-settings-main");
    const sourceSelect = node(documentRef, "select", "llm-select");
    sourceSelect.setAttribute("aria-label", "Originalspur");
    const targetSelect = node(documentRef, "select", "llm-select");
    targetSelect.setAttribute("aria-label", "Zielsprache");
    [
      ["en", "English"],
      ["de", "Deutsch"],
      ["fr", "Fran\u00E7ais"],
      ["es", "Espa\u00F1ol"],
      ["it", "Italiano"]
    ].forEach(([value, label]) => {
      const option = node(documentRef, "option", "", label);
      option.value = value;
      targetSelect.append(option);
    });
    function captionSizeControl(role, label) {
      const control = node(documentRef, "div", "llm-size-control");
      const decrease = iconButton(
        documentRef, "llm-size-button", "-", `${label} verkleinern`
      );
      decrease.dataset.captionSize = role;
      decrease.dataset.direction = "-1";
      const output = node(documentRef, "output", "llm-output");
      output.setAttribute("aria-live", "polite");
      const increase = iconButton(
        documentRef, "llm-size-button", "+", `${label} vergr\u00F6\u00DFern`
      );
      increase.dataset.captionSize = role;
      increase.dataset.direction = "1";
      control.append(decrease, output, increase);
      return { control, output };
    }

    const sourceSize = captionSizeControl("source", "Original");
    const targetSize = captionSizeControl("target", "\u00DCbersetzung");
    const panelWidth = node(documentRef, "input", "llm-range");
    panelWidth.type = "range";
    panelWidth.min = "340";
    panelWidth.max = "420";
    panelWidth.step = "10";
    panelWidth.setAttribute("aria-label", "Panelbreite");
    const panelWidthOutput = node(documentRef, "output", "llm-output");
    const autoPause = node(documentRef, "input", "llm-check");
    autoPause.type = "checkbox";
    autoPause.setAttribute("aria-label", "Auto-Pause");
    const showSource = node(documentRef, "input", "llm-check");
    showSource.type = "checkbox";
    showSource.setAttribute("aria-label", "Original anzeigen");
    const showTarget = node(documentRef, "input", "llm-check");
    showTarget.type = "checkbox";
    showTarget.setAttribute("aria-label", "\u00DCbersetzung anzeigen");
    const humanTranslation = node(documentRef, "input", "llm-check");
    humanTranslation.type = "checkbox";
    humanTranslation.disabled = true;
    humanTranslation.setAttribute(
      "aria-label", "Menschliche \u00DCbersetzung nicht verf\u00FCgbar"
    );
    const nativeCaptionMode = node(documentRef, "select", "llm-select");
    nativeCaptionMode.setAttribute("aria-label", "Native Untertitel verbergen");
    for (const [value, label] of [
      ["show", "Deaktiviert"],
      ["overlay", "Eigene anzeigen / native verstecken"]
    ]) {
      const option = node(documentRef, "option", "", label);
      option.value = value;
      nativeCaptionMode.append(option);
    }
    const highlightVocabulary = node(documentRef, "input", "llm-check");
    highlightVocabulary.type = "checkbox";
    highlightVocabulary.setAttribute("aria-label", "Vokabeln hervorheben");
    const resetWordColors = node(
      documentRef, "button", "llm-secondary-button", "Zur\u00FCcksetzen"
    );
    resetWordColors.type = "button";
    const backgroundOpacity = node(documentRef, "input", "llm-range");
    backgroundOpacity.type = "range";
    backgroundOpacity.min = "0";
    backgroundOpacity.max = "95";
    backgroundOpacity.step = "5";
    backgroundOpacity.setAttribute(
      "aria-label", "Deckkraft des Untertitelhintergrunds"
    );
    const backgroundOpacityOutput = node(
      documentRef, "output", "llm-output"
    );

    function settingRow(label, control, output) {
      const row = node(documentRef, "div", "llm-setting-row");
      row.append(node(documentRef, "span", "", label), control);
      if (output) {
        row.append(output);
      }
      return row;
    }

    const settingsSectionTitle = (label) => node(
      documentRef, "h3", "llm-settings-section-title", label
    );
    settingsMain.append(
      settingsSectionTitle("Sprachen"),
      settingRow("YouTube-Untertitelsprache", sourceSelect),
      settingRow("\u00DCbersetzungssprache", targetSelect),
      settingsSectionTitle("Anzeige"),
      settingRow("Original anzeigen", showSource),
      settingRow("Maschinelle \u00DCbersetzung anzeigen", showTarget),
      settingRow("Menschliche \u00DCbersetzung (nicht verf\u00FCgbar)",
        humanTranslation),
      settingRow("Untertitel verbergen", nativeCaptionMode),
      settingRow("Hervorheben von Vokabeln", highlightVocabulary),
      settingRow("Wortfarben", resetWordColors),
      settingsSectionTitle("Darstellung"),
      settingRow("Originalgr\u00F6\u00DFe", sourceSize.control),
      settingRow("\u00DCbersetzungsgr\u00F6\u00DFe", targetSize.control),
      settingRow("Hintergrunddeckkraft", backgroundOpacity,
        backgroundOpacityOutput),
      settingRow("Panelbreite", panelWidth, panelWidthOutput),
      settingRow("Auto-Pause", autoPause)
    );
    settingsBody.append(settingsAside, settingsMain);
    settings.append(settingsHeader, settingsBody);
    settingsLayer.append(settings);

    const exportLayer = node(documentRef, "div", "llm-dialog-layer");
    exportLayer.hidden = true;
    const exportDialog = node(
      documentRef, "section", "llm-dialog llm-export-dialog"
    );
    exportDialog.setAttribute("role", "dialog");
    exportDialog.id = "llm-export-dialog";
    exportDialog.setAttribute("aria-modal", "true");
    exportDialog.setAttribute("aria-labelledby", "llm-export-title");
    const exportHeader = node(documentRef, "header", "llm-dialog-header");
    const exportTitle = node(
      documentRef, "h2", "llm-dialog-title", "Exportieren"
    );
    exportTitle.id = "llm-export-title";
    const exportClose = iconButton(
      documentRef, "llm-dialog-close", "\u00D7", "Export schlie\u00DFen"
    );
    exportHeader.append(exportTitle, exportClose);
    const exportBody = node(documentRef, "div", "llm-export-body");
    const exportSaved = node(documentRef, "input", "llm-check");
    exportSaved.type = "checkbox";
    exportSaved.checked = true;
    exportSaved.disabled = true;
    const exportTranslation = node(documentRef, "input", "llm-check");
    exportTranslation.type = "checkbox";
    exportTranslation.checked = true;
    const exportTimestamps = node(documentRef, "input", "llm-check");
    exportTimestamps.type = "checkbox";
    exportTimestamps.checked = true;
    const exportHighlights = node(documentRef, "input", "llm-check");
    exportHighlights.type = "checkbox";
    exportBody.append(
      settingRow("Gespeicherte Objekte", exportSaved),
      settingRow("Maschinelle \u00DCbersetzung anzeigen", exportTranslation),
      settingRow("Zeitstempel einschlie\u00DFen", exportTimestamps),
      settingRow("Gespeicherte W\u00F6rter hervorheben", exportHighlights)
    );
    const exportActions = node(documentRef, "footer", "llm-dialog-actions");
    for (const [format, label, primary] of [
      ["print", "Drucken (HTML)", true],
      ["excel", "Excel", true],
      ["json", "JSON", false]
    ]) {
      const button = node(documentRef, "button",
        primary ? "llm-primary-button" : "llm-secondary-button", label);
      button.type = "button";
      button.dataset.export = format;
      exportActions.append(button);
    }
    exportDialog.append(exportHeader, exportBody, exportActions);
    exportLayer.append(exportDialog);

    const status = node(
      documentRef, "div", "llm-status", "Warte auf Untertitel"
    );
    const views = node(documentRef, "div", "llm-views");
    const transcript = node(documentRef, "div", "llm-transcript");
    transcript.dataset.view = "transcript";
    const words = node(documentRef, "div", "llm-words");
    words.dataset.view = "words";
    words.hidden = true;
    const saved = node(documentRef, "div", "llm-saved");
    saved.dataset.view = "saved";
    saved.hidden = true;
    views.append(transcript, words, saved);
    panel.append(toolbar, status, views);

    const openButton = iconButton(
      documentRef, "llm-open", "LL", "LinguaLayer \u00F6ffnen"
    );
    openButton.hidden = true;
    const toast = node(documentRef, "div", "llm-toast");
    toast.hidden = true;
    root.append(panel, openButton, toast, settingsLayer, exportLayer);

    const overlay = node(documentRef, "div", "llm-overlay");
    const sourceLine = node(documentRef, "div", "llm-source-line");
    const targetLine = node(documentRef, "div", "llm-target-line");
    overlay.append(sourceLine, targetLine);

    let displayCues = [];
    let savedItems = [];
    let wordStatuses = [];
    let wordLanguage = "und";
    let currentWordStatusMap = new Map();
    let currentVideoId = "";
    let cueNodes = [];
    let activeIndex = -1;
    let activeCueKey = "";
    let activeTab = "transcript";
    let currentCueMenu = null;
    let currentCaptionCue = null;
    let savedMode = "all";
    let savedContextVisible = true;
    let practiceIndex = 0;
    let practiceRevealed = false;
    let toastTimer = 0;
    let panelOpen = true;
    let mounted = false;
    let player = null;
    let playerObserver = null;
    let layoutTimer = 0;
    let pendingLayoutReason = "mount";
    let layoutSignature = "";
    let preferences = storage?.normalizeSettings?.({}) || {
      targetLanguage: "en",
      subtitleSize: 24,
      targetSubtitleSize: 18,
      autoPause: false,
      panelWidth: 380,
      showSource: true,
      showTarget: true,
      nativeCaptionMode: "overlay",
      subtitleBackgroundOpacity: 86,
      highlightVocabulary: true
    };

    function closeCueMenu() {
      if (currentCueMenu) {
        currentCueMenu.hidden = true;
        currentCueMenu = null;
      }
    }

    function renderVocabularyText(element, text) {
      const value = String(text || "");
      if (!preferences.highlightVocabulary || !currentWordStatusMap.size) {
        element.textContent = value;
        return;
      }
      const fragment = documentRef.createDocumentFragment();
      for (const part of value.split(
        /([\p{L}\p{M}]+(?:['-][\p{L}\p{M}]+)*)/gu
      )) {
        const normalized = storage?.normalizeWord?.(part) ||
          part.toLocaleLowerCase();
        const wordStatus = currentWordStatusMap.get(normalized);
        if (wordStatus) {
          fragment.append(node(
            documentRef, "span", `llm-vocab-word ${wordStatus}`, part
          ));
        } else if (part) {
          fragment.append(documentRef.createTextNode(part));
        }
      }
      element.replaceChildren(fragment);
    }

    function refreshVocabularyText() {
      displayCues.forEach((cue, index) => {
        const source = cueNodes[index]?.querySelector?.(".llm-cue-source");
        if (source) {
          renderVocabularyText(source, cue.sourceText);
        }
      });
      renderVocabularyText(sourceLine, currentCaptionCue?.sourceText || "");
    }

    function closePopups() {
      closeCueMenu();
      settingsLayer.hidden = true;
      exportLayer.hidden = true;
      settingsButton.setAttribute("aria-expanded", "false");
      exportButton.setAttribute("aria-expanded", "false");
    }

    function showToast(message) {
      window.clearTimeout(toastTimer);
      toast.textContent = message;
      toast.hidden = false;
      toastTimer = window.setTimeout(() => {
        toast.hidden = true;
      }, 1600);
    }

    function clearReservation() {
      const pageRoot = documentRef.documentElement;
      pageRoot?.classList.remove("llm-panel-open");
      pageRoot?.style.removeProperty("--llm-panel-width");
      pageRoot?.style.removeProperty("--llm-player-height");
    }

    function dispatchControlledResize(signature) {
      if (signature === layoutSignature) {
        return;
      }
      layoutSignature = signature;
      window.dispatchEvent(new CustomEvent("resize"));
    }

    function updateLayout() {
      layoutTimer = 0;
      const reason = pendingLayoutReason;
      pendingLayoutReason = "layout";
      const fullscreen = Boolean(documentRef.fullscreenElement);
      const rect = player?.getBoundingClientRect?.();
      const hasPlayerRect = Boolean(rect && rect.width > 0 && rect.height > 0);
      root.classList.toggle("llm-fullscreen", fullscreen);
      root.classList.toggle("llm-player-missing", !hasPlayerRect);
      panel.hidden = !panelOpen || fullscreen || !hasPlayerRect;
      openButton.hidden = panelOpen || fullscreen || !hasPlayerRect;

      if (!panelOpen || fullscreen || !hasPlayerRect) {
        clearReservation();
        panel.style.removeProperty("top");
        panel.style.removeProperty("height");
        panel.style.removeProperty("right");
        if (!panelOpen && !fullscreen && hasPlayerRect) {
          openButton.style.top = `${Math.max(8, Math.round(rect.top + 10))}px`;
        } else {
          openButton.style.removeProperty("top");
        }
        dispatchControlledResize(`${panelOpen}:0:${fullscreen}:0`);
        return;
      }

      panel.style.top = `${Math.round(rect.top)}px`;
      panel.style.height = `${Math.round(rect.height)}px`;
      openButton.style.top = `${Math.max(8, Math.round(rect.top + 10))}px`;
      const measuredWidth = Math.round(panel.getBoundingClientRect().width ||
        preferences.panelWidth);
      const pageRoot = documentRef.documentElement;
      const theater = Boolean(documentRef.querySelector("ytd-watch-flexy[theater]"));
      const secondaryRect = theater ? null : documentRef.querySelector(
        "#secondary.ytd-watch-flexy"
      )?.getBoundingClientRect?.();
      const viewportWidth = pageRoot.clientWidth || window.innerWidth;
      const panelRight = secondaryRect?.width > 0
        ? Math.max(0, Math.round(viewportWidth - secondaryRect.right))
        : 0;
      panel.style.right = `${panelRight}px`;
      pageRoot.classList.add("llm-panel-open");
      pageRoot.style.setProperty("--llm-panel-width", `${measuredWidth}px`);
      pageRoot.style.setProperty("--llm-player-height", `${Math.round(
        rect.height
      )}px`);
      root.dataset.layoutReason = reason;
      dispatchControlledResize(`1:${theater}:${measuredWidth}:${panelRight}`);
    }

    function scheduleLayout(reason, delay = 45) {
      pendingLayoutReason = reason;
      if (layoutTimer) {
        return;
      }
      layoutTimer = window.setTimeout(updateLayout, delay);
    }

    function observePlayer(nextPlayer) {
      if (nextPlayer === player) {
        return;
      }
      playerObserver?.disconnect();
      playerObserver = null;
      player = nextPlayer;
      layoutSignature = "";
      if (player && typeof scope.ResizeObserver === "function") {
        playerObserver = new scope.ResizeObserver(() =>
          scheduleLayout("player-resize"));
        playerObserver.observe(player);
      }
      scheduleLayout("player-change", 0);
    }

    function ensureOverlay(video) {
      if (!video) {
        const changed = overlay.isConnected;
        overlay.remove();
        observePlayer(null);
        return changed;
      }
      const nextPlayer = video.closest?.("#movie_player") || video.parentElement;
      const changed = Boolean(nextPlayer && overlay.parentNode !== nextPlayer);
      if (nextPlayer && overlay.parentNode !== nextPlayer) {
        nextPlayer.append(overlay);
      }
      observePlayer(nextPlayer);
      return changed;
    }

    function setPanelOpen(value) {
      panelOpen = Boolean(value);
      closePopups();
      scheduleLayout(panelOpen ? "panel-open" : "panel-close", 0);
      callbacks.onPanelOpenChange?.(panelOpen);
    }

    function selectTab(name) {
      if (!tabButtons.has(name)) {
        return;
      }
      activeTab = name;
      for (const [tabName, button] of tabButtons) {
        const selected = tabName === name;
        button.setAttribute("aria-selected", String(selected));
        views.querySelector(`[data-view="${tabName}"]`).hidden = !selected;
      }
      closeCueMenu();
    }

    function updateStars() {
      const ids = new Set(savedItems.map((item) => item.id));
      displayCues.forEach((cue, index) => {
        const star = cueNodes[index]?.querySelector?.(".llm-star");
        const isSaved = ids.has(cue.savedId);
        if (star) {
          star.textContent = isSaved ? "\u2605" : "\u2606";
          star.setAttribute("aria-pressed", String(isSaved));
          star.title = isSaved ? "Satz entfernen" : "Satz speichern";
          star.setAttribute(
            "aria-label", isSaved ? "Satz entfernen" : "Satz speichern"
          );
        }
      });
    }

    function menuItem(label, action, index) {
      const button = node(documentRef, "button", "llm-menu-item", label);
      button.type = "button";
      button.dataset.cueAction = action;
      button.dataset.index = String(index);
      return button;
    }

    function renderTranscript(cues) {
      displayCues = Array.isArray(cues) ? cues : [];
      const fragment = documentRef.createDocumentFragment();
      cueNodes = displayCues.map((cue, index) => {
        const row = node(documentRef, "article", "llm-cue");
        row.dataset.index = String(index);
        const play = iconButton(
          documentRef, "llm-cue-play", "\u25B6", "Satz abspielen"
        );
        play.dataset.cueAction = "seek";
        play.dataset.index = String(index);
        const main = node(documentRef, "button", "llm-cue-main");
        main.type = "button";
        main.dataset.cueAction = "seek";
        main.dataset.index = String(index);
        const source = node(documentRef, "span", "llm-cue-source");
        renderVocabularyText(source, cue.sourceText);
        const target = node(
          documentRef, "span", "llm-cue-target", cue.targetText || ""
        );
        main.append(source, target);
        const actions = node(documentRef, "div", "llm-cue-actions");
        const star = iconButton(
          documentRef, "llm-star", "\u2606", "Satz speichern"
        );
        star.dataset.cueAction = "toggle";
        star.dataset.index = String(index);
        const more = iconButton(
          documentRef, "llm-more", "\u22EE", "Weitere Aktionen"
        );
        more.dataset.cueAction = "menu";
        more.dataset.index = String(index);
        const menu = node(documentRef, "div", "llm-cue-menu");
        menu.hidden = true;
        menu.append(
          menuItem("Satz kopieren", "copy-both", index),
          menuItem("Original kopieren", "copy-source", index),
          menuItem("\u00DCbersetzung kopieren", "copy-target", index)
        );
        actions.append(star, more, menu);
        row.append(play, main, actions);
        fragment.append(row);
        return row;
      });
      transcript.replaceChildren(fragment);
      activeIndex = -1;
      updateStars();
      renderWords();
    }

    function renderWords() {
      const frequency = new Map();
      for (const cue of displayCues) {
        const matches = cue.sourceText.toLocaleLowerCase().match(
          /[\p{L}\p{M}]+(?:['-][\p{L}\p{M}]+)*/gu
        ) || [];
        for (const word of matches) {
          frequency.set(word, (frequency.get(word) || 0) + 1);
        }
      }
      const list = [...frequency].sort((left, right) =>
        right[1] - left[1] || left[0].localeCompare(right[0]));
      const fragment = documentRef.createDocumentFragment();
      const intro = node(documentRef, "section", "llm-word-intro");
      intro.append(
        node(documentRef, "strong", "", "W\u00F6rter in diesem Video"),
        node(documentRef, "p", "",
          "Markiere W\u00F6rter als bekannt oder zum Lernen. " +
          "Nicht markierte W\u00F6rter bleiben Vorschl\u00E4ge.")
      );
      const statusMap = new Map(wordStatuses
        .filter((item) => item.language === wordLanguage)
        .map((item) => [item.word, item.status]));
      const counts = { known: 0, learning: 0, suggested: 0 };
      for (const [word] of list) {
        counts[statusMap.get(word) || "suggested"] += 1;
      }
      const summary = node(documentRef, "div", "llm-word-summary");
      for (const [statusName, label] of [
        ["learning", "Lernen"],
        ["known", "Bekannt"],
        ["suggested", "Vorschl\u00E4ge"]
      ]) {
        const value = node(
          documentRef, "span", `llm-word-count ${statusName}`,
          `${label} ${counts[statusName]}`
        );
        summary.append(value);
      }
      fragment.append(intro, summary);
      const wordList = node(documentRef, "div", "llm-word-list");
      for (const [word, count] of list) {
        const currentStatus = statusMap.get(word) || "suggested";
        const row = node(
          documentRef, "div", `llm-word-row ${currentStatus}`
        );
        const statusSelect = node(documentRef, "select", "llm-word-status");
        statusSelect.dataset.wordStatus = word;
        statusSelect.setAttribute("aria-label", `Status f\u00FCr ${word}`);
        for (const [value, label] of [
          ["suggested", "Vorschlag"],
          ["learning", "Lernen"],
          ["known", "Bekannt"]
        ]) {
          const option = node(documentRef, "option", "", label);
          option.value = value;
          statusSelect.append(option);
        }
        statusSelect.value = currentStatus;
        row.append(
          node(documentRef, "span", "llm-word", word),
          node(documentRef, "span", "llm-frequency", `${count}\u00D7`),
          statusSelect
        );
        wordList.append(row);
      }
      if (!list.length) {
        wordList.append(node(
          documentRef, "p", "llm-empty", "Noch keine W\u00F6rter geladen"
        ));
      }
      fragment.append(wordList);
      words.replaceChildren(fragment);
    }

    function renderSaved() {
      const fragment = documentRef.createDocumentFragment();
      const controls = node(documentRef, "div", "llm-saved-controls");
      for (const [mode, label] of [
        ["all", "Alle anzeigen"], ["practice", "\u00DCben"]
      ]) {
        const button = node(
          documentRef, "button", "llm-saved-mode", label
        );
        button.type = "button";
        button.dataset.savedMode = mode;
        button.setAttribute("aria-pressed", String(savedMode === mode));
        controls.append(button);
      }
      const contextLabel = node(documentRef, "label", "llm-context-toggle");
      const contextToggle = node(documentRef, "input", "llm-check");
      contextToggle.type = "checkbox";
      contextToggle.checked = savedContextVisible;
      contextToggle.dataset.savedContext = "true";
      contextLabel.append(contextToggle, documentRef.createTextNode(
        "Kontext anzeigen"
      ));
      controls.append(contextLabel);
      fragment.append(controls);
      fragment.append(node(
        documentRef,
        "h3",
        "llm-saved-heading",
        savedMode === "practice" ? "Satz \u00FCben" : "Zuletzt gespeichert"
      ));
      if (!savedItems.length) {
        fragment.append(node(
          documentRef, "p", "llm-empty", "Noch keine S\u00E4tze gespeichert"
        ));
      }
      const visibleItems = savedMode === "practice" && savedItems.length ?
        [savedItems[Math.min(practiceIndex, savedItems.length - 1)]] :
        savedItems;
      for (const item of visibleItems) {
        const row = node(documentRef, "article", "llm-saved-row");
        const main = node(documentRef, "button", "llm-saved-main");
        main.type = "button";
        main.dataset.savedId = item.id;
        const source = node(
          documentRef, "span", "llm-saved-source", item.sourceText
        );
        const target = node(
          documentRef,
          "span",
          `llm-saved-target${savedMode === "practice" &&
            !practiceRevealed ? " concealed" : ""}`,
          savedMode === "practice" && !practiceRevealed ?
            "\u00DCbersetzung ausgeblendet" : item.targetText
        );
        const meta = node(
          documentRef,
          "span",
          "llm-saved-meta",
          `${item.videoTitle || "YouTube"} - ${formatTime(item.startMs)}`
        );
        main.append(source, target);
        if (savedContextVisible) {
          main.append(meta);
        }
        const remove = iconButton(
          documentRef, "llm-delete", "\u00D7", "Gespeicherten Satz l\u00F6schen"
        );
        remove.dataset.removeSaved = item.id;
        row.append(main, remove);
        if (item.videoId !== currentVideoId) {
          row.classList.add("other-video");
        }
        fragment.append(row);
      }
      if (savedMode === "practice" && savedItems.length) {
        const practiceActions = node(
          documentRef, "div", "llm-practice-actions"
        );
        if (!practiceRevealed) {
          const reveal = node(
            documentRef, "button", "llm-secondary-button",
            "\u00DCbersetzung zeigen"
          );
          reveal.type = "button";
          reveal.dataset.practiceAction = "reveal";
          practiceActions.append(reveal);
        }
        const next = node(
          documentRef, "button", "llm-primary-button", "N\u00E4chster Satz"
        );
        next.type = "button";
        next.dataset.practiceAction = "next";
        practiceActions.append(next);
        fragment.append(practiceActions);
      }
      saved.replaceChildren(fragment);
    }

    function setSavedItems(items, videoId) {
      savedItems = Array.isArray(items) ? items : [];
      currentVideoId = String(videoId || "");
      practiceIndex = Math.min(
        practiceIndex, Math.max(0, savedItems.length - 1)
      );
      updateStars();
      renderSaved();
    }

    function setWordStatuses(items, language) {
      wordStatuses = Array.isArray(items) ? items : [];
      wordLanguage = String(language || "und");
      currentWordStatusMap = new Map(wordStatuses
        .filter((item) => item.language === wordLanguage)
        .map((item) => [item.word, item.status]));
      renderWords();
      refreshVocabularyText();
    }

    function setActive(index) {
      const cue = displayCues[index];
      const nextCueKey = cue ? JSON.stringify([
        index, cue.startMs, cue.endMs, cue.sourceText
      ]) : "";
      if (index === activeIndex && nextCueKey === activeCueKey) {
        return;
      }
      if (activeIndex >= 0) {
        cueNodes[activeIndex]?.classList.remove("active");
      }
      const cueChanged = nextCueKey !== activeCueKey;
      activeIndex = index;
      activeCueKey = nextCueKey;
      const current = cueNodes[index];
      if (!current) {
        return;
      }
      current.classList.add("active");
      if (activeTab !== "transcript" || !cueChanged) {
        return;
      }
      const centeredTop = current.offsetTop + current.offsetHeight / 2 -
        transcript.clientHeight * 0.475;
      const maxScrollTop = Math.max(
        0, transcript.scrollHeight - transcript.clientHeight
      );
      const targetTop = Math.min(maxScrollTop, Math.max(0, centeredTop));
      if (Math.abs(targetTop - transcript.scrollTop) >= 1) {
        transcript.scrollTo({ top: targetTop, behavior: "smooth" });
      }
    }

    function renderCaption(cue, visible) {
      currentCaptionCue = cue || null;
      renderVocabularyText(sourceLine, cue?.sourceText || "");
      targetLine.textContent = cue?.targetText || "";
      const hasVisibleText = (preferences.showSource && cue?.sourceText) ||
        (preferences.showTarget && cue?.targetText);
      const overlayVisible = Boolean(
        visible && hasVisibleText && overlay.isConnected
      );
      overlay.classList.toggle("visible", overlayVisible);
      return overlayVisible;
    }

    function setTracks(tracks, selectedTrackId) {
      const signature = tracks.map((track) =>
        `${track.id}|${track.label}|${track.kind}`).join(";");
      if (sourceSelect.dataset.signature !== signature) {
        sourceSelect.replaceChildren();
        tracks.forEach((track) => {
          const suffix = track.isAsr ? " (ASR)" : "";
          const option = node(
            documentRef,
            "option",
            "",
            `${track.label || track.language}${suffix}`
          );
          option.value = track.id;
          sourceSelect.append(option);
        });
        sourceSelect.dataset.signature = signature;
      }
      if (selectedTrackId) {
        sourceSelect.value = selectedTrackId;
      }
    }

    function setStatus(sourceStatus, targetStatus, errorCode) {
      status.textContent = captionStatusText(
        sourceStatus, targetStatus, errorCode
      );
    }

    function setPreferences(value) {
      preferences = storage?.normalizeSettings?.(value) || {
        ...preferences,
        ...value
      };
      targetSelect.value = preferences.targetLanguage;
      sourceSize.output.textContent = `${preferences.subtitleSize}px`;
      targetSize.output.textContent = `${preferences.targetSubtitleSize}px`;
      panelWidth.value = String(preferences.panelWidth);
      panelWidthOutput.textContent = `${preferences.panelWidth}px`;
      autoPause.checked = preferences.autoPause;
      showSource.checked = preferences.showSource;
      showTarget.checked = preferences.showTarget;
      nativeCaptionMode.value = preferences.nativeCaptionMode;
      highlightVocabulary.checked = preferences.highlightVocabulary;
      backgroundOpacity.value = String(preferences.subtitleBackgroundOpacity);
      backgroundOpacityOutput.textContent =
        `${preferences.subtitleBackgroundOpacity}%`;
      root.style.setProperty(
        "--llm-source-subtitle-size", `${preferences.subtitleSize}px`
      );
      root.style.setProperty(
        "--llm-target-subtitle-size", `${preferences.targetSubtitleSize}px`
      );
      overlay.style.setProperty(
        "--llm-source-subtitle-size", `${preferences.subtitleSize}px`
      );
      overlay.style.setProperty(
        "--llm-target-subtitle-size", `${preferences.targetSubtitleSize}px`
      );
      overlay.style.setProperty(
        "--llm-caption-background-opacity",
        String(preferences.subtitleBackgroundOpacity / 100)
      );
      if (preferences.panelWidth === 380) {
        root.style.removeProperty("--llm-panel-preferred-width");
      } else {
        root.style.setProperty(
          "--llm-panel-preferred-width", `${preferences.panelWidth}px`
        );
      }
      overlay.classList.toggle("llm-hide-source", !preferences.showSource);
      overlay.classList.toggle("llm-hide-target", !preferences.showTarget);
      root.classList.toggle(
        "llm-highlight-vocabulary", preferences.highlightVocabulary
      );
      root.classList.toggle(
        "llm-hide-machine-translation", !preferences.showTarget
      );
      refreshVocabularyText();
      scheduleLayout("settings", 0);
    }

    function setAutoPause(enabled, available) {
      autoPause.checked = Boolean(enabled);
      autoPause.disabled = !available;
    }

    function preferenceChange(partial) {
      callbacks.onPreferencesChange?.(partial);
    }

    function onTranscriptClick(event) {
      const control = event.target?.closest?.("[data-cue-action]");
      if (!control || !transcript.contains(control)) {
        return;
      }
      const index = Number(control.dataset.index);
      const action = control.dataset.cueAction;
      if (action === "seek") {
        callbacks.onCueClick?.(index);
      } else if (action === "menu") {
        const menu = cueNodes[index]?.querySelector(".llm-cue-menu");
        if (currentCueMenu && currentCueMenu !== menu) {
          currentCueMenu.hidden = true;
        }
        if (menu) {
          menu.hidden = !menu.hidden;
          currentCueMenu = menu.hidden ? null : menu;
        }
      } else if (action === "toggle") {
        closeCueMenu();
        callbacks.onTogglePhrase?.(index);
      } else if (action.startsWith("copy-")) {
        closeCueMenu();
        callbacks.onCopyPhrase?.(index, action.slice(5));
      }
    }

    function onSavedClick(event) {
      const modeButton = event.target?.closest?.("[data-saved-mode]");
      if (modeButton && saved.contains(modeButton)) {
        savedMode = modeButton.dataset.savedMode === "practice" ?
          "practice" : "all";
        practiceRevealed = false;
        renderSaved();
        return;
      }
      const practiceButton = event.target?.closest?.("[data-practice-action]");
      if (practiceButton && saved.contains(practiceButton)) {
        if (practiceButton.dataset.practiceAction === "reveal") {
          practiceRevealed = true;
        } else if (practiceButton.dataset.practiceAction === "next" &&
          savedItems.length) {
          practiceIndex = (practiceIndex + 1) % savedItems.length;
          practiceRevealed = false;
        }
        renderSaved();
        return;
      }
      const remove = event.target?.closest?.("[data-remove-saved]");
      if (remove && saved.contains(remove)) {
        callbacks.onDeleteSaved?.(remove.dataset.removeSaved);
        return;
      }
      const main = event.target?.closest?.("[data-saved-id]");
      if (main && saved.contains(main)) {
        const item = savedItems.find((entry) => entry.id === main.dataset.savedId);
        if (item?.videoId === currentVideoId) {
          callbacks.onSavedCueClick?.(item);
        } else {
          showToast("Satz geh\u00F6rt zu einem anderen Video");
        }
      }
    }

    function onSavedChange(event) {
      const toggle = event.target?.closest?.("[data-saved-context]");
      if (toggle && saved.contains(toggle)) {
        savedContextVisible = Boolean(toggle.checked);
        renderSaved();
      }
    }

    function onWordsChange(event) {
      const select = event.target?.closest?.("[data-word-status]");
      if (!select || !words.contains(select)) {
        return;
      }
      callbacks.onWordStatusChange?.(
        wordLanguage, select.dataset.wordStatus, select.value
      );
    }

    function onDocumentPointer(event) {
      if (currentCueMenu && !currentCueMenu.contains(event.target) &&
        !event.target?.closest?.(".llm-more")) {
        closeCueMenu();
      }
      if (event.target === settingsLayer || event.target === exportLayer) {
        closePopups();
      }
    }

    function onDocumentKey(event) {
      if (event.key === "Escape") {
        closePopups();
      }
    }

    function onDocumentClick(event) {
      if (event.target?.closest?.(".ytp-size-button")) {
        scheduleLayout("theater-toggle", 90);
      }
    }

    function mount() {
      if (!root.isConnected && documentRef.documentElement) {
        documentRef.documentElement.append(root);
      }
      if (mounted) {
        return;
      }
      mounted = true;
      window.addEventListener("resize", onWindowResize);
      window.addEventListener("scroll", onWindowScroll, { passive: true });
      documentRef.addEventListener("fullscreenchange", onFullscreenChange);
      documentRef.addEventListener("yt-navigate-finish", onNavigateFinish);
      documentRef.addEventListener("yt-page-data-updated", onPageDataUpdated);
      documentRef.addEventListener("click", onDocumentClick, true);
      documentRef.addEventListener("pointerdown", onDocumentPointer, true);
      documentRef.addEventListener("keydown", onDocumentKey, true);
      scheduleLayout("mount", 0);
    }

    function onWindowResize() {
      scheduleLayout("window-resize");
    }

    function onWindowScroll() {
      scheduleLayout("scroll");
    }

    function onFullscreenChange() {
      scheduleLayout("fullscreen", 0);
    }

    function onNavigateFinish() {
      scheduleLayout("navigate", 70);
    }

    function onPageDataUpdated() {
      scheduleLayout("page-data", 70);
    }

    tabs.addEventListener("click", (event) => {
      const button = event.target?.closest?.("[data-tab]");
      if (button) {
        selectTab(button.dataset.tab);
      }
    });
    settingsButton.setAttribute("aria-expanded", "false");
    settingsButton.addEventListener("click", () => {
      const show = settingsLayer.hidden;
      closePopups();
      settingsLayer.hidden = !show;
      settingsButton.setAttribute("aria-expanded", String(show));
      if (show) {
        settingsClose.focus();
      }
    });
    exportButton.setAttribute("aria-expanded", "false");
    exportButton.addEventListener("click", () => {
      const show = exportLayer.hidden;
      closePopups();
      exportLayer.hidden = !show;
      exportButton.setAttribute("aria-expanded", String(show));
      if (show) {
        exportClose.focus();
      }
    });
    settingsClose.addEventListener("click", closePopups);
    exportClose.addEventListener("click", closePopups);
    exportDialog.addEventListener("click", (event) => {
      const button = event.target?.closest?.("[data-export]");
      if (button) {
        callbacks.onExport?.({
          format: button.dataset.export,
          options: {
            includeTranslation: exportTranslation.checked,
            includeTimestamps: exportTimestamps.checked,
            highlightSavedWords: exportHighlights.checked
          }
        });
        closePopups();
      }
    });
    closeButton.addEventListener("click", () => setPanelOpen(false));
    openButton.addEventListener("click", () => setPanelOpen(true));
    sourceSelect.addEventListener("change", () =>
      callbacks.onSourceChange?.(sourceSelect.value));
    targetSelect.addEventListener("change", () =>
      preferenceChange({ targetLanguage: targetSelect.value }));
    settings.addEventListener("click", (event) => {
      const button = event.target?.closest?.("[data-caption-size]");
      if (!button || !settings.contains(button)) {
        return;
      }
      const role = button.dataset.captionSize;
      const property = role === "target" ?
        "targetSubtitleSize" : "subtitleSize";
      preferenceChange({
        [property]: stepCaptionSize(
          preferences[property], Number(button.dataset.direction), role
        )
      });
    });
    panelWidth.addEventListener("input", () => {
      panelWidthOutput.textContent = `${panelWidth.value}px`;
      root.style.setProperty(
        "--llm-panel-preferred-width", `${panelWidth.value}px`
      );
      scheduleLayout("panel-width", 0);
    });
    panelWidth.addEventListener("change", () =>
      preferenceChange({ panelWidth: Number(panelWidth.value) }));
    autoPause.addEventListener("change", () =>
      preferenceChange({ autoPause: autoPause.checked }));
    showSource.addEventListener("change", () =>
      preferenceChange({ showSource: showSource.checked }));
    showTarget.addEventListener("change", () =>
      preferenceChange({ showTarget: showTarget.checked }));
    nativeCaptionMode.addEventListener("change", () =>
      preferenceChange({ nativeCaptionMode: nativeCaptionMode.value }));
    highlightVocabulary.addEventListener("change", () =>
      preferenceChange({ highlightVocabulary: highlightVocabulary.checked }));
    resetWordColors.addEventListener("click", () => {
      root.style.removeProperty("--llm-known-word-color");
      root.style.removeProperty("--llm-learning-word-color");
      showToast("Standardfarben wiederhergestellt");
    });
    backgroundOpacity.addEventListener("input", () => {
      backgroundOpacityOutput.textContent = `${backgroundOpacity.value}%`;
      overlay.style.setProperty(
        "--llm-caption-background-opacity",
        String(Number(backgroundOpacity.value) / 100)
      );
    });
    backgroundOpacity.addEventListener("change", () => preferenceChange({
      subtitleBackgroundOpacity: Number(backgroundOpacity.value)
    }));
    transcript.addEventListener("click", onTranscriptClick);
    saved.addEventListener("click", onSavedClick);
    saved.addEventListener("change", onSavedChange);
    words.addEventListener("change", onWordsChange);

    return {
      destroy() {
        window.clearTimeout(layoutTimer);
        window.clearTimeout(toastTimer);
        playerObserver?.disconnect();
        clearReservation();
        window.removeEventListener("resize", onWindowResize);
        window.removeEventListener("scroll", onWindowScroll);
        documentRef.removeEventListener("fullscreenchange", onFullscreenChange);
        documentRef.removeEventListener("yt-navigate-finish", onNavigateFinish);
        documentRef.removeEventListener("yt-page-data-updated", onPageDataUpdated);
        documentRef.removeEventListener("click", onDocumentClick, true);
        documentRef.removeEventListener("pointerdown", onDocumentPointer, true);
        documentRef.removeEventListener("keydown", onDocumentKey, true);
        overlay.remove();
        root.remove();
      },
      ensureOverlay,
      mount,
      renderCaption,
      renderTranscript,
      selectTab,
      setActive,
      setAutoPause,
      setPanelOpen,
      setPreferences,
      setSavedItems,
      setStatus,
      setTracks,
      setWordStatuses,
      showToast
    };
  }

  scope.LLMinimalUI = {
    captionStatusText,
    create,
    nativeCaptionsShouldBeHidden,
    pairDisplayCues,
    stepCaptionSize,
    syncNativeCaptionVisibility
  };
})(typeof globalThis === "object" ? globalThis : window);
