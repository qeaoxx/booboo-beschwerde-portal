import { api } from './api.js';
import { createThumbnail } from './photos.js';
import { $, confirmDialog, formatBytes, formatDate, plural, say, toast } from './ui.js';

const LARGE_BACKUP = 300 * 1024 ** 2;

function toBase64(bytes) {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

function fromBase64(value) {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

const sha256 = async (bytes) => toBase64(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));

async function pipe(bytes, transform) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(transform)).arrayBuffer());
}

async function deriveKey(password, salt) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 250_000, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** Dateiformat: 4 Byte Kopflänge, JSON-Kopf, dann AES-256-GCM über den (gepackten) JSON-Inhalt. */
export async function encryptBackup(payload, password) {
  const plain = new TextEncoder().encode(JSON.stringify(payload));
  const compressed = 'CompressionStream' in globalThis;
  const packed = compressed ? await pipe(plain, new CompressionStream('gzip')) : plain;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await deriveKey(password, salt), packed));
  const header = new TextEncoder().encode(JSON.stringify({
    magic: 'BOOBOO-BACKUP', version: 1, compressed, salt: toBase64(salt), iv: toBase64(iv), createdAt: new Date().toISOString(),
  }));
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, header.length, false);
  return new Blob([length, header, cipher], { type: 'application/octet-stream' });
}

export async function decryptBackup(file, password) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let header;
  let bodyStart = 0;
  try {
    bodyStart = 4 + new DataView(bytes.buffer).getUint32(0, false);
    header = JSON.parse(new TextDecoder().decode(bytes.subarray(4, bodyStart)));
  } catch { /* Kein lesbarer Kopf: unten abgelehnt. */ }
  if (header?.magic !== 'BOOBOO-BACKUP') throw new Error('Das ist kein Booboo-Backup.');
  if (header.version !== 1) throw new Error('Dieses Backup stammt aus einer unbekannten Version.');
  let plain;
  try {
    const key = await deriveKey(password, fromBase64(header.salt));
    plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(header.iv) }, key, bytes.subarray(bodyStart)));
  } catch {
    throw new Error('Das Passwort stimmt nicht, oder die Datei ist beschädigt.');
  }
  if (header.compressed) plain = await pipe(plain, new DecompressionStream('gzip'));
  const payload = JSON.parse(new TextDecoder().decode(plain));
  if (payload?.manifest?.format !== 'booboo-portal-export' || !Array.isArray(payload.manifest.complaints) || !Array.isArray(payload.files)) {
    throw new Error('Das Backup enthält keine Portaldaten.');
  }
  for (const entry of payload.files) {
    if (await sha256(fromBase64(entry.data)) !== entry.sha256) throw new Error(`Das Foto „${entry.filename}“ im Backup ist beschädigt.`);
  }
  return payload;
}

