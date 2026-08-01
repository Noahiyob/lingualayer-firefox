# Language-Reactor-Panelanalyse

## Umfang und Grenzen

Untersucht wurde die lokal installierte Version 5.1.8 ausschliesslich lesend.
Relevant waren `manifest.json`, `content_youtube.js`, `pageScript_lly.min.js`,
`side_panel.html`, `side_panel.js` und die im Page-Script erzeugten Regeln. Die
Analyse beschraenkt sich auf DOM-Verankerung, Geometrie und Zustandswechsel. Es
wurden weder Programmcode noch CSS, Texte, Klassen, Assets oder Markenelemente
uebernommen.

`side_panel.html` und `side_panel.js` bilden ein separates Browser-Side-Panel
fuer die Woerterbuchansicht. Sie sind nicht das Transkriptpanel auf einer
YouTube-Watch-Seite. Das Watch-Panel wird vollstaendig vom injizierten
Page-Script erzeugt und gesteuert.

## Festgestellte Layoutlogik

### Normalmodus

- Das Panel wird als erstes Element in `#secondary.ytd-watch-flexy`
  eingesetzt. Es ist damit Teil der nativen rechten YouTube-Spalte und kein
  viewport-hohes Overlay.
- Die Referenz verwendet fuer diese Spalte eine feste Panelbreite von rund
  400 px. Die Empfehlungen werden nicht geloescht; sie folgen im selben
  Container unter dem Panel.
- Im aktiven Zustand ist das Panel relativ im Layout positioniert. Seine
  interne Inhaltsflaeche scrollt, waehrend die Seite unveraendert bleibt.
- Die Referenz setzt die Hoehe auf die gemessene Videohoehe, verwendet im
  Normalmodus jedoch mindestens 450 px. LinguaLayer folgt stattdessen der
  ausdruecklichen Vorgabe, exakt die sichtbare Playerhoehe ohne Mindesthoehe zu
  verwenden.

### Kinomodus

- Der Modus wird strukturell daran erkannt, dass der Player im
  `#full-bleed-container` liegt und nicht mehr in der normalen Spaltenzeile.
- Die Referenz setzt das Panel unmittelbar rechts neben den Full-Bleed-Bereich
  und reduziert nur dessen aeussere Breite um die Panelbreite. Der Container
  darf dabei rechts sichtbar ueber seinen eigenen Inhaltsbereich hinaus
  zeichnen.
- Die Panelhoehe wird an die aktuelle Hoehe des Full-Bleed-Containers
  gekoppelt. YouTube behaelt die Kontrolle ueber die innere Playerhoehe und
  das Seitenverhaeltnis; es werden keine kaskadierenden Breiten und Hoehen auf
  interne Playerknoten geschrieben.
- Nach dem Einsetzen, Oeffnen oder Schliessen wird genau ein Browser-Resize
  angestossen, damit YouTube seine Playergeometrie neu berechnet.

### Zustandswechsel

- Ein aktiver Seitenzustand steuert Panelanzeige und die Breitenreservierung.
  Beim Schliessen wird die Reservierung entfernt und ein kleiner
  Wiederoeffnen-Schalter in der Seitenleiste angeboten.
- Watch-Routen werden bei YouTubes SPA-Navigation erneut erkannt. Resize und
  Moduswechsel fuehren zu einer neuen Geometrieberechnung.
- Fuer die Panelplatzierung wurde keine ungebremste MutationObserver-Schleife
  gefunden. Die ausgelieferte Erweiterung besitzt zwar weitere Timer und
  Observer fuer andere Funktionen und Plattformen, diese sind fuer das
  YouTube-Panel nicht erforderlich.
- Im Fullscreen liegt nur der Player in der Fullscreen-Flaeche; das normale
  Seitenpanel nimmt dort keinen Platz ein. Nach dem Verlassen greift wieder
  der zuvor aktive Watch-Layoutzustand.

## Unabhaengige LinguaLayer-Abbildung

LinguaLayer behaelt abweichend von der Referenz genau einen stabilen Host unter
`documentElement`, damit Werbung, SPA-Wechsel und Playerersetzung keine
Ummontage ausloesen. Der Host wird anhand des sichtbaren
`#movie_player`-Rechtecks ueber dem jeweils reservierten rechten Bereich
positioniert.

Im Normalmodus reserviert die native Sekundaerspalte die Panelbreite und einen
playerhohen oberen Platz; dadurch bleiben Empfehlungen unmittelbar darunter.
Im Kinomodus reduziert eine einzelne Root-Klasse mit einer CSS-Variable nur
die Breite des aeusseren Full-Bleed-Containers. YouTube berechnet die innere
Playerhoehe selbst. Schliessen oder Fullscreen entfernt Klasse und Variablen
vollstaendig. Ein ResizeObserver beobachtet nur den echten Player; gedrosselte
Resize-, Scroll-, Fullscreen- und SPA-Ereignisse aktualisieren die feste
Panelgeometrie ohne dauerhafte Layoutschleife.
