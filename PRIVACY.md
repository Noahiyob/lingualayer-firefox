# Privacy

LinguaLayer has no telemetry, analytics or advertising.

Vocabulary, settings and SM-2 scheduling data are stored locally in Firefox.
Caption URLs, signatures, tokens and subtitle text are never logged. Caption
text is processed in memory and is persisted only when the user explicitly
saves a word/context or exports data.

Online translation is disabled by default and can be enabled in settings. When enabled,
the configured translation provider receives the selected word or the source
cue text plus the selected language codes. Cue text is sent only as a Target
fallback after human and platform translation tracks fail, or after an
explicit Translate action in Local Media or Reader mode. Local video and
subtitle files are never uploaded.

YouTube caption URLs are used transiently for the platform caption request.
Netflix support reads only text tracks that Firefox exposes to the page; it
does not inspect EME/CDM traffic, license requests or decrypted media. A
website selection is imported into Reader only after an explicit popup action
and is held transiently until the workspace consumes it.

AnkiConnect is contacted on `127.0.0.1` only when the user presses the Anki
button. Export files are created only on user request.
