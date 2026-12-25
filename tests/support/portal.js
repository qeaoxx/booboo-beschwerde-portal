import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { onRequest as middleware } from '../../functions/_middleware.js';
import * as complaints from '../../functions/api/complaints/index.js';
import * as complaint from '../../functions/api/complaints/[id].js';
import * as restore from '../../functions/api/complaints/[id]/restore.js';
import * as reaction from '../../functions/api/complaints/reaction.js';
import * as status from '../../functions/api/complaints/status.js';
import * as photo from '../../functions/api/photos/[id].js';
import * as session from '../../functions/api/admin/session.js';
import * as health from '../../functions/api/admin/health.js';
import * as exportRoute from '../../functions/api/admin/export.js';
import * as push from '../../functions/api/push.js';
import * as pushFlush from '../../functions/api/push/flush.js';
import * as pushOnly from '../../functions/api/push/only.js';
import * as pushTest from '../../functions/api/push/test.js';
import * as importRoute from '../../functions/api/admin/import.js';

const ORIGIN = 'https://portal.test';
const ROUTES = [
  [/^\/api\/complaints$/, complaints],
  [/^\/api\/complaints\/status$/, status],
  [/^\/api\/complaints\/reaction$/, reaction],
  [/^\/api\/complaints\/([^/]+)\/restore$/, restore],
  [/^\/api\/complaints\/([^/]+)$/, complaint],
  [/^\/api\/photos\/([^/]+)$/, photo],
  [/^\/api\/admin\/session$/, session],
  [/^\/api\/admin\/health$/, health],
  [/^\/api\/admin\/export$/, exportRoute],
  [/^\/api\/admin\/import$/, importRoute],
  [/^\/api\/push$/, push],
  [/^\/api\/push\/flush$/, pushFlush],
  [/^\/api\/push\/test$/, pushTest],
  [/^\/api\/push\/only$/, pushOnly],
];

/** D1-Schnittstelle über echtem SQLite: fehlerhaftes SQL schlägt hier genauso fehl wie in Produktion. */
export class TestD1 {
  constructor() {
    this.sqlite = new DatabaseSync(':memory:');
  }

  migrate(upTo = Infinity) {
    const folder = new URL('../../migrations/', import.meta.url);
    for (const name of readdirSync(folder).sort()) {
      const number = Number(name.slice(0, 4));
      if (number > (this.migrated || 0) && number <= upTo) {
        this.sqlite.exec(readFileSync(new URL(name, folder), 'utf8'));
        this.migrated = number;
      }
    }
    return this;
  }

  prepare(sql) {
    const db = this.sqlite;
    const statement = db.prepare(sql);
    let values = [];
    const api = {
      bind(...next) { values = next; return api; },
      execute() { return statement.columns().length ? statement.all(...values).map((row) => ({ ...row })) : (statement.run(...values), []); },
      async first() { return api.execute()[0] ?? null; },
      async all() { return { results: api.execute() }; },
      async run() { return { success: true, results: api.execute() }; },
    };
    return api;
  }

  async batch(statements) {
    this.sqlite.exec('BEGIN');
    try {
      const results = statements.map((statement) => ({ results: statement.execute() }));
      this.sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      this.sqlite.exec('ROLLBACK');
      throw error;
    }
  }

  rows(sql, ...values) {
    return this.sqlite.prepare(sql).all(...values).map((row) => ({ ...row }));
  }
}

export class TestKV {
  entries = new Map();

  async put(key, value, { metadata = null } = {}) {
    this.entries.set(key, { bytes: new Uint8Array(await new Response(value).arrayBuffer()), metadata });
  }

  async get(key, type) {
    const entry = this.entries.get(key);
    if (!entry) return null;
    const text = new TextDecoder().decode(entry.bytes);
    return type === 'json' ? JSON.parse(text) : text;
  }

  async getWithMetadata(key) {
    const entry = this.entries.get(key);
    return entry ? { value: new Response(entry.bytes).body, metadata: entry.metadata } : { value: null, metadata: null };
  }

  async delete(key) { this.entries.delete(key); }

  async list({ prefix }) {
    const keys = [...this.entries].filter(([name]) => name.startsWith(prefix)).map(([name, { metadata }]) => ({ name, metadata }));
    return { keys, list_complete: true };
  }
}

/** Ein Browser mit Cookies, der Anfragen durch Middleware und Routen schickt. */
export function createPortal({ db = new TestD1().migrate(), assets = {}, adminPassword = 'admin-pw' } = {}) {
  const env = { DB: db, PHOTOS: new TestKV(), BOOBOO_PORTAL_PASSWORD: 'portal-pw', BOOBOO_ADMIN_PASSWORD: adminPassword };
  const cookies = new Map();
  const background = [];
  const waitUntil = (task) => { background.push(task); };

  async function send(path, { method = 'GET', body, headers = {} } = {}) {
    const init = { method, headers: { 'Sec-Fetch-Site': 'same-origin', Cookie: [...cookies].map((pair) => pair.join('=')).join('; '), ...headers } };
    if (body instanceof FormData || body instanceof URLSearchParams) init.body = body;
    else if (body !== undefined) {
      init.body = JSON.stringify(body);
      init.headers['Content-Type'] = 'application/json';
    }
    const request = new Request(ORIGIN + path, init);
    const { pathname } = new URL(request.url);
    const next = async () => {
      for (const [pattern, module] of ROUTES) {
        const match = pathname.match(pattern);
        if (!match) continue;
        const handler = module[`onRequest${method[0]}${method.slice(1).toLowerCase()}`];
        return handler ? handler({ request, env, waitUntil, params: { id: match[1] } }) : new Response(null, { status: 405 });
      }
      return new Response('asset', { headers: { 'Content-Type': assets[pathname] || 'text/html' } });
    };
    const response = await middleware({ request, env, next });
    for (const cookie of response.headers.getSetCookie()) {
      const [name, ...value] = cookie.split(';')[0].split('=');
      if (/Max-Age=0/.test(cookie)) cookies.delete(name);
      else cookies.set(name, value.join('='));
    }
    return response;
  }

  const portal = {
    env,
    db,
    cookies,
    send,
    settled: () => Promise.all(background.splice(0)),
    enter: () => send('/login', { method: 'POST', body: new URLSearchParams({ password: 'portal-pw' }) }),
    unlock: () => send('/api/admin/session', { method: 'POST', body: { password: adminPassword } }),
    async submit(fields = {}, photos = []) {
      const form = new FormData();
      const values = { submissionId: crypto.randomUUID(), title: 'Die letzte Pommes', details: 'Einfach weg.', category: 'Essen & Trinken', mood: '😤', priority: '', ...fields };
      for (const [key, value] of Object.entries(values)) form.set(key, value);
      for (const file of photos) {
        form.append('photos', file, file.name);
        form.append('thumbnails', new Blob([]), 'leer');
      }
      const response = await send('/api/complaints', { method: 'POST', body: form });
      return { response, data: await response.json(), id: values.submissionId };
    },
    async json(path, options) {
      const response = await send(path, options);
      return { status: response.status, data: await response.json() };
    },
  };
  return portal;
}

export async function openPortal(options) {
  const portal = createPortal(options);
  await portal.enter();
  await portal.unlock();
  return portal;
}

export const jpeg = (name = 'beweis.jpg') => new File([Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])], name, { type: 'image/jpeg' });
