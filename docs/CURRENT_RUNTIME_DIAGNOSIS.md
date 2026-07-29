# Current Runtime Diagnosis

Stand vor der Reparatur auf dem aktuell ausgecheckten Clean-Rebuild-Branch.
Diese Diagnose basiert auf dem gelesenen Repository und dem vom Nutzer
beobachteten Firefox-Verhalten am Video `vvlhIv_nMwg`. Sie verwendet keine
Dateien oder Implementierungen anderer Branches.

## Ausgangslage

Die vorhandene Implementierung besteht aus einem isolierten Content Script
(`content.js`), einem deklarativen MAIN-World-Adapter (`main-adapter.js`) und
einem Background-Fallback (`background.js`). YouTube-Track-URLs bleiben im
MAIN-World-Adapter in einer `Map` und werden nicht in der Diagnose ausgegeben.
Die bestehenden 32 Tests sowie `check` und `lint` liefen vor der Änderung
erfolgreich. Sie bilden die unten beschriebenen Runtime-Pfade jedoch nicht
vollständig ab.

## Tatsächliche Datenflüsse vor der Reparatur

1. **Player und Tracks:** `main-adapter.js` sucht `#movie_player`, liest
   `getPlayerResponse()`, `getOption("captions", "tracklist")` sowie den
   aktiven Caption-Track und sendet alle 1,5 Sekunden einen Snapshot.
2. **Source-Fetch:** `content.js` ruft `fetchCueSet(sourceTrack.id)` auf. Der
   MAIN-World-Adapter nimmt die dort gespeicherte echte `baseUrl`, setzt
   `fmt=json3` und führt `fetch(..., credentials: "include")` aus.
3. **Target-Fetch:** Ein menschlicher Track wird separat geladen. Für
   YouTube-Autoübersetzung ruft `content.js`
   `fetchCueSet(sourceTrack.id, targetTrack.tlang)` auf. Damit wird trotz der
   synthetischen UI-ID des Target-Rollenobjekts die echte Source-Track-ID
   verwendet.
4. **Fallback:** Scheitert der MAIN-World-Fetch, sendet er die bereits
   vollständig gebaute Request-URL transient als `fallbackUrl` zurück. Das
   Content Script reicht exakt diesen Wert an `background.js` weiter.
5. **Speicherung:** `sourceCues`, `targetCues` und `alignedTranslations`
   existieren getrennt. Der Fehlerpfad und Netflix-/Upload-Pfade vermischen die
   Rollen aber wieder, indem sie beide Cue-Sätze auf `uploadedCues` oder
   `sourceCues` setzen.
6. **Rendering:** Das Overlay erzeugt zwei DOM-Zeilen. Die zweite Zeile enthält
   bei fehlendem Target lediglich den Platzhalter
   "Übersetzung nicht verfügbar". Das Transkript zeigt Target-Text nur, wenn
   Alignment-Text vorhanden ist oder Source- und Targetsprache gleich sind.
7. **Navigation:** A/S/D bestimmen im Content Script einen Index und senden
   eine unbestätigte `seek`-Nachricht. Q ändert ausschließlich lokalen Zustand.
8. **CC:** MAIN World ermittelt den nativen CC-Zustand. CC aus behält Cues,
   blendet Overlay und Transkripttext aus und deaktiviert Auto-Pause.
9. **Werbung/SPA:** Werbung wird über `ad-showing` unterdrückt. SPA-Snapshots
   ersetzen den Kontext anhand der Video-ID. Laufende asynchrone Jobs besitzen
   aber weder Generation noch Abort-Schutz.

## Bestätigte Ursachen

### Target-Fetch und Fehlerverlust

- Die **konkrete serverseitige Ursache** des beobachteten englischen
  Target-Fehlers ist mit dem bestehenden Code nicht feststellbar:
  `main-adapter.js` reduziert jeden HTTP-Status und jeden Transportfehler auf
  `PAGE_FETCH_FAILED`; `background.js` reduziert jeden Nicht-2xx-Status auf
  `HTTP_FAILED` und sonstige Fehler auf `FETCH_FAILED`.
