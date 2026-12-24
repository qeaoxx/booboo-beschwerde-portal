import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { decryptBackup, encryptBackup } from '../public/js/backup.js';
import { mergePhotos } from '../public/js/photos.js';
import { ALLOWED_CATEGORIES, ALLOWED_MOODS } from '../lib/validation.js';
import { loginPage } from '../lib/login-page.js';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const index = await read('../public/index.html');
const css = await read('../public/styles.css');
const scripts = (await Promise.all((await readdir(new URL('../public/js/', import.meta.url))).map((name) => read(`../public/js/${name}`)))).join('\n');

test('portal and dashboard offer exactly the categories and moods the server accepts', () => {
  for (const id of ['category', 'edit-category']) {
    const options = index.match(new RegExp(`<select id="${id}"[^>]*>(.*?)</select>`))[1];
    const names = [...options.matchAll(/<option>(.*?)<\/option>/g)].map((match) => match[1].replaceAll('&amp;', '&'));
    assert.deepEqual(names, [...ALLOWED_CATEGORIES]);
  }
  const moods = [...index.matchAll(/name="mood" value="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(moods, [...ALLOWED_MOODS]);
});

test('every element the scripts look up exists in the page exactly once', () => {
  const ids = [...index.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  const created = new Set([...scripts.matchAll(/\bid: '([^']+)'/g)].map((match) => match[1]));
  const wanted = new Set([...scripts.matchAll(/\$\$?\('#([\w-]+)/g)].map((match) => match[1]));
  assert.ok(wanted.size > 40);
  for (const id of wanted) assert.ok(ids.includes(id) || created.has(id), `#${id}`);
  for (const [, id] of index.matchAll(/(?:href|for|aria-labelledby)="#?([\w-]+)"/g)) {
    if (!['admin'].includes(id)) assert.ok(ids.includes(id), `reference to ${id}`);
  }
});

test('every local file the pages reference is part of the project', async () => {
  const references = [...(index + loginPage() + css).matchAll(/(?:href|src)="(\/[^"#]+)"|url\("(\/[^"]+)"\)/g)].map((match) => match[1] || match[2]);
  const manifest = JSON.parse(await read('../public/manifest.webmanifest'));
  for (const path of new Set([...references, ...manifest.icons.map((icon) => icon.src)])) await read(`../public${path}`);
});

test('nothing is loaded from other servers and motion preferences are respected', () => {
  const external = [...(index + css + scripts + loginPage()).matchAll(/https?:\/\/[^\s"')]+/g)].map((match) => match[0]);
  assert.deepEqual(external.filter((url) => !url.startsWith('http://www.w3.org/')), []);
  assert.doesNotMatch(index, /\son\w+=|<script(?![^>]*\ssrc=)/, 'inline scripts would be blocked by the content security policy');
  assert.match(css, /prefers-reduced-motion/);
  assert.doesNotMatch(index + scripts + css, /telegram|t\.me\//i);
});

test('backups open again with the right password and only then', async () => {
  const payload = { manifest: { format: 'booboo-portal-export', complaints: [{ title: 'Größe 😤' }] }, files: [], missing: [] };
  const file = await encryptBackup(payload, 'sicheres-passwort');
  assert.deepEqual(await decryptBackup(file, 'sicheres-passwort'), payload);
  await assert.rejects(decryptBackup(file, 'falsch'), /Passwort stimmt nicht/);
  await assert.rejects(decryptBackup(new Blob(['nope']), 'x'), /kein Booboo-Backup/);
  await assert.rejects(decryptBackup(new Blob([]), 'x'), /kein Booboo-Backup/);
});

test('photo selection accepts untyped HEIC files, skips duplicates and stops at five', () => {
  const file = (name, type = 'image/jpeg', size = 10) => ({ name, type, size, lastModified: 1 });
  assert.equal(mergePhotos([], [file('a.heic', ''), file('b.HEIF', 'application/octet-stream')]).photos.length, 2);
  assert.match(mergePhotos([], [file('a.pdf', 'application/pdf')]).issue, /kein JPG/);
  assert.equal(mergePhotos([file('a')], [file('a')]).photos.length, 1);
  assert.match(mergePhotos([], [file('a', 'image/png', 26 * 1024 ** 2)]).issue, /25 MB/);
  const many = mergePhotos([], [...'abcdefg'].map((name) => file(name)));
  assert.equal(many.photos.length, 5);
  assert.match(many.issue, /Mehr als 5/);
});
