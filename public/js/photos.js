import { $, el } from './ui.js';

export const MAX_PHOTOS = 5;
const MAX_PHOTO_BYTES = 25 * 1024 ** 2;
const MAX_TOTAL_BYTES = 80 * 1024 ** 2;
const MAX_THUMBNAIL_BYTES = 1536 * 1024;
const TYPES = /^image\/(?:jpeg|png|webp|heic|heif)$/;
const EXTENSIONS = /\.(?:jpe?g|png|webp|heic|heif)$/i;

/** Windows und Android melden für HEIC oft keinen brauchbaren Typ, dann zählt die Endung. Der Server prüft den Inhalt. */
const isSupported = (file) => TYPES.test(file.type)
  || (['', 'application/octet-stream'].includes(file.type) && EXTENSIONS.test(file.name));
const fingerprint = (file) => `${file.name}:${file.size}:${file.lastModified}`;

export function mergePhotos(current, added) {
  const photos = [...current];
  let issue = '';
  for (const file of added) {
    if (photos.some((photo) => fingerprint(photo) === fingerprint(file))) continue;
    if (!isSupported(file)) issue = `„${file.name}“ ist kein JPG, PNG, WebP oder HEIC.`;
    else if (!file.size) issue = `„${file.name}“ ist leer.`;
    else if (file.size > MAX_PHOTO_BYTES) issue = `„${file.name}“ ist größer als 25 MB.`;
    else if (photos.length >= MAX_PHOTOS) issue = `Mehr als ${MAX_PHOTOS} Fotos passen nicht in eine Beschwerde.`;
    else if (photos.reduce((sum, photo) => sum + photo.size, file.size) > MAX_TOTAL_BYTES) issue = 'Zusammen dürfen die Fotos höchstens 80 MB groß sein.';
    else photos.push(file);
  }
  return { photos, issue };
}

/** Manche Browser öffnen HEIC nur als <img>, nicht über createImageBitmap. */
async function decode(file) {
  try {
    return await createImageBitmap(file);
  } catch {
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      return image;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

async function redraw(file, longestSide, types, quality) {
  const picture = await decode(file);
  const width = picture.naturalWidth || picture.width;
  const height = picture.naturalHeight || picture.height;
  const scale = Math.min(1, longestSide / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff'; // JPEG kennt keine Transparenz.
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close?.();
  for (const type of types) {
    const blob = await new Promise((resolve) => { canvas.toBlob(resolve, type, quality); });
    // Safari kann kein WebP schreiben und liefert stattdessen stillschweigend ein riesiges PNG.
    if (blob?.type === type) return blob;
  }
  return null;
}

export async function createThumbnail(file) {
  try {
    const blob = await redraw(file, 640, ['image/webp', 'image/jpeg'], 0.8);
    return blob && blob.size <= MAX_THUMBNAIL_BYTES ? blob : null;
  } catch {
    return null; // Zum Beispiel HEIC in Chrome: Das Original wird trotzdem gespeichert.
  }
}

/** iPhones fotografieren in HEIC, das fast nur Apple anzeigen kann. Wo es geht, wird daraus vor dem Senden ein JPEG. */
export async function makeViewable(file) {
  if (!/^image\/hei[cf]$/.test(file.type) && !/\.hei[cf]$/i.test(file.name)) return file;
  try {
    const blob = await redraw(file, 4096, ['image/jpeg'], 0.9);
    if (!blob || blob.size > MAX_PHOTO_BYTES) return file;
    return new File([blob], `${file.name.replace(/\.hei[cf]$/i, '')}.jpg`, { type: 'image/jpeg', lastModified: file.lastModified });
  } catch {
    return file;
  }
}

/** Bild mit Ersatz, falls der Browser das Format nicht anzeigen kann: erst die Vorschau, dann der Dateiname. */
export function photoImage(src, filename, props = {}, fallback = '') {
  const image = el('img', { src, alt: filename || 'Beweisfoto', decoding: 'async', ...props });
  image.addEventListener('error', () => {
    image.replaceWith(fallback
      ? photoImage(fallback, filename, props)
      : el('span', { class: 'photo-fallback' }, filename || 'Foto ohne Vorschau'));
  }, { once: true });
  return image;
}

let gallery = [];
let position = 0;

function showPhoto() {
  const photo = gallery[position];
  const path = `/api/photos/${encodeURIComponent(photo.id)}`;
  $('#photo-stage').replaceChildren(photoImage(path, photo.filename, {}, photo.hasThumbnail ? `${path}?variant=thumb` : ''));
  $('#photo-caption').textContent = gallery.length > 1 ? `${position + 1} von ${gallery.length}` : '';
  $('#photo-download').href = path;
  $('#photo-download').download = photo.filename || 'foto';
  $('#photo-prev').hidden = gallery.length < 2;
  $('#photo-next').hidden = gallery.length < 2;
}

function step(offset) {
  if (gallery.length < 2) return;
  position = (position + offset + gallery.length) % gallery.length;
  showPhoto();
}

export function openPhotos(photos, index) {
  gallery = photos;
  position = index;
  showPhoto();
  $('#photo-dialog').showModal();
}

export function setupPhotoViewer() {
  const dialog = $('#photo-dialog');
  $('#photo-prev').addEventListener('click', () => step(-1));
  $('#photo-next').addEventListener('click', () => step(1));
  $('#photo-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => $('#photo-stage').replaceChildren());
  let start = null;
  const stage = $('#photo-stage');
  stage.addEventListener('touchstart', (event) => {
    const zoomed = (window.visualViewport?.scale || 1) > 1.05;
    start = event.touches.length === 1 && !zoomed ? event.touches[0] : null;
  }, { passive: true });
  stage.addEventListener('touchend', (event) => {
    if (!start) return;
    const [x, y] = [event.changedTouches[0].clientX - start.clientX, event.changedTouches[0].clientY - start.clientY];
    start = null;
    if (Math.abs(x) > 50 && Math.abs(x) > Math.abs(y) * 1.5) step(x < 0 ? 1 : -1);
  });
  dialog.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowLeft') step(-1);
    if (event.key === 'ArrowRight') step(1);
  });
}