async function collect(onStatus) {
  const manifest = await api('/api/admin/export');
  const files = [];
  const missing = [];
  for (const [index, photo] of manifest.photos.entries()) {
    onStatus(`Foto ${index + 1} von ${manifest.photos.length} wird geholt …`);
    const response = await fetch(photo.downloadUrl, { credentials: 'same-origin' });
    if (response.status === 404 || response.status === 410) {
      missing.push({ id: photo.id, filename: photo.filename }); // Ein verlorenes Foto darf nicht das ganze Backup verhindern.
      continue;
    }
    if (!response.ok) throw new Error(`„${photo.filename}“ ließ sich nicht laden. Bitte versuch es noch einmal.`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    files.push({ id: photo.id, filename: photo.filename, contentType: photo.contentType, sha256: await sha256(bytes), data: toBase64(bytes) });
  }
  return { manifest, files, missing };
}

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Schickt jede fehlende Beschwerde einzeln, damit ein Abbruch nur den Rest kostet. */
async function restoreMissing(payload, missing, onStatus) {
  const files = new Map(payload.files.map((file) => [file.id, file]));
  let lostPhotos = 0;
  for (const [index, complaint] of missing.entries()) {
    onStatus(`Beschwerde ${index + 1} von ${missing.length} wird zurückgeholt …`);
    const wanted = payload.manifest.photos.filter((photo) => photo.complaintId === complaint.id);
    const photos = wanted.filter((photo) => files.has(photo.id));
    lostPhotos += wanted.length - photos.length;
    const form = new FormData();
    form.set('record', JSON.stringify({ complaint, photos, events: payload.manifest.events.filter((event) => event.complaintId === complaint.id) }));
    for (const photo of photos) {
      const blob = new Blob([fromBase64(files.get(photo.id).data)], { type: photo.contentType });
      form.append('photos', blob, 'foto');
      form.append('thumbnails', await createThumbnail(blob) || new Blob([]), 'vorschau');
    }
    await api('/api/admin/import', { method: 'POST', body: form });
  }
  return lostPhotos;
}

export function setupBackup({ getPhotoBytes, refresh, getKnownIds, onError }) {
  const backupDialog = $('#backup-dialog');
  const verifyDialog = $('#verify-dialog');
  let selectedFile = null;
  let busy = false;

  // Während verschlüsselt wird, darf Escape den Vorgang nicht unsichtbar machen.
  for (const dialog of [backupDialog, verifyDialog]) dialog.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });

  $('#create-backup').addEventListener('click', async () => {
    const bytes = getPhotoBytes();
    if (bytes > LARGE_BACKUP && !(await confirmDialog({
      title: 'Großes Backup',
      text: `Die Fotos sind zusammen ${formatBytes(bytes)} groß. Auf einem Handy kann dafür der Speicher knapp werden, am Computer klappt es besser.`,
      confirm: 'Trotzdem erstellen',
    }))) return;
    $('#backup-form').reset();
    say($('#backup-message'));
    $('#backup-status').textContent = '';
    backupDialog.showModal();
  });

  $('#backup-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    const password = $('#backup-password').value;
    if (password.length < 10) {
      say($('#backup-message'), 'Das Passwort braucht mindestens 10 Zeichen.');
      $('#backup-password').focus();
      return;
    }
    const controls = [$('#backup-submit'), $('[data-close]', backupDialog), $('#backup-password')];
    const status = (text) => { $('#backup-status').textContent = text; };
    say($('#backup-message'));
    status('Beschwerden werden geholt …');
    busy = true;
    controls.forEach((control) => { control.disabled = true; });
    try {
      const payload = await collect(status);
      status('Wird verschlüsselt …');
      const now = new Date();
      const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
      download(await encryptBackup(payload, password), `booboo-backup-${day}.booboo`);
      backupDialog.close();
      const saved = `Backup erstellt: ${plural(payload.manifest.complaints.length, 'Beschwerde', 'Beschwerden')}, ${plural(payload.files.length, 'Foto', 'Fotos')}.`;
      toast(payload.missing.length ? `${saved} ${plural(payload.missing.length, 'Foto fehlt', 'Fotos fehlen')} im Speicher.` : saved);
    } catch (error) {
      say($('#backup-message'), error.message);
    } finally {
      busy = false;
      status('');
      controls.forEach((control) => { control.disabled = false; });
    }
  });

  $('#verify-backup').addEventListener('click', () => $('#backup-file').click());
  $('#backup-file').addEventListener('change', (event) => {
    [selectedFile = null] = event.target.files;
    event.target.value = '';
    if (!selectedFile) return;
    $('#verify-form').reset();
    showResult(null);
    say($('#verify-message'));
    $('#verify-file-name').textContent = `${selectedFile.name}, ${formatBytes(selectedFile.size)}`;
    verifyDialog.showModal();
    $('#verify-password').focus();
  });

  let opened = null;
  let missing = [];
  function showResult(payload) {
    opened = payload;
    missing = [];
    $('#verify-result').hidden = !payload;
    $('#verify-cell').hidden = Boolean(payload);
    $('#verify-submit').hidden = Boolean(payload);
    $('#restore-backup').hidden = true;
    $('#verify-status').textContent = '';
    if (!payload) return;
    const known = getKnownIds();
    missing = payload.manifest.complaints.filter((complaint) => !known.has(complaint.id));
    $('#verify-summary').textContent = `Das Backup ist in Ordnung: ${plural(payload.manifest.complaints.length, 'Beschwerde', 'Beschwerden')} und ${plural(payload.files.length, 'Foto', 'Fotos')} vom ${formatDate(payload.manifest.exportedAt)}.`;
    $('#verify-missing').textContent = missing.length
      ? `${plural(missing.length, 'Beschwerde davon fehlt', 'Beschwerden davon fehlen')} im Postfach und ${missing.length === 1 ? 'kann' : 'können'} zurückgeholt werden. Alles, was schon im Postfach liegt, bleibt unverändert.`
      : 'Alle Beschwerden daraus liegen noch im Postfach oder im Papierkorb.';
    $('#restore-backup').hidden = !missing.length;
    $('#restore-backup').textContent = missing.length === 1 ? 'Beschwerde zurückholen' : `${missing.length} Beschwerden zurückholen`;
  }
  verifyDialog.addEventListener('close', () => { opened = null; missing = []; }); // Entschlüsselte Fotos nicht im Speicher halten.

  async function working(task) {
    if (busy) return;
    const controls = [...verifyDialog.querySelectorAll('button, input')];
    say($('#verify-message'));
    busy = true;
    controls.forEach((control) => { control.disabled = true; });
    try {
      await task();
    } catch (error) {
      if (error.status === 401) {
        verifyDialog.close();
        onError(error);
      } else say($('#verify-message'), error.message);
    } finally {
      busy = false;
      $('#verify-status').textContent = '';
      controls.forEach((control) => { control.disabled = false; });
    }
  }

  $('#verify-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if (opened) return;
    const password = $('#verify-password').value;
    working(async () => {
      $('#verify-status').textContent = 'Wird geprüft …';
      const payload = await decryptBackup(selectedFile, password);
      await refresh();
      if ($('#dashboard').hidden) verifyDialog.close(); // Sitzung abgelaufen: erst neu anmelden.
      else showResult(payload);
    });
  });

  $('#restore-backup').addEventListener('click', () => working(async () => {
    const count = missing.length;
    try {
      const lost = await restoreMissing(opened, missing, (text) => { $('#verify-status').textContent = text; });
      verifyDialog.close();
      toast(`${plural(count, 'Beschwerde', 'Beschwerden')} zurückgeholt.${lost ? ` ${plural(lost, 'Foto war', 'Fotos waren')} nicht im Backup.` : ''}`);
    } finally {
      await refresh();
      if ($('#dashboard').hidden) verifyDialog.close();
      else if (verifyDialog.open) showResult(opened);
    }
  }));
}
