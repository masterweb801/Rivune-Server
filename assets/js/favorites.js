(() => {
  const root = document.getElementById('favorites-app');
  const auth = window.RivuneAuth;
  if (!root || !auth) return;
  const CACHE_PREFIX = 'rivune-favorites-v1:';
  let accountId = null;
  let accountEpoch = 0;
  let accountRequest = null;
  let tracks = [];
  let ids = new Set();
  let serverIds = new Set();
  let hasServerSnapshot = false;
  const localDirtyIds = new Set();
  let syncTimer = null;
  const syncingIds = new Set();
  let loaded = false;
  let hasRendered = false;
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
    try { const key=cacheKey(); if(key)localStorage.setItem(key,JSON.stringify({version:2,tracks,serverIds:[...serverIds],hasServerSnapshot,localDirtyIds:[...localDirtyIds]})); } catch (_) {}
  }
  function restore() {
    try {
      const key=cacheKey();let value=key?JSON.parse(localStorage.getItem(key)||'null'):null;
      if(!value&&accountId&&auth.user?.uid){value=JSON.parse(localStorage.getItem(CACHE_PREFIX+'user:'+encodeURIComponent(auth.user.uid))||'null');}
      if(!value||!Array.isArray(value.tracks))return false;
      tracks=value.tracks;
      ids=new Set(tracks.map(t=>String(t.id)));
      if(value.version===2&&Array.isArray(value.serverIds)){
        serverIds=new Set(value.serverIds.map(String));
        hasServerSnapshot=!!value.hasServerSnapshot;
        if(Array.isArray(value.localDirtyIds))value.localDirtyIds.forEach(id=>localDirtyIds.add(String(id)));
      }else{
        serverIds=new Set();hasServerSnapshot=false;
      }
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
  function render() {
    hasRendered = true;
    root.replaceChildren();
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
    const play=iconButton('play','Play favorites');play.addEventListener('click',()=>window.RivuneApp?.playTracks(tracks));
    const random=iconButton('random','Play a random favourite with shuffle');random.addEventListener('click',()=>window.RivuneApp?.randomTracks(tracks));
    actions.append(play,random);root.append(actions);
    const list=el('div','favorite-track-list');
    tracks.forEach(track=>{
      const row=el('div','favorite-track-row');
      const art=el('div','favorite-track-art');
      if(track.artwork_url){const img=el('img');img.src=track.artwork_url;img.alt='';img.loading='lazy';art.append(img);}else art.textContent='♫';
      const copy=el('div','favorite-track-copy');copy.append(el('strong','',track.title||'Untitled'),el('span','',track.artist||'Unknown artist'));
      const start=el('button','favorite-track-play','▶');start.type='button';start.setAttribute('aria-label','Play '+(track.title||'song'));start.addEventListener('click',()=>window.RivuneApp?.playTracks(tracks,tracks.findIndex(t=>String(t.id)===String(track.id))));
      const remove=el('button','favorite-track-remove','♡');remove.type='button';remove.setAttribute('aria-label','Remove '+(track.title||'song')+' from favorites');remove.addEventListener('click',()=>toggle(track));
      row.append(art,copy,start,remove);list.append(row);
    });
    root.append(list);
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
      syncingIds.add(id);syncCount++;render();
      try{
        await request(action,id);
        if(shouldExist)serverIds.add(id);else serverIds.delete(id);
        localDirtyIds.delete(id);
        persist();
        syncErrorShown=false;
      }catch(error){
        if(!syncErrorShown){notify(error.message);syncErrorShown=true;}
      }finally{
        syncingIds.delete(id);syncCount=Math.max(0,syncCount-1);render();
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
    persist();publish();render();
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
    try{
      const response=await fetch('favorites.php?action=list',{credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json'}});
      const data=await response.json();
      if(!response.ok||!data.ok)throw new Error(data.error||'Could not load favourites.');
      const fresh=Array.isArray(data.tracks)?data.tracks:[];
      const localTracks=tracks.slice();
      const localIds=new Set(ids);
      const pendingBeforeRefresh=hasServerSnapshot?pendingIds():[...localDirtyIds];
      const pendingSet=new Set(pendingBeforeRefresh);
      serverIds=new Set(fresh.map(t=>String(t.id)));
      hasServerSnapshot=true;
      localDirtyIds.clear();
      // Server data refreshes everything except locally changed IDs that have
      // not synced yet. Those optimistic choices remain visible and are queued.
      const merged=fresh.filter(t=>!pendingSet.has(String(t.id))||localIds.has(String(t.id)));
      for(const id of pendingBeforeRefresh){
        if(localIds.has(id)&&!merged.some(t=>String(t.id)===id)){
          const cached=localTracks.find(t=>String(t.id)===id);
          if(cached)merged.unshift(cached);
        }
      }
      tracks=merged;
      ids=new Set(tracks.map(t=>String(t.id)));
      persist();publish();render();
      loaded=true;
      if(pendingIds().length)scheduleSync(0);
    }catch(error){if(!loaded)root.replaceChildren(el('p','error',error.message));}
    finally{requestInFlight=false;}
  }
  document.addEventListener('rivune:toggle-favorite',event=>{if(event.detail?.track)toggle(event.detail.track);});
  document.addEventListener('rivune:library-tab',event=>{if(event.detail==='favorites'&&auth.user)load();});
  document.addEventListener('rivune:auth-changed',event=>{
    accountEpoch++;accountRequest=null;accountId=null;tracks=[];ids=new Set();serverIds=new Set();hasServerSnapshot=false;localDirtyIds.clear();loaded=false;hasRendered=false;requestInFlight=false;if(syncTimer){clearTimeout(syncTimer);syncTimer=null;}syncingIds.clear();syncCount=0;syncErrorShown=false;
    if(!event.detail){publish();root.replaceChildren(el('p','muted','Sign in to save and view favorites.'));}
    else load();
  });
  publish();
  if(auth.user)load();else root.replaceChildren(el('p','muted','Sign in to save and view favorites.'));
})();