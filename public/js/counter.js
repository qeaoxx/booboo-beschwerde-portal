import { api, upload } from './api.js';
import { clerkSays, floatHearts, setClerkMood, setupClerk } from './clerk.js';
import { MAX_PHOTOS, createThumbnail, makeViewable, mergePhotos } from './photos.js';
import { clearNotifications, forgetPush, nudgePush } from './push.js';
import { $, caseNumber, el, formatBytes, formatDate, moodHeart, plural, say, stamp, storage, toast } from './ui.js';

const DRAFT = 'booboo-draft';
const MINE = 'booboo-mine';
const SEEN = 'booboo-seen';

const form = $('#complaint-form');
const receipt = $('#receipt');
const titleInput = $('#title');
const detailsInput = $('#details');
const photosInput = $('#photos');
const dropZone = $('#drop-zone');

let photos = [];
let previewUrls = [];
let sending = false;
let lastAttemptFailed = false;

const field = (name) => form.elements[name];

function syncTextareas() {
  detailsInput.style.height = 'auto';
  if (detailsInput.scrollHeight) detailsInput.style.height = `${detailsInput.scrollHeight}px`;
  $('#details-count').textContent = `${detailsInput.value.length.toLocaleString('de-DE')} von 2.500 Zeichen`;
}

function fieldError(input, message) {
  say($(`#${input.id}-error`), message);
  if (message) input.setAttribute('aria-invalid', 'true');
  else input.removeAttribute('aria-invalid');
}

/* ---------- Entwurf ---------- */

function saveDraft() {
  const draft = {
    title: titleInput.value,
    details: detailsInput.value,
    category: $('#category').value,
    priority: field('priority').value,
    mood: field('mood').value,
  };
  const worthKeeping = Boolean(draft.title.trim() || draft.details.trim());
  if (!worthKeeping) storage.remove(DRAFT);
  $('#draft-note').hidden = !(worthKeeping && storage.set(DRAFT, draft));
}

function restoreDraft() {
  const draft = storage.get(DRAFT);
  if (!draft || typeof draft !== 'object') return;
  titleInput.value = String(draft.title || '').slice(0, 90);
  detailsInput.value = String(draft.details || '').slice(0, 2500);
  if ([...$('#category').options].some((option) => option.value === draft.category)) $('#category').value = draft.category;
  for (const name of ['priority', 'mood']) {
    const match = [...field(name)].find((input) => input.value === draft[name]);
    if (match) match.checked = true;
  }
  setClerkMood(field('mood').value);
  $('#draft-note').hidden = false;
}

function resetForm() {
  form.reset();
  storage.remove(DRAFT);
  photos = [];
  lastAttemptFailed = false;
  $('#submission-id').value = crypto.randomUUID();
  $('#draft-note').hidden = true;
  fieldError(titleInput, '');
  fieldError(detailsInput, '');
  say($('#form-message'));
  say($('#photo-error'));
  renderPhotos();
  syncTextareas();
  setClerkMood();
}

/* ---------- Fotos ---------- */

function renderPhotos() {
  previewUrls.forEach((url) => URL.revokeObjectURL(url));
  previewUrls = [];
  $('#photo-previews').replaceChildren(...photos.map((photo, index) => {
    const url = URL.createObjectURL(photo);
    previewUrls.push(url);
    const image = el('img', { src: url, alt: '' });
    image.addEventListener('error', () => image.replaceWith(el('span', { class: 'photo-fallback' }, 'Keine Vorschau')), { once: true });
    return el('li', {}, image, el('span', { class: 'preview-name' }, photo.name),
      el('button', { type: 'button', class: 'preview-remove', 'aria-label': `${photo.name} entfernen`, onclick: () => removePhoto(index) }, 'Entfernen'));
  }));
  $('#photo-count').textContent = photos.length
    ? `${photos.length} von ${MAX_PHOTOS} Fotos, zusammen ${formatBytes(photos.reduce((sum, photo) => sum + photo.size, 0))}.`
    : 'Bis zu 5 Fotos, je höchstens 25 MB. JPG, PNG, WebP oder HEIC.';
  $('#photo-add').textContent = photos.length ? 'Weitere Fotos auswählen' : 'Fotos auswählen';
  $('#photo-add').hidden = photos.length >= MAX_PHOTOS;
}

function contentChanged() {
  // Kam die letzte Sendung vielleicht doch an, würde dieselbe ID die neue Fassung verschlucken.
  if (lastAttemptFailed) $('#submission-id').value = crypto.randomUUID();
  lastAttemptFailed = false;
}

function removePhoto(index) {
  photos.splice(index, 1);
  contentChanged();
  say($('#photo-error'));
  renderPhotos();
  photosInput.focus();
}

