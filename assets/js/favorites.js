(() => {
  const root = document.getElementById('favorites-app');
  const auth = window.RivuneAuth;
  if (!root || !auth) return;
  const CACHE_PREFIX = 'rivune-favorites-v1:';
  const PAGE_SIZE = 50;
  let accountId = null;
  let accountEpoch = 0;
  let accountRequest = null;
  let tracks = [];          // the rows loaded so far, newest first
  let ids = new Set();      // every favourite on this account (drives the hearts), not only the loaded rows
  let serverIds = new Set();
  let hasServerSnapshot = false;
  let hasMore = false;      // the server has more favourites after the loaded rows
  let nextCursor = '';
  let pagePromise = null;
  let pageErrorShown = false;
  let listGeneration = 0;
  let listEl = null;
  let sentinel = null;
  let pageObserver = null;
  const localDirtyIds = new Set();
  let syncTimer = null;
  const syncingIds = new Set();
  let loaded = false;
  let hasRendered = false;
  // The list is rebuilt only while it can be seen and the player is closed. Rebuilding a hidden
  // list, or one behind the full-screen player, does nothing for the reader and stalls the morph.
  let renderPending = false;
  const listVisible = () => { const panel = root.closest('[data-lib-panel]'); return !panel || !panel.hidden; };
  const playerOpen = () => document.body.classList.contains('player-expanded');
  const renderSoon = () => { if (listVisible() && !playerOpen()) render(); else renderPending = true; };
  const flushPendingRender = () => { if (renderPending && listVisible() && !playerOpen()) { renderPending = false; render(); } };
  let requestInFlight = false;
  let syncCount = 0;
  let syncErrorShown = false;
  const el = (tag, cls, value) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (value !== undefined) node.textContent = value;
    return node;
  };
  const cacheKey = () => accountId ? CACHE_PREFIX + 'account:' + encodeURIComponent(accountId) : (auth.user?.uid ? CACHE_PREFIX + 'user:' + encodeURIComponent(auth.user.uid) : null);
  function persist() {
    try { const key=cacheKey(); if(key)localStorage.setItem(key,JSON.stringify({version:3,tracks,ids:[...ids],serverIds:[...serverIds],hasServerSnapshot,localDirtyIds:[...localDirtyIds]})); } catch (_) {}
  }
  function restore() {
    try {
      const key=cacheKey();let value=key?JSON.parse(localStorage.getItem(key)||'null'):null;
      if(!value&&accountId&&auth.user?.uid){value=JSON.parse(localStorage.getItem(CACHE_PREFIX+'user:'+encodeURIComponent(auth.user.uid))||'null');}
      if(!value||!Array.isArray(value.tracks))return false;
      tracks=value.tracks;
      ids=new Set(Array.isArray(value.ids)?value.ids.map(String):tracks.map(t=>String(t.id)));
      if(value.version>=2&&Array.isArray(value.serverIds)){
        serverIds=new Set(value.serverIds.map(String));
        hasServerSnapshot=!!value.hasServerSnapshot;
        if(Array.isArray(value.localDirtyIds))value.localDirtyIds.forEach(id=>localDirtyIds.add(String(id)));
      }else{
        serverIds=new Set();hasServerSnapshot=false;
      }
      // The rest of the list is read from the server once this list loads.
      hasMore=false;nextCursor='';
      loaded=true;return true;
    } catch (_) { return false; }
  }
  function publish() {
    window.RivuneFavorites = {isFavorite:id=>ids.has(String(id)), getTracks:()=>tracks.slice()};
    document.dispatchEvent(new CustomEvent('rivune:favorites-updated'));
  }
  function notify(message) { auth.notify ? auth.notify(message) : window.alert(message); }
  function resolveAccount() {
    if(accountRequest)return accountRequest;
    const epoch=accountEpoch;
    const pending=fetch('auth.php?action=me',{credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json'}})
      .then(r=>r.json()).then(data=>{
        if(epoch!==accountEpoch)return false;
        if(!data||!data.ok||!data.loggedIn||! /^[1-9][0-9]*$/.test(String(data.accountId||''))){accountId=null;return false;}
        accountId=String(data.accountId);return true;
      }).catch(()=>{if(epoch===accountEpoch)accountId=null;return false;})
      .finally(()=>{if(accountRequest===pending)accountRequest=null;});
    accountRequest=pending;return pending;
  }
  async function request(action,trackId) {
    const response=await fetch('favorites.php',{
      method:'POST',credentials:'same-origin',cache:'no-store',
      headers:{Accept:'application/json','Content-Type':'application/json','X-Requested-With':'rivune'},
      body:JSON.stringify({action,track_id:trackId})
    });
    let data=null;try{data=await response.json();}catch(_){}
    if(!response.ok||!data||!data.ok)throw new Error(response.status===401?'Your sign-in has expired. Please sign in again.':(data?.error||'Could not update favourites.'));
    return data;
  }
  async function getJson(url) {
    const response=await fetch(url,{credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json'}});
    const data=await response.json();
    if(!response.ok||!data.ok)throw new Error(data.error||'Could not load favourites.');
    return data;
  }
  const pageUrl=cursor=>'favorites.php?action=list&limit='+PAGE_SIZE+(cursor?'&before='+encodeURIComponent(cursor):'');
  function iconButton(kind,label) {
    const button=el('button','favorite-action favorite-action-'+kind);
    button.type='button';button.setAttribute('aria-label',label);button.title=label;
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
    const paths={
      play:['M8 5.5v13l10-6.5z'],
      random:['M5 5h14v14H5z'],
      remove:['M6 6l12 12M18 6 6 18']
    };
    (paths[kind]||[]).forEach(d=>{const p=document.createElementNS('http://www.w3.org/2000/svg','path');p.setAttribute('d',d);svg.append(p);});
    if(kind==='random')[[8,8],[16,8],[12,12],[8,16],[16,16]].forEach(([x,y])=>{const c=document.createElementNS('http://www.w3.org/2000/svg','circle');c.setAttribute('cx',x);c.setAttribute('cy',y);c.setAttribute('r','1.1');c.setAttribute('fill','currentColor');c.setAttribute('stroke','none');svg.append(c);});
    button.append(svg);return button;
  }
  function favoriteRow(track) {
    const row=el('div','favorite-track-row');
    const art=el('div','favorite-track-art');
    if(track.artwork_url){const img=el('img');img.src=track.artwork_url;img.alt='';img.loading='lazy';art.append(img);}else art.textContent='♫';
    const copy=el('div','favorite-track-copy');copy.append(el('strong','',track.title||'Untitled'),el('span','',track.artist||'Unknown artist'));
    const start=el('button','favorite-track-play','▶');start.type='button';start.setAttribute('aria-label','Play '+(track.title||'song'));start.addEventListener('click',()=>window.RivuneApp?.playTracks(tracks,tracks.findIndex(t=>String(t.id)===String(track.id))));
    // Same heart as the Home rows (track-favorite): filled and pink, because every row here is a favourite.
    const remove=el('button','track-favorite is-favorite');remove.type='button';remove.setAttribute('aria-label','Remove '+(track.title||'song')+' from favorites');remove.setAttribute('aria-pressed','true');remove.title='Remove from favourites';
    remove.innerHTML='<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M20.8 8.8c0 5.1-8.8 10.2-8.8 10.2S3.2 13.9 3.2 8.8A4.7 4.7 0 0 1 12 6.1a4.7 4.7 0 0 1 8.8 2.7Z"/></svg>';
    remove.addEventListener('click',()=>toggle(track));
    row.append(art,copy,start,remove);
    return row;
  }
  function render() {
    hasRendered = true;
    root.replaceChildren();
    listEl = null;sentinel = null;
    if(pageObserver)pageObserver.disconnect();
    const header=el('div','favorite-topline');
    const title=el('div','');title.append(el('p','eyebrow','YOUR COLLECTION'),el('h3','favorite-heading','Favorites'));
    const waitingToSync=pendingIds().length>0||localDirtyIds.size>0;
    const status=el('span','favorite-sync-status',syncCount?'Syncing…':(waitingToSync?'Waiting to sync…':'All changes saved'));
    status.classList.toggle('is-syncing',syncCount>0||waitingToSync);
    header.append(title,status);root.append(header);
    if(!tracks.length){
      const empty=el('div','empty-state favorite-empty');
      empty.append(el('span','empty-icon','♡'),el('strong','','No favorites yet'),el('p','','Tap the heart on any song to save it here.'));
      root.append(empty);return;
    }
    const actions=el('div','favorite-tools');
    const play=iconButton('play','Play favorites');play.addEventListener('click',()=>playAll(false));
    const random=iconButton('random','Play a random favourite with shuffle');random.addEventListener('click',()=>playAll(true));
    actions.append(play,random);root.append(actions);
    listEl=el('div','favorite-track-list');
    tracks.forEach(track=>listEl.append(favoriteRow(track)));
    root.append(listEl);
    sentinel=el('div','favorite-sentinel');
    root.append(sentinel);
    watchSentinel();
  }
  // Rows are added to the end of the list as the sentinel comes near the screen, without rebuilding it.
  function appendRows(added) {
    if(!listEl||!listEl.isConnected)return;
    added.forEach(track=>listEl.append(favoriteRow(track)));
  }
  function watchSentinel() {
    if(!sentinel)return;
    if('IntersectionObserver' in window){
      if(!pageObserver)pageObserver=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting))loadNextPage();},{rootMargin:'600px 0px'});
      pageObserver.disconnect();pageObserver.observe(sentinel);
    }
  }
  function nearSentinel() {
    return !!sentinel&&sentinel.getBoundingClientRect().top<window.innerHeight+600;
  }
  // Loads the next page of favourites. Calls while one is in flight share its result.
  function loadNextPage() {
    if(!hasMore)return Promise.resolve(true);
    if(pagePromise)return pagePromise;
    const epoch=accountEpoch,generation=listGeneration;
    pagePromise=(async()=>{
      try{
        const data=await getJson(pageUrl(nextCursor));
        if(epoch!==accountEpoch||generation!==listGeneration)return false;
        const seen=new Set(tracks.map(t=>String(t.id)));
        const added=(data.tracks||[]).filter(track=>{const id=String(track.id);if(seen.has(id)||!ids.has(id))return false;seen.add(id);return true;});
        tracks=tracks.concat(added);
        hasMore=!!data.has_more&&!!data.next;nextCursor=data.next||'';
        pageErrorShown=false;
        persist();appendRows(added);
        // The sentinel may still be on screen after a short page, and then no new intersection event comes.
        if(hasMore)requestAnimationFrame(()=>{if(nearSentinel())loadNextPage();});
        return true;
      }catch(error){
        if(!pageErrorShown){notify(error.message);pageErrorShown=true;}
        return false;
      }
    })().finally(()=>{pagePromise=null;});
    return pagePromise;
  }
  // Play and Shuffle use every favourite, so load the remaining pages first.
  async function playAll(shuffle) {
    while(hasMore){if(!await loadNextPage())return;}
    const list=tracks.slice();
    if(!list.length)return;
    if(shuffle)window.RivuneApp?.randomTracks(list);else window.RivuneApp?.playTracks(list);
  }
  function pendingIds() {
    const all=new Set([...ids,...serverIds]);
    return [...all].filter(id=>ids.has(id)!==serverIds.has(id));
  }
  function scheduleSync(delay=650) {
    if(syncTimer)clearTimeout(syncTimer);
    syncTimer=setTimeout(()=>{syncTimer=null;flushSync();},delay);
  }
  async function flushSync() {
    if(!accountId||!hasServerSnapshot||!auth.user)return;
    const pending=pendingIds();
    if(!pending.length){syncErrorShown=false;return;}
    for(const id of pending){
      if(syncingIds.has(id))continue;
      const shouldExist=ids.has(id);
      const action=shouldExist?'add':'remove';
      syncingIds.add(id);syncCount++;renderSoon();
      try{
        await request(action,id);
        if(shouldExist)serverIds.add(id);else serverIds.delete(id);
        localDirtyIds.delete(id);
        persist();
        syncErrorShown=false;
      }catch(error){
        if(!syncErrorShown){notify(error.message);syncErrorShown=true;}
      }finally{
        syncingIds.delete(id);syncCount=Math.max(0,syncCount-1);renderSoon();
      }
      // If the desired local state changed while the request was in flight,
      // the next pass will send only the one operation still needed.
    }
    if(pendingIds().length&&!syncErrorShown)scheduleSync(0);
  }
  function toggle(track) {
    if(!auth.requireLogin('Sign in to save your favorite songs.'))return;
    const id=String(track.id);
    const was=ids.has(id);
    if(was){ids.delete(id);tracks=tracks.filter(t=>String(t.id)!==id);}
    else{ids.add(id);tracks=[{...track},...tracks.filter(t=>String(t.id)!==id)];}
    if(hasServerSnapshot)localDirtyIds.delete(id);else localDirtyIds.add(id);
    // Persist and repaint before any network request or account lookup.
    persist();publish();renderSoon();
    const beginSync=()=>{
      persist();
      if(hasServerSnapshot)scheduleSync();
    };
    if(accountId){beginSync();}
    else{
      resolveAccount().then(ok=>{
        if(!ok){notify('Please sign in again to save favourites.');return;}
        beginSync();
      });
    }
    // Debouncing collapses rapid taps into the final desired state. If a song
    // returns to its server state before this runs, no favorites.php call is made.
    if(hasServerSnapshot&&accountId)scheduleSync();
  }
  async function load() {
    if(!auth.user){root.replaceChildren(el('p','muted','Sign in to save and view favorites.'));return;}
    if(!await resolveAccount()||!auth.user){root.replaceChildren(el('p','muted','Sign in to save and view favorites.'));return;}
    if(!loaded)restore();
    if(!hasRendered){publish();render();}
    if(requestInFlight)return;
    requestInFlight=true;
    listGeneration++;
    try{
      // Every id first (small), so the hearts are right everywhere; then the first page of rows.
      const idData=await getJson('favorites.php?action=ids');
      const freshIds=new Set((idData.ids||[]).map(String));
      const localIds=new Set(ids);
      const localTracks=tracks.slice();
      const pendingBeforeRefresh=hasServerSnapshot?pendingIds():[...localDirtyIds];
      const pendingSet=new Set(pendingBeforeRefresh);
      serverIds=freshIds;
      hasServerSnapshot=true;
      localDirtyIds.clear();
      // Server data refreshes everything except locally changed IDs that have
      // not synced yet. Those optimistic choices remain visible and are queued.
      ids=new Set([...freshIds].filter(id=>!pendingSet.has(id)));
      pendingSet.forEach(id=>{if(localIds.has(id))ids.add(id);});
      const data=await getJson(pageUrl(''));
      const seen=new Set();
      const pendingAdds=localTracks.filter(track=>pendingSet.has(String(track.id))&&ids.has(String(track.id)));
      tracks=[];
      for(const track of [...pendingAdds,...(data.tracks||[])]){
        const id=String(track.id);
        if(!ids.has(id)||seen.has(id))continue;
        seen.add(id);tracks.push(track);
      }
      hasMore=!!data.has_more&&!!data.next;nextCursor=data.next||'';
      pageErrorShown=false;
      persist();publish();render();
      loaded=true;
      if(pendingIds().length)scheduleSync(0);
    }catch(error){if(!loaded)root.replaceChildren(el('p','error',error.message));}
    finally{requestInFlight=false;}
  }
  document.addEventListener('rivune:toggle-favorite',event=>{if(event.detail?.track)toggle(event.detail.track);});
  document.addEventListener('rivune:library-tab',event=>{if(event.detail==='favorites'){flushPendingRender();if(auth.user)load();}});
  document.addEventListener('rivune:player-state',()=>flushPendingRender());
  document.addEventListener('rivune:auth-changed',event=>{
    accountEpoch++;accountRequest=null;accountId=null;tracks=[];ids=new Set();serverIds=new Set();hasServerSnapshot=false;localDirtyIds.clear();loaded=false;hasRendered=false;requestInFlight=false;if(syncTimer){clearTimeout(syncTimer);syncTimer=null;}syncingIds.clear();syncCount=0;syncErrorShown=false;
    hasMore=false;nextCursor='';pagePromise=null;pageErrorShown=false;listGeneration++;listEl=null;sentinel=null;
    if(!event.detail){publish();root.replaceChildren(el('p','muted','Sign in to save and view favorites.'));}
    else load();
  });
  // Without IntersectionObserver, check the sentinel on scroll instead.
  if(!('IntersectionObserver' in window))window.addEventListener('scroll',()=>{if(hasMore&&nearSentinel())loadNextPage();},{passive:true});
  publish();
  if(auth.user)load();else root.replaceChildren(el('p','muted','Sign in to save and view favorites.'));
})();
