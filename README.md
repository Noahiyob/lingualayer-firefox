# LinguaLayer for Firefox

LinguaLayer is a small clean-room YouTube subtitle runtime for Firefox. It loads
first-party caption tracks in YouTube's page context, renders separate source
and translated display phrases, and provides a synchronized learning panel.
There is no telemetry and no access to DRM, decrypted audio, or decrypted
video.

The caption core has been verified manually with English and German ASR source
tracks and German and French YouTube translation targets. Current YouTube
behavior still requires a real Firefox acceptance run after UI changes.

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

The manifest loads only six files in `src/minimal/`:

- `page.js`: current YouTube player discovery and first-party caption fetches;
- `youtube-parser.js`: JSON3 parsing, display-phrase grouping and cue lookup;
- `content.js`: nonce channel, video timing, shortcuts and UI coordination;
- `ui.js`: player-bound captions, panel, tabs and menus;
- `storage.js`: direct local phrase/settings persistence and JSON/CSV output;
- `youtube.css`: reversible YouTube layout reservation and presentation.

Runtime details, the cleanup inventory and the Firefox test procedure are in
[`docs/MINIMAL_YOUTUBE_RUNTIME.md`](docs/MINIMAL_YOUTUBE_RUNTIME.md).