- Anschließend verschluckt der innere `catch` in `content.js/loadTrack()` den
  Target-Fehler vollständig und setzt nur `targetCues = []`. Der Source-Status
  wird danach als `fetchStatus: "success"` und `errorCode: ""` ausgegeben.
- Der Provider-Modus ist nicht implementiert. Sein kompletter Target-Pfad
  besteht aus `targetCues = []`.
- Ein beobachteter Proof-/`pot`-Wert wird **nirgendwo erfasst oder
  wiederverwendet**. Es gibt auch keine Bindung eines solchen Werts an eine
  Video-ID.
- MAIN World und Background verwenden im vorhandenen Fallback-Pfad **dieselbe
  URL**: MAIN World baut sie einmal und gibt genau diesen transienten Wert
  zurück. Der Background konstruiert keine zweite URL. Bei `TRACK_GONE` gibt es
  allerdings gar keine Fallback-URL.
- Source kann erfolgreich sein, während Target scheitert, weil es zwei
  getrennte HTTP-Aufrufe sind. Der zweite Aufruf enthält zusätzlich `tlang`.
  Der aktuelle Code setzt weder explizit `c=WEB`, noch unterscheidet er 403,
  429, leere Antworten, ungültiges JSON oder fehlende Cues. Er verwendet weder
  Timeout/Abort noch begrenzte Wiederholungen.
- **Hypothese, nicht bestätigte Tatsache:** Der aktuelle YouTube-Server kann
  für den `tlang`-Aufruf einen zusätzlichen, an das Video gebundenen
  Proof-Parameter oder einen bestimmten Clientkontext verlangen. Ebenso
  möglich sind 403, Rate-Limit, leere Antwort oder geändertes Antwortformat.
  Diese Varianten müssen zunächst durch sichere Statusfelder unterschieden
  werden; URL, Signatur und Proof-Wert dürfen dabei nie ausgegeben werden.

### Falsches `ready`

`main-adapter.js` setzt den Adapterzustand allein wegen vorhandener Tracks auf
`ready`. `stateText()` gibt bei null Cues diesen Adapterzustand aus. `ready` ist
damit kein Cue-Erfolg und kann gleichzeitig mit "Noch keine Untertitel
geladen" erscheinen. Source- und Targetstatus besitzen nur die gemeinsame
Felder `fetchStatus`, `cueCount` und `errorCode`.

### A/S/D gegenüber Q

Q funktioniert, weil es nur `autoPauseEnabled` im Content Script umschaltet.
A/S/D benötigen zusätzlich die Bridge und den Player:

- Der Request hat keine `seekRequestId` und erwartet keine Antwort.
- MAIN World verwendet nicht `player.seekTo(seconds, true)`, sondern setzt nur
  `currentTime` auf dem ersten Treffer von `#movie_player video, video`.
- Erfolg oder Fehler werden nie bestätigt.
- Bei `activeIndex === -1` wird stets Cue 0 als Ausgangspunkt verwendet, nicht
  der Cue nahe der aktuellen Wiedergabezeit.
- Ein Seek setzt Auto-Pause und Cue-Synchronisation nicht synchron im
  auslösenden Pfad zurück.

Damit beweist ein funktionierendes Q nur den Keyboard-Listener, nicht den
Seek-Pfad.

### Layout und schwarze Flächen

`docking.js` entscheidet ausschließlich anhand `window.innerWidth` und einer
harten Grenze von 900 px. Es misst weder Watch-Container noch Playerbereich
oder Header. Im Dockingfall berechnet es
`availableWidth = viewportWidth - panelWidth` und schreibt diese Breite sowie
eine daraus berechnete Höhe gleichzeitig mit `!important` auf Spalten,
Player-Container, `ytd-player`, API-Element und `#movie_player`. Zusätzlich
werden Secondary-Spalte, Watch-Padding und YouTubes Breitenvariable verändert.

