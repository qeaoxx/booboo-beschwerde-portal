export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

export const STATUSES = { new: 'Neu', heard: 'Gehört', resolved: 'Erledigt' };
export const PRIORITIES = { low: 'Entspannt', normal: 'Normal', high: 'Wichtig', urgent: 'Dringend' };
const MOODS = { '😤': 'genervt', '🥺': 'traurig', '🙄': 'naja', '😡': 'wuetend', '💗': 'liebe' };
const MOOD_NAMES = { '😤': 'Genervt', '🥺': 'Traurig', '🙄': 'Na ja …', '😡': 'Wütend', '💗': 'Will Liebe' };

/** Baut Elemente ausschließlich aus Text – Inhalte von Beschwerden werden nie als HTML gelesen. */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

export const moodSymbol = (mood) => `#mood-${MOODS[mood] || 'neutral'}`;
export const moodName = (mood) => MOOD_NAMES[mood] || 'Gefühl';

export function moodHeart(mood) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'heart');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', moodName(mood));
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', moodSymbol(mood));
  svg.append(use);
  return svg;
}

/** Schlafende Katze für alles, was gerade leer ist. */
export function emptyNote(tag, text) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'empty-cat');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#cat');
  svg.append(use);
  return el(tag, { class: 'empty' }, svg, el('span', {}, text));
}

export function stamp(status) {
  return el('span', { class: `stamp stamp-${status}` }, STATUSES[status] || status);
}

export const caseNumber = (id) => `BB-${String(id).replaceAll('-', '').slice(0, 6).toUpperCase()}`;

const dateTime = new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
const dateOnly = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'short' });
const dateYear = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'short', year: 'numeric' });

export function formatDate(value, short = false) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.valueOf())) return 'Zeit unbekannt';
  if (!short) return dateTime.format(date);
  return date.getFullYear() === new Date().getFullYear() ? dateOnly.format(date) : dateYear.format(date);
}

export function formatBytes(value) {
  const size = Number(value) || 0;
  if (size < 1024) return `${size} B`;
  if (size < 1024 ** 2) return `${Math.round(size / 1024)} KB`;
  return `${(size / 1024 ** 2).toFixed(1).replace('.', ',')} MB`;
}

export const plural = (count, one, many) => `${count.toLocaleString('de-DE')} ${count === 1 ? one : many}`;

/** Text setzen und das Element nur zeigen, wenn es etwas zu sagen hat. */
export function say(node, message = '') {
  node.textContent = message;
  node.hidden = !message;
}

let toastTimer;
export function toast(message, action = null) {
  const box = $('#toast');
  const button = $('#toast-action');
  const hide = () => box.classList.remove('is-visible');
  $('#toast-text').textContent = message;
  button.hidden = !action;
  button.disabled = false;
  button.textContent = action?.label || '';
  button.onclick = action ? async () => { button.disabled = true; hide(); await action.run(); } : null;
  box.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hide, action ? 9000 : 4500);
}

export function confirmDialog({ title, text, confirm }) {
  const dialog = $('#confirm-dialog');
  $('#confirm-title').textContent = title;
  $('#confirm-text').textContent = text;
  $('#confirm-yes').textContent = confirm;
  return new Promise((resolve) => {
    let answer = false;
    $('#confirm-yes').onclick = () => { answer = true; dialog.close(); };
    $('#confirm-no').onclick = () => dialog.close();
    dialog.addEventListener('close', () => resolve(answer), { once: true });
    dialog.showModal();
    $('#confirm-no').focus();
  });
}

export function setupDialogs() {
  for (const dialog of $$('dialog')) {
    for (const button of $$('[data-close]', dialog)) button.addEventListener('click', () => dialog.close());
    // Klick auf den abgedunkelten Hintergrund schließt; ein im Dialog begonnenes Markieren nicht.
    let pressedBackdrop = false;
    dialog.addEventListener('pointerdown', (event) => { pressedBackdrop = event.target === dialog; });
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog && pressedBackdrop && dialog.id !== 'edit-dialog') dialog.close();
    });
  }
}

export const storage = {
  get(key, fallback = null) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
  },
  remove(key) {
    try { localStorage.removeItem(key); } catch { /* Ohne Speicher gibt es nichts zu entfernen. */ }
  },
};
