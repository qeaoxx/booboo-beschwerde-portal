/** Der geschlossene Schalter: einzige Seite, die ohne Portal-Passwort sichtbar ist. */
export function loginPage({ error = '', lockedSeconds = 0 } = {}) {
  const minutes = Math.ceil(lockedSeconds / 60);
  const wait = lockedSeconds > 0 ? ` Bitte warte noch ${minutes === 1 ? 'eine Minute' : `${minutes} Minuten`}.` : '';
  const message = error ? `<p id="login-error" class="field-error" role="alert">${error}${wait}</p>` : '';
  return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#f2a3bb">
<meta name="robots" content="noindex,nofollow,noarchive,nosnippet">
<title>Booboo Beschwerde Portal</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/icons/icon-180.png">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="preload" href="/fonts/yeseva-one.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/styles.css">
<script defer src="/gate.js"></script>
</head>
<body class="gate">
<main>
<section class="front">
<div class="sign"><h1><span>Booboo</span> Beschwerde Portal</h1></div>
<div class="stage"><img class="scene" src="/art/schalter-geschlossen.svg" alt=""></div>
</section>
<section class="floor">
<form class="paper gate-form" method="post" action="/login">
<h2>Klopf, klopf.</h2>
<p>Der Schalter öffnet nur für euch zwei. Wie lautet das Passwort?</p>
<input type="text" name="username" value="portal" autocomplete="username" hidden>
<label class="cell" for="password"><span class="cell-label">Portal-Passwort</span>
<input id="password" name="password" type="password" autocomplete="current-password" required autofocus${error ? ' aria-invalid="true" aria-describedby="login-error"' : ''}></label>
${message}
<button class="button" type="submit">Schalter öffnen</button>
</form>
</section>
</main>
</body>
</html>`;
}
