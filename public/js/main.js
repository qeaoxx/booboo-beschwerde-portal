import { loadMine, setupCounter, showForm } from './counter.js';
import { openOffice, setupOffice } from './office.js';
import { setupPhotoViewer } from './photos.js';
import { $, setupDialogs } from './ui.js';

let currentArea = '';

/** Adressen: # = Schalter, #meine = eigene Beschwerden, #admin und #admin/<id> = Postfach. */
function route() {
  const [area, id = ''] = location.hash.slice(1).split('/');
  const office = area === 'admin';
  const changed = currentArea !== (office ? 'office' : 'counter');
  currentArea = office ? 'office' : 'counter';
  $('#complaint-view').hidden = office;
  $('#admin-view').hidden = !office;
  document.title = office ? 'Postfach – Booboo Beschwerde Portal' : 'Booboo Beschwerde Portal';
  if (office) {
    if (changed) window.scrollTo(0, 0);
    openOffice(id);
    return;
  }
  if (changed) showForm();
  if (area === 'meine') loadMine().then(() => $('#meine').scrollIntoView());
  else if (changed) {
    window.scrollTo(0, 0);
    loadMine();
  }
}

setupDialogs();
setupPhotoViewer();
setupCounter();
setupOffice();
window.addEventListener('hashchange', route);
route();

let installPrompt = null;
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  installPrompt = event;
  $('#install-app').hidden = false;
});
$('#install-app').addEventListener('click', async () => {
  $('#install-app').hidden = true;
  await installPrompt?.prompt();
  installPrompt = null;
});
window.addEventListener('appinstalled', () => { $('#install-app').hidden = true; });

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && currentArea === 'counter') loadMine();
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => undefined);
