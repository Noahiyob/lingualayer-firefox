# LinguaLayer for Firefox

LinguaLayer is a clean-room Firefox Manifest V3 extension for language learning
with YouTube and Netflix subtitles. It has no telemetry and stores vocabulary,
review scheduling and settings locally.

## Development

Requirements: Node.js 20+ and Firefox 142+.

```sh
npm install
npm run check
npm run lint
npm test
npm run build
```

For an interactive Firefox run use the repository script:

```sh
npm run dev
```

The detailed live checks are in
[`docs/MANUAL_YOUTUBE_RUNTIME_TEST.md`](docs/MANUAL_YOUTUBE_RUNTIME_TEST.md)
and
[`docs/MANUAL_PLATFORM_RUNTIME_TEST.md`](docs/MANUAL_PLATFORM_RUNTIME_TEST.md).

## Architecture

- `main-adapter.js` is a declarative `MAIN`-world content script. It reads the
  active YouTube player APIs and performs the first-party timed-text fetch. It
  is not injected with a page `<script>` tag and therefore does not depend on
  YouTube's CSP.
- `content.js` stays in Firefox's isolated world. It owns the closed Shadow DOM,
  panel/overlay state and the safe diagnostic view.
- The worlds pair through a random per-document DOM event channel. Event bodies
  are JSON strings so Firefox does not expose cross-compartment objects.
- `background.js` provides the exact-URL host-permission fallback for caption
  requests, an optional translation provider, shared local saved items,
  downloads and explicitly requested AnkiConnect calls.
- `lib/platform.js`, `lib/translation.js` and `lib/player-controller.js`
  contain the neutral Track/Cue model and shared controllers. Platform
  boundaries are documented in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

Caption request URLs are held only for the duration of a fetch. They, their
signatures, tokens and subtitle text are never written to logs or diagnostics.

## Runtime acceptance

On a normal YouTube `/watch` page the **LinguaLayer** button and collapsible
panel must appear before captions are available. Open **Diagnose** in the panel.
A successful run should progress approximately as follows:

```json
{
  "contentScriptLoaded": true,
  "bridgeLoaded": true,
  "playerFound": true,
  "urlVideoId": "vvlhIv_nMwg",
  "responseVideoId": "vvlhIv_nMwg",
  "adapterState": "tracks-ready",
  "generation": 1,
  "sourceFetchStatus": "success",
  "sourceParseStatus": "success",
  "sourceCueCount": 42,
  "targetMode": "tlang",
  "targetFetchStatus": "success",
  "targetParseStatus": "success",
  "targetCueCount": 42,
  "dualReady": true
}
```

Cue counts vary by video. Track identifiers are short hashes. No URL,
signature, proof value or caption text is shown. Source readiness requires
`sourceCueCount > 0`; dual readiness requires `targetCueCount > 0`.
When YouTube CC is off, cues remain cached but the overlay disappears and
YouTube's native captions are not hidden. Turning CC back on reuses those cues.
Changing the native YouTube caption track selects and fetches that track.

The right panel docks with one reversible
`html.lingualayer-panel-open` state and one
`--lingualayer-panel-width` value. Closing it removes both, fullscreen removes
the reservation while keeping the subtitle overlay, and narrow viewports use a
bottom sheet. `A`, `S`, and `D` seek to the previous, current, and next cue.
`Q` toggles auto-pause; YouTube's `C`, `T`, `F`, `K`, `J`, `L`, and `M`
shortcuts are untouched.

The real acceptance check also covers SPA navigation, seeking, theater and
fullscreen, the native CC button, ads and native YouTube shortcuts. Shorts,
previews and the miniplayer are not treated as normal learning sessions.

## Current scope and runtime-dependent behavior

Implemented:

- YouTube player response, caption options and active-track discovery;
- manual and ASR JSON3 tracks, YouTube `tlang`, offsets/confidence and
  progressive-window stabilization;
- separate source/target cue caches, human-target preference, time alignment
  and stable two-line video captions;
- CC source-of-truth synchronization and safe native-caption fallback;
- transcript, track/target selectors, word clicks, translation, TTS,
  shared local storage, SM-2, backup/restore, CSV/TSV/SRT/WebVTT and
  AnkiConnect;
- Netflix browser `TextTrack` access, episode/track refresh, dual display with
  uploaded SRT/WebVTT/TTML, plus a clear fallback when Firefox exposes no
  accessible official text track;
- best-effort Generic HTML5 native tracks plus uploads;
- a local-media workspace and an explicit text/website Reader workflow.

Netflix does not provide a stable public player API. Official tracks can only
be used when Firefox exposes them through `HTMLMediaElement.textTracks`;
otherwise upload is required. No private Netflix API, decrypted media, DRM
material or network interception is used.

Runtime verification is still required against the current YouTube and Netflix
sites because their page-owned player interfaces and available tracks vary by
account, region, consent state and title.
