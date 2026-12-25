import { api } from './api.js';
import { $, confirmDialog, formatDate, plural, say, storage, toast } from './ui.js';

const KEY = 'booboo-push';
const AREAS = {
  counter: {
    off: 'Du reichst Beschwerden ein? Lass es klingeln, sobald eine davon beantwortet wird.',
    on: 'Dieses Gerät klingelt, sobald eine Beschwerde beantwortet wird.',
  },
  office: {
    off: 'Du liest die Beschwerden? Lass es klingeln, sobald eine neue eingeht.',
    on: 'Dieses Gerät klingelt, sobald eine neue Beschwerde eingeht.',
  },
};
const IPHONE = 'Auf dem iPhone klappt das nur als App: Tippe im Browser auf „Teilen“ und dann auf „Zum Home-Bildschirm“. Öffne das Portal danach über das neue Symbol und melde dich dort an.';
const BLOCKED = 'Benachrichtigungen sind für das Portal blockiert. Erlaube sie in den Einstellungen deines Geräts oder Browsers und lade die Seite neu.';

const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isApple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isInstalled = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

const enabledAreas = () => {
  const saved = storage.get(KEY, []);
  return Array.isArray(saved) ? saved.filter((area) => area in AREAS) : [];
};

function remember(area, on) {
  const areas = new Set(enabledAreas());
  if (on) areas.add(area);
  else areas.delete(area);
  storage.set(KEY, [...areas]);
}

function keyBytes(value) {
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (character) => character.charCodeAt(0));
}

function sameKey(subscription, key) {
  const current = subscription.options?.applicationServerKey;
  if (!current) return true;
  const bytes = new Uint8Array(current);
  return bytes.length === key.length && bytes.every((byte, index) => byte === key[index]);
}

async function currentSubscription() {
  // „ready“ wartet ewig, wenn der Service Worker nicht starten konnte.
  const registration = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, reject) => { setTimeout(() => reject(new Error('Service Worker fehlt')), 8000); }),
  ]);
  return { registration, subscription: await registration.pushManager.getSubscription() };
}

async function subscribe() {
  const key = keyBytes((await api('/api/push')).publicKey);
  const { registration, subscription } = await currentSubscription();
  if (subscription && sameKey(subscription, key)) return subscription;
  await subscription?.unsubscribe();
  return registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
}

function render(area) {
  const card = $(`#${area}-bell`);
  const button = $('button', card);
  const on = enabledAreas().includes(area) && supported && Notification.permission === 'granted';
  let text = AREAS[area][on ? 'on' : 'off'];
  const needsApp = !supported && isApple && !isInstalled;
  let action = true;
  if (!supported) {
    card.hidden = !needsApp && area === 'counter';
    text = needsApp ? `${AREAS[area].off} ${IPHONE}` : 'Dieser Browser kann keine Benachrichtigungen empfangen. Nimm dafür dein Handy.';
    action = false;
  } else if (area === 'counter' && enabledAreas().includes('office')) {
    text = 'Dieses Gerät klingelt fürs Postfach. Antworten klingeln nur bei der Person, die sich beschwert.';
    action = false;
  } else if (Notification.permission === 'denied') {
    text = BLOCKED;
    action = false;
  }
  card.classList.toggle('is-on', on);
  card.classList.toggle('is-muted', !action && !needsApp);
  $('.bell-text', card).textContent = text;
  button.hidden = !action;
  button.disabled = false;
  button.textContent = on ? 'Ausschalten' : 'Einschalten';
}

/** Zeigt im Postfach, wo es überhaupt klingelt und ob die letzte Nachricht ankam. */
export async function showDevices() {
  const { office, counter } = await api('/api/push');
  if (!office) return;
  const where = ({ devices }) => `${plural(devices.length, 'Gerät', 'Geräten')} (${[...new Set(devices.map((device) => device.service))].join(', ')})`;
  const last = office.last && (office.last.outcome === 'delivered'
    ? `Zuletzt geklingelt: ${formatDate(office.last.at)}.`
    : `Die letzte Nachricht vom ${formatDate(office.last.at)} kam nicht an (${office.last.service}).`);
  $('#push-devices').textContent = [
    office.devices.length ? `Neue Beschwerden klingeln auf ${where(office)}.` : 'Neue Beschwerden klingeln zurzeit auf keinem Gerät.',
    counter.devices.length ? `Antworten klingeln auf ${where(counter)}.` : 'Am Schalter hat noch niemand die Klingel eingeschaltet.',
    last,
  ].filter(Boolean).join(' ');
  $('#push-devices').classList.toggle('is-warning', !office.devices.length || (office.last && office.last.outcome !== 'delivered'));
  $('#push-test').hidden = !office.devices.length;
  $('#push-only').hidden = office.devices.length < 2 || !enabledAreas().includes('office');
}

