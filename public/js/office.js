import { api } from './api.js';
import { setupBackup } from './backup.js';
import { openPhotos, photoImage } from './photos.js';
import { clearNotifications, nudgePush, renewPush, showDevices } from './push.js';
import {
  $, $$, PRIORITIES, STATUSES, caseNumber, confirmDialog, el, emptyNote, formatBytes, formatDate, moodHeart, moodName, plural, say, stamp, toast,
} from './ui.js';

const PRIORITY_RANK = { urgent: 0, high: 1, normal: 2, low: 3 };
const REFRESH_MS = 60_000;
const SESSION_OVER = 'Deine Sitzung ist abgelaufen. Bitte melde dich neu an.';
const REACTIONS = {
  accepted: { mood: '💗', short: 'Angenommen', text: 'Deine Antwort wurde angenommen.' },
  more: { mood: '🙄', short: 'Da fehlt noch was', text: 'Da fehlt noch was. Ergänze deine Antwort, dann klingelt es am Schalter erneut.' },
};
const EVENT_FIELDS = { responseText: 'Antwort', resolutionText: 'Wiedergutmachung', dueAt: 'Wiedervorlage', title: 'Titel', details: 'Beschreibung', category: 'Kategorie', priority: 'Dringlichkeit', mood: 'Stimmung' };

const view = { filter: 'all', query: '', category: '', priority: '', sort: 'newest', openId: '' };
let active = [];
let trash = [];
let loadedAt = 0;
let loading = null;
let photoBytes = 0;
const events = new Map();
/** Noch nicht gespeicherte Antworten, damit beim Blättern oder Aktualisieren nichts verloren geht. */
const drafts = new Map();

const inTrash = (item) => Boolean(item.deletedAt);
const source = () => (view.filter === 'trash' ? trash : active);
const find = (id) => active.find((item) => item.id === id) || trash.find((item) => item.id === id);

/* ---------- Laden und Anmelden ---------- */

function showLogin(message = '') {
  active = [];
  trash = [];
  loadedAt = 0;
  $('#dashboard').hidden = true;
  $('#login-panel').hidden = false;
  say($('#login-message'), message);
  $('#password').focus();
}

function report(error) {
  if (error.status === 401) showLogin(SESSION_OVER);
  else toast(error.message);
}

async function fetchAll(trashed) {
  const items = new Map();
  for (let page = 1; ; page += 1) {
    const data = await api(`/api/complaints?page=${page}&limit=60&trash=${trashed ? 1 : 0}`);
    for (const item of data.complaints) items.set(item.id, item);
    if (!data.pagination.hasMore) return [...items.values()];
  }
}

async function load(quiet) {
  say($('#dashboard-message'));
  try {
    const { authenticated } = await api('/api/admin/session');
    if (!authenticated) {
      showLogin(loadedAt ? SESSION_OVER : '');
      return;
    }
    $('#login-panel').hidden = true;
    $('#dashboard').hidden = false;
    if (!loadedAt) {
      $('#office-summary').textContent = 'Beschwerden werden geladen …';
      $('#desk').hidden = true;
    }
    const lists = await Promise.all([fetchAll(false), fetchAll(true)]);
    const shown = JSON.stringify(find($('#case').dataset.id));
    [active, trash] = lists;
    events.clear();
    loadedAt = Date.now();
    $('#desk').hidden = false;
    // Unveränderte Beschwerde stehen lassen: Wer gerade tippt, verliert sonst den Cursor.
    const shownId = $('#case').dataset.id;
    showWhereItIs(view.openId);
    if (shown && (!view.openId || view.openId === shownId) && shown === JSON.stringify(find(shownId))) renderList(visibleItems(), shownId);
    else render();
    if (!quiet) {
      renewPush('office').then(showDevices).catch(() => undefined);
      await loadHealth();
    }
  } catch (error) {
    if (error.status === 401) showLogin(SESSION_OVER);
    else if (!quiet) {
      $('#login-panel').hidden = true;
      $('#dashboard').hidden = false;
      if (!loadedAt) $('#office-summary').textContent = '';
      say($('#dashboard-message'), error.message);
    }
  }
}

