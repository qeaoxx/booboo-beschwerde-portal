import test from 'node:test';
import assert from 'node:assert/strict';
import maintenance from '../maintenance-worker/src/index.js';
import { TestD1, createPortal, jpeg, openPortal } from './support/portal.js';

const quiet = async (task) => {
  const original = console.error;
  console.error = () => {};
  try { return await task(); } finally { console.error = original; }
};

test('a complaint can be submitted, read, answered, trashed, restored and purged', async () => {
  const portal = await openPortal();
  const { response, id } = await portal.submit({ priority: 'urgent' }, [jpeg()]);
  assert.equal(response.status, 201);

  const list = await portal.json('/api/complaints');
  assert.equal(list.status, 200);
  assert.deepEqual(list.data.complaints.map((item) => [item.id, item.priority, item.photos.length]), [[id, 'urgent', 1]]);

  const answered = await portal.json(`/api/complaints/${id}`, { method: 'PATCH', body: { status: 'heard', responseText: 'Tut mir leid.', dueAt: '2026-12-31T10:00:00Z' } });
  assert.equal(answered.status, 200);
  assert.equal(answered.data.complaint.responseText, 'Tut mir leid.');
  assert.ok(answered.data.complaint.heardAt);
  assert.equal(answered.data.complaint.events[0].type, 'status_changed');

  const early = await portal.json(`/api/complaints/${id}?permanent=1`, { method: 'DELETE' });
  assert.equal(early.status, 409, 'nothing is purged without passing through the trash');

  assert.equal((await portal.json(`/api/complaints/${id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await portal.json('/api/complaints')).data.complaints.length, 0);
  assert.equal((await portal.json('/api/complaints?trash=1')).data.complaints.length, 1);

  assert.equal((await portal.json(`/api/complaints/${id}/restore`, { method: 'POST' })).status, 200);
  const restored = (await portal.json('/api/complaints')).data.complaints[0];
  assert.equal(restored.responseText, 'Tut mir leid.');
  assert.equal(restored.photos.length, 1);

  await portal.send(`/api/complaints/${id}`, { method: 'DELETE' });
  assert.equal((await portal.json(`/api/complaints/${id}?permanent=1`, { method: 'DELETE' })).status, 200);
  assert.equal(portal.db.rows('SELECT * FROM complaints').length, 0);
  assert.equal([...portal.env.PHOTOS.entries.keys()].filter((key) => key.startsWith('complaints/')).length, 0);
});

test('sending the same submission twice stores it once', async () => {
  const portal = await openPortal();
  const submissionId = crypto.randomUUID();
  await portal.submit({ submissionId });
  const second = await portal.submit({ submissionId });
  assert.equal(second.response.status, 200);
  assert.equal(second.data.duplicate, true);
  assert.equal(portal.db.rows('SELECT * FROM complaints').length, 1);
});

test('every sort order and filter runs, and paging neither repeats nor skips', async () => {
  const portal = await openPortal();
  for (let index = 0; index < 7; index += 1) await portal.submit({ title: `Fall ${index}` });
  portal.db.sqlite.exec("UPDATE complaints SET created_at = '2026-01-01T00:00:00.000Z'");
  for (const sort of ['newest', 'oldest', 'priority', 'due']) {
    const seen = [];
    for (let page = 1; page <= 4; page += 1) {
      seen.push(...(await portal.json(`/api/complaints?sort=${sort}&limit=2&page=${page}`)).data.complaints.map((item) => item.id));
    }
    assert.equal(new Set(seen).size, 7, sort);
  }
  const filtered = await portal.json('/api/complaints?status=new&priority=none&category=Essen%20%26%20Trinken&q=Fall%203');
  assert.deepEqual(filtered.data.complaints.map((item) => item.title), ['Fall 3']);
});

test('data from every earlier portal version survives the upgrade and stays editable', async () => {
  const db = new TestD1().migrate(3);
  db.sqlite.exec(`
    INSERT INTO complaints (id, title, details, category, mood, status, created_at, priority)
      VALUES ('alt-1', 'Alter Fall', 'Von früher', 'Alte Kategorie', '💔', 'heard', '2026-01-02T00:00:00.000Z', NULL);
    INSERT INTO complaint_photos (id, complaint_id, filename, content_type, size, data, storage_key, created_at)
      VALUES ('foto-1', 'alt-1', 'früher.jpg', 'image/jpeg', 3, X'FFD8FF', NULL, '2026-01-02T00:00:00.000Z')`);
  db.migrate();
  const portal = await openPortal({ db });

  const [old] = (await portal.json('/api/complaints')).data.complaints;
  assert.deepEqual([old.title, old.category, old.mood, old.status, old.photos.length], ['Alter Fall', 'Alte Kategorie', '💔', 'heard', 1]);

  const saved = await portal.json('/api/complaints/alt-1', { method: 'PATCH', body: { status: 'resolved', category: 'Alte Kategorie', responseText: 'Endlich.' } });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.complaint.category, 'Alte Kategorie');
  assert.equal((await portal.json('/api/complaints/alt-1', { method: 'PATCH', body: { category: 'Erfunden' } })).status, 400);

  const photo = await portal.send('/api/photos/foto-1');
  assert.equal(photo.status, 200, 'photos stored inside the database are still served');
  assert.deepEqual([...new Uint8Array(await photo.arrayBuffer())], [0xff, 0xd8, 0xff]);
});

test('photos with umlauts, dashes and emoji in their name can be opened', async () => {
  const portal = await openPortal();
  const { data } = await portal.submit({}, [jpeg('Bildschirmfoto – „Größe“ 😤.jpg')]);
  const photo = await portal.send(`/api/photos/${data.complaint.photos[0].id}`);
  assert.equal(photo.status, 200);
  const disposition = photo.headers.get('Content-Disposition');
  assert.match(disposition, /^[\x20-\x7e]+$/);
  assert.ok(decodeURIComponent(disposition.split("UTF-8''")[1]).includes('„Größe“ 😤.jpg'));
});

test('the submitter sees replies for known ids only, without the dashboard password', async () => {
  const office = await openPortal();
  const mine = await office.submit();
  const other = await office.submit({ title: 'Geheim' });
  await office.json(`/api/complaints/${mine.id}`, { method: 'PATCH', body: { responseText: 'Kommt nicht wieder vor.', dueAt: '2026-12-31T10:00:00Z' } });
  office.cookies.delete('booboo_admin');

  const ask = (ids) => office.json('/api/complaints/status', { method: 'POST', body: { ids } });
  const { data } = await ask([mine.id, 'keine-uuid', '%']);
  assert.deepEqual(data.complaints.map((item) => [item.id, item.responseText]), [[mine.id, 'Kommt nicht wieder vor.']]);
  assert.equal('dueAt' in data.complaints[0], false, 'private reminder stays private');
  assert.equal(JSON.stringify(data).includes(other.id), false);
  assert.deepEqual((await ask([])).data.complaints, []);
  assert.equal((await office.json('/api/complaints')).status, 401);
  assert.equal((await office.json(`/api/complaints/${mine.id}`)).status, 401);
});

test('without the portal password only harmless design files are served', async () => {
  const visitor = createPortal({ assets: { '/styles.css': 'text/css', '/fonts/yeseva-one.woff2': 'font/woff2', '/manifest.webmanifest': 'application/manifest+json', '/js/main.js': 'text/javascript' } });
  for (const path of ['/styles.css', '/fonts/yeseva-one.woff2', '/manifest.webmanifest']) assert.equal((await visitor.send(path)).status, 200, path);
  for (const path of ['/', '/index.html', '/js/main.js', '/fonts/fehlt.woff2', '/fonts/../index.html']) {
    const response = await visitor.send(path);
    assert.equal(response.status, 303, path);
    assert.match(response.headers.get('Location'), /\/login$/);
  }
  const { status, data } = await visitor.json('/api/complaints');
  assert.equal(status, 401);
  assert.equal(data.code, 'portal_session');
});

test('login, wrong password and logout', async () => {
  const portal = createPortal();
  const wrong = await portal.send('/login', { method: 'POST', body: new URLSearchParams({ password: 'falsch' }) });
  assert.equal(wrong.status, 401);
  assert.match(await wrong.text(), /Das Passwort stimmt nicht/);
  await portal.enter();
  assert.equal((await portal.send('/')).status, 200);
  await portal.send('/logout', { method: 'POST' });
  assert.equal((await portal.send('/')).status, 303);
});

test('an unexpected server error becomes a readable JSON answer', async () => {
  const portal = await openPortal();
  portal.db.sqlite.exec('DROP TABLE complaint_photos');
  await quiet(async () => {
    const { status, data } = await portal.json('/api/admin/health');
    assert.equal(status, 500);
    assert.match(data.error, /schiefgelaufen/);
  });
});

test('storage repair removes old orphans but never photos in use or still uploading', async () => {
  const portal = await openPortal();
  const kv = portal.env.PHOTOS;
  await portal.submit({}, [jpeg()]);
  const [used] = [...kv.entries.keys()].filter((key) => key.startsWith('complaints/'));
  await kv.put('complaints/alt/x/original', 'x');
  await kv.put('complaints/neu/y/original', 'y', { metadata: { uploadedAt: new Date().toISOString() } });
  const { data } = await portal.json('/api/admin/health', { method: 'POST', body: { action: 'repair-orphans' } });
  assert.equal(data.removed, 1);
  assert.deepEqual([...kv.entries.keys()].filter((key) => key.startsWith('complaints/')).sort(), [used, 'complaints/neu/y/original'].sort());
});

test('scheduled maintenance never deletes complaints, however long they sit in the trash', async () => {
  const portal = await openPortal();
  const { id } = await portal.submit({}, [jpeg()]);
  await portal.send(`/api/complaints/${id}`, { method: 'DELETE' });
  portal.db.sqlite.exec("UPDATE complaint_state SET deleted_at = '2020-01-01T00:00:00.000Z'");
  portal.db.sqlite.exec("INSERT INTO cleanup_jobs (storage_key, kind, created_at) VALUES ('complaints/weg/z/original', 'photo', '2026-01-01')");
  await portal.env.PHOTOS.put('complaints/weg/z/original', 'z');
  for (const cron of ['*/10 * * * *', '17 3 * * *']) await maintenance.scheduled({ cron }, portal.env);
  assert.equal(portal.env.PHOTOS.entries.has('complaints/weg/z/original'), false);
  assert.equal(portal.db.rows('SELECT * FROM cleanup_jobs').length, 0);
  assert.equal((await portal.json('/api/complaints?trash=1')).data.complaints[0].photos.length, 1);
});

test('the export contains every complaint, photo and event', async () => {
  const portal = await openPortal();
  const { id } = await portal.submit({}, [jpeg()]);
  await portal.send(`/api/complaints/${id}`, { method: 'DELETE' });
  const { data } = await portal.json('/api/admin/export');
  assert.deepEqual([data.complaints.length, data.photos.length, data.events.length], [1, 1, 2]);
});

function importForm(backup, id, files = []) {
  const form = new FormData();
  form.set('record', JSON.stringify({
    complaint: backup.complaints.find((item) => item.id === id),
    photos: backup.photos.filter((photo) => photo.complaintId === id),
    events: backup.events.filter((event) => event.complaintId === id),
  }));
  for (const file of files) {
    form.append('photos', file, 'foto');
    form.append('thumbnails', jpeg(), 'vorschau');
  }
  return form;
}

test('a purged complaint comes back from a backup with reply, history and photos', async () => {
  const portal = await openPortal();
  const { id } = await portal.submit({ priority: 'high' }, [jpeg('Größe.jpg')]);
  await portal.send(`/api/complaints/${id}`, { method: 'PATCH', body: { status: 'resolved', responseText: 'Versprochen.' } });
  const before = (await portal.json(`/api/complaints/${id}`)).data.complaint;
  const { data: backup } = await portal.json('/api/admin/export');
  await portal.send(`/api/complaints/${id}`, { method: 'DELETE' });
  await portal.send(`/api/complaints/${id}?permanent=1`, { method: 'DELETE' });

  const result = await portal.json('/api/admin/import', { method: 'POST', body: importForm(backup, id, [jpeg()]) });
  assert.deepEqual([result.status, result.data], [201, { restored: true }]);
  const after = (await portal.json(`/api/complaints/${id}`)).data.complaint;
  for (const key of ['title', 'details', 'category', 'mood', 'status', 'priority', 'createdAt', 'updatedAt', 'resolvedAt', 'responseText', 'version']) assert.equal(after[key], before[key], key);
  assert.deepEqual(after.events.map((event) => event.type), ['imported', 'status_changed', 'created']);
  assert.deepEqual(after.photos.map((photo) => [photo.filename, photo.hasThumbnail]), [['Größe.jpg', true]]);
  assert.equal((await portal.send(`/api/photos/${after.photos[0].id}`)).status, 200);
});

test('importing a backup never changes a complaint that still exists', async () => {
  const portal = await openPortal();
  const { id } = await portal.submit({}, [jpeg()]);
  const { data: backup } = await portal.json('/api/admin/export');
  await portal.send(`/api/complaints/${id}`, { method: 'PATCH', body: { responseText: 'Neuer als das Backup.' } });
  await portal.send(`/api/complaints/${id}`, { method: 'DELETE' });
  const dump = () => ['complaints', 'complaint_state', 'complaint_photos', 'complaint_events'].map((table) => portal.db.rows(`SELECT * FROM ${table}`));
  const [rows, files] = [dump(), [...portal.env.PHOTOS.entries.keys()]];
  const { data } = await portal.json('/api/admin/import', { method: 'POST', body: importForm(backup, id, [jpeg()]) });
  assert.deepEqual(data, { restored: false });
  assert.deepEqual(dump(), rows);
  assert.deepEqual([...portal.env.PHOTOS.entries.keys()], files);
});

test('damaged backup entries and strangers are turned away without leaving anything behind', async () => {
  const portal = await openPortal();
  const { id } = await portal.submit({}, [jpeg()]);
  const { data: backup } = await portal.json('/api/admin/export');
  await portal.send(`/api/complaints/${id}`, { method: 'DELETE' });
  await portal.send(`/api/complaints/${id}?permanent=1`, { method: 'DELETE' });
  const send = (body) => portal.json('/api/admin/import', { method: 'POST', body });

  assert.equal((await send(new FormData())).status, 400);
  assert.equal((await send(importForm(backup, id, []))).status, 400, 'announced photo is missing');
  assert.equal((await send(importForm(backup, id, [new File(['kein Bild'], 'x')]))).status, 400);
  assert.equal((await send(importForm({ ...backup, complaints: [{ ...backup.complaints[0], id: '../x' }], photos: [], events: [] }, '../x'))).status, 400);
  portal.db.sqlite.exec('ALTER TABLE complaint_events RENAME TO weg');
  await quiet(async () => assert.equal((await send(importForm(backup, id, [jpeg()]))).status, 500));
  assert.equal(portal.db.rows('SELECT * FROM complaints').length, 0);
  assert.equal([...portal.env.PHOTOS.entries.keys()].filter((key) => key.startsWith('complaints/')).length, 0);
  portal.cookies.delete('booboo_admin');
  assert.equal((await send(importForm(backup, id, [jpeg()]))).status, 401);
});

test('opening the inbox finishes photo deletions that failed earlier', async () => {
  const portal = await openPortal();
  await portal.env.PHOTOS.put('complaints/weg/z/original', 'z');
  portal.db.sqlite.exec("INSERT INTO cleanup_jobs (storage_key, kind, created_at) VALUES ('complaints/weg/z/original', 'photo', '2026-01-01')");
  const { data } = await portal.json('/api/admin/health');
  assert.equal(data.cleanupJobs, 0);
  assert.equal(portal.env.PHOTOS.entries.has('complaints/weg/z/original'), false);
});

test('using the portal renews the login after a day, never on API answers or after logout', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const portal = createPortal();
  await portal.enter();
  const cookie = () => portal.cookies.get('booboo_gate');
  const first = cookie();
  await portal.send('/');
  assert.equal(cookie(), first, 'a fresh login is left alone');
  t.mock.timers.tick(10 * 24 * 3600 * 1000);
  await portal.send('/api/complaints');
  assert.equal(cookie(), first);
  await portal.send('/');
  assert.notEqual(cookie(), first);
  t.mock.timers.tick(10 * 24 * 3600 * 1000);
  assert.equal((await portal.send('/')).status, 200, 'day 20 without a new password');
  t.mock.timers.tick(15 * 24 * 3600 * 1000);
  const expired = await portal.send('/');
  assert.equal(expired.status, 303);
  assert.deepEqual(expired.headers.getSetCookie(), [], 'an expired login is not revived');
});
