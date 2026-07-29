# LinguaLayer Firefox

A clean-room, local-first Firefox extension for language learning with YouTube and Netflix.

## Included

- YouTube subtitle tracks from official `json3` timed-text data
- Manual and automatic caption parsing with stable cue blocks
- Dual subtitles:
  - human target track where available
  - otherwise YouTube `tlang`
  - optional MyMemory fallback for the current cue
- Best-effort Netflix WebVTT adapter plus SRT/VTT upload fallback
- Transcript, track picker and target-language picker
- `A` previous, `S` repeat, `D` next and `Q` auto-pause
- Native YouTube shortcuts such as `T`, `F`, `K`, `C`, `J`, `L`, `M` remain untouched
- Clickable words, TTS, saved words and phrases
- IndexedDB library and SM-2 review scheduling
- JSON, CSV, TSV, SRT and WebVTT export
- AnkiConnect export
- German and English interface
- Shadow DOM UI, responsive layout, light/dark support
- Runtime diagnostics without URLs, tokens, signatures or subtitle text
- No telemetry and no account requirement

## Install

```bash
cd /Users/noah/Leben/Uni/lingualayer-firefox
npm install
npm run check
npm run lint
npm test
npm run dev
```

`npm run dev` opens a separate Firefox profile with the extension installed temporarily.

## Reality check

YouTube and Netflix use private, changeable page APIs. The parsers and state machines are tested locally, but real platform tests remain necessary, especially for Netflix.
