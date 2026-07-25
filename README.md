# LinguaLayer Studio für Firefox

Unabhängige Clean-Room-Erweiterung für sprachgestütztes Lernen auf Netflix, YouTube und weiteren Videoseiten. Sie kopiert weder Code noch Branding noch proprietäre Server von Language Reactor.

## Direkt in Firefox testen

### Ohne Terminal

1. Repository als ZIP herunterladen und entpacken.
2. Firefox öffnen und `about:debugging` eingeben.
3. **Dieser Firefox** auswählen.
4. **Temporäres Add-on laden** anklicken.
5. `src/manifest.json` auswählen.
6. Netflix öffnen oder den bereits geöffneten Netflix-Tab vollständig neu laden.
7. Eine Untertitelsprache aktivieren und das Video 10–20 Sekunden abspielen.

Die temporäre Installation verschwindet beim Firefox-Neustart.

### Mit automatischem Reload

Voraussetzungen: Node.js 20 oder neuer und Firefox.

```bash
npm install
npm run dev
```

`web-ext` startet ein separates Firefox-Testprofil und lädt Änderungen automatisch neu.

## Wichtige Befehle

```bash
npm run check   # eigene Manifest- und JavaScript-Prüfung
npm run lint    # Mozilla web-ext/addons-linter
npm run dev     # Firefox im Entwicklungsmodus starten
npm run build   # Release-ZIP nach dist/ bauen
```

## Netflix-Funktionen

- Netzwerk-Erfassung von IMSC/TTML/DFXP/WebVTT und mehreren JSON-Cue-Formaten
- unveränderte Weiterleitung der Netflix-Antworten
- DOM-Fallback für sichtbare Untertitel
- zeitcodiertes Transkript und Suche
- Dual-Untertitel durch Übersetzung der ausgewählten Netflix-Spur
- Satznavigation, Wiederholung und Auto-Pause
- SRT-, VTT- und CSV-Export
- anklickbare Wörter, Satzspeicherung, TTS, lokale Lernstufen und SRS
- optionale DeepL-, OpenAI- und AnkiConnect-Integration

Bei segmentierter Auslieferung wächst das Transkript während der Wiedergabe. Eine zweite offizielle Netflix-Spur wird nicht parallel erzwungen; die zweite Zeile ist eine Übersetzung der ausgewählten Spur. DRM-geschütztes Video und Audio werden nicht entschlüsselt.

## Ordnerstruktur

```text
src/                 ausführbare Firefox-Erweiterung
scripts/check.mjs    lokale Integritäts- und Syntaxprüfung
tests/               Parser-Testseite
docs/                Veröffentlichungsanleitung
.github/workflows/   GitHub Actions
```

## GitHub hochladen

Nach dem Entpacken im Terminal:

```bash
git init
git add .
git commit -m "Initial LinguaLayer Firefox extension"
git branch -M main
git remote add origin https://github.com/DEIN-NAME/lingualayer-firefox.git
git push -u origin main
```

Vorher auf GitHub ein leeres Repository namens `lingualayer-firefox` anlegen. Beim Anlegen dort **keine** zusätzliche README, `.gitignore` oder Lizenz erzeugen, weil diese Dateien bereits enthalten sind.

## Veröffentlichung

Firefox verlangt für eine normale dauerhafte Installation eine Mozilla-Signatur. Details stehen in [`docs/PUBLISHING.md`](docs/PUBLISHING.md). Für Manifest V3 muss vor der AMO-Einreichung eine eindeutige Add-on-ID in `src/manifest.json` vorhanden sein.

## Datenschutz

Siehe [`PRIVACY.md`](PRIVACY.md). Keine API-Schlüssel in Git committen. Lokal eingegebene Schlüssel gehören in den Firefox-Erweiterungsspeicher und nicht in Quelldateien.

## Lizenz

MIT. Marken und Inhalte der unterstützten Plattformen gehören den jeweiligen Rechteinhabern.
