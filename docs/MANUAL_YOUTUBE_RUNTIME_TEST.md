# Manueller YouTube-Runtime-Test

Dieses Protokoll ist in einer echten aktuellen Firefox-Sitzung auszuführen.
Automatisierte Tests mit Fake-Playern ersetzen diese Abnahme nicht.

## Vorbereitung

1. Im Repository `npm install` und `npm run dev` ausführen.
2. Im geöffneten temporären Firefox-Profil die LinguaLayer-Einstellungen
   öffnen.
3. Für den Provider-Fallback die Online-Übersetzung bewusst aktivieren. Für
   einen reinen `tlang`-Test kann sie zunächst deaktiviert bleiben.
4. Firefox-Entwicklerwerkzeuge nur zur Sichtprüfung verwenden. Caption-URLs,
   Signaturen, Cookies, Tokens und Proof-Werte nicht kopieren oder speichern.

## Haupttest

1. `https://www.youtube.com/watch?v=vvlhIv_nMwg` direkt laden und das Ende
   einer eventuell laufenden Werbung abwarten.
2. YouTubes normalen **CC**-Schalter einschalten. Er ist die zentrale
   Ein-/Aus-Steuerung; keinen separaten LinguaLayer-CC-Zustand verwenden.
3. LinguaLayer öffnen und als Originalspur die deutsche automatisch erzeugte
   ASR-Spur wählen. Im Diagnosebereich müssen `sourceFetchStatus: "success"`,
   `sourceParseStatus: "success"` und `sourceCueCount > 0` erscheinen.
4. Als Zielsprache **English** wählen. Es darf genau ein Targetjob für Video,
   Source-Spur und Sprache laufen.
5. Diagnose beobachten. Erfolgreiches YouTube-`tlang` soll
   `targetMode: "tlang"`, `targetFetchStatus: "success"` und
   `targetCueCount > 0` liefern. Bei Fallback müssen
   `targetMainWorldStatus`, `targetFallbackStatus`, `targetHttpStatus`,
   `targetBodyBytes`, `targetParseStatus` und ein konkreter
   `targetErrorCode` den Weg erklären. `potAvailable` ist nur ein Boolean.
6. Wiedergabe starten. Im Video muss die deutsche Originalzeile als eigene
   obere Rolle sichtbar sein.
7. Darunter muss eine technisch getrennte englische Zeile sichtbar sein.
   Stichprobenartig prüfen, dass sie tatsächlich Englisch und keine Kopie der
   deutschen Source-Zeile ist. Bei komplettem Targetausfall bleibt Deutsch
   sichtbar und die zweite Rolle zeigt höchstens
   „Übersetzung nicht verfügbar“.
8. Das Panel öffnen. Bei Fensterbreiten um 1218 px und 1370 px muss es rechts
   unter dem YouTube-Header andocken, ungefähr 360 bis 430 px breit sein und
   darf den Player nicht zu einer Miniatur verkleinern.
9. Das Panel wieder schließen. Root-Klasse und Breitenvariable müssen
   verschwinden; der native Empfehlungsbereich und die volle Playerbreite
   müssen ohne leeren Restbereich zurückkehren. Dreimal wiederholen.
10. Im Normalmodus Panel öffnen und schließen, abspielen, pausieren und im
    Transkript klicken. Ein Cue-Klick muss exakt suchen; die aktive Zeile darf
    nur den Panel-Scrollcontainer nachführen. `window.scrollY` darf sich
    dadurch nicht ändern.
11. Kinomodus einschalten und Schritt 8 bis 10 wiederholen. Es dürfen weder ein
    alter großer schwarzer Container noch ungenutzte schwarze Seitenflächen
    verbleiben.
12. Fullscreen einschalten. Das Panel muss verborgen sein und darf keinen
    Platz reservieren; beide Untertitelrollen bleiben im Player sichtbar.
    Fullscreen verlassen und prüfen, dass der vorherige Panelzustand
    wiederhergestellt ist.
13. Bei laufenden Source-Cues nacheinander **A**, **S** und **D** drücken:
    A sucht zum vorherigen, S exakt zum aktuellen und D zum nächsten Cue.
    `lastSeekStatus: "success"`, eine neue `lastSeekRequestId`,
    `lastSeekTargetMs` und ein leerer `lastSeekErrorCode` müssen die Antwort
    des echten Players bestätigen.
