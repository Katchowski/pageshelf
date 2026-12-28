// Each visit owns a fresh iframe, channel and serialized write queue. Never take a
// request path, page ID or method from the document being displayed.
let active=null;
const resetDialog=$('resetDialog');
const conflictMessage='A newer save exists. Reopen to load it.';
function saveControls(entry) {
  $('retry').hidden=!entry.failed || entry.conflict;
  $('retry').disabled=!!entry.closing;
  $('reset').disabled=!entry.port || entry.conflict || entry.closing;
}
function report(entry,text,problem=false) {
  if (entry!==active) return;
  $('memory').textContent=text;
  $('memory').classList.toggle('problem',problem);
  saveControls(entry);
}
function dispose() {
  if (!active) return;
  clearTimeout(active.timeout);
  active.ack?.();
  active.port?.close();
  const empty=active.frame.cloneNode(false);
  empty.removeAttribute('srcdoc');empty.removeAttribute('src');empty.inert=false;
  active.frame.replaceWith(empty);
  if (preview) URL.revokeObjectURL($('download').href);
  active=null;
  document.title='Pageshelf';
}
function readPage(item,push=true) {
  dispose();
  const frame=reader.querySelector('iframe');
  const entry=active={item,frame,revision:0,pending:null};
  $('reading').textContent=item.title;
  $('copy').hidden=$('reset').hidden=preview;
  $('download').download=item.filename;
  if (preview) {
    frame.srcdoc=`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; form-action 'none'; base-uri 'none'">`+item.html;
    $('download').href=URL.createObjectURL(new Blob([item.html],{type:'application/octet-stream'}));
    report(entry,'Preview');
  } else {
    if (push) history.pushState({fromShelf:true},'','/?page='+item.id);
    document.title=item.title+' · Pageshelf';
    report(entry,'Opening…');
    entry.timeout=setTimeout(()=>report(entry,'Memory unavailable. Reload to retry.',true),8000);
    // A document-initiated reload is cross-site from an opaque frame. Reopen it
    // from the owner shell instead of relaxing the server's origin checks.
    let loaded=false;
    frame.onload=async()=>{
      if (active!==entry || entry.closing) return;
      if (!loaded) { loaded=true; return; }
      await drain(entry);
      if (active!==entry || entry.closing) return;
      if (unsaved(entry)) {report(entry,'Unsaved progress. Retry or return to the library.',true);return;}
      readPage(item,false);
    };
    frame.src=urlOf(item)+'/view?memory=1';
    $('download').href=urlOf(item)+'/download';
  }
  if (!reader.open) reader.showModal();
}
function openFromURL() {
  if (preview || active || $('shelf').hidden) return;
  const id=new URL(location.href).searchParams.get('page');
  if (!id) return;
  const item=state.rows.find(row=>row.id===id);
  if (item) readPage(item,false);
  else { status('Page not found. It may have been deleted.'); history.replaceState(null,'','/'); }
}
async function write(entry,snapshot) {
  const body=JSON.stringify({revision:entry.revision,state:JSON.parse(snapshot)});
  const size=new Blob([body]).size;
  if (size>1048576) throw Error('Not saved: progress exceeds 1 MiB.');
  const response=await fetch(urlOf(entry.item)+'/state',{
    method:'PUT',body,headers:{'X-Pageshelf':'1','Content-Type':'application/json'},
    redirect:'error',keepalive:size<60000,signal:AbortSignal.timeout(15000)
  });
  if (response.status===409) {
    entry.failed=entry.conflict=true;
    throw Error(conflictMessage);
  }
  if (response.status===401) throw Error('Sign in in another tab, then retry.');
  if (!response.ok) throw Error('Save failed. Check your connection.');
  const {revision}=await response.json();
  if (revision!==entry.revision+1) throw Error('Could not verify save.');
  entry.revision=revision;
}
function drain(entry) {
  if (entry.saving || entry.failed || entry.pending===null) return entry.saving;
  entry.saving=(async()=>{
    while (active===entry && entry.pending!==null) {
      const next=entry.pending;
      report(entry,'Saving…');
      try { await write(entry,next); }
      catch (error) { entry.failed=true; report(entry,error.message,true); break; }
      if (entry.pending===next) entry.pending=null;
      if (!entry.dirty && entry.pending===null) report(entry,'Saved');
    }
    entry.saving=null;
  })();
  return entry.saving;
}
window.addEventListener('message',event=>{
  const entry=active;
  if (preview || !entry || entry.port || event.origin!=='null' || event.source!==entry.frame.contentWindow ||
      event.data?.type!=='pageshelf:ready' || event.data.page!==entry.item.id ||
      !Number.isSafeInteger(event.data.revision) || event.ports.length!==1) return;
  clearTimeout(entry.timeout);
  entry.port=event.ports[0];entry.revision=event.data.revision;
  report(entry,entry.revision?'Restored':'Autosave on');
  entry.port.onmessage=({data})=>{
    if (entry!==active) return;
    if (data?.flushed===true) { entry.ack?.(); return; }
    const inbox=entry.deferred || entry;
    if (data?.dirty===true) {
      inbox.dirty=true;
      if (!entry.deferred && !entry.failed) report(entry,'Saving…');
    }
    if (typeof data?.snapshot==='string') {
      inbox.dirty=false;
      inbox.pending=data.snapshot;
      if (!entry.deferred) drain(entry);
    }
  };
});
async function flush(entry) {
  if (!entry.port) return;
  await new Promise(resolve=>{
    entry.ack=()=>{clearTimeout(timeout);entry.ack=null;resolve();};
    const timeout=setTimeout(entry.ack,1000);
    entry.port.postMessage('flush');
  });
  // Drain only through the flush boundary. Keep later edits for cancellation or failure.
  entry.deferred={};
  await drain(entry);
}
function resume(entry) {
  if (entry.back) history.pushState({fromShelf:true},'','/?page='+entry.item.id);
  Object.assign(entry,entry.deferred);
  entry.deferred=null;
  entry.back=entry.closing=entry.frame.inert=false;
  if (entry.conflict) return report(entry,conflictMessage,true);
  saveControls(entry);
  if (entry.dirty && !entry.failed) report(entry,'Saving…');
  drain(entry);
}
function unsaved(entry) { return entry && (entry.dirty || entry.pending!==null); }
async function finish(action) {
  const entry=active;
  if (!entry) return;
  // Back may arrive while a reset or Library flush already owns the queue.
  if (action==='back') entry.back=true;
  if (entry.closing) return;
  entry.closing=entry.frame.inert=true;
  saveControls(entry);
  try {
    await flush(entry);
    if (entry!==active) return;
    if (action==='reset') {
      if (entry.conflict) throw Error('Reopen this page before resetting progress.');
      await write(entry,'{}');
      if (entry!==active) return;
    } else if (unsaved(entry) && !confirm('Progress has not been saved. Discard these changes?')) return;
    resetDialog.close();
    if (action==='reset' && !entry.back) return readPage(entry.item,false);
    dispose();reader.close();
    if (entry.back) openFromURL();
    else if (!preview) {
      if (history.state?.fromShelf) history.back();
      else history.replaceState(null,'','/');
    }
  } finally {
    if (entry===active) resume(entry);
  }
}
$('library').onclick=()=>finish('library');
reader.oncancel=e=>{ e.preventDefault(); finish('library'); };
window.addEventListener('popstate',()=>active?finish('back'):openFromURL());
window.addEventListener('beforeunload',e=>{
  if (unsaved(active)) { e.preventDefault();e.returnValue=true; }
});
$('retry').onclick=()=>{ active.failed=false;drain(active); };
$('copy').onclick=async()=>{
  const link=location.origin+'/?page='+active.item.id;
  try {
    await navigator.clipboard.writeText(link);
    $('copy').replaceChildren(icon('check'));
    setTimeout(()=>$('copy').replaceChildren(icon('link')),1400);
  } catch { prompt('Copy page link:',link); }
};
$('reset').onclick=()=>{resetDialog.querySelector('.error').textContent='';resetDialog.showModal();};
resetDialog.oncancel=e=>{if (resetDialog.inert) e.preventDefault();};
$('clearProgress').onclick=()=>busy($('clearProgress'),()=>finish('reset'),resetDialog);
refresh().catch(e=>{if ($('gate').hidden) showGate(e.message);});