/** Wechselt vom oder zum Papierkorb, wenn die gesuchte Beschwerde dort liegt. */
function showWhereItIs(id) {
  const item = find(id);
  if (item && inTrash(item) !== (view.filter === 'trash')) view.filter = inTrash(item) ? 'trash' : 'all';
}

export function refreshOffice() {
  if (loadedAt && !$('dialog[open]')) refresh(true);
}

function refresh(quiet = false) {
  loading ??= load(quiet).finally(() => { loading = null; });
  return loading;
}

/* ---------- Liste ---------- */

function visibleItems() {
  const query = view.query.trim().toLocaleLowerCase('de-DE');
  const newest = (a, b) => b.createdAt.localeCompare(a.createdAt);
  const sorters = {
    newest,
    oldest: (a, b) => -newest(a, b),
    priority: (a, b) => (PRIORITY_RANK[a.priority] ?? 4) - (PRIORITY_RANK[b.priority] ?? 4) || newest(a, b),
    due: (a, b) => (a.dueAt || '9').localeCompare(b.dueAt || '9') || newest(a, b),
  };
  return source()
    .filter((item) => ['all', 'trash'].includes(view.filter) || item.status === view.filter)
    .filter((item) => !view.category || item.category === view.category)
    .filter((item) => !view.priority || (item.priority || 'none') === view.priority)
    .filter((item) => !query || [item.title, item.details, item.category, item.responseText, item.resolutionText, caseNumber(item.id)]
      .some((text) => (text || '').toLocaleLowerCase('de-DE').includes(query)))
    .sort(sorters[view.sort]);
}

const isDue = (item) => item.dueAt && item.status !== 'resolved' && new Date(item.dueAt) <= new Date();

function row(item, currentId) {
  return el('li', {}, el('a', {
    class: 'file', href: `#admin/${item.id}`, 'aria-current': item.id === currentId ? 'true' : null, 'data-status': item.status,
  },
  moodHeart(item.mood),
  el('span', { class: 'file-text' },
    el('strong', {}, item.title),
    el('span', { class: 'meta' }, [
      formatDate(item.createdAt, true),
      PRIORITIES[item.priority],
      item.photos.length ? plural(item.photos.length, 'Foto', 'Fotos') : '',
      REACTIONS[item.reaction]?.short,
      isDue(item) ? 'Wiedervorlage fällig' : '',
    ].filter(Boolean).join(', '))),
  !inTrash(item) && stamp(item.status)));
}

function emptyText() {
  if (view.query || view.category || view.priority) return 'Nichts gefunden. Ändere die Suche oder die Filter.';
  return {
    all: 'Keine einzige Beschwerde. Verdächtig ruhig.',
    new: 'Nichts Neues. Alles wurde gehört.',
    heard: 'Gerade wartet nichts auf eine Lösung.',
    resolved: 'Noch nichts erledigt.',
    trash: 'Der Papierkorb ist leer.',
  }[view.filter];
}

/** Anzahl neuer Beschwerden im Tab und, wo möglich, am App-Symbol. */
function announceNew(count) {
  if (!$('#admin-view').hidden) document.title = `${count ? `(${count}) ` : ''}Postfach – Booboo Beschwerde Portal`;
  (count ? navigator.setAppBadge?.(count) : navigator.clearAppBadge?.())?.catch(() => undefined);
}

function renderList(items, currentId) {
  const count = (status) => active.filter((item) => item.status === status).length;
  const counts = { all: active.length, new: count('new'), heard: count('heard'), resolved: count('resolved'), trash: trash.length };
  for (const node of $$('[data-count]')) node.textContent = counts[node.dataset.count];
  for (const tab of $$('.tabs button')) tab.setAttribute('aria-pressed', String(tab.dataset.filter === view.filter));

  const due = active.filter(isDue).length;
  announceNew(counts.new);
  $('#office-summary').textContent = [
    counts.new ? `${plural(counts.new, 'neue Beschwerde wartet', 'neue Beschwerden warten')} auf ein offenes Ohr.` : 'Keine neuen Beschwerden.',
    due ? `${plural(due, 'Wiedervorlage ist', 'Wiedervorlagen sind')} fällig.` : '',
  ].filter(Boolean).join(' ');

  const categories = [...new Set([...active, ...trash].map((item) => item.category))].sort((a, b) => a.localeCompare(b, 'de-DE'));
  $('#category-filter').replaceChildren(new Option('Alle Kategorien', ''), ...categories.map((name) => new Option(name, name)));
  if (!categories.includes(view.category)) view.category = '';
  $('#category-filter').value = view.category;

  $('#complaint-list').replaceChildren(...(items.length
    ? items.map((item) => row(item, currentId))
    : [emptyNote('li', emptyText())]));
}

