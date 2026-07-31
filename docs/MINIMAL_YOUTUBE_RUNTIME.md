# Minimal YouTube Runtime

## Aktiver Pfad

Das Manifest referenziert nur:

- `src/minimal/content.js`
- `src/minimal/page.js`
- `src/minimal/youtube-parser.js`
- `src/minimal/storage.js`
- `src/minimal/ui.js`
- `src/minimal/youtube.css`

`content.js` laeuft isoliert nur im Top-Frame einer YouTube-Watch-Seite. Es
erzeugt eine Nonce, injiziert Parser und `page.js` und akzeptiert nur
`window.postMessage`-Nachrichten mit derselben Nonce. Caption-URLs, Signaturen
und Proof-Werte werden nicht in das isolierte Script uebertragen.

`page.js` prueft alle 500 ms den aktuellen Player und liest immer die aktuelle
Player-Response. Bei einer neuen Video-ID wird die Generation einmal erhoeht
und ein laufender Request abgebrochen. Source wird aus der aktuellen Track-
`baseUrl` mit `fmt=json3` geladen. Target verwendet zuerst eine menschliche
nicht-ASR-Spur und danach dieselbe aktuelle Source-Ressource mit `tlang`.

Ein `pot` wird nur passiv aus aktuellen Resource-Timing-Eintraegen fuer
dasselbe Video gelesen, bleibt im Page-Speicher und wird nie uebertragen. Ein
Provider ist in dieser Minimalfassung nicht aktiviert; ein Targetfehler endet
mit einem konkreten Fehlercode, ohne Source-Cues zu loeschen.

Die Roh-Cues bleiben unveraendert. `youtube-parser.js` gruppiert nur die
Source-Cues nach Dauer, Textlaenge und Wortzahl. Anschliessend ordnet die
Darstellungsschicht jeden Target-Cue genau einer Source-Gruppe anhand der
groessten zeitlichen Ueberlappung mit 250 ms Toleranz zu. Nur diese gepaarten
`displayCues` werden angezeigt, navigiert, automatisch pausiert und gespeichert.
Phrasen sowie getrennte Source-/Target-Schriftgroessen liegen direkt in
`browser.storage.local`.

YouTubes CC-Zustand bleibt die Steuerquelle. Die native visuelle Caption-Ausgabe
wird nur waehrend eines tatsaechlich sichtbaren LinguaLayer-Cues verborgen. Bei
CC aus, fehlender Source, Fehler oder ausgeblendetem Overlay erscheint sie sofort
wieder als Fallback.

## Reachability-Inventar vor dem Legacy-Cleanup

Die Pruefung erfolgte anhand von `src/manifest.json`, allen Scripts in
`package.json`, direkten Script-/Import-Referenzen, `scripts/build.mjs` und
allen Tests. `scripts/build.mjs` kopiert den Inhalt von `src`, fuegt aber keine
Laufzeitreferenzen hinzu.

Aktiv und zu behalten:

- `src/manifest.json`: einziger Extension-Einstiegspunkt.
- `src/_locales/de/messages.json` und `src/_locales/en/messages.json`: durch
  `default_locale` und die `__MSG_*__`-Manifestwerte erreichbar.
- `src/minimal/content.js`, `page.js`, `youtube-parser.js`, `ui.js` und
  `youtube.css`: vollstaendige aktive YouTube-Runtime.
- `src/minimal/storage.js`: kleine direkte Hilfsdatei fuer
  `browser.storage.local`, Einstellungen und lokale Exporte.
- `scripts/build.mjs` und `scripts/check.mjs`: aktive npm-Scripts.
- `tests/minimal-youtube.test.js`: Verhaltenstests des aktiven Codes.
- `README.md`, `PRIVACY.md` und dieses Dokument: aktuelle Produkt-, Datenschutz-
  und Runtime-Dokumentation.

Explizit als Legacy identifizierte und anschliessend geloeschte Dateien:

- Alte Root-Runtime: `src/background.js`, `src/content.js`,
  `src/extension.css`, `src/main-adapter.js`.
- Alte Produktoberflaechen: `src/options.html`, `src/options.js`,
  `src/popup.html`, `src/popup.js`, `src/workspace.css`, `src/workspace.html`,
  `src/workspace.js`.
- Komplettes altes `src/lib`-System: `adapters.js`, `caption-fetch.js`,
  `core.js`, `docking.js`, `i18n.js`, `parsers.js`, `platform.js`,
  `player-controller.js`, `player-state.js`, `storage.js`, `translation.js` und
  `youtube-runtime.js`. Diese Dateien sind nur untereinander oder aus den
  Legacy-Tests erreichbar; das Manifest und die aktiven npm-Scripts laden sie
  nicht.
