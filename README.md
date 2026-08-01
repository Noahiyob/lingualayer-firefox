# LinguaLayer for Firefox

LinguaLayer is a clean-room YouTube and Netflix subtitle runtime for Firefox.
It loads first-party caption tracks in each site's page context, renders
separate source and human target subtitles, and provides a synchronized local
learning panel. There is no telemetry and no access to DRM, decrypted audio or
decrypted video.

The YouTube caption core has been verified manually with English and German ASR
source tracks and German and French translation targets. Netflix uses its
internal player API and signed WebVTT resources from the first-party manifest;
current site behavior still requires a real logged-in Firefox acceptance run.

## Development

Requirements: Node.js 20+ and Firefox 142+.

```sh
npm install
npm run check
npm run lint
npm test
npm run build
```

Start an interactive Firefox profile with:

```sh
npm run dev
```

## Runtime

The YouTube path remains the six files in `src/minimal/`:

- `page.js`: current YouTube player discovery and first-party caption fetches;
- `youtube-parser.js`: JSON3 parsing, display-phrase grouping and cue lookup;
- `content.js`: nonce channel, video timing, shortcuts and UI coordination;
- `ui.js`: player-bound captions, panel, tabs and menus;
- `storage.js`: direct local phrase/settings persistence and JSON/CSV output;
- `youtube.css`: reversible YouTube layout reservation and presentation.

The independent Netflix path in `src/netflix/` consists of:

- `core.js`: manifest normalization, WebVTT parsing, track matching and human
  target alignment;
- `page.js`: early manifest interception, signed caption fetches and exclusive
  control through Netflix's internal `videoPlayer` API;
- `content.js`: episode lifecycle, synchronized timing, shortcuts and reuse of
  the existing LinguaLayer UI;
- `storage.js`: Netflix episode/track-aware local phrases and exports;
- `providers.js`: an explicit provider boundary; Netflix invokes translation
  only when a translation provider has been registered, while NLP, ASR,
  dictionary and TTS remain unused;
- `netflix.css`: reversible Netflix layout and native-caption fallback rules.

Runtime details, the cleanup inventory and the Firefox test procedure are in
[`docs/MINIMAL_YOUTUBE_RUNTIME.md`](docs/MINIMAL_YOUTUBE_RUNTIME.md).