/* ---------- Geöffnete Beschwerde ---------- */

function describeEvent(event) {
  const labels = STATUSES;
  if (event.type === 'created') return 'Eingereicht';
  if (event.type === 'deleted') return 'In den Papierkorb gelegt';
  if (event.type === 'restored') return 'Aus dem Papierkorb geholt';
  if (event.type === 'reaction') return `Rückmeldung: ${REACTIONS[event.payload?.reaction]?.short || '?'}`;
  if (event.type === 'imported') return 'Aus einem Backup zurückgeholt';
  if (event.type === 'status_changed') return `${labels[event.payload?.from] || '?'} → ${labels[event.payload?.to] || '?'}`;
  const fields = (event.payload?.fields || []).map((name) => EVENT_FIELDS[name]).filter(Boolean);
  return fields.length ? `Geändert: ${fields.join(', ')}` : 'Bearbeitet';
}

function historyList(id) {
  return el('ol', { class: 'history' }, (events.get(id) || []).map((event) => el('li', {},
    el('span', {}, describeEvent(event)), el('time', { datetime: event.createdAt }, formatDate(event.createdAt)))));
}

async function loadHistory(id) {
  if (events.has(id)) return;
  try {
    const { complaint } = await api(`/api/complaints/${encodeURIComponent(id)}`);
    events.set(id, complaint.events);
    const slot = $('.history', $('#case'));
    if ($('#case').dataset.id === id && slot) slot.replaceWith(historyList(id));
  } catch (error) {
    if (error.status === 401) report(error);
  }
}

function localInputValue(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.valueOf())) return '';
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

const savedReply = (item) => ({ responseText: item.responseText, resolutionText: item.resolutionText, dueAt: localInputValue(item.dueAt) });

function replyForm(item) {
  const values = drafts.get(item.id) || savedReply(item);
  const response = el('textarea', { id: 'reply-response', rows: 4, maxlength: 2000, placeholder: 'Was möchtest du dazu sagen?' });
  const resolution = el('textarea', { id: 'reply-resolution', rows: 2, maxlength: 2000, placeholder: 'Eis, Blumen, Abwasch für eine Woche' });
  const due = el('input', { id: 'reply-due', type: 'datetime-local' });
  response.value = values.responseText;
  resolution.value = values.resolutionText;
  due.value = values.dueAt;
  const save = el('button', { class: 'button', type: 'submit' }, 'Antwort speichern');
  const read = () => ({ responseText: response.value, resolutionText: resolution.value, dueAt: due.value });
  const dueNote = el('span', { class: 'optional' });
  const sync = () => {
    // Safari zeigt im leeren Feld das heutige Datum an, als wäre es eingetragen.
    dueNote.textContent = due.value ? 'nur für dich' : 'nur für dich, noch keine gesetzt';
    due.classList.toggle('is-empty', !due.value);
    const dirty = JSON.stringify(read()) !== JSON.stringify(savedReply(item));
    if (dirty) drafts.set(item.id, read());
    else drafts.delete(item.id);
    save.disabled = !dirty;
  };
  sync();
  return el('form', {
    class: 'reply-form',
    oninput: sync,
    onsubmit: async (event) => {
      event.preventDefault();
      const sent = read();
      save.disabled = true;
      try {
        // Nur geänderte Felder senden, damit eine ältere Ansicht nichts Neueres überschreibt.
        const before = savedReply(item);
        const body = Object.fromEntries(Object.entries(sent).filter(([key, value]) => value !== before[key]));
        if ('dueAt' in body) body.dueAt = body.dueAt ? new Date(body.dueAt).toISOString() : null;
        const updated = await patch(item.id, body);
        const current = drafts.get(item.id);
        if (JSON.stringify(current) === JSON.stringify(sent) || !current) drafts.delete(item.id);
        apply(updated);
        toast('Antwort gespeichert.');
      } catch (error) {
        save.disabled = false;
        report(error);
      }
    },
  },
  el('div', { class: 'cells' },
    el('div', { class: 'cell' }, el('label', { class: 'cell-label', for: 'reply-response' }, 'Deine Antwort'), response),
    el('div', { class: 'cell' }, el('label', { class: 'cell-label', for: 'reply-resolution' }, 'Wiedergutmachung'), resolution),
    el('div', { class: 'cell' }, el('label', { class: 'cell-label', for: 'reply-due' }, 'Wiedervorlage ', dueNote), due)),
  el('div', { class: 'reply-foot' }, save, el('p', { class: 'hint' }, 'Antwort und Wiedergutmachung erscheinen am Schalter unter „Deine Beschwerden“.')));
}

