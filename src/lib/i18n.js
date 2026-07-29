(function (scope) {
  "use strict";

  const messages = Object.freeze({
    de: {
      localMedia: "Lokale Medien",
      reader: "Reader",
      saved: "Gespeichert",
      selectionReader: "Auswahl im Reader",
      settings: "Einstellungen",
      source: "Source",
      target: "Target",
      sourceLanguage: "Source-Sprache",
      targetLanguage: "Zielsprache",
      translate: "Übersetzen",
      video: "Video",
      playbackRate: "Tempo",
      savePhrase: "Phrase speichern",
      speak: "Vorlesen",
      transcript: "Transkript",
      textFile: "Textdatei",
      loadText: "Text laden",
      text: "Text",
      dictionary: "Wörterbuch",
      format: "Format",
      export: "Exportieren",
      restore: "Restore",
      anki: "Anki",
      subtitles: "Untertitel",
      words: "Wörter",
      diagnostics: "Diagnose",
      closePanel: "Panel schließen",
      uiLanguage: "Oberflächensprache",
      onlineProvider: "Online-Übersetzung für Wörter und Subtitle-Fallback verwenden",
      translationProvider: "Übersetzungsprovider",
      save: "Speichern",
      privacySummary: "Alle Wörter und Lernstände bleiben lokal im Browser. Es gibt keine Telemetrie.",
      ready: "Bereit.",
      connecting: "Adapter wird verbunden …",
      adPaused: "Werbung – Lernmodus pausiert",
      sourceLoading: "Originalspur wird geladen …",
      translationLoading: "Übersetzung wird geladen",
      tracksDetected: "Spuren erkannt",
      noPlayback: "Keine unterstützte Wiedergabe",
      waitingPlayer: "Warte auf Player",
      duringAd: "Während Werbung ausgeblendet.",
      ccOff: "YouTube-Untertitel sind ausgeschaltet. Cues bleiben gespeichert.",
      noNetflixTrack: "Keine zugängliche offizielle Textspur. Source-Datei laden.",
      noSubtitles: "Noch keine Untertitel geladen. Native Untertitel bleiben sichtbar.",
      noWords: "Keine Wörter verfügbar.",
      noSaved: "Noch keine gespeicherten Einträge.",
      translationUnavailable: "Übersetzung nicht verfügbar",
      noTrack: "Keine zugängliche Spur",
      again: "Nochmal",
      hard: "Schwer",
      good: "Gut",
      easy: "Leicht"
    },
    en: {
      localMedia: "Local media",
      reader: "Reader",
      saved: "Saved",
      selectionReader: "Open selection in Reader",
      settings: "Settings",
      source: "Source",
      target: "Target",
      sourceLanguage: "Source language",
      targetLanguage: "Target language",
      translate: "Translate",
      video: "Video",
      playbackRate: "Speed",
      savePhrase: "Save phrase",
      speak: "Speak",
      transcript: "Transcript",
      textFile: "Text file",
      loadText: "Load text",
      text: "Text",
      dictionary: "Dictionary",
      format: "Format",
      export: "Export",
      restore: "Restore",
      anki: "Anki",
      subtitles: "Subtitles",
      words: "Words",
      diagnostics: "Diagnostics",
      closePanel: "Close panel",
      uiLanguage: "Interface language",
      onlineProvider: "Use online translation for words and subtitle fallback",
      translationProvider: "Translation provider",
      save: "Save",
      privacySummary: "Words and learning progress stay local in Firefox. LinguaLayer has no telemetry.",
      ready: "Ready.",
      connecting: "Connecting page adapter …",
      adPaused: "Advertisement – learning mode paused",
      sourceLoading: "Loading source captions …",
      translationLoading: "translation loading",
      tracksDetected: "Tracks detected",
      noPlayback: "No supported playback",
      waitingPlayer: "Waiting for player",
      duringAd: "Hidden during advertisements.",
      ccOff: "YouTube captions are off. Cached cues are retained.",
      noNetflixTrack: "No accessible official text track. Upload a source file.",
      noSubtitles: "No captions loaded. Native captions remain visible.",
      noWords: "No words available.",
      noSaved: "No saved items.",
      translationUnavailable: "Translation unavailable",
      noTrack: "No accessible track",
      again: "Again",
      hard: "Hard",
      good: "Good",
      easy: "Easy"
    }
  });

  function locale(value) {
    return value === "en" ? "en" : "de";
  }

  function get(key, localeValue = "de") {
    const selected = locale(localeValue);
    return messages[selected][key] || messages.de[key] || key;
  }

  function localize(root, localeValue) {
    const selected = locale(localeValue);
    root?.querySelectorAll?.("[data-i18n]").forEach((node) => {
      node.textContent = get(node.dataset.i18n, selected);
    });
    root?.querySelectorAll?.("[data-i18n-title]").forEach((node) => {
      const value = get(node.dataset.i18nTitle, selected);
      node.title = value;
      node.setAttribute("aria-label", value);
    });
    root?.querySelectorAll?.("[data-i18n-prefix]").forEach((node) => {
      const value = `${get(node.dataset.i18nPrefix, selected)} `;
      const textNode = Array.from(node.childNodes)
        .find((child) => child.nodeType === 3 && child.nodeValue.trim());
      if (textNode) {
        textNode.nodeValue = value;
      } else {
        node.prepend(document.createTextNode(value));
      }
    });
    return selected;
  }

  scope.LLI18n = { messages, locale, get, localize };
})(typeof globalThis === "object" ? globalThis : window);