- Legacy-Tests: alle Dateien in `tests` ausser
  `tests/minimal-youtube.test.js`. Sie laden ausschliesslich die oben genannten
  Legacy-Module direkt per `vm`.
- Veraltete Dokumentation: `docs/ARCHITECTURE.md`,
  `docs/CURRENT_RUNTIME_DIAGNOSIS.md`, `docs/MANUAL_PLATFORM_RUNTIME_TEST.md`
  und `docs/MANUAL_YOUTUBE_RUNTIME_TEST.md`. Sie beschreiben die zu loeschende
  Multi-Plattform-, Bridge- und State-Machine-Runtime.

Buildartefakte unter `dist` sind reproduzierbar und durch `.gitignore`
ausgeschlossen. Der Abschluss-Build erzeugt sie frisch aus dem bereinigten
`src`.

## Manueller Firefox-Test

1. `npm run dev` starten und das temporaere Firefox-Profil verwenden.
2. `https://www.youtube.com/watch?v=vvlhIv_nMwg` direkt laden.
3. YouTube-CC einschalten, Einstellungen oeffnen und die deutsche ASR-Spur
   auswaehlen.
4. Warten, bis der Status `Original bereit` meldet. Im Transkript muessen mehr
   als null deutsche Cues erscheinen und die obere Videozeile muss Deutsch
   anzeigen.
5. Als Target `Francais` auswaehlen. Nach erfolgreichem menschlichen Track
   oder `tlang=fr` muss der Status beide Spuren als bereit melden.
6. Stichprobenartig pruefen, dass die untere Zeile und die zweite
   Transkriptzeile tatsaechlich Franzoesisch enthalten.
7. Pruefen, dass kurze Rohfragmente zu lesbaren Satzteilen gruppiert sind, ohne
   Gruppen ueber etwa 6,5 Sekunden, 90 Zeichen oder 16 Woerter zu erzeugen.
8. Im Normalmodus pruefen: Panelober- und -unterkante entsprechen exakt dem
   sichtbaren Player; Empfehlungen beginnen darunter und kein Videoteil wird
   verdeckt.
9. Kinomodus aktivieren. Der Player muss links den verbleibenden 16:9-Bereich
   verwenden; das Panel bleibt rechts exakt playerhoch. Es darf keine grosse
   alte schwarze Restflaeche entstehen.
10. Panel schliessen: YouTubes native Breite und Empfehlungen muessen sofort
    zurueckkehren. Mit dem kleinen `LL`-Button wieder oeffnen und dreimal
    wiederholen.
11. Fullscreen aktivieren: Panel und Platzreservierung verschwinden, beide
    Untertitelzeilen bleiben sichtbar. Beim Verlassen wird der offene
    Panelzustand wiederhergestellt.
12. Zweimal nacheinander D druecken und pruefen, dass zwei unterschiedliche
    folgende Display-Cues angesprungen und abgespielt werden. S muss denselben
    Satzteil ab Start wiederholen, A den vorherigen starten.
13. Q aktivieren und kontrollieren, dass das Video einmal am Ende des
    Display-Cues pausiert.
14. Die Tabs Untertitel, Woerter und Gespeichert pruefen. Die Wortliste muss
    eindeutige normalisierte Woerter mit ihrer Videohaeufigkeit zeigen.
15. Eine Phrase ueber den Stern speichern. Sternstatus, Original, Target,
    Videotitel und Startzeit im Gespeichert-Tab pruefen; Seite neu laden und
    Persistenz kontrollieren.
16. Das Drei-Punkte-Menue testen: Original, Target und beide Zeilen kopieren,
    ausserhalb klicken sowie Escape zum Schliessen verwenden und die Phrase
    wieder entfernen.
17. Je einen JSON- und CSV-Export erzeugen und kontrollieren, dass nur lokal
    gespeicherte Phrasen enthalten sind.
18. Original- und Targetgroesse mit den Minus-/Plus-Schaltern getrennt aendern.
    `+`, `=` und `-` ausserhalb von Eingabefeldern muessen die Originalgroesse
    ebenfalls in 2-px-Schritten aendern. Nach einem Reload muessen beide Werte
    erhalten bleiben.
19. CC ausschalten: Overlay und Auto-Pause muessen inaktiv sein und YouTubes
    native Captions wieder erscheinen. CC wieder einschalten: vorhandene Cues
    muessen ohne Neuladen erscheinen; native Captions duerfen nur waehrend einer
    tatsaechlich sichtbaren LinguaLayer-Zeile verborgen sein.
20. Per YouTube-Link zu einem zweiten Watch-Video wechseln und danach
    zurueckkehren. Cues der alten Generation duerfen nie im neuen Video
    erscheinen.

Automatische Parser- und Zustandspruefungen sind kein Beweis fuer aktuelle
YouTube-Antworten, Accountvarianten, `pot`-Anforderungen oder Firefox-
Compositing.