function photoGrid(item) {
  return el('ul', { class: 'evidence' }, item.photos.map((photo, index) => el('li', {}, el('button', {
    type: 'button', 'aria-label': `Foto ${index + 1} von ${item.photos.length} öffnen: ${photo.filename}`, onclick: () => openPhotos(item.photos, index),
  }, photoImage(`/api/photos/${encodeURIComponent(photo.id)}?variant=thumb`, photo.filename, { loading: 'lazy' })))));
}

function statusSwitch(item) {
  return el('div', { class: 'status-switch', role: 'group', 'aria-label': 'Status' }, Object.entries(STATUSES).map(([status, label]) => el('button', {
    type: 'button',
    'data-status': status,
    'aria-pressed': String(item.status === status),
    onclick: async (event) => {
      if (item.status === status) return;
      const buttons = $$('button', event.currentTarget.parentElement);
      buttons.forEach((button) => { button.disabled = true; });
      try {
        apply(await patch(item.id, { status }));
        toast(`Gestempelt: ${label}.`);
        $(`.status-switch [data-status="${status}"]`)?.focus({ preventScroll: true });
      } catch (error) {
        buttons.forEach((button) => { button.disabled = false; });
        report(error);
      }
    },
  }, label)));
}

function renderCase(item) {
  const box = $('#case');
  const isNew = box.dataset.id !== (item?.id || '');
  box.dataset.id = item?.id || '';
  if (!item) {
    box.replaceChildren(emptyNote('p', 'Hier erscheint die ausgewählte Beschwerde.'));
    return;
  }
  const facts = [moodName(item.mood), item.category, PRIORITIES[item.priority]].filter(Boolean).join(', ');
  box.replaceChildren(
    el('a', { class: 'link case-back', href: '#admin' }, 'Zurück zur Liste'),
    el('header', { class: 'case-head' },
      moodHeart(item.mood),
      el('div', {},
        el('p', { class: 'meta' }, `${caseNumber(item.id)}, eingegangen ${formatDate(item.createdAt)}`),
        el('h2', { tabindex: '-1' }, item.title),
        el('p', { class: 'case-facts' }, facts)),
      !inTrash(item) && stamp(item.status)),
    el('p', { class: 'case-text' }, item.details),
    item.photos.length ? photoGrid(item) : '',
    inTrash(item)
      ? el('div', { class: 'case-trash' },
        el('p', {}, `Liegt seit ${formatDate(item.deletedAt)} im Papierkorb. Sie bleibt dort, bis du sie wiederherstellst oder endgültig löschst.`),
        item.responseText ? el('div', { class: 'reply' }, el('h3', {}, 'Antwort'), el('p', {}, item.responseText)) : '',
        item.resolutionText ? el('div', { class: 'reply' }, el('h3', {}, 'Wiedergutmachung'), el('p', {}, item.resolutionText)) : '',
        el('div', { class: 'case-actions' },
          el('button', { class: 'button', type: 'button', onclick: (event) => restore(item.id, event.currentTarget) }, 'Wiederherstellen'),
          el('button', { class: 'button button-soft', type: 'button', onclick: (event) => purge(item, event.currentTarget) }, 'Endgültig löschen')))
      : el('div', {},
        el('h3', {}, 'Stempel'), statusSwitch(item),
        REACTIONS[item.reaction] ? el('p', { class: 'feedback' }, moodHeart(REACTIONS[item.reaction].mood), el('span', {}, REACTIONS[item.reaction].text)) : '',
        replyForm(item)),
    el('details', { class: 'case-history', open: !isNew && $('.case-history', box)?.open }, el('summary', {}, 'Verlauf'), historyList(item.id)),
    inTrash(item) ? '' : el('div', { class: 'case-actions' },
      el('button', { class: 'link', type: 'button', onclick: () => openEditor(item) }, 'Beschwerde bearbeiten'),
      el('button', { class: 'link', type: 'button', onclick: (event) => discard(item, event.currentTarget) }, 'In den Papierkorb')),
  );
  loadHistory(item.id);
  if (view.openId === item.id) clearNotifications([item.id]);
}

