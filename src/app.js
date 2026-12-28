const $ = id => document.getElementById(id);
const paths = {
  search:'M20 20l-4.5-4.5 M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0',
  check:'M4 12l5 5L20 6',plus:'M5 12h14M12 5v14', logout:'M10 4H4v16h6 M9 12h12m-5-5 5 5-5 5',
  link:'M10 14l4-4M8 10l-3 3a4.24 4.24 0 0 0 6 6l3-3M10 8l3-3a4.24 4.24 0 0 1 6 6l-3 3',
  reset:'M3 11a9 9 0 1 1 2 7M3 4v7h7',
  grid:'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  list:'M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11',
  back:'M20 12H4m7-7-7 7 7 7', close:'M6 6l12 12M6 18 18 6',
  upload:'M4 15v5h16v-5M12 15V4m-5 5 5-5 5 5',
  download:'M4 16v4h16v-4M12 4v11m-5-5 5 5 5-5',
  star:'M12 2.6 15 9l7 .8-5.2 4.9 1.4 6.9-6.2-3.5-6.2 3.5 1.4-6.9L2 9.8 9 9z',
  more:'M5 12h.4m6.4 0h.4m6.4 0h.4',
  file:'M5 3h9l5 5v13H5zM14 3v6h5M8 13h8m-8 4h6',
};
function el(tag, cls, text) {
  const node=document.createElement(tag);
  if (cls) node.className=cls;
  if (text !== undefined) node.textContent=text;
  return node;
}
function icon(key) {
  const node=el('i');
  // Only static icon paths enter this template. Page metadata uses textContent.
  node.innerHTML=`<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[key]}"/></svg>`;
  return node;
}
for (const i of document.querySelectorAll('[data-icon]')) i.replaceWith(icon(i.dataset.icon));
function button(label,action,key,cls='') {
  const b=el('button',cls);
  b.type='button';
  if (key) b.append(icon(key));
  if (cls.includes('icon')) {b.title=label;b.setAttribute('aria-label',label);}
  else b.append(el('span','',label));
  b.onclick=action;
  return b;
}
const api='/api/v1/pages', session='/api/v1/session';
const state={rows:[], category:'', starred:false, list:true};
let editing=null, selected=null, fileRevision=0, requestID=0;
const editor=$('editor'), reader=$('reader');
const urlOf = item => api+'/'+item.id;
const status = text => { $('message').textContent=text; };
const size = n => n>=1048576 ? (n/1048576).toFixed(1)+' MiB' : n>=1024 ? Math.round(n/1024)+' KiB' : n+' B';
function showGate(message='') {
  requestID++;
  dispose();
  for (const d of document.querySelectorAll('dialog[open]')) d.close();
  state.rows=[];
  for (const id of ['results','filter','reading','warning','categories','count','message']) $(id).replaceChildren();
  $('download').removeAttribute('download');$('download').removeAttribute('href');
  $('search').value='';state.category='';state.starred=false;
  $('boot').hidden=$('shelf').hidden=true; $('gate').hidden=false;
  $('login').querySelector('.error').textContent=message;
  $('key').focus();
}
async function request(path,method='GET',body,auth) {
  const headers={'X-Pageshelf':'1','Content-Type':'application/json'};
  if (auth) headers.Authorization='Bearer '+auth;
  let response;
  try { response=await fetch(path,{method, body:JSON.stringify(body),headers,redirect:'error',signal:AbortSignal.timeout(60000)}); }
  catch { throw Error('Could not reach the library. Check the connection and retry.'); }
  if (response.status===401 && !auth) {
    showGate($('shelf').hidden?'':'Your session expired. Sign in again.');
    throw Error('Sign in again. If the key is valid, check HTTPS and secure cookies.');
  }
  if (response.status===204) return;
  const data=await response.json().catch(()=>null);
  if (!response.ok || !data) throw Error(data?.error || `Request failed (${response.status}). Retry or check the server.`);
  if (path===api && method==='POST') return {...data,duplicate:response.status===200};
  return data;
}
async function busy(btn,work,container) {
  if (btn.disabled) return;
  const error=container?.querySelector('.error');
  if (error) error.textContent='';
  btn.disabled=true;btn.setAttribute('aria-busy','true');
  const dialog=btn.closest('dialog');
  if (dialog) dialog.inert=true;
  try { await work(); }
  catch(e) {
    if (error) error.textContent=e.message;
    else status(e.message);
  } finally {
    if (dialog) dialog.inert=false;
    btn.disabled=false;btn.removeAttribute('aria-busy');
    if (dialog?.open) btn.focus();
  }
}
async function refresh() {
  const revision=++requestID;
  const rows=preview ? state.rows : await request(api);
  if (revision!==requestID) return;
  state.rows=rows;
  $('boot').hidden=$('gate').hidden=true;$('shelf').hidden=false;
  $('logout').hidden=preview;
  $('mode').textContent=preview?'Preview · session only':'';
  render();
  openFromURL();
}
$('login').onsubmit=e=>{
  e.preventDefault();
  const key=$('key').value.trim();$('key').value='';
  busy(e.currentTarget.querySelector('button'),async()=>{
    await request(session,'POST',undefined,key);
    status('');await refresh();
  },$('login'));
};
$('logout').onclick=()=>busy($('logout'),async()=>{await request(session,'DELETE');showGate();});
function go(category='',starred=false) {
  state.category=category;state.starred=starred;
  $('search').value='';status('');render();
}
const inks=['#9ccfd8','#c4a7e7','#f6c177','#ebbcba','#eb93ae'];
function tint(category) {
  let code=0;
  for (const c of category.toLowerCase()) code=(code*31+c.codePointAt(0))>>>0;
  return inks[code%inks.length];
}
function render() {
  const folders=new Map();
  for (const item of state.rows) folders.set(item.category.toLowerCase(),item.category);
  state.category=folders.get(state.category.toLowerCase()) || '';
  $('categories').replaceChildren();
  $('filter').replaceChildren(new Option('All categories',''));
  for (const label of [...folders.values()].sort((a,b)=>a.localeCompare(b))) {
    $('filter').append(new Option(label,label));
    $('categories').append(new Option(label));
  }
  $('filter').value=state.category;
  $('favorites').setAttribute('aria-pressed',String(state.starred));
  renderPages();
}
$('filter').onchange=()=>{state.category=$('filter').value;renderPages();};
$('favorites').onclick=()=>{state.starred=!state.starred;render();};
function renderPages() {
  const {category,starred}=state;
  const sort=$('sort').value, q=$('search').value;
  const rows=catalog(state.rows,{q,category,starred,sort});
  const bytes=rows.reduce((sum,item)=>sum+item.size,0);
  $('count').textContent=rows.length ? `${rows.length} ${rows.length===1?'page':'pages'} · ${size(bytes)}` : '';
  const out=$('results');out.replaceChildren();
  if (!rows.length) {
    const empty=el('section','empty');
    const first=!state.rows.length, stars=starred && !q && !category;
    empty.append(icon(first?'upload':stars?'star':'search'),el('h2','',first?'Your shelf is empty':stars?'No favorites yet':'No matching pages'),
      el('p','',first?'Add a standalone HTML file to get started.':stars?'Star a page to keep it at the top.':'Try another search or browse all pages.'),
      first?button('Choose HTML file',()=>openEditor(),'upload','primary'):button('Show all pages',()=>go(),'back'));
    out.append(empty);return;
  }
  const grouped=sort==='category' && !category;
  const split=sort==='pinned' && !starred && rows.some(i=>i.starred);
  if (split) rows.sort((a,b)=>Number(b.starred)-Number(a.starred));
  let section, last;
  for (const item of rows) {
    const title=grouped ? item.category : (starred || (split && item.starred)) ? 'Favorites' :
      split ? 'More pages' : q ? 'Results' : category || 'All pages';
    if (!section || last!==title.toLowerCase()) {
      out.append(el('h2','sectionTitle',title));
      section=el('div',state.list?'collection list':'collection');out.append(section);
      last=title.toLowerCase();
    }
    section.append(tile(item));
  }
}
function tile(item) {
  const node=el('article','tile');
  const open=button('Open '+item.title,()=>readPage(item),null,'open');
  open.setAttribute('aria-label','Open '+item.title);open.title=item.title+' — '+item.filename;
  const description=el('span','caption');
  description.append(el('strong','',item.title),el('small','tag',item.category));
  const file=icon('file');file.style.color=tint(item.category);
  open.replaceChildren(file,description);
  const star=button((item.starred?'Unstar ':'Star ')+item.title,()=>busy(star,async()=>{
    await update(item,{starred:!item.starred});
    render();
    if (document.activeElement===document.body) $(item.id)?.focus({preventScroll:true});
  }),'star','icon favorite');
  star.id=item.id;star.setAttribute('aria-pressed',String(!!item.starred));
  node.append(open,star,button('Edit '+item.title,()=>openEditor(item),'more','icon edit'));
  return node;
}
function layout(list) {
  state.list=list;
  $('grid').setAttribute('aria-pressed',String(!list));$('list').setAttribute('aria-pressed',String(list));
  renderPages();
}
$('grid').onclick=()=>layout(false);$('list').onclick=()=>layout(true);
$('sort').onchange=renderPages;$('search').oninput=()=>{status('');renderPages();};
document.addEventListener('keydown',e=>{
  if (e.isComposing || $('shelf').hidden || document.querySelector('dialog[open]') || e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.key==='/' && e.target!==$('search')) {e.preventDefault();$('search').focus();}
});
$('search').onkeydown=e=>{
  if (e.isComposing) return;
  if (e.key==='Enter') {e.preventDefault();document.querySelector('.open')?.click();}
  if (e.key==='ArrowDown') {e.preventDefault();document.querySelector('.open')?.focus();}
};
$('results').onkeydown=e=>{
  if (e.isComposing || !e.target.matches('.open') || !['ArrowDown','ArrowUp'].includes(e.key)) return;
  e.preventDefault();
  const buttons=[...document.querySelectorAll('.open')];
  const index=buttons.indexOf(e.target)+(e.key==='ArrowDown'?1:-1);
  (index<0 ? $('search') : buttons[index])?.focus();
};
for (const b of document.querySelectorAll('.close')) b.onclick=()=>b.closest('dialog').close();
function openEditor(item=null) {
  editing=item;selected=null;fileRevision++;
  $('details').reset();editor.querySelector('.error').textContent='';
  $('title').value=item?.title||'';$('category').value=item?.category||state.category;
  $('formTitle').textContent=item?'Edit page':'Upload page';
  $('save').textContent=item?'Save changes':'Upload page';
  $('remove').hidden=!item;$('drop').hidden=!!item;
  $('filename').textContent='Choose a file or drop it here';
  editor.showModal();
}
for (const dialog of [editor,$('confirm')]) {
  dialog.oncancel=e=>{if (dialog.inert) e.preventDefault();};
}
editor.addEventListener('close',()=>{
  if (editor.open) return;
  fileRevision++;selected=null;editing=null;$('details').reset();
});
$('upload').onclick=()=>openEditor();
async function choose(file) {
  const revision=++fileRevision, err=editor.querySelector('.error');
  selected=null;err.textContent='';$('filename').textContent=file?.name||'Choose a file or drop it here';
  if (!file) return;
  if (!/\.html?$/i.test(file.name) || !file.size || file.size>16777216) {
    err.textContent='Choose a non-empty HTML file up to 16 MiB.';return;
  }
  try {
    const html=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await file.arrayBuffer());
    if (revision!==fileRevision) return;
    if (!html.trim() || html.includes('\0')) throw Error();
    const found=html.slice(0,131072).match(/<title\b[^>]*>([^<]*)<\/title>/i);
    const title=found?.[1].replace(/\s+/g,' ').replaceAll('&amp;','&').trim();
    $('title').value=(title || file.name.replace(/\.html?$/i,'').replaceAll(/[-_]/g,' ')).slice(0,160);
    selected={filename:file.name,html};
  } catch { if (revision===fileRevision) err.textContent='Could not read this file. Choose UTF-8 HTML.'; }
}
$('file').onchange=e=>choose(e.target.files[0]);
$('drop').ondragover=e=>{e.preventDefault();$('drop').classList.add('over');};
$('drop').ondragleave=()=>$('drop').classList.remove('over');
$('drop').ondrop=e=>{e.preventDefault();$('drop').classList.remove('over');choose(e.dataTransfer.files[0]);};
async function update(item,values) {
  if (!preview) values=await request(urlOf(item),'PATCH',values);
  Object.assign(item,values);
}
async function upload(input) {
  if (preview) {
    const duplicate=state.rows.find(i=>i.html===input.html);
    if (duplicate) return duplicate.title+' is already on the shelf.';
    state.rows.unshift({...input,id:crypto.randomUUID(),size:new Blob([input.html]).size,created:Date.now(),starred:false});
  } else {
    const saved=await request(api,'POST',input);
    if (saved.duplicate) return 'This file is already on the shelf.';
    state.rows.unshift({...saved,title:input.title,category:input.category,filename:input.filename,
      size:new Blob([input.html]).size,created:Date.now(),starred:false});
  }
  return input.title+' added.';
}
$('details').onsubmit=e=>{
  e.preventDefault();
  busy($('save'),async()=>{
    const fields={title:$('title').value.trim(),category:$('category').value.trim().normalize('NFC')};
    if (!fields.title || !fields.category) throw Error('Enter a title and a category.');
    if (!editing && !selected) throw Error('Choose an HTML file first.');
    if (editing) {
      await update(editing,fields);editor.close();render();status('Changes saved.');
    } else {
      const message=await upload({...fields,...selected});editor.close();go();status(message);
      try {await refresh();} catch {status(message+' Refresh to see the latest library.');}
    }
  },editor);
};
$('remove').onclick=()=>{
  $('warning').textContent=`“${editing.title}” and its saved progress will be permanently deleted.`;
  $('confirm').querySelector('.error').textContent='';$('confirm').showModal();
};
$('destroy').onclick=()=>busy($('destroy'),async()=>{
  if (!preview) await request(urlOf(editing),'DELETE');
  state.rows=state.rows.filter(i=>i.id!==editing.id);
  $('confirm').close();editor.close();render();status('Page deleted.');
},$('confirm'));
