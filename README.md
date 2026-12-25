# Booboo Beschwerde Portal

Ein privater Beschwerde-Schalter für zwei: vorne wird die Beschwerde eingereicht, hinten im Postfach wird sie gelesen, gestempelt und beantwortet. Beschwerden und Fotos sind nur über das geschützte Portal erreichbar.

## Lokal starten

1. [Node.js 22.13+](https://nodejs.org/) installieren und `npm install` ausführen.
2. `.dev.vars` mit `BOOBOO_PORTAL_PASSWORD=…` und `BOOBOO_ADMIN_PASSWORD=…` anlegen (wird nicht eingecheckt).
3. `npx wrangler d1 migrations apply booboo-beschwerde-portal-db --local`, dann `npm run dev`.

`npm run check` prüft Syntax, Migrationen und alle Routen gegen echtes SQL. `compatibility_date` darf nicht neuer sein als die installierte Wrangler-Version, sonst startet die lokale Umgebung nicht.

## Postfach öffnen

Im Portal `#admin` öffnen und das Dashboard-Passwort eingeben. Das Passwort wird serverseitig als Cloudflare-Secrets festgelegt.

```bash
wrangler pages secret put BOOBOO_ADMIN_PASSWORD --project-name booboo-portal
```

## Benachrichtigungen

Im Postfach und am Schalter lässt sich pro Gerät eine Klingel einschalten (Web Push). Das Postfach klingelt bei neuen Beschwerden, der Schalter bei Antworten und Stempeln. Ein Gerät gehört dabei immer nur zu einer Seite: Was fürs Postfach klingelt, bekommt nie eine Antwort zugestellt. Das Postfach zeigt, auf wie vielen Geräten es klingelt, ob die letzte Nachricht ankam, und kann probeklingeln. Kommt eine Nachricht nicht durch, wird sie bei der nächsten Aktivität erneut zugestellt. Das dafür nötige Schlüsselpaar erzeugt das Portal beim ersten Gebrauch selbst und legt es in D1 ab; es ist nichts einzurichten. Auf dem iPhone (ab iOS 16.4) muss das Portal zuerst über „Zum Home-Bildschirm“ als App gespeichert werden.

## Kostenloses Hosting mit Cloudflare Pages und D1

Das Projekt läuft auf Cloudflare Pages Functions mit D1 für die Beschwerden und Workers KV für die privaten Fotos. Für dieses kleine private Projekt ist das kostenlose Kontingent vorgesehen; die jeweiligen Nutzungsgrenzen gelten. Es ist kein R2- oder Zahlungsabo eingerichtet. Pro Beschwerde gelten maximal fünf Fotos (JPG, PNG, WebP oder iPhone-HEIC), 25 MB pro Foto und 80 MB insgesamt.

1. `wrangler d1 create booboo-beschwerde-portal-db`
2. Die ausgegebene Datenbank-ID in `wrangler.toml` eintragen.
3. `wrangler d1 migrations apply booboo-beschwerde-portal-db --remote`
4. `wrangler pages secret put BOOBOO_PORTAL_PASSWORD --project-name booboo-portal`
5. `wrangler pages secret put BOOBOO_ADMIN_PASSWORD --project-name booboo-portal`
6. `wrangler pages deploy public --project-name booboo-portal --branch main`

Die Zugangsdaten gehören nie in das Repository. Das Dashboard nutzt eine signierte `HttpOnly`-Sitzung; Passwörter werden nicht im Browser gespeichert.

## Postfach und Datenhaltung

Beschwerden liegen in D1, Fotos in KV. Gelöscht wird nur von Hand: Was im Papierkorb liegt, bleibt dort, bis es wiederhergestellt oder endgültig gelöscht wird. Fotolöschungen, die bestätigt, aber fehlgeschlagen sind, holt das Postfach beim Öffnen nach; der optionale Wartungs-Worker tut dasselbe nach Zeitplan.

Ein verschlüsseltes Backup lässt sich im Postfach unter „Sicherung und Speicher“ erstellen und wieder öffnen. Beim Zurückholen werden nur Beschwerden ergänzt, die fehlen; vorhandene bleiben unverändert.

Wer eine Beschwerde einreicht, sieht Stempel und Antwort am Schalter unter „Deine Beschwerden“. Auf eine Antwort lässt sich dort mit „Angenommen“ oder „Da fehlt noch was“ reagieren. Dafür merkt sich der Browser die zufälligen IDs der eigenen Beschwerden; ohne Dashboard-Passwort lässt sich das Postfach nicht auflisten. Auf einem anderen Gerät oder nach dem Löschen der Browserdaten ist diese Übersicht leer, die Beschwerden selbst bleiben im Postfach.

Schemaänderungen sind fortlaufende D1-Migrationen unter `migrations/`. Migrationen werden nicht nachträglich umgeschrieben; die Bereinigungsmigration entfernt nur nicht mehr benötigte Zustelltabellen, nicht Beschwerden oder Fotos.