function render() {
  const items = visibleItems();
  const opened = source().find((item) => item.id === view.openId);
  const current = opened || items[0];
  // Auf schmalen Bildschirmen zeigt der Tisch entweder die Liste oder die geöffnete Beschwerde.
  $('#desk').classList.toggle('is-open', Boolean(opened));
  renderList(items, current?.id);
  renderCase(current);
}

/** Nur die Liste neu zeichnen, wenn die offene Beschwerde gleich bleibt: So behält ein Textfeld seinen Cursor. */
function renderFiltered() {
  const items = visibleItems();
  const shownId = $('#case').dataset.id;
  if (items.some((item) => item.id === shownId)) renderList(items, shownId);
  else render();
}

/* ---------- Aktionen ---------- */

async function patch(id, body) {
  const { complaint } = await api(`/api/complaints/${encodeURIComponent(id)}`, { method: 'PATCH', body });
  nudgePush();
  return complaint;
}

function apply(updated) {
  events.set(updated.id, updated.events);
  const index = active.findIndex((item) => item.id === updated.id);
  if (index >= 0) active[index] = updated;
  // Passt die Beschwerde nicht mehr zum Filter, bleibt sie trotzdem offen, bis man weiterblättert.
  if (view.openId !== updated.id && $('#case').dataset.id === updated.id) keepOpen(updated.id);
  render();
}

function keepOpen(id) {
  if (matchMedia('(min-width: 900px)').matches) {
    view.openId = id;
    history.replaceState(null, '', `#admin/${id}`);
  }
}

function closeCase() {
  view.openId = '';
  history.replaceState(null, '', '#admin');
}

