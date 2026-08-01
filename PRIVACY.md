# Privacy

LinguaLayer has no telemetry, analytics, advertising or server synchronization.

YouTube caption URLs, signatures and transient proof values remain in the page
context and are never logged or persisted. Netflix signed WebVTT URLs likewise
remain in the Netflix page context. Caption text is kept in memory. Only
phrases explicitly starred by the user are stored in `browser.storage.local`.
Netflix phrases include the movie/package ID, title and episode metadata,
selected text/audio track identifiers, languages, neighboring cue text and cue
time. During cross-episode saved-phrase navigation, only the destination video,
track identifiers, target language and cue time are kept temporarily in Netflix
session storage and removed after restoration. Panel preferences and word states
are stored locally as well.

JSON and CSV files are created only after the user presses an export command.
LinguaLayer does not access encrypted media, EME/CDM traffic, license requests,
audio data or video data. The provider interface is explicitly marked as not
configured and is not called by the active runtime. Machine translation, NLP,
ASR, dictionary and TTS therefore make no requests. There is no background
network path or server synchronization.
