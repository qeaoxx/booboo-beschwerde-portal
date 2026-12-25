import test from 'node:test';
import assert from 'node:assert/strict';
import { encryptPayload, fromBase64url, parseSubscription, toBase64url } from '../lib/push.js';
import { TestD1, createPortal, openPortal } from './support/portal.js';

const P256 = { name: 'ECDH', namedCurve: 'P-256' };

async function hkdf(secret, salt, info, length) {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

/** Ein Gerät, das Nachrichten empfängt und wie ein Browser entschlüsselt. */
async function device(name, host = 'fcm.googleapis.com') {
  const pair = await crypto.subtle.generateKey(P256, true, ['deriveBits']);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return {
    subscription: { endpoint: `https://${host}/send/${name}`, keys: { p256dh: toBase64url(publicKey), auth: toBase64url(auth) } },
    async open(body) {
      const sender = body.slice(21, 86);
      const text = new TextEncoder();
      const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: await crypto.subtle.importKey('raw', sender, P256, false, []) }, pair.privateKey, 256);
      const secret = await hkdf(shared, auth, Buffer.concat([text.encode('WebPush: info\0'), publicKey, sender]), 32);
      const key = await crypto.subtle.importKey('raw', await hkdf(secret, body.slice(0, 16), text.encode('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['decrypt']);
      const iv = await hkdf(secret, body.slice(0, 16), text.encode('Content-Encoding: nonce\0'), 12);
      const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, body.slice(86)));
      assert.equal(plain.at(-1), 2);
      return JSON.parse(new TextDecoder().decode(plain.slice(0, -1)));
    },
  };
}

/** Ersetzt die Zustelldienste von Apple, Google und Mozilla. */
function pushService(t, answer = () => 201) {
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    sent.push({ url: String(url), headers: init.headers, body: new Uint8Array(init.body) });
    const status = answer(String(url));
    if (status === 'offline') throw new TypeError('network');
    return new Response(status === 201 ? null : 'nein', { status });
  });
  t.mock.method(console, 'error', () => {});
  return sent;
}

const subscribe = (portal, audience, { subscription }, extra = {}) => portal.json('/api/push', { method: 'POST', body: { audience, subscription, ...extra } });

