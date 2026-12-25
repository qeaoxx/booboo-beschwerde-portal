import { api } from './api.js';
import { $, say, storage, toast } from './ui.js';

const KEY = 'booboo-push';
const AREAS = {
  counter: {
    off: 'Lass es klingeln, sobald deine Beschwerde beantwortet wird.',
    on: 'Dieses Gerät klingelt, sobald deine Beschwerde beantwortet wird.',
  },
  office: {
    off: 'Lass es klingeln, sobald eine neue Beschwerde eingeht.',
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
  let action = true;
  if (!supported) {
    card.hidden = !(isApple && !isInstalled);
    text = `${AREAS[area].off} ${IPHONE}`;
    action = false;
  } else if (Notification.permission === 'denied') {
    text = BLOCKED;
    action = false;
  }
  card.classList.toggle('is-on', on);
  card.classList.toggle('is-muted', supported && Notification.permission === 'denied');
  $('.bell-text', card).textContent = text;
  button.hidden = !action;
  button.disabled = false;
  button.textContent = on ? 'Ausschalten' : 'Einschalten';
}

async function switchOn(area) {
  // Direkt beim Tippen fragen: iPhones erlauben die Frage nur als Antwort auf eine Berührung.
  if (await Notification.requestPermission() !== 'granted') return;
  const subscription = await subscribe();
  await api('/api/push', { method: 'POST', body: { audience: area, subscription } });
  remember(area, true);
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
  } catch { /* Beim nächsten Öffnen wird es erneut versucht. */ }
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
      render(area);
    });
  }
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