async function ringTest(button) {
  button.disabled = true;
  try {
    const { results } = await api('/api/push/test', { method: 'POST' });
    const arrived = results.filter((result) => result.outcome === 'delivered').length;
    toast(arrived === results.length
      ? `Probe an ${plural(arrived, 'Gerät', 'Geräte')} verschickt. Klingelt es nicht, prüfe dort „Nicht stören“ und die Mitteilungen.`
      : `Nur ${arrived} von ${results.length} Geräten erreicht. Schalte die Klingel auf dem fehlenden Gerät neu ein.`);
    await showDevices();
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
  }
}

async function keepOnlyThisDevice(button) {
  const sure = await confirmDialog({
    title: 'Nur dieses Gerät?',
    text: 'Neue Beschwerden klingeln dann nur noch hier. Alle anderen Geräte werden vom Postfach abgemeldet.',
    confirm: 'Andere abmelden',
  });
  if (!sure) return;
  button.disabled = true;
  try {
    const { subscription } = await currentSubscription();
    await api('/api/push/only', { method: 'POST', body: { endpoint: subscription?.endpoint || '' } });
    toast('Neue Beschwerden klingeln nur noch hier.');
    await showDevices();
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
  }
}

/** Stößt die Zustellung kurz nach dem Speichern noch einmal an, falls der erste Versuch hängen blieb. */
export function nudgePush() {
  setTimeout(() => { api('/api/push/flush', { method: 'POST' }).catch(() => undefined); }, 9_000);
}

async function switchOn(area) {
  // Direkt beim Tippen fragen: iPhones erlauben die Frage nur als Antwort auf eine Berührung.
  if (await Notification.requestPermission() !== 'granted') return;
  const subscription = await subscribe();
  await api('/api/push', { method: 'POST', body: { audience: area, subscription } });
  remember(area, true);
  if (area === 'office') remember('counter', false); // Der Server hat das Gerät vom Schalter abgemeldet.
}

async function switchOff(area) {
  const { subscription } = await currentSubscription();
  if (subscription) {
    await api('/api/push', { method: 'DELETE', body: { audience: area, endpoint: subscription.endpoint } });
    if (enabledAreas().every((other) => other === area)) await subscription.unsubscribe();
  }
  remember(area, false);
  toast('Benachrichtigungen sind aus.');
}

/** Meldet das Gerät still neu an, falls Browser oder Datenbank die Verbindung inzwischen verloren haben. */
export async function renewPush(area) {
  if (!supported || Notification.permission !== 'granted' || !enabledAreas().includes(area)) return;
  try {
    await api('/api/push', { method: 'POST', body: { audience: area, subscription: await subscribe(), quiet: true } });
  } catch (error) {
    if (error.code !== 'office_device') return; // Sonst wird es beim nächsten Öffnen erneut versucht.
    remember('counter', false);
    render('counter');
  }
}

/** Räumt Benachrichtigungen weg, deren Beschwerde gerade gelesen wird. */
export async function clearNotifications(ids) {
  if (!supported || !ids.length) return;
  const registration = await navigator.serviceWorker.getRegistration().catch(() => null);
  const shown = await registration?.getNotifications?.().catch(() => []) || [];
  shown.filter((notification) => ids.includes(notification.tag)).forEach((notification) => notification.close());
}

/** Beim Abmelden soll das Gerät keine privaten Titel mehr anzeigen. */
export async function forgetPush() {
  if (!supported || !enabledAreas().length) return;
  storage.remove(KEY);
  const { subscription } = await currentSubscription();
  if (!subscription) return;
  await Promise.allSettled([
    api('/api/push', { method: 'DELETE', body: { endpoint: subscription.endpoint } }),
    subscription.unsubscribe(),
  ]);
}

export function setupPush(onRefresh) {
  for (const area of Object.keys(AREAS)) {
    const card = $(`#${area}-bell`);
    const button = $('button', card);
    render(area);
    button.addEventListener('click', async () => {
      const on = card.classList.contains('is-on');
      const error = $('.field-error', card);
      say(error);
      button.disabled = true;
      button.textContent = on ? 'Wird ausgeschaltet …' : 'Wird eingeschaltet …';
      try {
        await (on ? switchOff(area) : switchOn(area));
      } catch (problem) {
        say(error, problem.status ? problem.message : 'Das hat auf diesem Gerät nicht geklappt. Bitte versuch es noch einmal.');
      }
      Object.keys(AREAS).forEach(render);
      if (area === 'office') showDevices().catch(() => undefined);
    });
  }
  $('#push-test').addEventListener('click', (event) => ringTest(event.currentTarget));
  $('#push-only').addEventListener('click', (event) => keepOnlyThisDevice(event.currentTarget));
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  navigator.serviceWorker.addEventListener('message', ({ data }) => {
    if (data?.type === 'refresh') onRefresh();
    if (data?.type === 'open' && typeof data.hash === 'string') {
      if (location.hash === data.hash) onRefresh();
      else location.hash = data.hash;
    }
  });
}
