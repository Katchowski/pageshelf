import {bundle} from './build.mjs';
import catalog from './src/catalog.js';
import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {timingSafeEqual, randomBytes, createHash} from 'node:crypto';

const pages = '/api/v1/pages';
const bridge = readFileSync(new URL('./src/bridge.js',import.meta.url),'utf8');

// Only the reader gets the bridge. Avoid parsing saved strings as HTML or JavaScript.
function withMemory(content,id,{revision,state}) {
  const html = Buffer.from(content).toString('utf8');
  // Consume one prefix token at a time, never backtracking across comments.
  const leading = /\s+|<!--.*?-->/sy;
  let offset = 0;
  while (leading.test(html)) offset = leading.lastIndex;
  const doctype = /^<!doctype\s+html\b[^>]*>/i.exec(html.slice(offset));
  if (doctype) offset += doctype[0].length;
  const encoded = Buffer.from(JSON.stringify(state)).toString('base64');
  return html.slice(0,offset) + `<script data-page="${id}" data-revision="${revision}" data-state="${encoded}">${bridge}</script>` + html.slice(offset);
}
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
  if (Number(req.headers['content-length']) > limit) fail(413, 'Request too large.');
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

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function createShelf({dir, admin, ingest, secure = true, refreshTarget = ''}) {
  if (![admin, ingest].every(k => typeof k === 'string' && /^[a-zA-Z0-9_-]{32,128}$/.test(k)) || admin === ingest) {
    throw new Error('Configure distinct admin and ingest keys (32–128 URL-safe characters).');
  }
  const target = /^([a-f0-9]{32}):([a-f0-9]{64})$/.exec(refreshTarget);
  if (refreshTarget !== '' && (!target || [sha256(admin),sha256(ingest)].includes(target[2]))) {
    throw new Error('Configure a page ID and a distinct refresh key digest, or leave REFRESH_TARGET empty.');
  }
  mkdirSync(dir, {recursive:true, mode:0o700});
  const db = new DatabaseSync(join(dir,'library.sqlite'));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS pages (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, filename TEXT NOT NULL, category TEXT NOT NULL,
      created INTEGER NOT NULL, starred INTEGER NOT NULL DEFAULT 0, size INTEGER NOT NULL,
      sha256 TEXT UNIQUE NOT NULL, content BLOB NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS page_state (
      page_id TEXT PRIMARY KEY REFERENCES pages(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL, snapshot TEXT NOT NULL
    ) STRICT;`);
  const list = db.prepare(`SELECT ${fields} FROM pages ORDER BY created DESC, rowid DESC`);

  const insert = db.prepare(`INSERT INTO pages(id,title,filename,category,created,size,sha256,content)
    VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(sha256) DO NOTHING`);
  const replaceContent = db.prepare(`UPDATE OR IGNORE pages SET size=?,sha256=?,content=?
    WHERE id=? AND sha256=? RETURNING id,sha256`);
  const byDigest = db.prepare('SELECT id, sha256 FROM pages WHERE sha256=?');
  const receipt = db.prepare('SELECT id, sha256 FROM pages WHERE id=?');
  const file = db.prepare('SELECT filename, content FROM pages WHERE id=?');

  const progress = db.prepare('SELECT revision, snapshot FROM page_state WHERE page_id=?');
  const createState = db.prepare('INSERT INTO page_state VALUES (?,1,?) ON CONFLICT(page_id) DO NOTHING');
  const changeState = db.prepare('UPDATE page_state SET revision=revision+1, snapshot=? WHERE page_id=? AND revision=?');

  function loadState(id) {
    const row = progress.get(id);
    return row ? {revision:row.revision,state:JSON.parse(row.snapshot)} : {revision:0,state:{}};
  }

  async function saveState(req,res,id) {
    const {revision,state} = await readBody(req,1048576);
    if (!Number.isSafeInteger(revision) || revision<0 || !state || typeof state!=='object' || Array.isArray(state)) {
      fail(400,'Expected a state object and its revision.');
    }
    if (!receipt.get(id)) fail(404,'Page not found.');
    let snapshot;
    try { snapshot = JSON.stringify(state); } catch { fail(400,'State is too deeply nested.'); }
    // Reset writes {} with a new revision so pre-reset tabs cannot silently resurrect it.
    const result = revision===0 ? createState.run(id,snapshot) : changeState.run(snapshot,id,revision);
    if (!result.changes) fail(409,'A newer save exists. Reopen this page to load it.');
    return send(res,200,{revision:revision+1});
  }

  function store(res, body) {
    const filename = label(body.filename,'filename',255);
    if (!/\.html?$/i.test(filename) || /[\\/]/.test(filename)) fail(400, 'Choose an .html or .htm file.');
    const title = label(body.title,'title',160);
    const category = label(body.category,'category',64);
    const {content,digest} = documentBytes(body.html);
    const result = insert.run(randomBytes(16).toString('hex'), title, filename, category, Date.now(), content.length, digest, content);
    return send(res, result.changes ? 201 : 200, byDigest.get(digest));
  }

  function documentBytes(html) {
    if (typeof html !== 'string' || !html.trim() || html.includes('\0') || !html.isWellFormed()) {
      fail(400,'Choose a non-empty UTF-8 HTML file.');
    }
    const content = Buffer.from(html);
    if (content.length > 16 * 1024 * 1024) fail(413, 'Pages must be 16 MiB or smaller.');
    return {content,digest:sha256(content)};
  }

  function refresh(res,id,body) {
    if (Object.keys(body).length !== 2 || typeof body.previous !== 'string' || !/^[a-f0-9]{64}$/.test(body.previous)) {
      fail(400,'Expected html and the previous SHA-256.');
    }
    const {content,digest} = documentBytes(body.html);
    // One conditional write: stale clients and conflicts with other documents leave both intact.
    const row = replaceContent.get(content.length,digest,content,id,body.previous);
    if (!row) {
      if (!receipt.get(id)) fail(404,'Page not found.');
      fail(409,'Page changed or content already belongs to another page.');
    }
    return send(res,200,row);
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
    const match = /^\/api\/v1\/pages\/([a-f0-9]{32})(?:\/(receipt|download|view|state|content))?$/.exec(path);
    const upload = method === 'POST' && path === pages;
    const verify = method === 'GET' && match?.[2] === 'receipt';
    // Automation can only inspect its own receipt and replace that one page's HTML.
    const scoped = target && match?.[1] === target[1] && /^Bearer [a-zA-Z0-9_-]{32,128}$/.test(auth)
      && equal(sha256(auth.slice(7)),target[2]);
    if (method === 'PUT' && match?.[2] === 'content') {
      if (!scoped) fail(401,'Use the scoped refresh key.');
      return refresh(res,match[1],await readBody(req,36 * 1024 * 1024));
    }
    if (!owner && !(verify && scoped) && !((upload || verify) && equal(auth, 'Bearer ' + ingest))) fail(401, 'Sign in with your library key.');
    if (upload) return store(res, await readBody(req, 36 * 1024 * 1024));
    if (match?.[2]==='state') {
      if (method==='PUT') return saveState(req,res,match[1]);
      if (method==='GET') {
        if (!receipt.get(match[1])) fail(404,'Page not found.');
        return send(res,200,loadState(match[1]));
      }
    }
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
        const body = url.searchParams.get('memory')==='1'
          ? withMemory(row.content,match[1],loadState(match[1])) : row.content;
        return send(res,200,body,'text/html');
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
    refreshTarget:process.env.REFRESH_TARGET, secure:process.env.SECURE_COOKIE !== 'false'
  });
  server.listen(Number(process.env.PORT || 8080), process.env.HOST || '127.0.0.1', () => {
    console.log(`Pageshelf listening on port ${server.address().port}`);
  });
  for (const sig of ['SIGTERM','SIGINT']) process.once(sig, () => server.close());
}