# LinguaLayer Architecture

## Grenzen

LinguaLayer ist eine unabhängige Clean-Room-Implementierung. Es gibt keine
Telemetrie, keine DRM-Umgehung, keine EME-/CDM-Manipulation, keine Audio- oder
Videoentschlüsselung und keine Aufzeichnung geschützter Medien. Caption-URLs,
Signaturen, Cookies, Tokens und Proof-Werte bleiben transient und erscheinen
nie in Diagnose oder Speicherung.

## Gemeinsames Modell

`lib/platform.js` stellt das neutrale Modell und die gemeinsamen Controller:

- `PlatformAdapter`: Adaptervertrag und Plattformzustand;
- `TrackController`: Source-Auswahl und Target-Priorität;
- `CueStore`: getrennte Source-/Target-Cues, Generation und Alignment;
- `TranslationController`: in `lib/translation.js`; Targetjobs, Cache,
  Parallelitätsgrenze, Priorisierung und Abort;
- `PlayerController`: Cue-Navigation, bestätigter Seek und Overlay-Anker;
- `TranscriptController`: aktiver Cue und eigener Scrollzustand;
- `DictionaryController`: Übersetzung, TTS und Speicherung;
- `SavedItemsRepository`: zentraler lokaler Speicher;
- `ExportController`: JSON/Tabellen/SRT/WebVTT;
- `ReviewSRSController`: SM-2-Wiederholungszustand.

Ein `Track` trägt ID, Plattform, Sprache, Label, Rolle, Art,
Übersetzbarkeit und Medienreferenz. Ein `Cue` trägt stabile ID, Source-Track,
Index, Start/Ende, Original, Übersetzung, Transliteration und optionale
Tokenannotationen. Source und Target werden nie als derselbe veränderliche
Cue-Satz behandelt.

## YouTube

Der deklarative MAIN-World-Adapter liest nur die page-eigenen Playermethoden,
Trackoptionen und Player Response. Track-URLs bleiben dort in einer Map.

Source:

1. isoliertes Content Script wählt Source und Generation;
2. MAIN World baut aus der echten Source-`baseUrl` die JSON3-URL;
3. MAIN World lädt zuerst;
4. der Background lädt bei Bedarf exakt dieselbe URL;
5. isoliertes Script parst und speichert Source-Cues.

Target:

1. menschliche Spur in der Zielsprache;
2. `tlang` auf der echten Source-URL;
3. optionaler Providerjob.

Der normale YouTube-CC-Zustand steuert Sichtbarkeit und Auto-Pause. Cues
bleiben bei CC aus im Speicher. Native Captions werden nur bei sichtbarem
LinguaLayer-Source-Cue verborgen.

Das Panel reserviert Platz mit
`html.lingualayer-panel-open` und
`--lingualayer-panel-width`. Der Overlay-Shadow-Host ist ein Kind des echten
Players. Fullscreen reserviert keinen Panelplatz.

## Netflix

`NetflixAdapter` ist getrennt von YouTube. Er unterstützt normale
`/watch/<id>`-Seiten und verwendet ausschließlich `HTMLMediaElement`,
zugängliche `TextTrack`-/`VTTCue`-Daten und optionale Datei-Uploads.
Audio-/Texttrack- und Episodenwechsel werden durch Snapshots erkannt.
Segmentierte Browser-Cue-Fenster werden dedupliziert und inkrementell
zusammengeführt.

Netflix hat keine stabile öffentliche Player-/Texttrack-API. Wenn Firefox
keine offizielle Textspur als `TextTrack` offenlegt, meldet der Adapter
`PRIVATE_API_UNAVAILABLE` und bietet SRT/WebVTT/TTML-Upload an. Manifest-URLs,
Lizenzrequests und DRM-Material werden weder gelesen noch verändert.

## Generic HTML5

`GenericHtml5VideoAdapter` wählt das größte sichtbare Video, verwendet native
`TextTrack`-Cues und steuert das `HTMLVideoElement` für Seek, Pause und Rate.
Ohne zugängliche Textspur bleibt Datei-Upload verfügbar. DOM-Untertitelfragmente
werden nicht als dauerhaftes Transkript rekonstruiert.

## Local Media

`workspace.html` lädt Video ausschließlich per `URL.createObjectURL`.
Videodaten verlassen den Tab nicht. Source und Target können separat als
SRT, WebVTT oder TTML geladen werden. Ein expliziter Übersetzen-Befehl sendet
nur Cue-Text an den konfigurierten Provider. Dual-Captions, Transkript,
A/S/D/Q/W, Rate, Wörterbuch, TTS, Speicherung und Export laufen lokal.

## Reader

Text wird eingefügt, als lokale Textdatei geladen oder nach einer bewussten
Popup-Aktion aus der aktuellen Auswahl übernommen. Die Auswahl liegt nur bis
zum Öffnen des Workspaces in einem transienten Background-Wert. Reader-Wörter
sind anklickbar; Übersetzung, TTS, Kontextspeicherung und SRS verwenden
dieselben Controller.

## Speicherung und Netzwerk

Saved Items liegen zentral in `browser.storage.local` und sind deshalb über
YouTube, Netflix, Generic, Local und Reader gemeinsam sichtbar. Sie enthalten
Wort/Phrase, optionale Übersetzung/Transliteration, Kontext, Tags,
Lernstatus und SM-2-Felder.

Netzwerkzugriffe:

- YouTube-Captions: plattformeigene `api/timedtext`-URL;
- Übersetzung: nur wenn in Einstellungen aktiviert; `tlang` bleibt primär;
- AnkiConnect: nur nach Nutzerbefehl an `127.0.0.1:8765`;
- keine Telemetrie oder Analytics.

Der eingebaute Google-Web-Provider ist optional und in einer Provider-Map
gekapselt. Er ist keine notwendige Caption-Primärarchitektur und kann durch
einen anderen explizit konfigurierten Provider ersetzt werden.
