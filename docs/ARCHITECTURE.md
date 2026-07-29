# Architecture

## Boundaries

1. **Page bridge** reads private page-player metadata and fetches official caption resources in the page origin.
2. **Content script** owns all product state, parsing, playback synchronization and Shadow DOM UI.
3. **Background page** owns settings, optional external translation, IndexedDB data and AnkiConnect.
4. **Pure libraries** parse formats, select tracks, align cues and schedule reviews.

Messages use a random per-tab channel and only a small allowlisted payload shape. Signed caption URLs stay inside the page bridge.

## YouTube

`#movie_player` → `getPlayerResponse()` → `captionTracks` → official `timedtext?fmt=json3` → manual/ASR parser → immutable cues.

No visible YouTube caption DOM is used to create transcript data.

## Netflix

The adapter requests the official `webvtt-lssdh-ios8` profile while observing manifest responses. It extracts current text-track downloadables and parses WebVTT. It never manipulates DRM, EME, CDM, audio or video bytes.

The Netflix path is best-effort because Netflix private interfaces change. SRT/VTT upload remains the supported fallback.