async function discard(item, button) {
  button.disabled = true;
  try {
    const { deletedAt } = await api(`/api/complaints/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
    active = active.filter((other) => other.id !== item.id);
    trash = [{ ...item, deletedAt: deletedAt || new Date().toISOString() }, ...trash.filter((other) => other.id !== item.id)];
    events.delete(item.id);
    closeCase();
    render();
    toast('In den Papierkorb gelegt.', { label: 'Rückgängig', run: () => restore(item.id) });
  } catch (error) {
    button.disabled = false;
    report(error);
  }
}

async function restore(id, button = null) {
  if (button) button.disabled = true;
  try {
    await api(`/api/complaints/${encodeURIComponent(id)}/restore`, { method: 'POST' });
    const item = trash.find((other) => other.id === id);
    trash = trash.filter((other) => other.id !== id);
    if (item) active = [{ ...item, deletedAt: null }, ...active.filter((other) => other.id !== id)];
    events.delete(id);
    if (view.openId === id) closeCase();
    render();
    toast('Beschwerde liegt wieder im Postfach.');
  } catch (error) {
    if (button) button.disabled = false;
    report(error);
  }
}

async function purge(item, button) {
  const sure = await confirmDialog({
    title: 'Endgültig löschen?',
    text: `„${item.title}“ wird ${item.photos.length ? 'mit allen Fotos ' : ''}für immer gelöscht. Das lässt sich nicht rückgängig machen.`,
    confirm: 'Endgültig löschen',
  });
  if (!sure) return;
  button.disabled = true;
  try {
    await api(`/api/complaints/${encodeURIComponent(item.id)}?permanent=1`, { method: 'DELETE' });
    trash = trash.filter((other) => other.id !== item.id);
    drafts.delete(item.id);
    closeCase();
    render();
    toast('Endgültig gelöscht.');
    loadHealth();
  } catch (error) {
    button.disabled = false;
    report(error);
  }
}

let editing = null;
function openEditor(item) {
  editing = item;
  const category = $('#edit-category');
  $$('[data-old]', category).forEach((option) => option.remove());
  if (![...category.options].some((option) => option.value === item.category)) {
    category.prepend(el('option', { 'data-old': true }, item.category));
  }
  $('#edit-title').value = item.title;
  category.value = item.category;
  $('#edit-priority').value = item.priority || '';
  $('#edit-details').value = item.details;
  say($('#edit-message'));
  $('#edit-dialog').showModal();
}

async function saveEdit(event) {
  event.preventDefault();
  const button = $('#save-edit');
  const body = {
    title: $('#edit-title').value,
    category: $('#edit-category').value,
    priority: $('#edit-priority').value || null,
    details: $('#edit-details').value,
  };
  if (!body.title.trim() || !body.details.trim()) {
    say($('#edit-message'), 'Titel und Beschreibung dürfen nicht leer sein.');
    return;
  }
  button.disabled = true;
  try {
    const updated = await patch(editing.id, body);
    $('#edit-dialog').close();
    apply(updated);
    toast('Änderungen gespeichert.');
  } catch (error) {
    if (error.status === 401) {
      $('#edit-dialog').close();
      report(error);
    } else say($('#edit-message'), error.message);
  } finally {
    button.disabled = false;
  }
}

/* ---------- Sicherung und Speicher ---------- */

async function loadHealth(deep = false) {
  const badge = $('#health-badge');
  try {
    const data = await api(`/api/admin/health${deep ? '?deep=1' : ''}`);
    photoBytes = data.photos.bytes;
    say($('#password-warning'), data.samePassword ? 'Achtung: Portal und Postfach haben dasselbe Passwort. Damit kann jeder ins Postfach, der sich beschweren darf. Ändere BOOBOO_ADMIN_PASSWORD in Cloudflare.' : '');
    const scan = data.integrity;
    badge.textContent = data.healthy ? 'alles in Ordnung' : 'braucht einen Blick';
    badge.dataset.ok = String(data.healthy);
    const facts = [
      ['Beschwerden', String(data.complaints)],
      ['Fotos', `${data.photos.count}, zusammen ${formatBytes(data.photos.bytes)}`],
      data.cleanupJobs ? ['Offene Fotolöschungen', String(data.cleanupJobs)] : null,
      scan && !scan.error ? ['Fehlende Fotodateien', String(scan.missingCount)] : null,
      scan && !scan.error ? ['Verwaiste Fotodateien', String(scan.orphanedCount)] : null,
    ].filter(Boolean);
    $('#health-content').replaceChildren(...facts.map(([term, value]) => el('div', {}, el('dt', {}, term), el('dd', {}, value))));
    $('#repair-orphans').hidden = !scan?.orphanedCount;
    if (deep) $('#health-message').textContent = scan.error || (scan.missingCount ? 'Zu manchen Einträgen fehlt die Fotodatei.' : 'Alle Fotos sind da, wo sie sein sollen.');
  } catch (error) {
    badge.textContent = 'nicht erreichbar';
    badge.dataset.ok = 'false';
    if (error.status === 401) report(error);
    else $('#health-message').textContent = error.message;
  }
}

async function whileBusy(button, task) {
  button.disabled = true;
  try { await task(); } finally { button.disabled = false; }
}

async function repairOrphans() {
  if (!(await confirmDialog({
    title: 'Verwaiste Dateien löschen?',
    text: 'Gelöscht werden nur Fotodateien, die zu keiner Beschwerde gehören, etwa von abgebrochenen Uploads. Beschwerden und ihre Fotos bleiben unberührt.',
    confirm: 'Dateien löschen',
  }))) return;
  try {
    const { removed, remaining } = await api('/api/admin/health', { method: 'POST', body: { action: 'repair-orphans' } });
    toast(`${plural(removed, 'Datei', 'Dateien')} gelöscht${remaining ? `, ${remaining} noch übrig` : ''}.`);
    await loadHealth(true);
  } catch (error) {
    report(error);
  }
}

/* ---------- Aufbau ---------- */

let listScroll = 0;

export function openOffice(id, entered = false) {
  const changed = view.openId !== id;
  const narrow = !matchMedia('(min-width: 900px)').matches;
  if (!view.openId && id) listScroll = window.scrollY;
  view.openId = id;
  const item = find(id);
  showWhereItIs(id);
  if (!loadedAt) {
    refresh();
    return;
  }
  render();
  if (changed && id && item) {
    $('#case h2').focus({ preventScroll: true });
    if (narrow) window.scrollTo({ top: 0, behavior: 'instant' });
  } else if (changed && !id && narrow) window.scrollTo({ top: listScroll, behavior: 'instant' });
  if (entered || (id && !item) || Date.now() - loadedAt > REFRESH_MS) refresh();
}

export function setupOffice() {
  $('#login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = $('[type="submit"]', event.currentTarget);
    const password = $('#password');
    say($('#login-message'));
    await whileBusy(button, async () => {
      try {
        await api('/api/admin/session', { method: 'POST', body: { password: password.value } });
        password.value = '';
        await refresh();
      } catch (error) {
        say($('#login-message'), error.message);
        password.select();
      }
    });
  });

  $('#admin-logout').addEventListener('click', async () => {
    if (drafts.size && !(await confirmDialog({ title: 'Antwort nicht gespeichert', text: 'Eine angefangene Antwort geht beim Abschließen verloren.', confirm: 'Trotzdem abschließen' }))) return;
    try {
      await api('/api/admin/session', { method: 'DELETE' });
      drafts.clear();
      location.hash = '';
      showLogin();
      toast('Postfach abgeschlossen.');
    } catch (error) {
      report(error);
    }
  });
  $('#refresh-dashboard').addEventListener('click', (event) => whileBusy(event.currentTarget, async () => {
    await refresh();
    if (loadedAt && $('#dashboard-message').hidden) toast('Postfach ist aktuell.');
  }));

  $$('.tabs button').forEach((tab) => tab.addEventListener('click', () => {
    view.filter = tab.dataset.filter;
    closeCase();
    render();
    $('#complaint-list').scrollTop = 0;
  }));
  $('#complaint-search').addEventListener('input', (event) => { view.query = event.target.value; renderFiltered(); });
  for (const [selector, key] of [['#category-filter', 'category'], ['#priority-filter', 'priority'], ['#sort-order', 'sort']]) {
    $(selector).addEventListener('change', (event) => { view[key] = event.target.value; renderFiltered(); });
  }

  $('#edit-form').addEventListener('submit', saveEdit);
  $('#deep-health').addEventListener('click', (event) => whileBusy(event.currentTarget, () => loadHealth(true)));
  $('#repair-orphans').addEventListener('click', (event) => whileBusy(event.currentTarget, repairOrphans));
  setupBackup({
    getPhotoBytes: () => photoBytes,
    refresh,
    getKnownIds: () => new Set([...active, ...trash].map((item) => item.id)),
    onError: report,
  });

  window.addEventListener('beforeunload', (event) => { if (drafts.size) event.preventDefault(); });
  const keepCurrent = () => {
    const visible = document.visibilityState === 'visible' && !$('#admin-view').hidden;
    if (visible && loadedAt && navigator.onLine && !$('dialog[open]') && Date.now() - loadedAt >= REFRESH_MS) refresh(true);
  };
  document.addEventListener('visibilitychange', keepCurrent);
  setInterval(keepCurrent, 5_000);
}
