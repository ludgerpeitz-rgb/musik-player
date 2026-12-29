# Einrichtung des Musik-Players

Einmalig nötig, dauert etwa 10 bis 15 Minuten. Du brauchst dafür nur dein Google-Konto und GitHub.

## 1. GitHub Pages einschalten

1. Im Repo **musik-player** auf **Settings → Pages** gehen.
2. Bei „Source“ **Deploy from a branch** wählen, Branch **main**, Ordner **/ (root)**, **Save**.
3. Nach ein bis zwei Minuten ist der Player erreichbar unter
   `https://ludgerpeitz-rgb.github.io/musik-player/`

## 2. Google-Zugang anlegen (Client-ID)

1. [console.cloud.google.com](https://console.cloud.google.com/) öffnen und oben ein **neues Projekt** anlegen, z. B. „Musik-Player“.
2. Unter **APIs & Dienste → Bibliothek** die **Google Drive API** suchen und **Aktivieren**.
3. Links **Google Auth Platform** öffnen (früher „OAuth-Zustimmungsbildschirm“) und auf **Jetzt starten** klicken:
   - App-Name: `Musik`, Support-E-Mail: deine Adresse.
   - Zielgruppe: **Extern**.
   - Kontaktadresse: deine Adresse. Zustimmen, **Erstellen**.
4. Unter **Zielgruppe (Audience)** bei **Testnutzer** dich selbst und Annikas Google-Adresse hinzufügen.
   Die App bleibt im Status „Testen“. Das ist so gewollt: Nur diese Testnutzer können sich anmelden.
5. Unter **Datenzugriff (Data access)** → **Bereiche hinzufügen** den Bereich
   `https://www.googleapis.com/auth/drive.readonly` (Google Drive API, „Alle Drive-Dateien ansehen und herunterladen“) auswählen und speichern.
6. Unter **Clients** → **Client erstellen**:
   - Anwendungstyp: **Webanwendung**, Name: `Musik-Player`.
   - **Autorisierte JavaScript-Quellen**: `https://ludgerpeitz-rgb.github.io`
   - **Autorisierte Weiterleitungs-URIs**: `https://ludgerpeitz-rgb.github.io/musik-player/`
   - **Erstellen**. Die angezeigte **Client-ID** (endet auf `.apps.googleusercontent.com`) kopieren.
     Das Client-Secret wird nicht gebraucht.
7. Die Client-ID in `config.js` bei `CLIENT_ID` eintragen (oder sie Claude schicken, dann trägt Claude sie ein).
   Die Client-ID ist kein Geheimnis und darf im öffentlichen Repo stehen.

## 3. Ordner mit Annika teilen

Im Google Drive den Ordner **Musik** mit Annikas Google-Konto teilen (Rechtsklick → Freigeben → Betrachter).

## 4. Anmelden

Beim ersten Anmelden zeigt Google den Hinweis **„Google hat diese App nicht überprüft“**.
Das liegt nur daran, dass die App privat ist. Auf **Weiter** tippen und den Zugriff erlauben.

## 5. Als App aufs Handy

- **Android (Chrome):** Seite öffnen → Menü ⋮ → **App installieren** bzw. **Zum Startbildschirm hinzufügen**.
- **iPhone (Safari):** Seite öffnen → Teilen-Symbol → **Zum Home-Bildschirm**.

Danach startet der Player mit eigenem Icon im Vollbild, und die Musik lässt sich im Sperrbildschirm steuern.

## Gut zu wissen

- Google meldet die App etwa jede Stunde ab. Der Player meldet sich im Hintergrund selbst neu an. Klappt das nicht, erscheint unten ein Hinweis;
  ein Tippen darauf meldet dich ohne Passwort neu an. Warteschlange und Position bleiben erhalten.
- Neue Alben im Drive-Ordner? Oben rechts auf ⟳ tippen, dann wird die Bibliothek neu eingelesen.
- Künstler und Album ergeben sich aus der Ordnerstruktur `Künstler / Album / Titel.mp3`.
  Das Cover kommt aus einem Bild im Albumordner (z. B. `cover.jpg`) oder aus der MP3 selbst.