Diese Werte ignorieren YouTubes eigene Ränder, Header, Watch-Spalten und
Theatercontainer. Dadurch können äußerer Container und innerer Player
unterschiedliche Geometrien behalten: Das Video wird zu klein, während ein
alter großer schwarzer Container bestehen bleibt, oder die erzwungenen Maße
laufen über den tatsächlich verfügbaren Bereich hinaus. Die Dock-Signatur
enthält außerdem weder Theatermodus noch gemessene DOM-Geometrie; ein
Moduswechsel bei unveränderter Fensterbreite muss deshalb nicht neu angewendet
werden.

### AP und Untertitelposition

AP und Untertitel sind `position: fixed` im seitenweiten Shadow Host. Ihre
Koordinaten werden aus einem gelegentlich gelesenen Player-Rechteck in
CSS-Variablen kopiert. Eine Aktualisierung erfolgt bei Rendering, Resize und
bestimmten Dockingwechseln, aber nicht zuverlässig bei Scroll, Theaterwechsel,
Player-Neuinitialisierung, Miniplayer- oder Werbeübergang. Deshalb können sie
relativ zum Viewport an alten Koordinaten stehen. Sie sind nicht Teil eines
absolut positionierten Containers innerhalb des echten Players.

## Fehlende sichere Diagnosefelder

Die bestehende Allowlist lässt nur elf grobe Felder zu. Zur Verifikation der
Hypothesen fehlen insbesondere:

- Generation, gekürzte Track-IDs und getrennte Source-/Targetsprachen;
- MAIN-World- und Fallbackstatus, HTTP-Status, Bodygröße und Parse-Status;
- differenzierte Fehlercodes wie `HTTP_403`, `HTTP_429`, `EMPTY_BODY`,
  `INVALID_JSON`, `NO_CUES`, `TIMEOUT`, `ABORTED` und `STALE_REQUEST`;
- ein reines Boolean `potAvailable`, niemals der Wert selbst;
- gemessene Watch-/Player-/Panelgrößen und Dockmodus;
- Seek-Request-ID, Zielzeit, Bestätigung und konkreter Fehlercode;
- Werbe-, CC-, Theater- und Fullscreenzustand.

Caption-URLs, Signaturen, Proof-Werte, Tokens, Cookies, Untertiteltexte und
persönliche IDs dürfen weiterhin weder Diagnose noch Persistenz erreichen.

## Lücken der bestehenden Tests

- Kein Test führt Source- und Target-Fetch über MAIN World und Background aus.
- Kein Test prüft HTTP 403/429, leeren Body, Größenlimit, ungültiges JSON,
  Timeout, Abort, Stale-Generation oder dieselbe Fallback-URL.
- Kein Test führt einen Provider-Targetjob, Parallelitätsbegrenzung,
  Priorisierung, Cache oder Sprachwechsel-Race aus.
- Die Dual-Caption-Tests prüfen Auswahl und Alignment, aber kein sichtbares
  Rendering und keinen unabhängigen Fehlerzustand.
- Die Seek-Tests prüfen nur die Key-Zuordnung; sie verändern keinen Fake-Player
  und prüfen keine Bridge-Antwort oder HTMLVideo-Fallback.
- Die Layouttests spiegeln die problematische Implementierung wider: Sie
  erwarten erzwungene Breite/Höhe auf vielen internen Knoten und speisen nur
  `window.innerWidth`, keine realen Containermaße.
- Kein Test simuliert Theaterwechsel bei gleicher Fensterbreite,
  SPA-Playerersatz, Werbung mit Cache-Wiederaufnahme oder Fullscreen-Restore.
- Der Overlaytest liest lediglich ein Rechteck. Er prüft nicht, ob Overlay und
  AP tatsächlich innerhalb eines playerrelativen Containers liegen.
- Der Panel-Scrolltest testet die Hilfsfunktion isoliert, nicht den
  Transkript-Renderpfad.

## Implementierungsstatus

### Bestätigte ursprüngliche Ursache

Die codebestätigte Ursache der irreführenden Meldung und der fehlenden zweiten
Zeile war eine Kette aus drei Fehlern:

1. MAIN World reduzierte HTTP- und Transportfehler auf
   `PAGE_FETCH_FAILED`; der Background reduzierte weiter auf `HTTP_FAILED` oder
   `FETCH_FAILED`.