function addPhotos(files) {
  const merged = mergePhotos(photos, files);
  photos = merged.photos;
  contentChanged();
  renderPhotos();
  say($('#photo-error'), merged.issue);
}

/* ---------- Absenden ---------- */

function validate() {
  fieldError(titleInput, titleInput.value.trim() ? '' : 'Gib deiner Beschwerde einen Titel.');
  fieldError(detailsInput, detailsInput.value.trim() ? '' : 'Erzähl kurz, was passiert ist.');
  const invalid = $('[aria-invalid="true"]', form);
  invalid?.focus();
  return !invalid;
}

function setSending(value, label = 'Beschwerde einreichen') {
  sending = value;
  $('.cells', form).inert = value;
  $('#submit-button').disabled = value;
  $('#submit-button').textContent = label;
  if (!value) $('#upload-progress').hidden = true;
}

function showProgress(percent) {
  if (!photos.length) return;
  $('#upload-progress').hidden = false;
  $('#upload-progress').setAttribute('aria-valuenow', percent);
  $('#upload-progress-bar').style.width = `${percent}%`;
  $('#submit-button').textContent = percent < 100 ? `Fotos werden übertragen, ${percent} %` : 'Wird gestempelt …';
}

async function submit(event) {
  event.preventDefault();
  if (sending || !validate()) return;
  say($('#form-message'));
  setSending(true, 'Wird eingereicht …');
  const sent = {
    title: titleInput.value.trim(),
    photoCount: photos.length,
  };
  try {
    const data = new FormData();
    data.set('submissionId', $('#submission-id').value);
    data.set('title', titleInput.value);
    data.set('details', detailsInput.value);
    data.set('category', $('#category').value);
    data.set('priority', field('priority').value);
    data.set('mood', field('mood').value);
    for (const [index, original] of photos.entries()) {
      const photo = await makeViewable(original);
      data.append('photos', photo, photo.name);
      data.append('thumbnails', await createThumbnail(photo) || new Blob([]), `vorschau-${index}`);
    }
    const result = await upload('/api/complaints', data, showProgress);
    rememberMine(result.complaint.id);
    nudgePush();
    showReceipt({ ...sent, id: result.complaint.id });
  } catch (error) {
    lastAttemptFailed = true;
    say($('#form-message'), error.code === 'portal_session'
      ? 'Deine Anmeldung ist abgelaufen. Lade die Seite neu und melde dich an, dein Text bleibt gespeichert. Fotos musst du danach noch einmal auswählen.'
      : `${error.message} Dein Text ist noch da.`);
  } finally {
    setSending(false);
  }
}

function showReceipt({ id, title, photoCount }) {
  $('#receipt-stamp-date').textContent = new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium' }).format(new Date());
  $('#receipt-number').textContent = caseNumber(id);
  $('#receipt-subject').textContent = title;
  $('#receipt-photos').textContent = photoCount ? plural(photoCount, 'Foto', 'Fotos') : 'Keine';
  resetForm();
  form.hidden = true;
  receipt.hidden = false;
  $('#receipt-title').focus({ preventScroll: true });
  $('.scene').scrollIntoView({ block: 'start', behavior: 'instant' });
  clerkSays('Gestempelt! Das sehen wir uns an.', 6000);
  setTimeout(() => floatHearts($('.stamp-big'), 14), 650);
  loadMine();
}

export function showForm() {
  receipt.hidden = true;
  form.hidden = false;
  syncTextareas();
}

/* ---------- Deine Beschwerden ---------- */

const mineIds = () => {
  const ids = storage.get(MINE, []);
  return Array.isArray(ids) ? ids : [];
};

export function rememberMine(id) {
  storage.set(MINE, [id, ...mineIds().filter((known) => known !== id)].slice(0, 50));
}

const signature = (item) => `${item.status}|${item.responseText}|${item.resolutionText}`;
let mine = [];

function renderMineBadge() {
  const seen = storage.get(SEEN, {});
  const fresh = mine.filter((item) => item.status !== 'new' || item.responseText || item.resolutionText)
    .filter((item) => seen[item.id] !== signature(item)).length;
  $('#mine-link').hidden = !mine.length;
  $('#mine-badge').hidden = !fresh;
  $('#mine-badge').textContent = `${fresh} neu`;
}

const REACTIONS = { accepted: ['💗', 'Angenommen'], more: ['🙄', 'Da fehlt noch was'] };

