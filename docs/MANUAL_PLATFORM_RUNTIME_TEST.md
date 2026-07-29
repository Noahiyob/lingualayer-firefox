# Manuelle Plattform-Abnahme

Dieses Dokument ist ein Abnahmeprotokoll, keine Behauptung bereits
erfolgreicher Live-Tests. Plattform- und Browser-Schnittstellen müssen in
Firefox real geprüft werden.

## Netflix

1. Einen normalen Netflix-Titel mit zugänglichen Originaluntertiteln öffnen.
2. Prüfen, dass Player, gekürzte Medien-ID, Episode, Audio- und Textspuren
   erkannt werden und Vorschauen nicht als Lernsession übernommen werden.
3. Eine Originalspur auswählen und vollständige Cues während der Wiedergabe
   sammeln. `sourceCueCount` muss stabil wachsen, ohne Duplikate.
4. Eine vorhandene zweite menschliche Sprache wählen. Sie muss vor dem
   Provider bevorzugt und zeitlich zur Source ausgerichtet werden.
5. Bei einem Titel ohne zweite Sprache den bewusst aktivierten
   Provider-Fallback prüfen. Ein einzelner Fehler darf die Source nicht
   löschen.
6. Audio- und Untertitelspur wechseln. Source und Target müssen getrennt
   bleiben und alte Jobs müssen abbrechen.
7. Eine Episode bis Autoplay zur nächsten Episode laufen lassen. Medien-ID,
   Generation und `episodeChanged` müssen wechseln; alte Cues dürfen nicht in
   der neuen Episode erscheinen.
8. Normalmodus und Fullscreen mit Dual-Captions, Transkript, A/S/D und Q
   prüfen. UI und AP müssen relativ zum echten Netflix-Player bleiben.
9. Wenn Firefox keine offiziellen `TextTrack`-Cues zugänglich macht, muss ein
   klarer Fehler statt einer Erfolgsanzeige erscheinen. Source- und
   Target-SRT/WebVTT/TTML separat hochladen und denselben Ablauf prüfen.
10. Diagnose kontrollieren:
    `netflixAdapterState`, `playerFound`, gekürzte `mediaId`,
    `episodeChanged`, `audioLanguage`, `sourceTrackCount`,
    `targetTrackCount`, Source-/Targetstatus und -zählung, `parseFormat`,
    `segmentCount`, `errorCode`.
11. Sicherstellen, dass weder Manifest-URLs noch Cookies, Tokens,
    Lizenzrequests oder DRM-Daten ausgegeben werden.

## Generic HTML5

1. Eine normale HTTP(S)-Seite mit sichtbarem Hauptvideo und zugänglichem
   `<track>` öffnen.
2. Prüfen, dass das größte sichtbare Video gewählt wird, native Textspuren
   auswählbar sind und Overlay/AP am Videorechteck bleiben.
3. Wiedergabe, Pause, Rate, A/S/D/Q und Fullscreen prüfen.
4. Source und optionalen Target-Track separat wählen; Cue-Klick und
   Panel-Nachführung prüfen.
5. Eine Seite ohne zugängliche `TextTrack`-Cues öffnen. Es muss eine klare
   Meldung erscheinen; sichtbare DOM-Wortfragmente dürfen nicht als
   Transkript gesammelt werden.
6. Source-SRT und Target-VTT hochladen und Dual-Captions, Navigation und
   Transkript erneut prüfen.

## Lokale Medien

1. Im Popup **Lokale Medien** öffnen und eine lokale Videodatei auswählen.
2. Source-SRT und separat Target-VTT laden. Dateien dürfen nur über lokale
   Object-URLs verwendet werden.
3. Dual-Captions, vollständiges Transkript, Cue-Klick, A/S/D, Q,
   Wiedergaberate, Wortauswahl und TTS prüfen.
4. Target-Datei entfernen und den bewusst aktivierten Provider über den
   expliziten Übersetzen-Befehl prüfen. Die Videodatei darf nie an den
   Provider gesendet werden.
5. Wort mit und ohne Kontext sowie eine Phrase speichern; Tags und
   Lernstatus setzen und eine SM-2-Bewertung durchführen.
6. JSON-Backup, Restore, CSV, TSV, SRT und WebVTT exportieren sowie
   AnkiConnect nur nach explizitem Klick testen.

## Reader

1. Text einfügen und zusätzlich eine lokale Textdatei importieren.
2. Auf einer Website bewusst Text markieren, im Popup
   **Auswahl im Reader** klicken und prüfen, dass nur diese Auswahl importiert
   wird.
3. Wörter anklicken, Übersetzung, TTS, Kontextspeicherung, Phrase,
   Transliteration-Feld, Tags und Lernstatus prüfen.
4. Reader-Target nur nach explizitem Übersetzungsbefehl erzeugen; kein
   kompletter Webseiten-DOM darf ungefragt verändert oder importiert werden.
5. Gespeicherte Einträge müssen gemeinsam mit YouTube, Netflix, Generic und
   Local sichtbar sein und dieselben Review-/Exportpfade verwenden.

