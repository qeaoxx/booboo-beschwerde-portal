import { ensureSchema } from '../../../lib/schema.js';

function contentDisposition(filename) {
  const name = String(filename || 'foto').replace(/[\r\n]/g, ' ');
  // Header dürfen nur ASCII tragen; Umlaute, Gedankenstriche und Emojis gehören in filename*.
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  const encoded = encodeURIComponent(name.toWellFormed()).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `inline; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export async function onRequestGet({ request, env, params }) {
  await ensureSchema(env.DB);
  const url = new URL(request.url);
  const variant = url.searchParams.get('variant') === 'thumb' ? 'thumb' : 'original';
  const photo = await env.DB.prepare(
    `SELECT p.filename, p.content_type, p.size, p.storage_key, d.thumbnail_storage_key
     FROM complaint_photos p
     LEFT JOIN photo_derivatives d ON d.photo_id = p.id
     WHERE p.id = ?`,
  ).bind(params.id).first();
  if (!photo) return new Response('Foto nicht gefunden.', { status: 404 });

  let body = null;
  let contentType = photo.content_type;
  if (photo.storage_key) {
    const useThumbnail = variant === 'thumb' && photo.thumbnail_storage_key;
    let object = await env.PHOTOS.getWithMetadata(useThumbnail ? photo.thumbnail_storage_key : photo.storage_key, { type: 'stream' });
    if (object?.value && useThumbnail) contentType = object.metadata?.contentType || 'image/webp';
    if (!object?.value && useThumbnail) object = await env.PHOTOS.getWithMetadata(photo.storage_key, { type: 'stream' });
    body = object?.value || null;
  } else {
    // Die allerersten Fotos lagen direkt in der Datenbank.
    const legacy = await env.DB.prepare('SELECT data FROM complaint_photos WHERE id = ?').bind(params.id).first();
    const bytes = legacy?.data ? new Uint8Array(legacy.data) : null;
    if (!bytes?.length) return new Response('Dieses alte Foto wurde nie gespeichert.', { status: 410 });
    body = bytes;
  }
  if (!body) return new Response('Foto nicht gefunden.', { status: 404 });

  return new Response(body, {
    headers: {
      'Content-Type': contentType,
      'Content-Disposition': contentDisposition(photo.filename),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