function reactionButtons(item) {
  return el('div', { class: 'reactions', role: 'group', 'aria-label': 'Deine Rückmeldung zur Antwort' }, Object.entries(REACTIONS).map(([reaction, [mood, label]]) => {
    const heart = moodHeart(mood);
    heart.setAttribute('aria-hidden', 'true');
    return el('button', {
      type: 'button',
      class: 'reaction',
      'aria-pressed': String(item.reaction === reaction),
      onclick: async (event) => {
        if (item.reaction === reaction) return;
        const group = event.currentTarget.parentElement;
        const buttons = [...group.children];
        buttons.forEach((button) => { button.disabled = true; });
        try {
          await api('/api/complaints/reaction', { method: 'POST', body: { id: item.id, reaction } });
          item.reaction = reaction;
          nudgePush();
          if (reaction === 'accepted') floatHearts(event.target.closest('.reaction') || group, 10);
          const next = reactionButtons(item);
          group.replaceWith(next);
          $('[aria-pressed="true"]', next).focus({ preventScroll: true });
          toast(reaction === 'accepted' ? 'Angenommen. Das Postfach freut sich.' : 'Weitergeleitet. Da kommt bestimmt noch was.');
        } catch (error) {
          buttons.forEach((button) => { button.disabled = false; });
          toast(error.message);
        }
      },
    }, heart, label);
  }));
}

function ticket(item) {
  return el('li', { class: 'ticket' },
    moodHeart(item.mood),
    el('div', { class: 'ticket-body' },
      el('p', { class: 'meta' }, `${caseNumber(item.id)}, ${formatDate(item.createdAt, true)}`),
      el('h3', {}, item.title),
      item.responseText && el('div', { class: 'reply' }, el('h4', {}, 'Antwort'), el('p', {}, item.responseText)),
      item.resolutionText && el('div', { class: 'reply' }, el('h4', {}, 'Wiedergutmachung'), el('p', {}, item.resolutionText)),
      (item.responseText || item.resolutionText) && reactionButtons(item),
      !item.responseText && !item.resolutionText && el('p', { class: 'hint' }, item.status === 'new' ? 'Liegt im Postfach.' : 'Noch keine Antwort.')),
    stamp(item.status));
}

export async function loadMine() {
  const ids = mineIds();
  if (!ids.length) return;
  try {
    ({ complaints: mine } = await api('/api/complaints/status', { method: 'POST', body: { ids } }));
  } catch {
    return; // Der Schalter funktioniert auch ohne diese Übersicht; beim nächsten Besuch wird neu geladen.
  }
  $('#mine-list').replaceChildren(...mine.map(ticket));
  $('#meine').hidden = !mine.length;
  renderMineBadge();
}

function markMineSeen() {
  storage.set(SEEN, Object.fromEntries(mine.map((item) => [item.id, signature(item)])));
  renderMineBadge();
  clearNotifications(mine.map((item) => item.id));
  navigator.clearAppBadge?.().catch(() => undefined);
}

export function setupCounter() {
  setupClerk();
  $('#submission-id').value = crypto.randomUUID();
  restoreDraft();
  syncTextareas();

  form.addEventListener('submit', submit);
  form.addEventListener('input', (event) => {
    if (event.target === photosInput) return;
    contentChanged();
    if (event.target === titleInput || event.target === detailsInput) fieldError(event.target, '');
    if (event.target.name === 'mood') setClerkMood(event.target.value);
    syncTextareas();
    saveDraft();
  });
  $('#discard-draft').addEventListener('click', () => { resetForm(); titleInput.focus(); });
  window.addEventListener('resize', syncTextareas);
  document.fonts?.ready.then(syncTextareas);

  photosInput.addEventListener('change', () => {
    const files = [...photosInput.files];
    photosInput.value = ''; // Damit sich ein entferntes Foto erneut auswählen lässt.
    addPhotos(files);
  });
  // Neben die Fläche gefallene Dateien würde der Browser sonst öffnen und die Seite verlassen.
  for (const type of ['dragover', 'drop']) window.addEventListener(type, (event) => event.preventDefault());
  dropZone.addEventListener('dragover', () => dropZone.classList.add('is-dragging'));
  dropZone.addEventListener('dragleave', (event) => {
    if (!dropZone.contains(event.relatedTarget)) dropZone.classList.remove('is-dragging');
  });
  dropZone.addEventListener('drop', (event) => {
    dropZone.classList.remove('is-dragging');
    if (event.dataTransfer?.files.length) addPhotos([...event.dataTransfer.files]);
  });

  $('#new-complaint').addEventListener('click', () => { showForm(); form.scrollIntoView(); titleInput.focus({ preventScroll: true }); });
  $('#logout-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    storage.remove(DRAFT);
    // Höchstens kurz warten: Abmelden muss auch ohne Zustelldienst klappen.
    await Promise.race([forgetPush().catch(() => undefined), new Promise((resolve) => { setTimeout(resolve, 2500); })]);
    event.target.submit();
  });

  new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) markMineSeen();
  }, { threshold: 0, rootMargin: '0px 0px -30% 0px' }).observe($('#mine-list'));
}