2. `content.js/loadTrack()` fing jeden Targetfehler ohne Auswertung ab, setzte
   `targetCues = []` und meldete anschließend allein wegen erfolgreicher
   Source-Cues den gemeinsamen Fetch als erfolgreich.
3. Nach einem gescheiterten `tlang` gab es keinen funktionierenden
   Providerpfad; der Providerzweig setzte ebenfalls nur ein leeres Array.

Damit konnte der beobachtete Lauf keine englischen Cues erzeugen und zugleich
keinen konkreten Grund nennen. **Nicht nachträglich beweisbar** ist, ob der
damalige YouTube-Aufruf konkret mit 403, 429, leerem Body, Transportfehler,
ungültigem JSON oder fehlendem Proof-Kontext antwortete. Der alte Code hat
diese Information unwiederbringlich verworfen. Ein fehlender `pot` bleibt
daher eine damalige Hypothese und wird nicht als bestätigte Root Cause
ausgegeben.

### Tatsächlich implementierte Lösung

- Source und Target besitzen getrennte Tracks, Cue-Sätze, Fetch-/HTTP-/Parse-
  und Fehlerzustände. Ein Targetfehler verändert erfolgreiche Source-Cues
  nicht.
- Die Target-Priorität ist ausführbar: menschlicher Track, YouTube-`tlang`,
  konfigurierter Provider.
- `tlang` verwendet ausschließlich die aktuelle echte Source-Track-ID und
  deren `baseUrl`. Die URL behält signierte Parameter, erhält `fmt=json3`,
  `tlang` und bei Bedarf `c=WEB`.
- Ein in der Track-URL oder in
  `serviceIntegrityDimensions.poToken` beobachteter Proof-Wert bleibt nur im
  MAIN-World-Speicher, ist an dieselbe Video-ID gebunden und wird nie
  exportiert oder persistiert.
- MAIN World versucht zuerst. Der Background erhält für höchstens zwei weitere
  begrenzte Versuche exakt dieselbe bereits validierte URL. Jeder Versuch hat
  Timeout und Abort-/Stale-Schutz.
- `HTTP_403`, `HTTP_429`, `HTTP_OTHER`, `EMPTY_BODY`,
  `RESPONSE_TOO_LARGE`, `INVALID_JSON`, `NO_CUES`, `STALE_REQUEST`,
  `URL_REJECTED`, `ABORTED`, `TIMEOUT` und
  `MAIN_WORLD_UNAVAILABLE` bleiben unterscheidbar.
- Providerjobs laufen höchstens dreifach parallel, cachen nach Source-Sprache,
  Zielsprache und normalisiertem Text, priorisieren aktuelle/kommende Cues und
  übernehmen exakt die Source-Zeiten. Generation und Abort verhindern
  Antworten einer alten Sprache oder Episode.
- `ready` ist kein Track-Snapshottext mehr. Die UI meldet erst bei
  `sourceCueCount > 0` Source-Bereitschaft und bei `targetCueCount > 0` einen
  echten Dualzustand.
- A/S/D senden bestätigte Seek-Requests mit eigener ID. MAIN World verwendet
  zuerst `player.seekTo(seconds, true)`, dann
  `HTMLVideoElement.currentTime`. Der Ausgangsindex wird bei fehlendem aktiven
  Cue aus der aktuellen Zeit bestimmt.
- Panel-Docking basiert auf gemessener Watch-Breite und beginnt ab 700 px.
  Nur eine Root-Klasse und eine Breitenvariable reservieren Platz; keine
  internen Playerhöhen oder Transformationen werden gesetzt. Unter 700 px
  wird das Panel zum Overlay.
- Dual-Captions und AP liegen in einem eigenen absoluten Shadow Host am echten
  Player. Bei generischem HTML5 wird dessen Position innerhalb des
  Ankercontainers vermessen. Scrollen ändert die playerrelative Position
  nicht.
- Werbephasen unterdrücken Overlay und Auto-Pause, behalten aber Caches.
  Video-/Episodenwechsel erhöhen die Generation und verwerfen alte Jobs.

