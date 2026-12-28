// Runs inside the opaque frame, before any document scripts. There are no credentials here.
(() => {
  const tag = document.currentScript;
  const {page, revision, state} = tag.dataset;
  tag.remove();
  const saved = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(state), c=>c.charCodeAt(0))));
  const {port1:port,port2} = new MessageChannel();
  parent.postMessage({type:'pageshelf:ready',page,revision:Number(revision)}, '*', [port2]);
  const asMap = data => new Map(Object.entries(data || {}));
  const storage = asMap(saved.storage), fields = asMap(saved.fields);
  let position = saved.scroll, dirty = false, timer, deadline;
  function flush() {
    clearTimeout(timer);
    clearTimeout(deadline);
    if (!dirty) return;
    dirty = false;
    const snapshot = {storage:Object.fromEntries(storage),fields:Object.fromEntries(fields),scroll:position};
    port.postMessage({snapshot:JSON.stringify(snapshot)});
  }
  function changed() {
    if (!dirty) {
      dirty = true;
      port.postMessage({dirty:true});
      deadline = setTimeout(flush,500); // Continuous edits may never go quiet.
    }
    clearTimeout(timer);
    timer = setTimeout(flush,120);
  }
  port.onmessage = ({data})=>{
    if (data==='flush') { flush(); port.postMessage({flushed:true}); }
  };
  addEventListener('pagehide',flush);
  document.addEventListener('visibilitychange',()=>{if (document.hidden) flush();});

  // Synchronous reads at startup work without granting access to the host's origin.
  const api = Object.assign(Object.create(null),{
    key: index => [...storage.keys()][index] ?? null,
    getItem: key => storage.get(String(key)) ?? null,
    setItem(key,value) {
      key=String(key); value=String(value);
      if (storage.get(key)===value) return;
      storage.set(key,value); changed();
    },
    removeItem(key) { if (storage.delete(String(key))) changed(); },
    clear() { if (storage.size) { storage.clear(); changed(); } }
  });
  const local = new Proxy(Object.create(null),{
    get(_,key) { return key==='length' ? storage.size : api[key] ?? storage.get(key); },
    set(_,key,value) { api.setItem(key,value); return true; },
    deleteProperty(_,key) { api.removeItem(key); return true; },
    ownKeys: () => [...storage.keys()],
    getOwnPropertyDescriptor(_,key) {
      if (storage.has(key)) return {configurable:true,enumerable:true,writable:true,value:storage.get(key)};
    },
    has: (_,key) => key==='length' || key in api || storage.has(key)
  });
  Object.defineProperty(window,'localStorage',{value:local,configurable:true});

  const controls = 'input,textarea,select,details';
  const allowed = new Set(['checkbox','radio','range','color','number','date','datetime-local',
    'time','week','month','text','search','textarea','select-one','select-multiple','details']);
  const sensitive = /pass(?:word|wd|code)?|secret|token|api.?key|credit|card|cvc|cvv|otp|pin\b|auth|one.time/i;
  function keyOf(node) {
    const type = node.type || node.localName;
    if (!allowed.has(type) || node.closest('[data-pageshelf-ignore],[autocomplete="off" i]') ||
        (node.autocomplete && node.autocomplete!=='on') ||
        sensitive.test([node.name,node.id,node.placeholder,node.getAttribute('aria-label')].join(' '))) return;
    if (node.id) return JSON.stringify([type,'id',node.id]);
    const peers = [...document.querySelectorAll(controls)].filter(n=>n.type===node.type && n.name===node.name);
    return JSON.stringify([type,node.name || '',peers.indexOf(node)]);
  }
  const panels = new WeakMap();
  function capture({target:n,isTrusted}) {
    if (!isTrusted || !n.matches?.(controls)) return;
    if (n.localName==='details') {
      // Parser-created <details open> also sends toggle; never mistake it for an edit.
      if (!panels.has(n) || panels.get(n)===n.open) return;
      panels.set(n,n.open);
    }
    const key = keyOf(n);
    if (!key) return;
    const value = n.localName==='details' ? n.open : ['checkbox','radio'].includes(n.type) ? n.checked :
      n.type==='select-multiple' ? [...n.selectedOptions].map(o=>o.value) : n.value;
    if (fields.get(key)===value) return;
    // Radio changes do not emit a change event on the deselected sibling.
    if (n.type==='radio' && n.checked && n.name) {
      for (const r of document.getElementsByName(n.name)) {
        if (r.type==='radio' && r.form===n.form) fields.delete(keyOf(r));
      }
    }
    fields.set(key,value); changed();
  }
  for (const event of ['input','change','toggle']) document.addEventListener(event,capture,true);
  document.addEventListener('reset',event=>{
    queueMicrotask(()=>{
      if (event.defaultPrevented) return;
      for (const n of event.target.elements) if (fields.delete(keyOf(n))) changed();
    });
  },true);
  function restore(n,value) {
    if (n.localName==='details') { n.open=!!value; return; }
    if (['radio','checkbox'].includes(n.type)) n.checked=!!value;
    else if (n.type==='select-multiple' && Array.isArray(value)) {
      for (const option of n.options) option.selected=value.includes(option.value);
    } else n.value=String(value);
    for (const type of ['input','change']) n.dispatchEvent(new Event(type,{bubbles:true}));
  }
  addEventListener('load',()=>setTimeout(()=>{
    if (fields.size) {
      for (const n of document.querySelectorAll(controls)) {
        const key=keyOf(n);
        if (n.isConnected && fields.has(key)) restore(n,fields.get(key));
      }
    }
    for (const n of document.querySelectorAll('details')) panels.set(n,n.open);
    if (Array.isArray(position)) scrollTo({left:position[0],top:position[1],behavior:'instant'});
    addEventListener('scroll',()=>{
      if (position?.[0]===scrollX && position?.[1]===scrollY) return;
      position=[scrollX,scrollY]; changed();
    },{passive:true});
  },0),{once:true});
})();