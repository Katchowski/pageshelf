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
async function setup(t, dir = mkdtempSync(join(tmpdir(), 'shelf-')), refreshTarget = '') {
  const admin = key(), ingest = key();
  const server = shelf.createShelf({dir, admin, ingest, secure:false, refreshTarget});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    if (server.listening) {
      await new Promise(resolve => server.close(resolve));
      rmSync(dir, {force:true, recursive:true});
    }
  });
  function call(path=pages, {token=admin, method, body, headers}={}) {
    return fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method:method ?? (body ? 'POST' : 'GET'), body:JSON.stringify(body),
      headers:{...(token ? {Authorization:`Bearer ${token}`} : {}),
        'Content-Type':'application/json', ...headers}
    });
  }
  return {call, admin, ingest, dir, server};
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

test('opt-in refresh replaces only one document, preserving links, metadata and saved progress', async t => {
  const initial = await setup(t);
  const {id,sha256} = await (await initial.call(pages,{body:sample})).json();
  const other = await (await initial.call(pages,{body:{...sample,html:'other'}})).json();
  const path = `${pages}/${id}`, token = key();
  const hash = s => createHash('sha256').update(s).digest('hex');
  const put = {method:'PUT',token,body:{previous:sha256,html:'new report ✓'}};
  assert.equal((await initial.call(path+'/content',put)).status,401);
  await initial.call(path,{method:'PATCH',body:{starred:true,category:'My reports'}});
  await initial.call(path+'/state',{method:'PUT',body:{revision:0,state:{filter:'weekly'}}});
  const before = (await (await initial.call()).json()).find(row=>row.id===id);
  await new Promise(resolve=>initial.server.close(resolve));
  const {call,ingest} = await setup(t,initial.dir,`${id}:${hash(token)}`);
  const content = path+'/content';
  const result = await call(content,put);
  assert.equal(result.status,200);
  const now = {id,sha256:hash(put.body.html)};
  assert.deepEqual(await result.json(),now);
  assert.deepEqual(await (await call(path+'/receipt',{token})).json(),now);
  for (const bad of [null,ingest,key()]) assert.equal((await call(content,{...put,token:bad})).status,401);
  for (const denied of [pages,path+'/state',path+'/view',path+'/download',`${pages}/${other.id}/receipt`]) {
    assert.equal((await call(denied,{token})).status,401);
  }
  assert.equal((await call(`${pages}/${other.id}/content`,put)).status,401);
  assert.equal((await call(path,{method:'DELETE',token})).status,401);
  assert.equal((await call(content,put)).status,409);
  const change = body=>call(content,{...put,body:{previous:now.sha256,...body}});
  assert.equal((await change({html:'other'})).status,409);
  for (const bad of [{html:' '},{html:'x',previous:null},{html:42},{html:'x',title:'oops'}]) {
    assert.equal((await change(bad)).status,400);
  }
  assert.equal((await change({html:put.body.html})).status,200);
  const all = await (await call()).json();
  assert.equal(all.length,2);
  assert.deepEqual(all.find(r=>r.id===id),{...before,...now,size:Buffer.byteLength(put.body.html)});
  assert.deepEqual(await (await call(path+'/state')).json(),{revision:1,state:{filter:'weekly'}});
  for (const suffix of ['/view','/download']) assert.equal(await (await call(path+suffix)).text(),put.body.html);
  const writes = await Promise.all(['next','also next'].map(html=>change({html})));
  assert.deepEqual(writes.map(r=>r.status).sort(),[200,409]);
  await call(path,{method:'DELETE'});
  assert.equal((await change({html:'no recreation'})).status,404);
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

test('the memory bridge follows leading comments and the standards-mode doctype', async t => {
  const {call} = await setup(t);
  const prefix = '\uFEFF \n<!-- example: <!doctype html>\n-->\n<!-- generated -->\t<!DOCTYPE html>';
  const body = '<html><head><title>Notes</title></head></html>';
  const {id} = await (await call(pages,{body:{...sample,html:prefix+body}})).json();
  const view = await call(`${pages}/${id}/view?memory=1`);
  const html = Buffer.from(await view.arrayBuffer()).toString('utf8');
  assert.equal(html.slice(0,prefix.length),prefix);
  assert.ok(html.startsWith('<script data-page=',prefix.length));
  assert.ok(html.endsWith('</script>'+body));
});

test('only the owner can save bounded, versioned state, separate from the page', async t => {
  const {call,ingest} = await setup(t);
  const add = async html => pages+'/'+(await (await call(pages,{body:{...sample,html}})).json()).id;
  const page = await add(sample.html), other = await add('<p>Other</p>');
  const uri = page+'/state';
  const load = async url => (await call(url)).json();
  const state = {storage:{progress:'</script><script>bad()</script>水'}};
  const save = (revision,value=state,token) => call(uri,{token,method:'PUT',body:{revision,state:value}});
  for (const token of [null,ingest]) {
    assert.equal((await call(uri,{token})).status,401);
    assert.equal((await save(0,state,token)).status,401);
  }
  const fresh = {revision:0,state:{}};
  assert.deepEqual(await load(uri),fresh);
  for (const pair of [[0,[]],['0',state],[0,null],[-1,state]]) assert.equal((await save(...pair)).status,400);
  assert.equal((await save(0,{large:'x'.repeat(1048576)})).status,413);
  assert.equal((await save(10)).status,409);
  assert.deepEqual(await (await save(0)).json(),{revision:1});
  assert.equal((await save(0,{})).status,409);
  assert.deepEqual(await load(uri),{revision:1,state});
  assert.deepEqual(await load(other+'/state'),fresh);
  const view = await call(page+'/view?memory=1');
  assert.doesNotMatch(view.headers.get('content-security-policy'),/allow-same-origin/);
  const html = await view.text();
  assert.match(html,/^<!doctype html><script/i);
  assert.doesNotMatch(html,/bad\(\)/);
  for (const path of ['/view','/download']) {
    assert.deepEqual(Buffer.from(await (await call(page+path)).arrayBuffer()),Buffer.from(sample.html));
  }
  assert.deepEqual(await (await save(1,{})).json(),{revision:2});
  assert.equal((await save(0)).status,409);
  assert.deepEqual(await load(uri),{revision:2,state:{}});
  await call(page,{method:'DELETE'});
  assert.equal((await call(uri)).status,404);
  assert.equal((await save(2)).status,404);
});