### Verbleibende Grenzen

- YouTube besitzt keine stabile öffentliche Caption- oder Player-API. Ob der
  aktuelle Firefox-/Account-/Region-Lauf für `vvlhIv_nMwg` MAIN World,
  Background oder Provider benötigt, kann nur im echten Browser festgestellt
  werden.
- Der optionale Google-Web-Provider ist austauschbar gekapselt, aber
  inoffiziell. Er kann Rate-Limits oder Änderungen erfahren und ist nicht die
  Primärquelle.
- Netflix stellt keine stabile öffentliche Player-/Texttrack-API bereit.
  LinguaLayer verwendet ausschließlich vom Browser zugängliche offizielle
  `TextTrack`-Cues und sammelt segmentierte Fenster inkrementell. Sind sie
  nicht zugänglich, ist Source-/Target-SRT, WebVTT oder TTML erforderlich.
- Es gibt keine DRM-Umgehung, keine EME-/CDM-Manipulation, keine Audio- oder
  Videoentschlüsselung und keine Aufzeichnung geschützter Medien.
- Generic HTML5 ist Best Effort. Ohne zugängliche `TextTrack`-Cues ist ein
  Datei-Upload nötig; sichtbare DOM-Fragmente werden nicht zu einem Transkript
  rekonstruiert.
- Transliteration ist im neutralen Modell und in Speicherung/Export
  vorgesehen, benötigt derzeit aber einen dafür geeigneten konfigurierten
  Provider.
- APKG wird nicht erzeugt; JSON, CSV, TSV, SRT, WebVTT und AnkiConnect sind
  implementiert.

### Nur real in Firefox verifizierbar

- die konkrete aktuelle `tlang`-Antwort und ein gegebenenfalls benötigter
  Proof-/Clientkontext;
- visuelle YouTube-Geometrie bei 1218/1370 px, aktuelle DOM-Varianten,
  Kino, Fullscreen, Miniplayer und Anzeigenübergänge;
- aktueller nativer CC-Zustand und `getOption`-/`seekTo`-Verhalten;
- Netflix-TextTrack-Verfügbarkeit je Account, Titel, Region und Werbetarif;
- Fullscreen-Compositing fremder Player sowie tatsächliche Provider- und
  AnkiConnect-Erreichbarkeit.

Automatisierte Tests beweisen die Zustandsmaschinen, Parser, URL-Konstruktion,
Fallbackklassifikation, Race-Abbrüche, Layoutberechnung und Fake-Player-Seeks.
Sie werden ausdrücklich nicht als Beweis für einen erfolgreichen Live-Lauf
auf YouTube oder Netflix ausgegeben.

## Abschlussvalidierung

Auf dem finalen Arbeitsstand wurden ausgeführt:

- `npm install`: Lockfile und Installation konsistent;
- `npm run check`: Struktur- und Privacy-Prüfung erfolgreich;
- `npm run lint`: ESLint und `web-ext lint` mit 0 Fehlern, 0 Hinweisen und
  0 Warnungen;
- `npm test`: 78 ausführende Funktions-/Zustandstests, 78 erfolgreich;
- `npm run build`: `dist/lingualayer-1.0.0.zip` mit ausschließlich
  29 Runtime-Dateien erzeugt;
- `npm audit --omit=dev`: 0 bekannte Schwachstellen;
- `git diff --check`: erfolgreich.

`npm install` meldet separat zwölf hohe Hinweise im vollständigen
Entwicklungs-Abhängigkeitsbaum. Diese liegen nicht im ausgelieferten
Produktionsbaum; deshalb ist das ausdrücklich verlangte
`npm audit --omit=dev` sauber. Es wurde kein `audit fix --force` ausgeführt.

Diese Arbeitsumgebung stellt keine interaktive Firefox-Steuerung für die
visuelle Abnahme bereit. Die offenen Live-Punkte sind deshalb nicht als
bestätigt markiert und werden in `MANUAL_YOUTUBE_RUNTIME_TEST.md` sowie
`MANUAL_PLATFORM_RUNTIME_TEST.md` reproduzierbar geprüft.
