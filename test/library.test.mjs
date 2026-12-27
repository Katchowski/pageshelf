import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes, createHash} from 'node:crypto';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import * as shelf from '../server.mjs';

const key = () => randomBytes(32).toString('hex');
const pages = '/api/v1/pages';
async function setup(t, dir = mkdtempSync(join(tmpdir(), 'shelf-'))) {
  const admin = key(), ingest = key();
  const server = shelf.createShelf({dir, admin, ingest, secure:false});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    rmSync(dir, {force:true, recursive:true});
  });
  function call(path=pages, {token=admin, method, body, headers}={}) {
    return fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method:method ?? (body ? 'POST' : 'GET'), body:JSON.stringify(body),
      headers:{...(token ? {Authorization:`Bearer ${token}`} : {}),
        'Content-Type':'application/json', ...headers}
    });
  }
  return {call, admin, ingest, dir};
}

test('library starts empty and is private even to the ingestion client', async t => {
  assert.equal(typeof shelf.createShelf, 'function', 'missing library server');
  const {call, ingest} = await setup(t);
  for (const token of [null, key(), ingest]) assert.equal((await call(pages,{token})).status,401);
  assert.deepEqual(await (await call()).json(), []);
});

const sample = {title:'Underwater', filename:'résumé.htm', category:'Science', html:'\uFEFF<!doctype html><h1>水</h1>\r\n'};

test('ingest stores the original HTML once; verify receipt and download exact bytes', async t => {
  const {call, ingest} = await setup(t);
  const response = await call(pages, {token:ingest, body:sample});
  assert.equal(response.status,201);
  const receipt = await response.json();
  assert.equal(receipt.sha256, createHash('sha256').update(sample.html).digest('hex'));
  assert.equal(receipt.title, undefined);
  assert.equal((await call(pages + '/' + receipt.id + '/receipt',{token:ingest})).status,200);
  const duplicate = await call(pages, {body:{...sample,title:'Changed'}});
  assert.equal(duplicate.status,200);
  assert.equal((await duplicate.json()).id,receipt.id);
  const rows = await (await call()).json();
  assert.equal(rows.length,1);
  assert.equal(rows[0].title,sample.title);
  assert.equal(rows[0].html, undefined);
  const url = `${pages}/${receipt.id}/download`;
  assert.equal((await call(url,{token:ingest})).status,401);
  const data = await call(url);
  assert.match(data.headers.get('content-disposition'), /^attachment;/);
  assert.deepEqual(Buffer.from(await data.arrayBuffer()),Buffer.from(sample.html));
});

test('search matches across metadata; refile, favorite and delete a page by stable ID', async t => {
  const {call} = await setup(t);
  const {id} = await (await call(pages,{body:sample})).json();
  await call(pages,{body:{...sample, title:'Aerial', category:'Art', html:'<p>Cloud</p>'}});
  const query = async q => (await (await call(pages+q)).json()).map(x=>x.title);
  assert.deepEqual(await query('?category=science&q=R%C3%89sum%C3%A9'), [sample.title]);
  assert.deepEqual(await query('?q=under'), [sample.title]);
  assert.deepEqual(await query('?q=science'), [sample.title]);
  const path = `${pages}/${id}`;
  const update = await call(path,{method:'PATCH',body:{category:'Algae',starred:true,title:'Ocean'}});
  assert.equal((await update.json()).starred,1);
  assert.deepEqual(await query('?sort=category'),['Ocean','Aerial']);
  assert.deepEqual(await query('?q=algae'),['Ocean']);
  assert.equal((await call(path,{method:'DELETE'})).status,204);
  assert.equal((await call(path + '/receipt')).status,404);
  assert.deepEqual(await query(''),['Aerial']);
});

test('only explicit session requests can mutate; document views get an opaque origin', async t => {
  const {call, ingest} = await setup(t);
  const url = '/api/v1/session';
  assert.equal((await call(url,{method:'POST',token:ingest})).status,401);
  const login = await call(url,{method:'POST'});
  assert.equal(login.status,204);
  const cookie = login.headers.get('set-cookie');
  assert.match(cookie,/HttpOnly/);
  assert.match(cookie,/SameSite=Strict/);
  const headers = {Cookie:cookie.split(';')[0]};
  const options = {token:null,headers,body:sample};
  assert.equal((await call(pages,options)).status,403);
  headers['X-Pageshelf']='1';
  const {id} = await (await call(pages,options)).json();
  const view = await call(`${pages}/${id}/view`,{headers,token:null});
  assert.equal(view.status,200);
  const csp = view.headers.get('content-security-policy');
  assert.match(csp,/sandbox allow-scripts/);
  assert.doesNotMatch(csp,/allow-same-origin/);
  assert.match(csp,/default-src 'none'/);
  assert.equal((await call(url,{method:'DELETE',headers,token:null})).status,204);
  assert.equal((await call(pages,{headers,token:null})).status,401);
});

test('reject invalid data, weak secrets and cross-origin browser requests without changing state', async t => {
  assert.throws(()=>shelf.createShelf({admin:'',ingest:key()}), /distinct/);
  const {call} = await setup(t);
  for (const edit of [{category:' '}, {title:null}, {filename:'../escape.html'}, {filename:'a.js'}, {html:'\0'}]) {
    assert.equal((await call(pages,{body:{...sample,...edit}})).status,400);
  }
  assert.equal((await call(pages,{body:sample,headers:{'Sec-Fetch-Site':'cross-site'}})).status,403);
  assert.deepEqual(await (await call()).json(),[]);
});

test('dashboard has a private sign-in and a self-contained, CSP-restricted library', async t => {
  const {call} = await setup(t);
  const home = await call('/',{token:null});
  assert.equal(home.status,200);
  const ui = await home.text();
  assert.match(ui, /<title>Pageshelf/);
  assert.match(ui, /type="search"/);
  assert.match(ui, /type="file"/);
  assert.match(ui, /sandbox="allow-scripts allow-downloads"/);
  assert.match(home.headers.get('content-security-policy'), /script-src 'sha256-/);
  assert.equal((await call('/healthz',{token:null})).status,200);
});

test('category sections stay contiguous for distinct but numerically equal labels', async t => {
  const {call} = await setup(t);
  for (const [title,category] of [['A','Week 1'],['B','Week 01'],['C','WEEK 1']]) {
    const result = await call(pages,{body:{...sample,title,category,html:`<p>${title}</p>`}});
    assert.equal(result.status,201);
  }
  const rows=await (await call(pages+'?sort=category')).json();
  assert.deepEqual(rows.map(r=>r.title),['B','A','C']);
});
