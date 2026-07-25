(() => {
  const defaults = {
    enabled: true,
    nativeLanguage: "de",
    targetLanguage: "auto",
    sourceTrackLanguage: "auto",
    translationProvider: "google",
    translationMode: "youtube-first",
    showOriginal: true,
    showTranslation: true,
    showTransliteration: false,
    hideNativeCaptions: true,
    autoPause: false,
    autoPauseDelayMs: 0,
    revealMode: "always",
    panelOpen: true,
    panelSide: "right",
    overlayPosition: 76,
    originalFontScale: 1,
    translationFontScale: 0.88,
    playbackRate: 1,
    frequencyHighlighting: true,
    highlightSavedWords: true,
    clickPausesVideo: true,
    speakLanguage: "auto",
    aiEnabled: false,
    openAiApiKey: "",
    openAiModel: "gpt-5-mini",
    deepLApiKey: "",
    deepLPlan: "free",
    ankiDeck: "LinguaLayer",
    ankiModel: "Basic",
    ankiFrontField: "Front",
    ankiBackField: "Back",
    maxVocabulary: 10000,
    maxTranscriptHistory: 3000
  };

  const languages = [
    ["auto", "Automatisch"], ["de", "Deutsch"], ["en", "Englisch"],
    ["fr", "Französisch"], ["es", "Spanisch"], ["it", "Italienisch"],
    ["pt", "Portugiesisch"], ["nl", "Niederländisch"], ["sv", "Schwedisch"],
    ["pl", "Polnisch"], ["tr", "Türkisch"], ["ru", "Russisch"],
    ["uk", "Ukrainisch"], ["ar", "Arabisch"], ["ti", "Tigrinya"],
    ["he", "Hebräisch"], ["hi", "Hindi"], ["zh-CN", "Chinesisch (vereinfacht)"],
    ["zh-TW", "Chinesisch (traditionell)"], ["ja", "Japanisch"], ["ko", "Koreanisch"]
  ];

  globalThis.LINGUALAYER_DEFAULTS = Object.freeze(defaults);
  globalThis.LINGUALAYER_LANGUAGES = Object.freeze(languages);
})();