14. **Q** schaltet ausschließlich Auto-Pause. AP muss an einer unteren
    Playerkante sitzen, am Cue-Ende pausieren und nach A/S/D wieder korrekt
    arbeiten. Q darf das Panel nicht öffnen oder schließen.
15. Während einer Werbung müssen `isAd: true` und ein Werbe-/Wartezustand
    sichtbar werden. LinguaLayer-Untertitel und AP bleiben verborgen und
    lösen keine Pause aus. Nach der Werbung müssen dieselbe Video-ID,
    Source-Cues und Target-Cues ohne unnötigen Neuaufbau weiterverwendet
    werden.
16. Über einen normalen YouTube-Link per SPA zu einem anderen `/watch`-Video
    wechseln. `generation`, `urlVideoId` und `responseVideoId` müssen auf den
    neuen Zustand wechseln; alte Targetantworten dürfen nicht erscheinen.
    Danach per SPA zurückwechseln und Source-/Target-Auswahl erneut prüfen.
17. **Diagnose** öffnen und die Schaltfläche **Diagnose kopieren** verwenden.
    Der Export muss die unten genannten sicheren Felder enthalten. Er darf
    keine Caption-URL, Signatur, Proof-/pot-Zeichenfolge, Cookies, Tokens,
    persönliche ID oder Untertiteltexte enthalten.

## CC-Abnahme

1. Mit geladenen Source- und Target-Cues YouTubes CC ausschalten.
2. Beide Videozeilen und alle sichtbaren Transkripttexte müssen verschwinden;
   AP darf nicht auslösen. Die Cue-Zähler dürfen intern erhalten bleiben.
3. Native YouTube-Untertitel dürfen bei fehlendem LinguaLayer-Source-Cue nicht
   versteckt werden.
4. CC wieder einschalten. Source und Target müssen sofort aus dem Cache
   zurückkehren; `sourceFetchStatus` darf nicht unnötig erneut auf `loading`
   wechseln.
5. YouTubes native Shortcuts C, T, F, K, J, L, M und Leertaste prüfen. Sie
   dürfen nicht von LinguaLayer abgefangen werden.

## Erwartete Diagnosefelder

- Plattform: `contentScriptLoaded`, `bridgeLoaded`, `playerFound`,
  `urlVideoId`, `responseVideoId`, `generation`, `adapterState`, `isAd`,
  `ccEnabled`.
- Layout: `windowInnerWidth`, `dockMode`, `measuredWatchWidth`,
  `measuredPlayerWidth`, `measuredPlayerHeight`, `panelWidth`, `panelOpen`,
  `theaterMode`, `fullscreen`.
- Source: `sourceTrackId` als Kurz-Hash, `sourceLanguage`,
  `sourceFetchStatus`, `sourceHttpStatus`, `sourceBodyBytes`,
  `sourceParseStatus`, `sourceCueCount`, `sourceErrorCode`.
- Target: `targetMode`, `targetTrackId` als Kurz-Hash, `targetLanguage`,
  `targetFetchStatus`, `targetMainWorldStatus`, `targetFallbackStatus`,
  `targetHttpStatus`, `targetBodyBytes`, `targetParseStatus`,
  `targetCueCount`, `targetErrorCode`, `potAvailable`.
- Seek: `lastSeekStatus`, `lastSeekRequestId`, `lastSeekTargetMs`,
  `lastSeekErrorCode`.

## Akzeptanz

- Keine Meldung `fetch failed` ohne konkreten Fehlercode.
- Source bleibt bei jedem Targetfehler sichtbar.
- Englisch erscheint tatsächlich als zweite Zeile, wenn menschlicher Track,
  `tlang` oder Provider erfolgreich ist.
- Panel und Player nutzen den verfügbaren Raum ohne Miniaturplayer oder große
  schwarze Leerfläche.
- A/S/D bewegen den echten YouTube-Player und werden bestätigt.
- AP und beide Untertitelrollen bleiben relativ zum echten Player.
- CC aus zeigt keine LinguaLayer-Untertitel; CC an verwendet vorhandene Cues.
