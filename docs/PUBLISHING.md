# Firefox veröffentlichen und signieren

## Nur selbst testen

`npm run dev` startet Firefox mit einem temporären Profil und lädt die Erweiterung automatisch. Alternativ in Firefox `about:debugging` öffnen, **Dieser Firefox** wählen, **Temporäres Add-on laden** anklicken und `src/manifest.json` auswählen.

## Paket bauen

```bash
npm install
npm run check
npm run lint
npm run build
```

Das Paket landet unter `dist/`. Eine normal installierbare Firefox-Erweiterung muss von Mozilla signiert sein.

## Auf addons.mozilla.org veröffentlichen

1. In `src/manifest.json` eine dauerhaft eindeutige ID unter `browser_specific_settings.gecko.id` festlegen.
2. Versionsnummer erhöhen.
3. `npm run lint` und `npm run build` ausführen.
4. Im Mozilla Add-ons Developer Hub ein neues Add-on anlegen.
5. Das ZIP aus `dist/` hochladen.
6. Datenschutzangaben, Berechtigungsbegründungen und `PRIVACY.md` vollständig angeben.

## Nur selbst verteilen

Beim Mozilla-Upload **On your own** wählen. Mozilla prüft und signiert das Paket, listet es aber nicht öffentlich. Das heruntergeladene signierte `.xpi` kann anschließend verteilt werden.

## Wichtig für Netflix

Netflix stellt keine stabile öffentliche Erweiterungs-API bereit. Änderungen an Player, Netzwerkformaten oder Untertitel-URLs können Anpassungen nötig machen. Es werden keine DRM-geschützten Video- oder Audiodaten entschlüsselt.
