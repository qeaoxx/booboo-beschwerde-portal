import { loadMine, rememberMine, setupCounter, showForm } from './counter.js';
import { openOffice, refreshOffice, setupOffice } from './office.js';
import { setupPhotoViewer } from './photos.js';
import { renewPush, setupPush } from './push.js';
import { $, setupDialogs } from './ui.js';

let currentArea = '';

/** Adressen: # = Schalter, #meine und #meine/<id> = eigene Beschwerden, #admin und #admin/<id> = Postfach. */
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
    openOffice(id, changed);
    return;
  }
  if (changed) showForm();
  // Aus einer Benachrichtigung: Ab jetzt gehört diese Beschwerde auch auf diesem Gerät dazu.
  if (area === 'meine' && /^[0-9a-f-]{36}$/i.test(id)) rememberMine(id);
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
setupPush(() => (currentArea === 'office' ? refreshOffice() : loadMine()));
renewPush('counter');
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
