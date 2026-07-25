# Datenschutzübersicht

## Lokal gespeichert

- Einstellungen und optionale API-Schlüssel
- gespeicherte Wörter und Sätze
- Wiederholungsdaten und Lernstufen
- Sitzungsstatistiken
- optionaler AI-Chatverlauf

Diese Daten liegen in `browser.storage.local` im lokalen Firefox-Profil.

## Netflix-Untertitel

Auf Netflix beobachtet die Erweiterung kleine Netzwerkantworten von `netflix.com`, `nflxvideo.net` und `nflxso.net`, um IMSC/TTML/WebVTT-Untertitel zu erkennen. Der Netzwerkstrom wird unverändert an Netflix weitergegeben. Erkannte Untertitel werden für die aktuelle Sitzung im Arbeitsspeicher verarbeitet und nur dann dauerhaft gespeichert, wenn der Nutzer ein Wort, einen Satz oder eine Lernkarte ausdrücklich speichert.

Die Erweiterung entschlüsselt, speichert oder überträgt keine Netflix-Video- oder Audiodaten und greift nicht auf das Netflix-Passwort zu.

## Extern übertragen

Abhängig von den aktivierten Funktionen:

- Untertitel- oder Worttext an Google Translate oder DeepL
- ausgewählter Text, Kontext und Chatnachrichten an die OpenAI API
- Karteninhalte an den lokal laufenden AnkiConnect-Dienst

LinguaLayer Studio enthält keinen eigenen Telemetrie-, Tracking-, Konto- oder Cloud-Synchronisierungsdienst.
