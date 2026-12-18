# Musik

Ein Musik-Player im Browser für MP3s aus einem eigenen Google-Drive-Ordner. Läuft am PC und als installierbare App auf dem Handy.

**Funktionen:** Künstler-, Alben- und Titelansicht mit Covern, Suche, Warteschlange (als Nächstes / hinten anstellen),
Zufall, Wiederholen (alle / einen Titel), Fortschrittsbalken, Lautstärke, Steuerung im Sperrbildschirm und per Tastatur
(Leertaste, ← →, Umschalt + ← →). Die zuletzt gespielte Warteschlange wird gemerkt.

Reine statische Webseite ohne Server und ohne Abhängigkeiten: `index.html`, `app.js`, `id3.js`, `style.css`, `sw.js`.
Die Anmeldung läuft über Google OAuth (nur Lesezugriff auf Drive). Einrichtung: siehe [ANLEITUNG.md](ANLEITUNG.md).
