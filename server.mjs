import {bundle} from './build.mjs';
import catalog from './src/catalog.js';
import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {timingSafeEqual, randomBytes, createHash} from 'node:crypto';

const pages = '/api/v1/pages';
const fields = 'id, title, filename, category, created, starred, size, sha256';

function equal(a, b) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function fail(status, message) {
  throw Object.assign(new Error(message), {status});
}

function send(res, status, value, type = 'application/json') {
  res.writeHead(status, {'Content-Type': type + '; charset=utf-8'});
  res.end(type === 'application/json' ? JSON.stringify(value) : value);
}

async function readBody(req, limit = 4096) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) fail(415, 'Send JSON.');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > limit) fail(413, 'Request too large.');
    chunks.push(chunk);
  }
  try {
    const obj = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj;
  } catch { /* use the same error for malformed JSON and UTF-8 */ }
  fail(400, 'Expected a UTF-8 JSON object.');
}

function label(value, name, limit) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit ||
      /[\u0000-\u001f\u007f]/.test(value) || !value.isWellFormed()) {
    fail(400, `Enter a ${name} (1–${limit} characters).`);
  }
  return value.trim().normalize('NFC');
}

export function createShelf({dir, admin, ingest, secure = true}) {
  if (![admin, ingest].every(k => typeof k === 'string' && /^[a-zA-Z0-9_-]{32,128}$/.test(k)) || admin === ingest) {
    throw new Error('Configure distinct admin and ingest keys (32–128 URL-safe characters).');
  }
  mkdirSync(dir, {recursive:true, mode:0o700});
  const db = new DatabaseSync(join(dir,'library.sqlite'));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS pages (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, filename TEXT NOT NULL, category TEXT NOT NULL,
      created INTEGER NOT NULL, starred INTEGER NOT NULL DEFAULT 0, size INTEGER NOT NULL,
      sha256 TEXT UNIQUE NOT NULL, content BLOB NOT NULL
    ) STRICT;`);
  const list = db.prepare(`SELECT ${fields} FROM pages ORDER BY created DESC, rowid DESC`);

  const insert = db.prepare(`INSERT INTO pages(id,title,filename,category,created,size,sha256,content)
    VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(sha256) DO NOTHING`);
  const byDigest = db.prepare('SELECT id, sha256 FROM pages WHERE sha256=?');
  const receipt = db.prepare('SELECT id, sha256 FROM pages WHERE id=?');
  const file = db.prepare('SELECT filename, content FROM pages WHERE id=?');

  function store(res, body) {
    const filename = label(body.filename,'filename',255);
    if (!/\.html?$/i.test(filename) || /[\\/]/.test(filename)) fail(400, 'Choose an .html or .htm file.');
    const title = label(body.title,'title',160);
    const category = label(body.category,'category',64);
    const {html} = body;
    if (typeof html !== 'string' || !html.trim() || html.includes('\0') || !html.isWellFormed()) {
      fail(400,'Choose a non-empty UTF-8 HTML file.');
    }
    const content = Buffer.from(html);
    if (content.length > 16 * 1024 * 1024) fail(413, 'Pages must be 16 MiB or smaller.');
    const digest = createHash('sha256').update(content).digest('hex');
    const result = insert.run(randomBytes(16).toString('hex'), title, filename, category, Date.now(), content.length, digest, content);
    return send(res, result.changes ? 201 : 200, byDigest.get(digest));
  }

  const ui = bundle();
  const sessions = new Map();
  const name = secure ? '__Host-pageshelf' : 'pageshelf';
  const flags = 'Path=/; HttpOnly; SameSite=Strict' + (secure ? '; Secure' : '');
  const sessionPath = '/api/v1/session';

  async function route(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname, method = req.method;
    if (method === 'GET' && path === '/healthz') return send(res,200,{ok:true});
    if (method === 'GET' && path === '/') {
      res.setHeader('Content-Security-Policy', `default-src 'none'; script-src 'sha256-${ui.hash}'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
      res.setHeader('X-Frame-Options','DENY');
      return send(res,200,ui.html,'text/html');
    }
    const site = req.headers['sec-fetch-site'];
    if (site && !['same-origin','none'].includes(site)) fail(403,'Open the library directly.');
    const auth = req.headers.authorization || '';
    if (path === '/api/v1/ingest' && method === 'GET' && equal(auth,'Bearer ' + ingest)) {
      return send(res,200,{ready:true});
    }
    const keyed = equal(auth, 'Bearer ' + admin);
    if (path === sessionPath && method === 'POST') {
      if (!keyed) fail(401, 'Check your library key.');
      const sid = randomBytes(32).toString('hex');
      if (sessions.size >= 256) sessions.delete(sessions.keys().next().value);
      sessions.set(sid, Date.now() + 43200000);
      res.setHeader('Set-Cookie',`${name}=${sid}; Max-Age=43200; ${flags}`);
      return send(res,204);
    }
    const sid = (req.headers.cookie || '').split(/;\s*/).find(s => s.startsWith(name + '='))?.split('=')[1];
    const owner = keyed || (!auth && sessions.get(sid) > Date.now());
    if (owner && !keyed && method !== 'GET' && req.headers['x-pageshelf'] !== '1') fail(403, 'Missing request header.');
    if (path === sessionPath && method === 'DELETE' && owner) {
      sessions.delete(sid);
      res.setHeader('Set-Cookie',`${name}=; Max-Age=0; ${flags}`);
      return send(res,204);
    }
    const match = /^\/api\/v1\/pages\/([a-f0-9]{32})(?:\/(receipt|download|view))?$/.exec(path);
    const upload = method === 'POST' && path === pages;
    const verify = method === 'GET' && match?.[2] === 'receipt';
    if (!owner && !((upload || verify) && equal(auth, 'Bearer ' + ingest))) fail(401, 'Sign in with your library key.');
    if (upload) return store(res, await readBody(req, 36 * 1024 * 1024));
    if (verify) {
      const row = receipt.get(match[1]);
      if (!row) fail(404, 'Page not found.');
      return send(res,200,row);
    }
    if (method === 'GET' && ['download','view'].includes(match?.[2])) {
      const row = file.get(match[1]);
      if (!row) fail(404, 'Page not found.');
      if (match[2] === 'view') {
        res.setHeader('X-Frame-Options','SAMEORIGIN');
        res.setHeader('Content-Security-Policy', [
          'sandbox allow-scripts allow-downloads', "default-src 'none'", "base-uri 'none'", "form-action 'none'",
          "frame-ancestors 'self'", "script-src 'unsafe-inline' blob: data:", "style-src 'unsafe-inline' data:",
          'img-src data: blob:', 'font-src data:', 'media-src data: blob:', 'worker-src blob:'
        ].join('; '));
        return send(res,200,row.content,'text/html');
      }
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(row.filename).replaceAll("'",'%27')}`);
      return send(res,200,row.content,'application/octet-stream');
    }
    if (method === 'GET' && path === pages) {
      const get = k => url.searchParams.get(k) || '';
      return send(res, 200, catalog(list.all(), {q:get('q'), category:get('category'), sort:get('sort')}));
    }
    if (match && !match[2]) {
      const id = match[1];
      if (method === 'DELETE') {
        if (!db.prepare('DELETE FROM pages WHERE id=?').run(id).changes) fail(404,'Page not found.');
        return send(res,204);
      }
      if (method === 'PATCH') {
        const body = await readBody(req);
        const old = db.prepare(`SELECT ${fields} FROM pages WHERE id=?`).get(id);
        if (!old) fail(404,'Page not found.');
        if (Object.keys(body).some(k => !['starred','title','category'].includes(k)) ||
            ('starred' in body && typeof body.starred !== 'boolean')) fail(400,'Invalid edit.');
        const next = {...old, ...body};
        const row = db.prepare(`UPDATE pages SET title=?, category=?, starred=? WHERE id=? RETURNING ${fields}`)
          .get(label(next.title,'title',160),label(next.category,'category',64), Number(next.starred),id);
        return send(res,200,row);
      }
    }
    fail(404, 'Not found.');
  }

  const server = createServer((req,res) => {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    route(req,res).catch(err => {
      if (!err.status) console.error('Request failed:', err.code || err.name);
      if (!res.headersSent) send(res, err.status || 500, {error:err.status ? err.message : 'Server error. Check the server logs.'});
      else res.destroy();
    });
  });
  server.on('close', () => db.close());
  return server;
}

if (import.meta.main) {
  process.umask(0o077);
  const server = createShelf({
    dir:process.env.DATA_DIR || 'data', admin:process.env.ADMIN_KEY, ingest:process.env.INGEST_KEY,
    secure:process.env.SECURE_COOKIE !== 'false'
  });
  server.listen(Number(process.env.PORT || 8080), process.env.HOST || '127.0.0.1', () => {
    console.log(`Pageshelf listening on port ${server.address().port}`);
  });
  for (const sig of ['SIGTERM','SIGINT']) process.once(sig, () => server.close());
}