test('encryption matches the published example of RFC 8291', async () => {
  const receiver = 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4';
  const sender = fromBase64url('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8');
  const jwk = { kty: 'EC', crv: 'P-256', d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', x: toBase64url(sender.slice(1, 33)), y: toBase64url(sender.slice(33)) };
  const keys = {
    privateKey: await crypto.subtle.importKey('jwk', jwk, P256, false, ['deriveBits']),
    publicKey: await crypto.subtle.importKey('raw', sender, P256, true, []),
  };
  const body = await encryptPayload({ p256dh: receiver, auth: 'BTBZMqHH6r4Tts7J_aSIgg' }, 'When I grow up, I want to be a watermelon', { salt: fromBase64url('DGv6ra1nlYgDCS1FRnbzlw'), keys });
  assert.equal(toBase64url(body), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('a new complaint reaches the office, an answer reaches the counter, each only once', async (t) => {
  const sent = pushService(t);
  const portal = await openPortal();
  const office = await device('office');
  const counter = await device('counter', 'web.push.apple.com');
  assert.equal((await subscribe(portal, 'office', office)).status, 200);
  assert.equal((await subscribe(portal, 'counter', counter)).status, 200);
  assert.match((await office.open(sent[0].body)).title, /Postfach/);
  assert.match((await counter.open(sent[1].body)).title, /Schalter/);
  sent.length = 0;

  const submissionId = crypto.randomUUID();
  await portal.submit({ submissionId, priority: 'urgent', title: 'Die letzte Pommes – „weg“' });
  await portal.submit({ submissionId });
  await portal.settled();
  assert.deepEqual(sent.map((item) => item.url), [office.subscription.endpoint]);
  assert.deepEqual(await office.open(sent[0].body), { title: 'Dringende Beschwerde 😤', body: 'Die letzte Pommes – „weg“', url: `/#admin/${submissionId}`, tag: submissionId, badge: 1 });
  sent.length = 0;

  const patch = async (body) => { await portal.json(`/api/complaints/${submissionId}`, { method: 'PATCH', body }); await portal.settled(); };
  await patch({ responseText: 'Tut mir leid.' });
  await patch({ status: 'heard' });
  await patch({ status: 'resolved', resolutionText: 'Neue Pommes' });
  const titles = await Promise.all(sent.map(async (item) => (await counter.open(item.body)).title));
  assert.deepEqual(titles, ['Es gibt eine Antwort', 'Deine Beschwerde wurde gehört', 'Es gibt eine Antwort']);
  assert.ok(sent.every((item) => item.url === counter.subscription.endpoint));
  assert.equal((await counter.open(sent[0].body)).url, `/#meine/${submissionId}`);
  sent.length = 0;

  await patch({ priority: 'low', dueAt: '2027-01-01T00:00:00Z' });
  await patch({ status: 'new' });
  await patch({ responseText: '' });
  assert.equal(sent.length, 0, 'private or withdrawn changes stay quiet');
});

test('messages are signed for the push service with one lasting key', async (t) => {
  const sent = pushService(t);
  const portal = await openPortal();
  const { publicKey } = (await portal.json('/api/push')).data;
  assert.equal((await portal.json('/api/push')).data.publicKey, publicKey);
  await subscribe(portal, 'counter', await device('a', 'web.push.apple.com'));
  const [, token, key] = sent[0].headers.Authorization.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(key, publicKey);
  const [header, claims, signature] = token.split('.');
  const verifier = await crypto.subtle.importKey('raw', fromBase64url(publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, verifier, fromBase64url(signature), new TextEncoder().encode(`${header}.${claims}`)));
  const { aud, exp, sub } = JSON.parse(Buffer.from(claims, 'base64url'));
  assert.equal(aud, 'https://web.push.apple.com');
  assert.match(sub, /^https:/);
  assert.ok(exp * 1000 - Date.now() < 24 * 3600 * 1000);
  const { data } = await portal.json('/api/admin/export');
  assert.doesNotMatch(JSON.stringify(data), /vapid|privateKey|p256dh/, 'keys never end up in an export');
});

test('failing push services never lose a complaint, and dead devices are forgotten', async (t) => {
  let mode = 201;
  pushService(t, (url) => (url.endsWith('/gone') && mode !== 201 ? 410 : mode));
  const portal = await openPortal();
  for (const name of ['gone', 'flaky']) await subscribe(portal, 'office', await device(name));
  for (mode of [500, 'offline']) {
    assert.equal((await portal.submit()).response.status, 201);
    await portal.settled();
  }
  assert.deepEqual(portal.db.rows('SELECT endpoint FROM push_subscriptions').map((row) => row.endpoint.split('/').pop()), ['flaky']);
  assert.equal(portal.db.rows('SELECT * FROM complaints').length, 2);
  mode = 500;
  assert.equal((await subscribe(portal, 'counter', await device('neu'))).status, 502, 'a device that cannot be reached is not reported as working');
  assert.equal(portal.db.rows("SELECT * FROM push_subscriptions WHERE audience = 'counter'").length, 0);
});

test('only signed-in people can subscribe, and only with real push services', async (t) => {
  const sent = pushService(t);
  const phone = await device('x');
  assert.equal((await subscribe(createPortal(), 'counter', phone)).status, 401);
  const portal = createPortal();
  await portal.enter();
  assert.equal((await subscribe(portal, 'office', phone)).status, 401);
  assert.equal((await subscribe(portal, 'alle', phone)).status, 400);
  for (const endpoint of ['http://fcm.googleapis.com/x', 'https://evil.example/x', 'https://googleapis.com.evil.example/x', 'https://localhost/x', 'https://fcm.googleapis.com:8443/x', 'nope']) {
    assert.equal(parseSubscription({ ...phone.subscription, endpoint }), null, endpoint);
  }
  assert.equal(parseSubscription({ endpoint: phone.subscription.endpoint, keys: { p256dh: 'AAAA', auth: 'AAAA' } }), null);
  assert.equal(sent.length, 0);
});

test('switching off works per area or for the whole device', async (t) => {
  pushService(t);
  const portal = await openPortal();
  const phone = await device('x');
  const areas = () => portal.db.rows('SELECT audience FROM push_subscriptions ORDER BY audience').map((row) => row.audience);
  await subscribe(portal, 'office', phone, { quiet: true });
  await portal.json('/api/push', { method: 'DELETE', body: { endpoint: phone.subscription.endpoint, audience: 'counter' } });
  assert.deepEqual(areas(), ['office']);
  await portal.json('/api/push', { method: 'DELETE', body: { endpoint: phone.subscription.endpoint } });
  assert.deepEqual(areas(), []);
});

test('the live database gets the new table on first use without touching its contents', async (t) => {
  pushService(t);
  const db = new TestD1().migrate(6);
  db.sqlite.exec("INSERT INTO complaints (id, title, details, category, mood, status, created_at) VALUES ('alt', 'Alt', 'x', 'Essen & Trinken', '😤', 'new', '2026-01-01T00:00:00.000Z')");
  db.sqlite.exec("INSERT INTO complaint_state (complaint_id, updated_at, response_text, version) VALUES ('alt', '2026-01-02', 'Bleibt', 4)");
  const before = db.rows('SELECT * FROM complaints c JOIN complaint_state s ON s.complaint_id = c.id');
  const portal = await openPortal({ db });
  assert.equal((await subscribe(portal, 'office', await device('x'))).status, 200);
  assert.deepEqual(db.rows('SELECT * FROM complaints c JOIN complaint_state s ON s.complaint_id = c.id'), before);
  db.migrate();
  assert.equal(db.rows('SELECT * FROM push_subscriptions').length, 1);
});

test('the submitter can react to an answer, and a new answer asks again', async (t) => {
  const sent = pushService(t);
  const portal = await openPortal();
  const office = await device('office');
  await subscribe(portal, 'office', office, { quiet: true });
  const { id } = await portal.submit();
  const react = async (reaction, target = id) => { const result = await portal.json('/api/complaints/reaction', { method: 'POST', body: { id: target, reaction } }); await portal.settled(); return result.status; };
  const seen = async () => [
    (await portal.json('/api/complaints')).data.complaints[0].reaction,
    (await portal.json(`/api/complaints/${id}`)).data.complaint.reaction,
    (await portal.json('/api/complaints/status', { method: 'POST', body: { ids: [id] } })).data.complaints[0].reaction,
  ];
  const patch = (body) => portal.json(`/api/complaints/${id}`, { method: 'PATCH', body });
  await portal.settled();
  sent.length = 0;

  assert.equal(await react('accepted'), 409, 'nothing to accept yet');
  await patch({ responseText: 'Tut mir leid.' });
  assert.equal(await react('more'), 200);
  assert.equal(await react('more'), 200);
  assert.deepEqual(await seen(), ['more', 'more', 'more']);
  assert.equal(sent.length, 1, 'the same reaction rings once');
  assert.equal((await office.open(sent[0].body)).title, 'Da fehlt noch was 🙄');

  await patch({ status: 'heard' });
  assert.deepEqual(await seen(), ['more', 'more', 'more'], 'a stamp keeps the reaction');
  await patch({ responseText: 'Tut mir sehr leid.' });
  assert.deepEqual(await seen(), [null, null, null]);
  assert.equal(await react('accepted'), 200);
  assert.deepEqual(await seen(), ['accepted', 'accepted', 'accepted']);

  assert.equal(await react('toString'), 400);
  assert.equal(await react('accepted', crypto.randomUUID()), 404);
  await portal.send(`/api/complaints/${id}`, { method: 'DELETE' });
  assert.equal(await react('more'), 404);
});

test('a message that fails is kept and arrives with the next activity, exactly once', async (t) => {
  let mode = 503;
  const sent = pushService(t, () => mode);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const portal = await openPortal();
  const office = await device('office');
  await subscribe(portal, 'office', office, { quiet: true });
  await portal.submit({ title: 'Nicht verlieren' });
  await portal.settled();
  assert.equal(portal.db.rows('SELECT * FROM push_outbox').length, 1);
  assert.equal((await portal.json('/api/push')).data.office.last.outcome, 'failed');

  mode = 201;
  sent.length = 0;
  await portal.json('/api/push/flush', { method: 'POST' });
  assert.equal(sent.length, 0, 'still reserved by the first attempt');
  t.mock.timers.tick(9000);
  await Promise.all([1, 2, 3].map(() => portal.json('/api/push/flush', { method: 'POST' })));
  await portal.settled();
  assert.equal(sent.length, 1);
  assert.equal((await office.open(sent[0].body)).body, 'Nicht verlieren');
  assert.equal(portal.db.rows('SELECT * FROM push_outbox').length, 0);
  assert.equal((await portal.json('/api/push')).data.office.last.outcome, 'delivered');

  mode = 503;
  await portal.submit();
  for (let round = 0; round < 12; round += 1) {
    t.mock.timers.tick(9000);
    await portal.json('/api/complaints');
    await portal.settled();
  }
  assert.equal(portal.db.rows('SELECT * FROM push_outbox').length, 0, 'gives up in the end');
});

test('the inbox can see which devices ring and try them out, the counter cannot', async (t) => {
  const sent = pushService(t);
  const portal = await openPortal();
  assert.deepEqual((await portal.json('/api/push')).data.office, { devices: [], last: null });
  const phone = await device('x', 'web.push.apple.com');
  await subscribe(portal, 'office', phone, { quiet: true });
  await subscribe(portal, 'counter', await device('y'), { quiet: true });
  const { data } = await portal.json('/api/push');
  assert.deepEqual([data.office.devices[0].service, data.counter.devices[0].service], ['Apple', 'Android oder Chrome']);
  assert.doesNotMatch(JSON.stringify(data), /https:|p256dh/, 'addresses stay on the server');
  assert.deepEqual((await portal.json('/api/push/test', { method: 'POST' })).data.results, [{ service: 'Apple', outcome: 'delivered' }]);
  assert.match((await phone.open(sent.at(-1).body)).title, /Probeklingeln/);
  assert.equal(sent.length, 1);
  portal.cookies.delete('booboo_admin');
  assert.deepEqual(Object.keys((await portal.json('/api/push')).data), ['publicKey']);
  assert.equal((await portal.json('/api/push/test', { method: 'POST' })).status, 401);
});

test('answers ring only for the person who complained, never on a device of the inbox', async (t) => {
  const sent = pushService(t);
  const portal = await openPortal();
  const his = await device('his');
  const hers = await device('hers');
  const { id } = await portal.submit();
  const ring = async (body) => { sent.length = 0; await portal.json(`/api/complaints/${id}`, { method: 'PATCH', body }); await portal.settled(); return sent.map((item) => item.url.split('/').pop()); };

  // Ein Gerät, das früher auf beiden Seiten angemeldet war, zählt sofort nur noch fürs Postfach.
  await subscribe(portal, 'counter', his, { quiet: true });
  portal.db.sqlite.exec("INSERT INTO push_subscriptions SELECT endpoint, 'office', p256dh, auth, created_at FROM push_subscriptions");
  await subscribe(portal, 'counter', hers, { quiet: true });
  assert.deepEqual(await ring({ responseText: 'Nur für dich.' }), ['hers']);
  assert.deepEqual(await ring({ status: 'heard' }), ['hers']);
  assert.equal((await portal.json('/api/push')).data.counter.devices.length, 1);

  assert.equal((await subscribe(portal, 'counter', his)).data.code, 'office_device');
  await subscribe(portal, 'office', his, { quiet: true });
  assert.deepEqual(portal.db.rows("SELECT endpoint FROM push_subscriptions WHERE audience = 'counter'").map((row) => row.endpoint), [hers.subscription.endpoint]);

  sent.length = 0;
  await portal.submit();
  await portal.settled();
  assert.deepEqual(sent.map((item) => item.url.split('/').pop()), ['his'], 'and new complaints ring only for the inbox');
});

test('without the inbox password there is no way to read, answer or listen in', async (t) => {
  pushService(t);
  const his = await openPortal();
  const own = await his.submit({ title: 'Ihre eigene' });
  await his.json(`/api/complaints/${own.id}`, { method: 'PATCH', body: { responseText: 'Sorry', dueAt: '2027-01-01T00:00:00Z' } });
  his.cookies.delete('booboo_admin');
  const id = own.id;
  const attempts = [
    ['GET', '/api/complaints'], ['GET', '/api/complaints?trash=1'], ['GET', `/api/complaints/${id}`], ['PATCH', `/api/complaints/${id}`, { responseText: 'x' }],
    ['DELETE', `/api/complaints/${id}`], ['POST', `/api/complaints/${id}/restore`], ['GET', '/api/admin/export'], ['GET', '/api/admin/health'],
    ['POST', '/api/admin/health', { action: 'repair-orphans' }], ['POST', '/api/push/test'], ['POST', '/api/push/only', { endpoint: 'x' }],
    ['POST', '/api/push', { audience: 'office', subscription: (await device('x')).subscription }],
  ];
  for (const [method, path, body] of attempts) assert.equal((await his.json(path, { method, body })).status, 401, `${method} ${path}`);
  assert.equal((await his.json('/api/admin/session', { method: 'POST', body: { password: 'portal-pw' } })).status, 401, 'the portal password does not open the inbox');
  const { data } = await his.json('/api/complaints/status', { method: 'POST', body: { ids: [id] } });
  assert.deepEqual(Object.keys(data.complaints[0]).sort(), ['category', 'createdAt', 'id', 'mood', 'reaction', 'resolutionText', 'responseText', 'status', 'title']);
});

test('other inbox devices can be signed out, and equal passwords are pointed out', async (t) => {
  pushService(t);
  const portal = await openPortal();
  const mine = await device('mine');
  await subscribe(portal, 'office', await device('borrowed'), { quiet: true });
  const only = () => portal.json('/api/push/only', { method: 'POST', body: { endpoint: mine.subscription.endpoint } });
  assert.equal((await only()).status, 409, 'never signs out everyone');
  await subscribe(portal, 'office', mine, { quiet: true });
  await subscribe(portal, 'counter', await device('hers'), { quiet: true });
  assert.equal((await only()).status, 200);
  assert.deepEqual(portal.db.rows('SELECT endpoint FROM push_subscriptions ORDER BY audience').map((row) => row.endpoint.split('/').pop()), ['hers', 'mine']);
  assert.equal((await portal.json('/api/admin/health')).data.samePassword, false);
  assert.equal((await (await openPortal({ adminPassword: 'portal-pw' })).json('/api/admin/health')).data.samePassword, true);
});
