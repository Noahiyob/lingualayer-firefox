(function () {
  "use strict";

  const ext = globalThis.browser || globalThis.chrome;
  const core = globalThis.LLCore;
  const parsers = globalThis.LLParsers;
  const storage = globalThis.LLStorage;
  const platform = globalThis.LLPlatform;
  const adapters = globalThis.LLAdapters;
  const translation = globalThis.LLTranslation;
  const playerTools = globalThis.LLPlayerController;
  const i18n = globalThis.LLI18n;

  const localAdapter = new adapters.LocalMediaAdapter(parsers);
  const readerAdapter = new adapters.TextWebsiteReaderAdapter();
  const localStore = new platform.CueStore(core.alignTranslations);
  const readerStore = new platform.CueStore(core.alignTranslations);
  const repository = new platform.SavedItemsRepository(storage.savedItems);
  const exporter = new platform.ExportController(parsers);
  const reviewer = new platform.ReviewSRSController(storage.sm2);

  const byId = (id) => document.getElementById(id);
  const video = byId("local-video");
  const videoFile = byId("local-video-file");
  const sourceFile = byId("local-source-file");
  const targetFile = byId("local-target-file");
  const sourceLanguage = byId("local-source-language");
  const targetLanguage = byId("local-target-language");
  const localTranslate = byId("local-translate");
  const localTranscript = byId("local-transcript");
  const localCaptions = byId("local-captions");
  const localOriginal = byId("local-original");
  const localTranslation = byId("local-translation");
  const apButton = byId("local-ap");
  const playbackRate = byId("playback-rate");
  const readerInput = byId("reader-input");
  const readerFile = byId("reader-file");
  const readerContent = byId("reader-content");
  const readerSourceLanguage = byId("reader-source-language");
  const readerTargetLanguage = byId("reader-target-language");
  const dictionaryContent = byId("dictionary-content");
  const savedList = byId("saved-list");
  const statusOutput = byId("workspace-status");

  let mode = "local";
  let objectUrl = "";
  let localMediaId = "local:empty";
  let localSourceTrack = null;
  let readerSourceTrack = null;
  let localActiveIndex = -1;
  let localActiveCue = null;
  let readerSelectedIndex = -1;
  let autoPauseEnabled = false;
  let autoPauseState = { armedCueId: "", pausedCueId: "" };
  let savedItems = [];
  let dictionaryEntry = null;
  let onlineTranslation = false;
  let providerName = "google";

  function status(message, error = false) {
    statusOutput.textContent = String(message || "");
    statusOutput.classList.toggle("error", error);
  }

  function textOf(cue) {
    return core.cueText(cue);
  }

  function appendWordTokens(container, text, data = {}) {
    for (const token of readerAdapter.tokens(text)) {
      if (token.word) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "word-button";
        button.textContent = token.value;
        button.dataset.word = token.value;
        Object.entries(data).forEach(([key, value]) => {
          button.dataset[key] = String(value);
        });
        container.append(button);
      } else {
        container.append(document.createTextNode(token.value));
      }
    }
  }

  function translationProvider() {
    return new translation.TranslationController({
      maxConcurrency: 3,
      maxAttempts: 3,
      retryDelayMs: 120,
      async translateCue({ text, sourceLanguage: source, targetLanguage: target, signal }) {
        if (!onlineTranslation) {
          return { ok: false, errorCode: "PROVIDER_DISABLED" };
        }
        if (signal.aborted) {
          return { ok: false, errorCode: "ABORTED" };
        }
        try {
          return await ext.runtime.sendMessage({
            type: "translate",
            provider: providerName,
            text,
            source,
            target
          });
        } catch {
          return { ok: false, errorCode: "PROVIDER_UNAVAILABLE" };
        }
      }
    });
  }

  const localTranslator = translationProvider();
  const readerTranslator = translationProvider();

  async function parseSubtitle(file) {
    return localAdapter.subtitles(await file.text(), file.name);
  }

  function uploadedTrack(id, language, role, label) {
    return platform.createTrack({
      id,
      platform: "local-media",
      language,
      label,
      role,
      kind: "uploaded",
      translatable: false,
      mediaRef: localMediaId
    });
  }

  function setLocalSource(cues, label) {
    localTranslator.cancel();
    localStore.mediaId = localMediaId;
    localStore.generation += 1;
    localStore.clear();
    localSourceTrack = uploadedTrack(
      `local-source:${localStore.generation}`,
      sourceLanguage.value,
      "source",
      label
    );
    localStore.setSource(localSourceTrack, cues, localStore.generation);
    localActiveIndex = -1;
    localActiveCue = null;
    autoPauseState = { armedCueId: "", pausedCueId: "" };
    renderLocalTranscript();
    syncLocalPlayback();
  }

  function setLocalTarget(cues, label) {
    if (!localStore.sourceCues.length) {
      status("Source-Untertitel zuerst laden.", true);
      return;
    }
    localTranslator.cancel();
    localStore.generation += 1;
    const targetTrack = uploadedTrack(
      `local-target:${localStore.generation}`,
      targetLanguage.value,
      "target",
      label
    );
    localStore.setTarget(targetTrack, cues, localStore.generation);
    renderLocalTranscript();
    syncLocalPlayback();
  }

  function renderLocalTranscript() {
    localTranscript.replaceChildren();
    if (!localStore.sourceCues.length) {
      const empty = document.createElement("div");
      empty.className = "secondary-text";
      empty.textContent = "Keine Source-Untertitel.";
      localTranscript.append(empty);
      return;
    }
    localStore.sourceCues.forEach((cue, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `transcript-cue${index === localActiveIndex ? " active" : ""}`;
      button.dataset.cueIndex = String(index);
      const time = document.createElement("span");
      time.className = "cue-time";
      time.textContent = new Date(cue.startMs).toISOString().slice(14, 19);
      button.append(time);
      const original = document.createElement("span");
      appendWordTokens(original, textOf(cue), { localIndex: index });
      button.append(original);
      const target = localStore.alignedTranslations[index]?.text;
      if (target || localStore.targetTrack?.translationMode === "same-language") {
        const translated = document.createElement("span");
        translated.className = "cue-target";
        translated.textContent = target || textOf(cue);
        button.append(translated);
      }
      localTranscript.append(button);
    });
  }

  function renderLocalCaptions(active) {
    localOriginal.replaceChildren();
    localTranslation.replaceChildren();
    if (!active.sourceCue) {
      localCaptions.classList.add("is-hidden");
      return;
    }
    appendWordTokens(localOriginal, textOf(active.sourceCue), {
      localIndex: active.index
    });
    const roles = core.captionRoles(
      active.sourceCue,
      active.translation,
      localStore.targetTrack?.translationMode
    );
    localTranslation.textContent = roles.target || "Übersetzung nicht verfügbar";
    localCaptions.classList.remove("is-hidden");
  }

  function syncLocalPlayback() {
    const previous = localActiveCue;
    const active = localStore.activeAt(video.currentTime || 0);
    const transition = core.autoPauseTransition(autoPauseState, {
      enabled: autoPauseEnabled,
      ccEnabled: true,
      suppressed: false,
      activeCue: active.sourceCue,
      previousCue: previous,
      timeMs: Number(video.currentTime || 0) * 1000
    });
    autoPauseState = transition.state;
    if (transition.shouldPause) {
      video.pause();
    }
    if (active.index !== localActiveIndex) {
      localActiveIndex = active.index;
      localActiveCue = active.sourceCue;
      localTranscript.querySelectorAll(".transcript-cue").forEach((node, index) => {
        node.classList.toggle("active", index === localActiveIndex);
      });
      const current = localTranscript.querySelector(".transcript-cue.active");
      if (current) {
        const top = current.offsetTop;
        const bottom = top + current.offsetHeight;
        if (top < localTranscript.scrollTop) {
          localTranscript.scrollTop = top;
        } else if (bottom > localTranscript.scrollTop + localTranscript.clientHeight) {
          localTranscript.scrollTop = bottom - localTranscript.clientHeight;
        }
      }
    }
    renderLocalCaptions(active);
  }

  async function translateStore({
    store,
    controller,
    sourceTrack,
    sourceCode,
    targetCode,
    jobKey,
    onProgress,
    onComplete
  }) {
    if (!sourceTrack || !store.sourceCues.length) {
      status("Source-Inhalt fehlt.", true);
      return;
    }
    store.generation += 1;
    store.targetTrack = null;
    store.targetCues = [];
    store.alignedTranslations = [];
    const generation = store.generation;
    status("Übersetzung wird geladen …");
    try {
      const result = await controller.loadTarget({
        jobKey: `${jobKey}|${generation}|${targetCode}`,
        mediaId: store.mediaId,
        generation,
        sourceTrack: {
          ...sourceTrack,
          languageCode: sourceCode,
          language: sourceCode,
          isTranslatable: false
        },
        sourceCues: store.sourceCues,
        tracks: [sourceTrack],
        targetLanguage: targetCode,
        currentTimeMs: 0,
        onProgress(progress) {
          if (generation !== store.generation) {
            return;
          }
          const targetTrack = platform.createTrack({
            id: `provider:${targetCode}`,
            platform: sourceTrack.platform,
            language: targetCode,
            label: targetCode,
            role: "target",
            kind: "translated"
          });
          store.setTarget(targetTrack, progress.cues, generation);
          onProgress?.();
          status(`${progress.completed}/${progress.total} übersetzt`);
        }
      });
      if (generation !== store.generation) {
        return;
      }
      store.setTarget(result.track, result.cues, generation);
      onComplete?.();
      status(result.errors.length ?
        `Übersetzt, einzelne Fallbackfehler: ${result.errors.length}` :
        "Übersetzung vollständig.");
    } catch (error) {
      if (generation !== store.generation || error.code === "ABORTED") {
        return;
      }
      store.setTargetError(error.code || error.message, generation);
      onComplete?.();
      status(`Übersetzung: ${error.code || error.message}`, true);
    }
  }

  async function translateLocal() {
    await translateStore({
      store: localStore,
      controller: localTranslator,
      sourceTrack: localSourceTrack,
      sourceCode: sourceLanguage.value,
      targetCode: targetLanguage.value,
      jobKey: localMediaId,
      onProgress: () => {
        renderLocalTranscript();
        syncLocalPlayback();
      },
      onComplete: () => {
        renderLocalTranscript();
        syncLocalPlayback();
      }
    });
  }

  function sentenceCues(text) {
    const sentences = String(text || "").match(/[^.!?…]+(?:[.!?…]+|$)/gu) || [];
    return sentences.map((sentence, index) => platform.createCue({
      id: `reader:${index}`,
      sourceTrackId: "reader-source",
      subtitleIndex: index,
      startMs: index * 1000,
      endMs: index * 1000 + 900,
      originalText: sentence.trim()
    }, index)).filter((cue) => cue.originalText);
  }

  function loadReaderText(text) {
    const normalized = String(text || "").trim();
    readerStore.mediaId = `reader:${Date.now()}`;
    readerStore.generation += 1;
    readerStore.clear();
    readerSourceTrack = platform.createTrack({
      id: "reader-source",
      platform: "text-reader",
      language: readerSourceLanguage.value,
      label: "Reader",
      role: "source",
      kind: "uploaded",
      translatable: false,
      mediaRef: readerStore.mediaId
    });
    readerStore.setSource(readerSourceTrack, sentenceCues(normalized),
      readerStore.generation);
    readerSelectedIndex = readerStore.sourceCues.length ? 0 : -1;
    renderReader();
    status(`${readerStore.sourceCues.length} Sätze geladen.`);
  }

  function renderReader() {
    readerContent.replaceChildren();
    if (!readerStore.sourceCues.length) {
      const empty = document.createElement("div");
      empty.className = "secondary-text";
      empty.textContent = "Kein Text geladen.";
      readerContent.append(empty);
      return;
    }
    readerStore.sourceCues.forEach((cue, index) => {
      const sentence = document.createElement("span");
      sentence.className = "reader-sentence";
      sentence.dataset.readerIndex = String(index);
      appendWordTokens(sentence, textOf(cue), { readerIndex: index });
      const target = readerStore.alignedTranslations[index]?.text;
      if (target || readerStore.targetTrack?.translationMode === "same-language") {
        const translated = document.createElement("span");
        translated.className = "reader-translation";
        translated.textContent = target || textOf(cue);
        sentence.append(translated);
      }
      readerContent.append(sentence);
    });
  }

  async function translateReader() {
    await translateStore({
      store: readerStore,
      controller: readerTranslator,
      sourceTrack: readerSourceTrack,
      sourceCode: readerSourceLanguage.value,
      targetCode: readerTargetLanguage.value,
      jobKey: readerStore.mediaId,
      onProgress: renderReader,
      onComplete: renderReader
    });
  }

  function speak(text, language) {
    if (!text || !("speechSynthesis" in window)) {
      return;
    }
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = language || navigator.language;
    speechSynthesis.cancel();
    speechSynthesis.speak(utterance);
  }

  async function lookupWord(term, context, source, target) {
    status(`Wörterbuch: ${term}`);
    let translated = "";
    if (onlineTranslation) {
      try {
        const result = await ext.runtime.sendMessage({
          type: "translate",
          provider: providerName,
          text: term,
          source,
          target
        });
        translated = result?.translation || "";
      } catch {
        translated = "";
      }
    }
    dictionaryEntry = {
      term,
      translation: translated,
      context,
      sourceLanguage: source,
      targetLanguage: target
    };
    renderDictionary();
  }

  function renderDictionary() {
    dictionaryContent.replaceChildren();
    if (!dictionaryEntry) {
      const empty = document.createElement("div");
      empty.className = "secondary-text";
      empty.textContent = "Kein Wort ausgewählt.";
      dictionaryContent.append(empty);
      return;
    }
    const term = document.createElement("div");
    term.className = "dictionary-term";
    term.textContent = dictionaryEntry.term;
    const translated = document.createElement("div");
    translated.textContent = dictionaryEntry.translation ||
      "Übersetzung nicht verfügbar";
    const context = document.createElement("div");
    context.className = "secondary-text";
    context.textContent = dictionaryEntry.context;
    const actions = document.createElement("div");
    actions.className = "dictionary-actions";
    [
      ["dict-speak", "Vorlesen"],
      ["dict-save", "Mit Kontext speichern"],
      ["dict-save-plain", "Ohne Kontext speichern"]
    ].forEach(([action, label]) => {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.action = action;
      button.textContent = label;
      actions.append(button);
    });
    dictionaryContent.append(term, translated, context, actions);
  }

  async function saveItem(input) {
    const item = storage.createSavedItem(input);
    await repository.put(item);
    savedItems = await repository.all();
    renderSaved();
    status(`${item.term} gespeichert.`);
    return item;
  }

  async function saveCurrentPhrase(store, index, source, target) {
    const cue = store.sourceCues[index];
    if (!cue) {
      return;
    }
    await saveItem({
      kind: "phrase",
      term: textOf(cue),
      translation: store.alignedTranslations[index]?.text || "",
      context: textOf(cue),
      sourceLanguage: source,
      targetLanguage: target,
      tags: [],
      learningStatus: "new"
    });
  }

  function renderSaved() {
    savedList.replaceChildren();
    if (!savedItems.length) {
      const empty = document.createElement("div");
      empty.className = "secondary-text";
      empty.textContent = "Noch keine gespeicherten Einträge.";
      savedList.append(empty);
      return;
    }
    [...savedItems].sort((left, right) => (left.dueAt || 0) - (right.dueAt || 0))
      .forEach((item) => {
        const article = document.createElement("article");
        article.className = "saved-item";
        article.dataset.id = item.id;
        const heading = document.createElement("h2");
        heading.textContent = item.term;
        const translationText = document.createElement("div");
        translationText.textContent = item.translation || "";
        const context = document.createElement("div");
        context.className = "secondary-text";
        context.textContent = item.context || "";
        const edit = document.createElement("div");
        edit.className = "item-edit";
        const transliteration = document.createElement("input");
        transliteration.type = "text";
        transliteration.value = item.transliteration || "";
        transliteration.dataset.field = "transliteration";
        transliteration.placeholder = "Transliteration";
        transliteration.setAttribute(
          "aria-label",
          `Transliteration für ${item.term}`
        );
        const tags = document.createElement("input");
        tags.type = "text";
        tags.value = (item.tags || []).join(", ");
        tags.dataset.field = "tags";
        tags.setAttribute("aria-label", `Tags für ${item.term}`);
        const learningStatus = document.createElement("select");
        learningStatus.dataset.field = "learningStatus";
        learningStatus.setAttribute("aria-label", `Lernstatus für ${item.term}`);
        ["new", "learning", "known", "suspended"].forEach((value) => {
          const option = document.createElement("option");
          option.value = value;
          option.textContent = value;
          learningStatus.append(option);
        });
        learningStatus.value = item.learningStatus || "new";
        edit.append(transliteration, tags, learningStatus);
        const review = document.createElement("div");
        review.className = "review-actions";
        [
          ["Nochmal", 1],
          ["Schwer", 3],
          ["Gut", 4],
          ["Leicht", 5]
        ].forEach(([label, quality]) => {
          const button = document.createElement("button");
          button.type = "button";
          button.dataset.action = "review";
          button.dataset.quality = String(quality);
          button.textContent = label;
          review.append(button);
        });
        const remove = document.createElement("button");
        remove.type = "button";
        remove.dataset.action = "remove";
        remove.textContent = "Löschen";
        review.append(remove);
        article.append(heading, translationText, context, edit, review);
        savedList.append(article);
      });
  }

  async function loadSavedItems() {
    const [current, legacy] = await Promise.all([
      repository.all().catch(() => []),
      storage.words.all().catch(() => [])
    ]);
    const values = new Map();
    [...legacy, ...current].forEach((item) => {
      if (item?.id) {
        values.set(item.id, storage.createSavedItem(item,
          item.createdAt || Date.now()));
      }
    });
    savedItems = [...values.values()];
    renderSaved();
  }

  function switchMode(nextMode) {
    mode = nextMode;
    document.querySelectorAll("[data-mode]").forEach((button) => {
      button.setAttribute("aria-selected",
        String(button.dataset.mode === nextMode));
    });
    byId("local-mode").classList.toggle("is-hidden", nextMode !== "local");
    byId("reader-mode").classList.toggle("is-hidden", nextMode !== "reader");
    byId("saved-mode").classList.toggle("is-hidden", nextMode !== "saved");
  }

  async function exportWorkspace() {
    const format = byId("workspace-export-format").value;
    const rows = [
      ["kind", "term", "translation", "transliteration", "context",
        "sourceLanguage", "targetLanguage", "tags", "learningStatus"],
      ...savedItems.map((item) => [
        item.kind,
        item.term,
        item.translation,
        item.transliteration,
        item.context,
        item.sourceLanguage,
        item.targetLanguage,
        (item.tags || []).join(" "),
        item.learningStatus
      ])
    ];
    const values = {
      json: {
        content: exporter.backup(savedItems),
        mime: "application/json"
      },
      csv: {
        content: exporter.table(rows, "csv"),
        mime: "text/csv"
      },
      tsv: {
        content: exporter.table(rows, "tsv"),
        mime: "text/tab-separated-values"
      },
      srt: {
        content: exporter.cues(localStore.sourceCues, "srt"),
        mime: "application/x-subrip"
      },
      vtt: {
        content: exporter.cues(localStore.sourceCues, "vtt"),
        mime: "text/vtt"
      }
    };
    const selected = values[format];
    const result = await ext.runtime.sendMessage({
      type: "download",
      filename: `lingualayer-workspace.${format}`,
      content: selected.content,
      mime: selected.mime
    });
    status(result?.ok ? "Export erstellt." :
      `Export: ${result?.errorCode || "DOWNLOAD_FAILED"}`, !result?.ok);
  }

  async function restoreWorkspace(file) {
    try {
      const data = JSON.parse(await file.text());
      const items = Array.isArray(data.items) ? data.items :
        (Array.isArray(data.words) ? data.words : null);
      if (!items) {
        throw new Error("RESTORE_INVALID");
      }
      for (const item of items) {
        if (item?.term || item?.phrase) {
          await repository.put(storage.createSavedItem(item));
        }
      }
      await loadSavedItems();
      status(`${items.length} Einträge importiert.`);
    } catch {
      status("RESTORE_INVALID", true);
    }
  }

  async function sendDueToAnki() {
    const due = savedItems.filter((item) => (item.dueAt || 0) <= Date.now());
    let completed = 0;
    for (const item of due) {
      const result = await ext.runtime.sendMessage({
        type: "anki",
        action: "addNote",
        params: {
          note: {
            deckName: "LinguaLayer",
            modelName: "Basic",
            fields: {
              Front: item.term,
              Back: `${item.translation || ""}\n${item.context || ""}`
            },
            options: { allowDuplicate: false },
            tags: ["lingualayer", ...(item.tags || [])]
          }
        }
      });
      if (result?.ok) {
        completed += 1;
      }
    }
    status(`${completed}/${due.length} an Anki gesendet.`);
  }

  document.querySelector(".mode-tabs").addEventListener("click", (event) => {
    const button = event.target.closest?.("[data-mode]");
    if (button) {
      switchMode(button.dataset.mode);
    }
  });

  byId("theme").addEventListener("click", () => {
    document.documentElement.classList.toggle("light");
  });

  videoFile.addEventListener("change", () => {
    const file = videoFile.files?.[0];
    if (!file) {
      return;
    }
    try {
      const media = localAdapter.media(file);
      localTranslator.cancel();
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
      objectUrl = URL.createObjectURL(file);
      localMediaId = media.id;
      localStore.replaceGeneration(localMediaId);
      localSourceTrack = null;
      localActiveIndex = -1;
      localActiveCue = null;
      autoPauseState = { armedCueId: "", pausedCueId: "" };
      sourceFile.value = "";
      targetFile.value = "";
      video.src = objectUrl;
      renderLocalTranscript();
      renderLocalCaptions({ sourceCue: null });
      status(`${media.name} lokal geladen.`);
    } catch (error) {
      status(error.code || error.message, true);
    }
  });

  sourceFile.addEventListener("change", async () => {
    const file = sourceFile.files?.[0];
    if (!file) {
      return;
    }
    try {
      const cues = await parseSubtitle(file);
      if (!cues.length) {
        throw new Error("NO_CUES");
      }
      setLocalSource(cues, file.name);
      status(`${cues.length} Source-Cues geladen.`);
    } catch (error) {
      status(error.code || error.message || "UPLOAD_INVALID", true);
    }
  });

  targetFile.addEventListener("change", async () => {
    const file = targetFile.files?.[0];
    if (!file) {
      return;
    }
    try {
      const cues = await parseSubtitle(file);
      if (!cues.length) {
        throw new Error("NO_CUES");
      }
      setLocalTarget(cues, file.name);
      status(`${cues.length} Target-Cues geladen.`);
    } catch (error) {
      status(error.code || error.message || "UPLOAD_INVALID", true);
    }
  });

  localTranslate.addEventListener("click", translateLocal);
  playbackRate.addEventListener("change", () => {
    video.playbackRate = Number(playbackRate.value);
  });
  video.addEventListener("timeupdate", syncLocalPlayback);
  video.addEventListener("seeking", () => {
    autoPauseState = core.autoPauseTransition(autoPauseState, { seeking: true }).state;
    syncLocalPlayback();
  });
  apButton.addEventListener("click", () => {
    autoPauseEnabled = !autoPauseEnabled;
    apButton.setAttribute("aria-pressed", String(autoPauseEnabled));
  });
  byId("save-local-phrase").addEventListener("click", () =>
    saveCurrentPhrase(
      localStore,
      localActiveIndex,
      sourceLanguage.value,
      targetLanguage.value
    ));
  byId("speak-local-phrase").addEventListener("click", () =>
    speak(textOf(localActiveCue), sourceLanguage.value));

  localTranscript.addEventListener("click", (event) => {
    const word = event.target.closest?.("[data-word]");
    if (word) {
      const index = Number(word.dataset.localIndex);
      lookupWord(
        word.dataset.word,
        textOf(localStore.sourceCues[index]),
        sourceLanguage.value,
        targetLanguage.value
      );
      return;
    }
    const cue = event.target.closest?.("[data-cue-index]");
    if (cue) {
      const selected = localStore.sourceCues[Number(cue.dataset.cueIndex)];
      if (selected) {
        video.currentTime = selected.startMs / 1000;
        autoPauseState = core.autoPauseTransition(
          autoPauseState,
          { seeking: true }
        ).state;
        syncLocalPlayback();
      }
    }
  });

  localCaptions.addEventListener("click", (event) => {
    const word = event.target.closest?.("[data-word]");
    if (word) {
      lookupWord(
        word.dataset.word,
        textOf(localStore.sourceCues[Number(word.dataset.localIndex)]),
        sourceLanguage.value,
        targetLanguage.value
      );
    }
  });

  readerFile.addEventListener("change", async () => {
    const file = readerFile.files?.[0];
    if (file) {
      readerInput.value = await file.text();
      loadReaderText(readerInput.value);
    }
  });
  byId("reader-load").addEventListener("click", () =>
    loadReaderText(readerInput.value));
  byId("reader-translate").addEventListener("click", translateReader);
  byId("reader-speak").addEventListener("click", () => {
    const cue = readerStore.sourceCues[readerSelectedIndex];
    speak(textOf(cue) || readerInput.value, readerSourceLanguage.value);
  });
  byId("reader-save-phrase").addEventListener("click", () =>
    saveCurrentPhrase(
      readerStore,
      readerSelectedIndex,
      readerSourceLanguage.value,
      readerTargetLanguage.value
    ));

  readerContent.addEventListener("click", (event) => {
    const sentence = event.target.closest?.("[data-reader-index]");
    if (sentence) {
      readerSelectedIndex = Number(sentence.dataset.readerIndex);
    }
    const word = event.target.closest?.("[data-word]");
    if (word) {
      const index = Number(word.dataset.readerIndex);
      lookupWord(
        word.dataset.word,
        textOf(readerStore.sourceCues[index]),
        readerSourceLanguage.value,
        readerTargetLanguage.value
      );
    }
  });

  dictionaryContent.addEventListener("click", async (event) => {
    const action = event.target.closest?.("[data-action]")?.dataset.action;
    if (!action || !dictionaryEntry) {
      return;
    }
    if (action === "dict-speak") {
      speak(dictionaryEntry.term, dictionaryEntry.sourceLanguage);
    } else {
      await saveItem({
        kind: "word",
        ...dictionaryEntry,
        context: action === "dict-save-plain" ? "" : dictionaryEntry.context,
        tags: [],
        learningStatus: "new"
      });
    }
  });

  savedList.addEventListener("change", async (event) => {
    const article = event.target.closest?.(".saved-item");
    const item = savedItems.find((entry) => entry.id === article?.dataset.id);
    if (!item || !event.target.dataset.field) {
      return;
    }
    const field = event.target.dataset.field;
    const value = field === "tags" ?
      event.target.value.split(",").map((tag) => tag.trim()).filter(Boolean) :
      event.target.value;
    await repository.put({
      ...item,
      [field]: value,
      updatedAt: Date.now()
    });
    savedItems = await repository.all();
    status(`${item.term} aktualisiert.`);
  });

  savedList.addEventListener("click", async (event) => {
    const action = event.target.closest?.("[data-action]")?.dataset.action;
    const article = event.target.closest?.(".saved-item");
    const item = savedItems.find((entry) => entry.id === article?.dataset.id);
    if (!action || !item) {
      return;
    }
    if (action === "remove") {
      await repository.remove(item.id);
    } else if (action === "review") {
      await repository.put(reviewer.review(
        { ...item, learningStatus: "learning" },
        Number(event.target.dataset.quality)
      ));
    }
    savedItems = await repository.all();
    renderSaved();
  });

  byId("workspace-export").addEventListener("click", exportWorkspace);
  byId("workspace-restore").addEventListener("change", async () => {
    const file = byId("workspace-restore").files?.[0];
    if (file) {
      await restoreWorkspace(file);
    }
  });
  byId("workspace-anki").addEventListener("click", sendDueToAnki);

  document.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey ||
      /^(INPUT|TEXTAREA|SELECT)$/.test(event.target?.tagName) ||
      event.target?.isContentEditable) {
      if ((event.ctrlKey || event.metaKey) &&
        event.key.toLocaleLowerCase() === "c" &&
        !window.getSelection()?.toString()) {
        const cue = mode === "local" ? localActiveCue :
          readerStore.sourceCues[readerSelectedIndex];
        if (cue) {
          navigator.clipboard?.writeText(textOf(cue));
          event.preventDefault();
        }
      }
      return;
    }
    const action = core.shortcutAction(event.key);
    if (mode === "local" && ["previous-cue", "repeat-cue", "next-cue"].includes(action)) {
      const index = playerTools.cueIndexForAction(
        localStore.sourceCues,
        localActiveIndex,
        Number(video.currentTime || 0) * 1000,
        action
      );
      const cue = localStore.sourceCues[index];
      if (cue) {
        video.currentTime = cue.startMs / 1000;
        autoPauseState = core.autoPauseTransition(
          autoPauseState,
          { seeking: true }
        ).state;
        syncLocalPlayback();
      }
    } else if (mode === "local" && action === "toggle-auto-pause") {
      autoPauseEnabled = !autoPauseEnabled;
      apButton.setAttribute("aria-pressed", String(autoPauseEnabled));
    } else if (action === "save-phrase") {
      if (mode === "local") {
        saveCurrentPhrase(localStore, localActiveIndex,
          sourceLanguage.value, targetLanguage.value);
      } else if (mode === "reader") {
        saveCurrentPhrase(readerStore, readerSelectedIndex,
          readerSourceLanguage.value, readerTargetLanguage.value);
      }
    } else if (mode === "local" && event.key.toLocaleLowerCase() === "w") {
      if (video.paused) {
        video.play();
      } else {
        video.pause();
      }
    } else {
      return;
    }
    event.preventDefault();
  });

  window.addEventListener("pagehide", () => {
    localTranslator.cancel();
    readerTranslator.cancel();
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
    }
  }, { once: true });

  Promise.all([
    loadSavedItems(),
    ext.storage.local.get({
      onlineTranslation: false,
      translationProvider: "google",
      locale: "de"
    }).catch(() => ({
      onlineTranslation: false,
      translationProvider: "google",
      locale: "de"
    })),
    ext.runtime.sendMessage({ type: "reader-take" }).catch(() => null)
  ]).then(([, settings, imported]) => {
    onlineTranslation = Boolean(settings.onlineTranslation);
    providerName = String(settings.translationProvider || "google");
    document.documentElement.lang = i18n.localize(document, settings.locale);
    if (imported?.text) {
      readerInput.value = imported.text;
      loadReaderText(imported.text);
      switchMode("reader");
    }
    if (!imported?.text) {
      status(i18n.get("ready", settings.locale));
    }
  });

  renderLocalTranscript();
  renderReader();
  renderDictionary();
  status("Bereit.");
})();
