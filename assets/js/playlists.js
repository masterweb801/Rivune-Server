(() => {
  const root = document.getElementById('playlist-app');
  const auth = window.RivuneAuth;
  if (!root || !auth) return;

  const CACHE_PREFIX = 'rivune-playlists-v1:';
  let playlists = [];
  let details = {};
  let activePlaylistId = null;
  let activeTracks = [];
  let pendingTrack = null;
  let listLoaded = false;
  let listRequest = null;
  let syncCount = 0;
  let syncQueue = Promise.resolve();
  let viewToken = 0;
  let accountId = null;
  let accountRequest = null;
  let accountEpoch = 0;
  let renderedListSnapshot = null;

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const actionButton = (kind, label, className) => {
    const button = el('button', 'playlist-action-button ' + (className || ''));
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const paths = {
      play: ['M8 5.5v13l10-6.5z'],
      random: ['M5 5h14v14H5z'],
      rename: ['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4z'],
      share: ['M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7', 'M16 6l-4-4-4 4', 'M12 2v13'],
      delete: ['M3 6h18', 'M8 6V4h8v2', 'M19 6l-1 14H6L5 6', 'M10 11v5', 'M14 11v5'],
      copy: ['M11 9h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2z', 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'],
      check: ['M5 12.5l4.5 4.5L19 7.5']
    };
    (paths[kind] || []).forEach(d => {
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', d);
      svg.append(path);
    });
    if (kind === 'random') {
      [[8,8],[16,8],[12,12],[8,16],[16,16]].forEach(([cx,cy]) => {
        const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        dot.setAttribute('cx', cx); dot.setAttribute('cy', cy); dot.setAttribute('r', '1.1');
        dot.setAttribute('fill', 'currentColor'); dot.setAttribute('stroke', 'none');
        svg.append(dot);
      });
    }
    button.type = 'button';
    button.setAttribute('aria-label', label);
    button.setAttribute('title', label);
    button.append(svg);
    return button;
  };
  const userKey = () => accountId ? CACHE_PREFIX + 'account:' + encodeURIComponent(accountId) : null;
  const sameData = (a,b) => { try { return JSON.stringify(a) === JSON.stringify(b); } catch (_) { return false; } };
  const resolveAccount = () => {
    if (accountRequest) return accountRequest;
    const epoch = accountEpoch;
    const pending = fetch('auth.php?action=me', {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {'Accept':'application/json'}
    }).then(async response => {
      const data = await response.json();
      if (epoch !== accountEpoch) return false;
      if (!response.ok || !data || !data.ok || !data.loggedIn || !/^[1-9][0-9]*$/.test(String(data.accountId || ''))) {
        accountId = null;
        return false;
      }
      accountId = String(data.accountId);
      return true;
    }).catch(() => {
      if (epoch === accountEpoch) accountId = null;
      return false;
    }).finally(() => {
      if (accountRequest === pending) accountRequest = null;
    });
    accountRequest = pending;
    return pending;
  };
  const readCache = () => {
    try {
      const key = userKey();
      if (!key) return false;
      const value = JSON.parse(localStorage.getItem(key) || 'null');
      if (!value || value.version !== 1) return false;
      playlists = Array.isArray(value.playlists) ? value.playlists : [];
      details = value.details && typeof value.details === 'object' ? value.details : {};
      listLoaded = true;
      return true;
    } catch (_) { return false; }
  };
  const writeCache = () => {
    try {
      const key = userKey();
      if (!key) return;
      localStorage.setItem(key, JSON.stringify({
        version: 1,
        savedAt: Date.now(),
        playlists,
        details
      }));
    } catch (_) {
      // Private browsing / storage quota: continue with the in-memory cache.
    }
  };
  const request = async (action, body) => {
    const response = await fetch(body ? 'playlists.php' : 'playlists.php?action=' + encodeURIComponent(action), {
      method: body ? 'POST' : 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: body ? {'Accept':'application/json','Content-Type':'application/json','X-Requested-With':'rivune'} : {'Accept':'application/json'},
      body: body ? JSON.stringify(body) : undefined
    });
    let data = null;
    try { data = await response.json(); } catch (_) {}
    if (!response.ok || !data || !data.ok) {
      if (response.status === 401) throw new Error('Your sign-in has expired. Please sign in again.');
      throw new Error((data && data.error) || 'Could not complete that playlist action.');
    }
    return data;
  };
  const notify = message => auth.notify ? auth.notify(message) : window.alert(message);
  const scheduleSync = task => {
    syncCount++;
    updateSyncIndicator();
    const run = syncQueue.then(task);
    syncQueue = run.catch(() => {});
    return run.finally(() => { syncCount=Math.max(0,syncCount-1);updateSyncIndicator(); });
  };
  function updateSyncIndicator() {
    const status = root.querySelector('.playlist-sync-status');
    if (!status) return;
    status.textContent = syncCount ? 'Syncing changes…' : 'All changes saved';
    status.classList.toggle('is-syncing', syncCount > 0);
    status.setAttribute('aria-live','polite');
  }
  function showModal(title, content, actions) {
    let dialog = document.getElementById('playlist-dialog');
    if (!dialog) {
      dialog = el('dialog', 'playlist-dialog');
      dialog.id = 'playlist-dialog';
      document.body.append(dialog);
    }
    dialog.replaceChildren();
    const panel = el('div','playlist-dialog-panel');
    const heading = el('div','playlist-dialog-heading');
    heading.append(el('h3','',title));
    const close = el('button','playlist-icon-button','×');
    close.type = 'button'; close.setAttribute('aria-label','Close');
    close.addEventListener('click',()=>dialog.close());
    heading.append(close);
    panel.append(heading,content);
    if (actions) panel.append(actions);
    dialog.append(panel);
    dialog.addEventListener('click',event=>{if(event.target===dialog)dialog.close();},{once:true});
    if (!dialog.open) dialog.showModal();
    return dialog;
  }
  function modalActions(primaryLabel, onPrimary) {
    const actions = el('div','playlist-modal-actions');
    const cancel = el('button','secondary','Cancel');
    cancel.type = 'button'; cancel.addEventListener('click',()=>document.getElementById('playlist-dialog')?.close());
    const primary = el('button','primary',primaryLabel);
    primary.type = 'button'; primary.addEventListener('click',onPrimary);
    actions.append(cancel,primary);
    return {actions,primary};
  }
  function askName(title, initial, onSave) {
    const content = el('div','playlist-form');
    const label = el('label','','Playlist name');
    const input = el('input','playlist-name-input');
    input.type = 'text'; input.maxLength = 80; input.value = initial || ''; input.placeholder = 'e.g. Late night drive';
    label.append(input); content.append(label);
    const {actions,primary} = modalActions('Save',async()=>{
      const name = input.value.trim();
      if (!name) { input.focus(); return; }
      primary.disabled = true;
      try { await onSave(name); document.getElementById('playlist-dialog')?.close(); }
      catch(error) { notify(error.message); primary.disabled = false; }
    });
    showModal(title,content,actions);
    input.focus();
  }
  function getPlaylist(id) { return playlists.find(item=>String(item.id)===String(id)); }
  function setDetail(id, playlist, tracks) {
    details[String(id)] = {playlist,tracks, savedAt:Date.now()};
    writeCache();
  }
  function cachedDetail(id) {
    const value=details[String(id)];
    return value && value.playlist && Array.isArray(value.tracks) ? value : null;
  }
  function renderPlaylistList() {
    if(activePlaylistId===null&&renderedListSnapshot&&sameData(renderedListSnapshot,playlists)&&root.firstElementChild?.classList.contains('playlist-topline'))return;
    root.replaceChildren();
    renderedListSnapshot=JSON.parse(JSON.stringify(playlists));
    const top = el('div','playlist-topline');
    const copy = el('div','playlist-topline-copy');
    copy.append(el('p','eyebrow','YOUR COLLECTION'),el('h3','playlist-heading','Your playlists'));
    top.append(copy);
    const actions=el('div','playlist-list-actions');
    const status=el('span','playlist-sync-status',syncCount?'Syncing changes…':'All changes saved');
    status.setAttribute('aria-live','polite');
    const create=el('button','playlist-create','＋  New playlist');
    create.type='button';create.addEventListener('click',createPlaylist);
    actions.append(status,create);top.append(actions);root.append(top);
    if (!playlists.length) {
      const empty=el('div','empty-state playlist-empty');
      empty.append(el('span','empty-icon','♫'),el('strong','','No playlists yet'),el('p','','Create your first playlist and collect songs for every mood.'));
      root.append(empty);return;
    }
    const grid=el('div','playlist-grid');
    playlists.forEach(playlist=>{
      const card=el('article','playlist-card'+(playlist.pending?' is-pending':''));
      const art=el('div','playlist-card-art');
      if(playlist.artwork_url){const image=el('img');image.src=playlist.artwork_url;image.alt='';image.loading='lazy';art.append(image);}else art.textContent='♫';
      const detailsNode=el('div','playlist-card-copy');
      detailsNode.append(el('strong','',playlist.name),el('span','',Number(playlist.track_count)+' '+(Number(playlist.track_count)===1?'song':'songs')));
      if(playlist.pending)detailsNode.append(el('small','playlist-pending-label','Saving…'));
      const open=el('button','playlist-open');open.type='button';open.disabled=!!playlist.pending;open.setAttribute('aria-label','Open '+playlist.name);
      open.append(art,detailsNode,el('span','playlist-chevron','›'));
      open.addEventListener('click',()=>openPlaylist(playlist.id));
      card.append(open);grid.append(card);
    });
    root.append(grid);updateSyncIndicator();
  }
  function renderPlaylistDetail(playlist) {
    root.replaceChildren();
    const top=el('div','playlist-detail-top');
    const back=el('button','playlist-back','‹  All playlists');
    back.type='button';back.addEventListener('click',()=>{activePlaylistId=null;renderPlaylistList();});
    const status=el('span','playlist-sync-status',syncCount?'Syncing changes…':'All changes saved');status.setAttribute('aria-live','polite');
    top.append(back,status);root.append(top);
    const header=el('div','playlist-detail-head');
    const artwork=el('div','playlist-detail-art');
    const first=activeTracks[0];
    if(first&&first.artwork_url){const image=el('img');image.src=first.artwork_url;image.alt='';artwork.append(image);}else artwork.textContent='♫';
    const info=el('div','playlist-detail-copy');
    info.append(el('p','eyebrow','PLAYLIST'),el('h3','',playlist.name),el('span','',activeTracks.length+' '+(activeTracks.length===1?'song':'songs')));
    header.append(artwork,info);root.append(header);
    const tools=el('div','playlist-detail-tools');
    const play=actionButton('play','Play playlist','playlist-action-play');play.disabled=!activeTracks.length;
    play.addEventListener('click',()=>{if(window.RivuneApp?.playTracks)window.RivuneApp.playTracks(activeTracks);else notify('Player is not ready yet.');});
    const random=actionButton('random','Play a random song with shuffle enabled','playlist-action-random');random.disabled=!activeTracks.length;
    random.addEventListener('click',()=>{if(window.RivuneApp?.randomTracks)window.RivuneApp.randomTracks(activeTracks);else notify('Player is not ready yet.');});
    const rename=actionButton('rename','Rename playlist','playlist-action-rename');
    rename.addEventListener('click',()=>askName('Rename playlist',playlist.name,async name=>{
      const previous=playlist.name;playlist.name=name;const cached=cachedDetail(playlist.id);if(cached)cached.playlist.name=name;
      writeCache();renderPlaylistDetail(playlist);
      try{await scheduleSync(()=>request('',{action:'rename',playlist_id:playlist.id,name}));}
      catch(error){playlist.name=previous;if(cached)cached.playlist.name=previous;writeCache();renderPlaylistDetail(playlist);throw error;}
    }));
    const remove=actionButton('delete','Delete playlist','playlist-delete playlist-action-delete');
    remove.addEventListener('click',async()=>{
      if(!window.confirm('Delete "'+playlist.name+'" and remove its songs from this playlist?'))return;
      const oldPlaylists=playlists.slice();const oldDetail=details[String(playlist.id)];
      playlists=playlists.filter(item=>String(item.id)!==String(playlist.id));delete details[String(playlist.id)];
      activePlaylistId=null;writeCache();renderPlaylistList();
      try{await scheduleSync(()=>request('',{action:'delete',playlist_id:playlist.id}));}
      catch(error){playlists=oldPlaylists;if(oldDetail)details[String(playlist.id)]=oldDetail;writeCache();renderPlaylistList();notify(error.message);}
    });
    const share=actionButton('share','Share playlist','playlist-action-share');share.disabled=!activeTracks.length;
    share.addEventListener('click',()=>openShare(playlist));
    tools.append(play,random,share,rename,remove);root.append(tools);
    if(!activeTracks.length){const empty=el('div','empty-state playlist-empty');empty.append(el('strong','','This playlist is empty'),el('p','','Return to the music library and tap the ＋ button on a song to add it here.'));root.append(empty);return;}
    const list=el('div','playlist-track-list');
    activeTracks.forEach((track,index)=>{
      const row=el('div','playlist-track-row');const cover=el('div','playlist-track-art');
      if(track.artwork_url){const image=el('img');image.src=track.artwork_url;image.alt='';image.loading='lazy';cover.append(image);}else cover.textContent='♫';
      const text=el('div','playlist-track-copy');text.append(el('strong','',track.title||'Untitled'),el('span','',track.artist||'Unknown artist'));
      const start=el('button','playlist-track-play','▶');start.type='button';start.setAttribute('aria-label','Play '+track.title);start.addEventListener('click',()=>window.RivuneApp?.playTracks(activeTracks,index));
      const favorite=el('button','playlist-track-favorite'+(window.RivuneFavorites?.isFavorite(track.id)?' is-favorite':''));
      favorite.type='button';favorite.setAttribute('aria-label',(window.RivuneFavorites?.isFavorite(track.id)?'Remove ':'Add ')+(track.title||'song')+' '+(window.RivuneFavorites?.isFavorite(track.id)?'from':'to')+' favorites');
      favorite.setAttribute('aria-pressed',window.RivuneFavorites?.isFavorite(track.id)?'true':'false');
      favorite.title=window.RivuneFavorites?.isFavorite(track.id)?'Remove from favorites':'Add to favorites';
      favorite.innerHTML='<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.8 8.8c0 5.1-8.8 10.2-8.8 10.2S3.2 13.9 3.2 8.8A4.7 4.7 0 0 1 12 6.1a4.7 4.7 0 0 1 8.8 2.7Z"/></svg>';
      favorite.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();document.dispatchEvent(new CustomEvent('rivune:toggle-favorite',{detail:{track}}));});
      const del=el('button','playlist-track-remove','×');del.type='button';del.setAttribute('aria-label','Remove '+track.title+' from playlist');
      del.addEventListener('click',()=>removeTrack(playlist,track));
      row.append(cover,text,start,favorite,del);list.append(row);
    });
    root.append(list);updateSyncIndicator();
  }
  async function removeTrack(playlist,track) {
    const index=activeTracks.findIndex(item=>String(item.id)===String(track.id));
    if(index<0)return;
    const oldTracks=activeTracks.slice();activeTracks.splice(index,1);
    setDetail(playlist.id,playlist,activeTracks);renderPlaylistDetail(playlist);
    const summary=getPlaylist(playlist.id);if(summary){summary.track_count=activeTracks.length;summary.artwork_url=activeTracks[0]?.artwork_url||'';}
    writeCache();
    try{await scheduleSync(()=>request('',{action:'remove',playlist_id:playlist.id,track_id:track.id}));}
    catch(error){activeTracks=oldTracks;setDetail(playlist.id,playlist,activeTracks);if(summary){summary.track_count=activeTracks.length;summary.artwork_url=activeTracks[0]?.artwork_url||'';}renderPlaylistDetail(playlist);notify(error.message);}
  }
  async function refreshListInBackground() {
    if(listRequest)return listRequest;
    listRequest=(async()=>{
      try{
        const data=await request('list');
        // Keep optimistic rows created after this refresh started.
        const pending=playlists.filter(item=>item.pending);
        const fresh=(data.playlists||[]).slice();
        pending.forEach(item=>{if(!fresh.some(p=>String(p.id)===String(item.id)))fresh.unshift(item);});
        const changed=!sameData(playlists,fresh);
        if(changed){playlists=fresh;listLoaded=true;writeCache();if(activePlaylistId===null)renderPlaylistList();}else{listLoaded=true;writeCache();}
      }catch(error){
        if(!listLoaded){root.replaceChildren();const empty=el('div','empty-state');empty.append(el('strong','',error.message),el('p','','Your cached playlists will remain available when the connection returns.'));const retry=el('button','secondary','Retry');retry.type='button';retry.addEventListener('click',refreshListInBackground);empty.append(retry);root.append(empty);}
      }finally{listRequest=null;}
    })();
    return listRequest;
  }
  async function loadPlaylists() {
    if (!auth.user) return;
    if(!listLoaded)root.replaceChildren(el('p','muted playlist-loading',''));
    if (!await resolveAccount() || !auth.user) {
      accountId = null;
      playlists = [];
      details = {};
      listLoaded = false;
      root.replaceChildren(el('p','muted','Sign in to create and manage your playlists.'));
      return;
    }
    if (!listLoaded) readCache();
    renderPlaylistList();
    refreshListInBackground();
  }
  // Accepts a full share link (…?pl=TOKEN) or a bare 32-character token.
  function parseShareToken(value) {
    const text=String(value||'').trim();
    if(!text)return null;
    try{
      const incoming=new URL(text,window.location.href).searchParams.get('pl');
      if(incoming&&SHARE_RE.test(incoming.toLowerCase()))return incoming.toLowerCase();
    }catch(_){}
    const match=text.match(/(?:^|[^0-9a-f])([0-9a-f]{32})(?![0-9a-f])/i);
    return match?match[1].toLowerCase():null;
  }
  // "New playlist" dialog: name a blank playlist, or import one from a share link.
  function askCreate(onSave,onImport) {
    const content=el('div','playlist-form');
    const label=el('label','','Playlist name');
    const input=el('input','playlist-name-input');
    input.type='text';input.maxLength=80;input.placeholder='e.g. Late night drive';
    label.append(input);content.append(label);
    const divider=el('div','playlist-or-divider');divider.append(el('span','','or'));
    const importLabel=el('label','','Import from link');
    const importRow=el('div','playlist-copy-row');
    const linkInput=el('input','playlist-name-input');
    linkInput.type='text';linkInput.inputMode='url';linkInput.placeholder='Paste a shared playlist link';
    linkInput.autocomplete='off';linkInput.autocapitalize='none';linkInput.spellcheck=false;
    const importButton=el('button','primary playlist-import-button','Import');importButton.type='button';
    importRow.append(linkInput,importButton);importLabel.append(importRow);
    content.append(divider,importLabel);
    const {actions,primary}=modalActions('Create',async()=>{
      const name=input.value.trim();
      if(!name){input.focus();return;}
      primary.disabled=true;importButton.disabled=true;
      try{await onSave(name);document.getElementById('playlist-dialog')?.close();}
      catch(error){notify(error.message);primary.disabled=false;importButton.disabled=false;}
    });
    const runImport=async()=>{
      const token=parseShareToken(linkInput.value);
      if(!token){notify('Paste a valid RIVUNE playlist share link.');linkInput.focus();return;}
      primary.disabled=true;importButton.disabled=true;importButton.textContent='Importing…';
      try{await onImport(token);document.getElementById('playlist-dialog')?.close();}
      catch(error){notify(error.message);primary.disabled=false;importButton.disabled=false;importButton.textContent='Import';}
    };
    importButton.addEventListener('click',runImport);
    input.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();primary.click();}});
    linkInput.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();runImport();}});
    showModal('New playlist',content,actions);
    input.focus();
  }
  async function createPlaylist() {
    if(!auth.requireLogin('Sign in to create playlists.'))return;
    askCreate(async name=>{
      const tempId='local-'+Date.now()+'-'+Math.random().toString(36).slice(2,7);
      const optimistic={id:tempId,name,track_count:0,artwork_url:'',pending:true};
      playlists.unshift(optimistic);writeCache();renderPlaylistList();
      try{
        const data=await scheduleSync(()=>request('',{action:'create',name}));
        const index=playlists.findIndex(item=>String(item.id)===String(tempId));
        if(index>=0)playlists[index]={...data.playlist,pending:false,artwork_url:''};
        writeCache();renderPlaylistList();
      }catch(error){playlists=playlists.filter(item=>String(item.id)!==String(tempId));writeCache();renderPlaylistList();throw error;}
    },async token=>{
      const data=await scheduleSync(()=>request('',{action:'import',token}));
      const imported={...data.playlist,artwork_url:''};
      playlists=playlists.filter(item=>String(item.id)!==String(imported.id));
      playlists.unshift(imported);writeCache();renderPlaylistList();
      refreshListInBackground();
      notify('Added "'+imported.name+'" to your playlists.');
    });
  }
  async function openPlaylist(id) {
    const token=++viewToken;activePlaylistId=id;
    const summary=getPlaylist(id);
    const cached=cachedDetail(id);
    if(cached){activeTracks=cached.tracks.slice();renderPlaylistDetail(cached.playlist);}
    else{root.replaceChildren(el('p','muted playlist-loading','Opening playlist…'));}
    try{
      const response=await fetch('playlists.php?action=get&id='+encodeURIComponent(id),{credentials:'same-origin',cache:'no-store',headers:{'Accept':'application/json'}});
      const payload=await response.json();
      if(!response.ok||!payload.ok)throw new Error(payload.error||'Could not open playlist.');
      if(token!==viewToken)return;
      const freshTracks=payload.tracks||[];
      const playlist=payload.playlist||summary;
      const changed=!cached||!sameData(activeTracks,freshTracks)||!sameData(cached.playlist,playlist);
      if(changed){activeTracks=freshTracks;setDetail(id,playlist,activeTracks);renderPlaylistDetail(playlist);writeCache();}
    }catch(error){
      if(token!==viewToken)return;
      if(cached){notify('Showing saved playlist. Could not sync: '+error.message);return;}
      activePlaylistId=null;root.replaceChildren();root.append(el('p','error',error.message));
      const back=el('button','secondary','Back to playlists');back.type='button';back.addEventListener('click',()=>{activePlaylistId=null;renderPlaylistList();});root.append(back);
    }
  }
  function openAddTrack(track) {
    if(!auth.requireLogin('Sign in to save songs to playlists.'))return;
    pendingTrack=track;
    const content=el('div','playlist-picker-list');
    if(!playlists.length)content.append(el('p','muted','Create a playlist first.'));
    playlists.filter(item=>!item.pending).forEach(playlist=>{
      const button=el('button','playlist-picker-item');button.type='button';
      button.append(el('span','playlist-picker-icon','♫'),el('span','',playlist.name),el('span','playlist-picker-count',String(playlist.track_count)));
      button.addEventListener('click',()=>addTrackToPlaylist(playlist,pendingTrack));
      content.append(button);
    });
    const create=el('button','playlist-picker-create','＋  Create a new playlist');create.type='button';
    create.addEventListener('click',()=>{document.getElementById('playlist-dialog')?.close();askName('Create playlist','',async name=>{
      const data=await request('',{action:'create',name});
      const created={...data.playlist,artwork_url:''};playlists.unshift(created);writeCache();
      await addTrackToPlaylist(created,pendingTrack,true);
    });});
    content.append(create);showModal('Add to playlist',content,null);
  }
  async function addTrackToPlaylist(playlist,track,closeDialog=false) {
    if(!track)return;
    const key=String(playlist.id);
    if(!details[key]){
      try{
        const response=await fetch('playlists.php?action=get&id='+encodeURIComponent(playlist.id),{credentials:'same-origin',cache:'no-store',headers:{'Accept':'application/json'}});
        const payload=await response.json();
        if(!response.ok||!payload.ok)throw new Error(payload.error||'Could not load this playlist.');
        setDetail(playlist.id,payload.playlist,payload.tracks||[]);
      }catch(error){notify(error.message);return;}
    }
    const previous=JSON.parse(JSON.stringify(details[key]));
    let detail=details[key];
    if(detail.tracks.some(item=>String(item.id)===String(track.id))){notify('This song is already in '+playlist.name+'.');return;}
    const optimisticTrack={...track,stream_url:track.stream_url||('stream.php?id='+track.id)};
    detail.tracks.push(optimisticTrack);detail.playlist=playlist;details[key]=detail;
    playlist.track_count=detail.tracks.length;
    if(!playlist.artwork_url)playlist.artwork_url=optimisticTrack.artwork_url||'';
    activeTracks=activePlaylistId===playlist.id?detail.tracks.slice():activeTracks;
    writeCache();renderPlaylistList();
    if(closeDialog||document.getElementById('playlist-dialog')?.open)document.getElementById('playlist-dialog')?.close();
    if(activePlaylistId===playlist.id)renderPlaylistDetail(playlist);
    try{await scheduleSync(()=>request('',{action:'add',playlist_id:playlist.id,track_id:track.id}));}
    catch(error){
      if(previous)details[key]=previous;else delete details[key];
      playlist.track_count=previous?previous.tracks.length:Math.max(0,playlist.track_count-1);
      if(activePlaylistId===playlist.id){activeTracks=previous?previous.tracks.slice():[];renderPlaylistDetail(playlist);}
      writeCache();renderPlaylistList();notify(error.message);
    }
    if(closeDialog)notify('Playlist created and song added.');
    else notify('Added to '+playlist.name+'.');
  }
  // ---- Sharing and importing -------------------------------------------------------------
  const SHARE_RE=/^[0-9a-f]{32}$/;
  const PENDING_SHARE_KEY='rivune-pending-share';
  const shareUrl=token=>{const url=new URL(window.location.href);url.search='?pl='+token;url.hash='';return url.toString();};
  async function openShare(playlist){
    const content=el('div','playlist-form');
    const note=el('p','muted','Anyone with this link can listen to the playlist and add a copy to their own account. Your account details are not shown.');
    const input=el('input','playlist-name-input');input.type='text';input.readOnly=true;input.value='Creating link…';
    input.setAttribute('aria-label','Playlist share link');
    // The icon button only copies the URL; the Share button below opens social sharing.
    const copyRow=el('div','playlist-copy-row');
    const copyIcon=actionButton('copy','Copy link','playlist-copy-button');copyIcon.disabled=true;
    copyRow.append(input,copyIcon);
    const social=el('div','playlist-social-row');social.hidden=true;
    content.append(note,copyRow,social);
    const actions=el('div','playlist-modal-actions');
    const stop=el('button','secondary','Stop sharing');stop.type='button';stop.hidden=true;
    const share=el('button','primary','Share');share.type='button';share.disabled=true;
    actions.append(stop,share);
    const dialog=showModal('Share "'+playlist.name+'"',content,actions);
    let link='';
    const shareText='Listen to "'+playlist.name+'" on RIVUNE';
    try{
      const data=await request('',{action:'share',playlist_id:playlist.id});
      link=shareUrl(data.token);input.value=link;copyIcon.disabled=false;share.disabled=false;stop.hidden=false;
    }catch(error){dialog.close();notify(error.message);return;}
    [
      ['WhatsApp',u=>'https://wa.me/?text='+encodeURIComponent(shareText+' '+u)],
      ['Telegram',u=>'https://t.me/share/url?url='+encodeURIComponent(u)+'&text='+encodeURIComponent(shareText)],
      ['Facebook',u=>'https://www.facebook.com/sharer/sharer.php?u='+encodeURIComponent(u)],
      ['X',u=>'https://twitter.com/intent/tweet?text='+encodeURIComponent(shareText)+'&url='+encodeURIComponent(u)]
    ].forEach(([name,build])=>{
      const anchor=el('a','playlist-social-link',name);
      anchor.href=build(link);anchor.target='_blank';anchor.rel='noopener noreferrer';
      social.append(anchor);
    });
    const copyText=async text=>{
      try{if(navigator.clipboard&&window.isSecureContext){await navigator.clipboard.writeText(text);return true;}}catch(_){}
      try{input.focus();input.select();input.setSelectionRange(0,text.length);return document.execCommand('copy');}catch(_){return false;}
    };
    let copiedTimer=0;
    const setCopyIcon=kind=>{copyIcon.replaceChildren(actionButton(kind,'','').querySelector('svg'));};
    copyIcon.addEventListener('click',async()=>{
      if(!await copyText(link)){input.focus();input.select();notify('Press and hold the link to copy it.');return;}
      setCopyIcon('check');copyIcon.classList.add('is-copied');
      copyIcon.setAttribute('aria-label','Link copied');copyIcon.title='Link copied';
      notify('Link copied.');
      clearTimeout(copiedTimer);
      copiedTimer=setTimeout(()=>{
        setCopyIcon('copy');copyIcon.classList.remove('is-copied');
        copyIcon.setAttribute('aria-label','Copy link');copyIcon.title='Copy link';
      },1800);
    });
    const canShare=typeof navigator.share==='function';
    share.addEventListener('click',async()=>{
      // Inside the Android app: use the phone's own share sheet (needs an app build with 'nativeShare').
      if(window.RivuneApp?.canNativeShare?.()&&window.RivuneApp.nativeShare(playlist.name,shareText,link))return;
      if(canShare){
        try{await navigator.share({title:playlist.name,text:shareText,url:link});return;}
        catch(e){if(e&&e.name==='AbortError')return;}
        social.hidden=false;return;
      }
      social.hidden=!social.hidden;
    });
    stop.addEventListener('click',async()=>{
      stop.disabled=true;
      try{await request('',{action:'unshare',playlist_id:playlist.id});dialog.close();notify('Sharing stopped. The old link no longer works.');}
      catch(error){stop.disabled=false;notify(error.message);}
    });
  }
  async function showSharedPreview(token){
    let data;
    try{
      const response=await fetch('playlist-share.php?t='+encodeURIComponent(token),{credentials:'same-origin',cache:'no-store',headers:{'Accept':'application/json'}});
      data=await response.json().catch(()=>null);
      if(!response.ok||!data||!data.ok)throw new Error((data&&data.error)||'This shared playlist is not available.');
    }catch(error){
      try{sessionStorage.removeItem(PENDING_SHARE_KEY);}catch(_){}
      notify(error.message);return;
    }
    renderSharedPage(token,data);
  }
  let sharedPage=null;
  function closeSharedPage(){
    if(!sharedPage)return false;
    if(sharedPage._observer)sharedPage._observer.disconnect();
    sharedPage.remove();sharedPage=null;
    document.body.classList.remove('shared-page-open');
    return true;
  }
  function renderSharedPage(token,data){
    closeSharedPage();
    const tracks=data.tracks||[];
    const page=el('section','shared-page');
    page.setAttribute('role','dialog');page.setAttribute('aria-label','Shared playlist: '+data.playlist.name);
    const inner=el('div','shared-inner');
    // Same building blocks as a personal playlist, so it looks and behaves like one.
    const top=el('div','playlist-detail-top');
    const back=el('button','playlist-back','‹  Back');back.type='button';
    back.addEventListener('click',closeSharedPage);
    top.append(back,el('span','playlist-sync-status','Shared with you'));
    const header=el('div','playlist-detail-head');
    const artwork=el('div','playlist-detail-art');
    const firstArt=tracks.find(track=>track.artwork_url);
    if(firstArt){const image=el('img');image.src=firstArt.artwork_url;image.alt='';artwork.append(image);}else artwork.textContent='♫';
    const info=el('div','playlist-detail-copy');
    info.append(el('p','eyebrow','SHARED PLAYLIST'),el('h3','',data.playlist.name),el('span','',tracks.length+' '+(tracks.length===1?'song':'songs')));
    header.append(artwork,info);
    const tools=el('div','playlist-detail-tools');
    const play=actionButton('play','Play playlist','playlist-action-play');play.disabled=!tracks.length;
    play.addEventListener('click',()=>window.RivuneApp?.playTracks(tracks));
    const random=actionButton('random','Play a random song','playlist-action-random');random.disabled=!tracks.length;
    random.addEventListener('click',()=>window.RivuneApp?.randomTracks?.(tracks));
    const add=el('button','playlist-create shared-add',auth.user?'Add to my playlists':'Sign in to add');add.type='button';
    add.addEventListener('click',async()=>{
      if(!auth.user){
        try{sessionStorage.setItem(PENDING_SHARE_KEY,token);}catch(_){}
        closeSharedPage();
        if(typeof auth.signIn==='function'){auth.signIn('google').catch(error=>notify(error.message));}
        return;
      }
      add.disabled=true;
      try{
        const result=await request('',{action:'import',token});
        try{sessionStorage.removeItem(PENDING_SHARE_KEY);}catch(_){}
        add.textContent='Added ✓';
        listLoaded=false;loadPlaylists();
        notify('Added "'+result.playlist.name+'" to your playlists.');
      }catch(error){add.disabled=false;notify(error.message);}
    });
    tools.append(play,random,add);
    const list=el('div','playlist-track-list');
    activeTracks.forEach((track,index)=>{
      const row=el('div','playlist-track-row');const cover=el('div','playlist-track-art');
      if(track.artwork_url){const image=el('img');image.src=track.artwork_url;image.alt='';image.loading='lazy';cover.append(image);}else cover.textContent='♫';
      const text=el('div','playlist-track-copy');text.append(el('strong','',track.title||'Untitled'),el('span','',track.artist||'Unknown artist'));
      const start=el('button','playlist-track-play','▶');start.type='button';start.setAttribute('aria-label','Play '+track.title);start.addEventListener('click',()=>window.RivuneApp?.playTracks(activeTracks,index));
      const favorite=el('button','playlist-track-favorite'+(window.RivuneFavorites?.isFavorite(track.id)?' is-favorite':''));
      favorite.type='button';favorite.setAttribute('aria-label',(window.RivuneFavorites?.isFavorite(track.id)?'Remove ':'Add ')+(track.title||'song')+' '+(window.RivuneFavorites?.isFavorite(track.id)?'from':'to')+' favorites');
      favorite.setAttribute('aria-pressed',window.RivuneFavorites?.isFavorite(track.id)?'true':'false');
      favorite.title=window.RivuneFavorites?.isFavorite(track.id)?'Remove from favorites':'Add to favorites';
      favorite.innerHTML='<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.8 8.8c0 5.1-8.8 10.2-8.8 10.2S3.2 13.9 3.2 8.8A4.7 4.7 0 0 1 12 6.1a4.7 4.7 0 0 1 8.8 2.7Z"/></svg>';
      favorite.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();document.dispatchEvent(new CustomEvent('rivune:toggle-favorite',{detail:{track}}));});
      const del=el('button','playlist-track-remove','×');del.type='button';del.setAttribute('aria-label','Remove '+track.title+' from playlist');
      del.addEventListener('click',()=>removeTrack(playlist,track));
      row.append(cover,text,start,favorite,del);list.append(row);
    });
    root.append(list);updateSyncIndicator();
  }
  async function removeTrack(playlist,track) {
    const index=activeTracks.findIndex(item=>String(item.id)===String(track.id));
    if(index<0)return;
    const oldTracks=activeTracks.slice();activeTracks.splice(index,1);
    setDetail(playlist.id,playlist,activeTracks);renderPlaylistDetail(playlist);
    const summary=getPlaylist(playlist.id);if(summary){summary.track_count=activeTracks.length;summary.artwork_url=activeTracks[0]?.artwork_url||'';}
    writeCache();
    try{await scheduleSync(()=>request('',{action:'remove',playlist_id:playlist.id,track_id:track.id}));}
    catch(error){activeTracks=oldTracks;setDetail(playlist.id,playlist,activeTracks);if(summary){summary.track_count=activeTracks.length;summary.artwork_url=activeTracks[0]?.artwork_url||'';}renderPlaylistDetail(playlist);notify(error.message);}
  }
  async function refreshListInBackground() {
    if(listRequest)return listRequest;
    listRequest=(async()=>{
      try{
        const data=await request('list');
        // Keep optimistic rows created after this refresh started.
        const pending=playlists.filter(item=>item.pending);
        const fresh=(data.playlists||[]).slice();
        pending.forEach(item=>{if(!fresh.some(p=>String(p.id)===String(item.id)))fresh.unshift(item);});
        const changed=!sameData(playlists,fresh);
        if(changed){playlists=fresh;listLoaded=true;writeCache();if(activePlaylistId===null)renderPlaylistList();}else{listLoaded=true;writeCache();}
      }catch(error){
        if(!listLoaded){root.replaceChildren();const empty=el('div','empty-state');empty.append(el('strong','',error.message),el('p','','Your cached playlists will remain available when the connection returns.'));const retry=el('button','secondary','Retry');retry.type='button';retry.addEventListener('click',refreshListInBackground);empty.append(retry);root.append(empty);}
      }finally{listRequest=null;}
    })();
    return listRequest;
  }
  async function loadPlaylists() {
    if (!auth.user) return;
    if(!listLoaded)root.replaceChildren(el('p','muted playlist-loading',''));
    if (!await resolveAccount() || !auth.user) {
      accountId = null;
      playlists = [];
      details = {};
      listLoaded = false;
      root.replaceChildren(el('p','muted','Sign in to create and manage your playlists.'));
      return;
    }
    if (!listLoaded) readCache();
    renderPlaylistList();
    refreshListInBackground();
  }
  // Accepts a full share link (…?pl=TOKEN) or a bare 32-character token.
  function parseShareToken(value) {
    const text=String(value||'').trim();
    if(!text)return null;
    try{
      const incoming=new URL(text,window.location.href).searchParams.get('pl');
      if(incoming&&SHARE_RE.test(incoming.toLowerCase()))return incoming.toLowerCase();
    }catch(_){}
    const match=text.match(/(?:^|[^0-9a-f])([0-9a-f]{32})(?![0-9a-f])/i);
    return match?match[1].toLowerCase():null;
  }
  // "New playlist" dialog: name a blank playlist, or import one from a share link.
  function askCreate(onSave,onImport) {
    const content=el('div','playlist-form');
    const label=el('label','','Playlist name');
    const input=el('input','playlist-name-input');
    input.type='text';input.maxLength=80;input.placeholder='e.g. Late night drive';
    label.append(input);content.append(label);
    const divider=el('div','playlist-or-divider');divider.append(el('span','','or'));
    const importLabel=el('label','','Import from link');
    const importRow=el('div','playlist-copy-row');
    const linkInput=el('input','playlist-name-input');
    linkInput.type='text';linkInput.inputMode='url';linkInput.placeholder='Paste a shared playlist link';
    linkInput.autocomplete='off';linkInput.autocapitalize='none';linkInput.spellcheck=false;
    const importButton=el('button','primary playlist-import-button','Import');importButton.type='button';
    importRow.append(linkInput,importButton);importLabel.append(importRow);
    content.append(divider,importLabel);
    const {actions,primary}=modalActions('Create',async()=>{
      const name=input.value.trim();
      if(!name){input.focus();return;}
      primary.disabled=true;importButton.disabled=true;
      try{await onSave(name);document.getElementById('playlist-dialog')?.close();}
      catch(error){notify(error.message);primary.disabled=false;importButton.disabled=false;}
    });
    const runImport=async()=>{
      const token=parseShareToken(linkInput.value);
      if(!token){notify('Paste a valid RIVUNE playlist share link.');linkInput.focus();return;}
      primary.disabled=true;importButton.disabled=true;importButton.textContent='Importing…';
      try{await onImport(token);document.getElementById('playlist-dialog')?.close();}
      catch(error){notify(error.message);primary.disabled=false;importButton.disabled=false;importButton.textContent='Import';}
    };
    importButton.addEventListener('click',runImport);
    input.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();primary.click();}});
    linkInput.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();runImport();}});
    showModal('New playlist',content,actions);
    input.focus();
  }
  async function createPlaylist() {
    if(!auth.requireLogin('Sign in to create playlists.'))return;
    askCreate(async name=>{
      const tempId='local-'+Date.now()+'-'+Math.random().toString(36).slice(2,7);
      const optimistic={id:tempId,name,track_count:0,artwork_url:'',pending:true};
      playlists.unshift(optimistic);writeCache();renderPlaylistList();
      try{
        const data=await scheduleSync(()=>request('',{action:'create',name}));
        const index=playlists.findIndex(item=>String(item.id)===String(tempId));
        if(index>=0)playlists[index]={...data.playlist,pending:false,artwork_url:''};
        writeCache();renderPlaylistList();
      }catch(error){playlists=playlists.filter(item=>String(item.id)!==String(tempId));writeCache();renderPlaylistList();throw error;}
    },async token=>{
      const data=await scheduleSync(()=>request('',{action:'import',token}));
      const imported={...data.playlist,artwork_url:''};
      playlists=playlists.filter(item=>String(item.id)!==String(imported.id));
      playlists.unshift(imported);writeCache();renderPlaylistList();
      refreshListInBackground();
      notify('Added "'+imported.name+'" to your playlists.');
    });
  }
  async function openPlaylist(id) {
    const token=++viewToken;activePlaylistId=id;
    const summary=getPlaylist(id);
    const cached=cachedDetail(id);
    if(cached){activeTracks=cached.tracks.slice();renderPlaylistDetail(cached.playlist);}
    else{root.replaceChildren(el('p','muted playlist-loading','Opening playlist…'));}
    try{
      const response=await fetch('playlists.php?action=get&id='+encodeURIComponent(id),{credentials:'same-origin',cache:'no-store',headers:{'Accept':'application/json'}});
      const payload=await response.json();
      if(!response.ok||!payload.ok)throw new Error(payload.error||'Could not open playlist.');
      if(token!==viewToken)return;
      const freshTracks=payload.tracks||[];
      const playlist=payload.playlist||summary;
      const changed=!cached||!sameData(activeTracks,freshTracks)||!sameData(cached.playlist,playlist);
      if(changed){activeTracks=freshTracks;setDetail(id,playlist,activeTracks);renderPlaylistDetail(playlist);writeCache();}
    }catch(error){
      if(token!==viewToken)return;
      if(cached){notify('Showing saved playlist. Could not sync: '+error.message);return;}
      activePlaylistId=null;root.replaceChildren();root.append(el('p','error',error.message));
      const back=el('button','secondary','Back to playlists');back.type='button';back.addEventListener('click',()=>{activePlaylistId=null;renderPlaylistList();});root.append(back);
    }
  }
  function openAddTrack(track) {
    if(!auth.requireLogin('Sign in to save songs to playlists.'))return;
    pendingTrack=track;
    const content=el('div','playlist-picker-list');
    if(!playlists.length)content.append(el('p','muted','Create a playlist first.'));
    playlists.filter(item=>!item.pending).forEach(playlist=>{
      const button=el('button','playlist-picker-item');button.type='button';
      button.append(el('span','playlist-picker-icon','♫'),el('span','',playlist.name),el('span','playlist-picker-count',String(playlist.track_count)));
      button.addEventListener('click',()=>addTrackToPlaylist(playlist,pendingTrack));
      content.append(button);
    });
    const create=el('button','playlist-picker-create','＋  Create a new playlist');create.type='button';
    create.addEventListener('click',()=>{document.getElementById('playlist-dialog')?.close();askName('Create playlist','',async name=>{
      const data=await request('',{action:'create',name});
      const created={...data.playlist,artwork_url:''};playlists.unshift(created);writeCache();
      await addTrackToPlaylist(created,pendingTrack,true);
    });});
    content.append(create);showModal('Add to playlist',content,null);
  }
  async function addTrackToPlaylist(playlist,track,closeDialog=false) {
    if(!track)return;
    const key=String(playlist.id);
    if(!details[key]){
      try{
        const response=await fetch('playlists.php?action=get&id='+encodeURIComponent(playlist.id),{credentials:'same-origin',cache:'no-store',headers:{'Accept':'application/json'}});
        const payload=await response.json();
        if(!response.ok||!payload.ok)throw new Error(payload.error||'Could not load this playlist.');
        setDetail(playlist.id,payload.playlist,payload.tracks||[]);
      }catch(error){notify(error.message);return;}
    }
    const previous=JSON.parse(JSON.stringify(details[key]));
    let detail=details[key];
    if(detail.tracks.some(item=>String(item.id)===String(track.id))){notify('This song is already in '+playlist.name+'.');return;}
    const optimisticTrack={...track,stream_url:track.stream_url||('stream.php?id='+track.id)};
    detail.tracks.push(optimisticTrack);detail.playlist=playlist;details[key]=detail;
    playlist.track_count=detail.tracks.length;
    if(!playlist.artwork_url)playlist.artwork_url=optimisticTrack.artwork_url||'';
    activeTracks=activePlaylistId===playlist.id?detail.tracks.slice():activeTracks;
    writeCache();renderPlaylistList();
    if(closeDialog||document.getElementById('playlist-dialog')?.open)document.getElementById('playlist-dialog')?.close();
    if(activePlaylistId===playlist.id)renderPlaylistDetail(playlist);
    try{await scheduleSync(()=>request('',{action:'add',playlist_id:playlist.id,track_id:track.id}));}
    catch(error){
      if(previous)details[key]=previous;else delete details[key];
      playlist.track_count=previous?previous.tracks.length:Math.max(0,playlist.track_count-1);
      if(activePlaylistId===playlist.id){activeTracks=previous?previous.tracks.slice():[];renderPlaylistDetail(playlist);}
      writeCache();renderPlaylistList();notify(error.message);
    }
    if(closeDialog)notify('Playlist created and song added.');
    else notify('Added to '+playlist.name+'.');
  }
  // ---- Sharing and importing -------------------------------------------------------------
  const SHARE_RE=/^[0-9a-f]{32}$/;
  const PENDING_SHARE_KEY='rivune-pending-share';
  const shareUrl=token=>{const url=new URL(window.location.href);url.search='?pl='+token;url.hash='';return url.toString();};
  async function openShare(playlist){
    const content=el('div','playlist-form');
    const note=el('p','muted','Anyone with this link can listen to the playlist and add a copy to their own account. Your account details are not shown.');
    const input=el('input','playlist-name-input');input.type='text';input.readOnly=true;input.value='Creating link…';
    input.setAttribute('aria-label','Playlist share link');
    // The icon button only copies the URL; the Share button below opens social sharing.
    const copyRow=el('div','playlist-copy-row');
    const copyIcon=actionButton('copy','Copy link','playlist-copy-button');copyIcon.disabled=true;
    copyRow.append(input,copyIcon);
    const social=el('div','playlist-social-row');social.hidden=true;
    content.append(note,copyRow,social);
    const actions=el('div','playlist-modal-actions');
    const stop=el('button','secondary','Stop sharing');stop.type='button';stop.hidden=true;
    const share=el('button','primary','Share');share.type='button';share.disabled=true;
    actions.append(stop,share);
    const dialog=showModal('Share "'+playlist.name+'"',content,actions);
    let link='';
    const shareText='Listen to "'+playlist.name+'" on RIVUNE';
    try{
      const data=await request('',{action:'share',playlist_id:playlist.id});
      link=shareUrl(data.token);input.value=link;copyIcon.disabled=false;share.disabled=false;stop.hidden=false;
    }catch(error){dialog.close();notify(error.message);return;}
    [
      ['WhatsApp',u=>'https://wa.me/?text='+encodeURIComponent(shareText+' '+u)],
      ['Telegram',u=>'https://t.me/share/url?url='+encodeURIComponent(u)+'&text='+encodeURIComponent(shareText)],
      ['Facebook',u=>'https://www.facebook.com/sharer/sharer.php?u='+encodeURIComponent(u)],
      ['X',u=>'https://twitter.com/intent/tweet?text='+encodeURIComponent(shareText)+'&url='+encodeURIComponent(u)]
    ].forEach(([name,build])=>{
      const anchor=el('a','playlist-social-link',name);
      anchor.href=build(link);anchor.target='_blank';anchor.rel='noopener noreferrer';
      social.append(anchor);
    });
    const copyText=async text=>{
      try{if(navigator.clipboard&&window.isSecureContext){await navigator.clipboard.writeText(text);return true;}}catch(_){}
      try{input.focus();input.select();input.setSelectionRange(0,text.length);return document.execCommand('copy');}catch(_){return false;}
    };
    let copiedTimer=0;
    const setCopyIcon=kind=>{copyIcon.replaceChildren(actionButton(kind,'','').querySelector('svg'));};
    copyIcon.addEventListener('click',async()=>{
      if(!await copyText(link)){input.focus();input.select();notify('Press and hold the link to copy it.');return;}
      setCopyIcon('check');copyIcon.classList.add('is-copied');
      copyIcon.setAttribute('aria-label','Link copied');copyIcon.title='Link copied';
      notify('Link copied.');
      clearTimeout(copiedTimer);
      copiedTimer=setTimeout(()=>{
        setCopyIcon('copy');copyIcon.classList.remove('is-copied');
        copyIcon.setAttribute('aria-label','Copy link');copyIcon.title='Copy link';
      },1800);
    });
    const canShare=typeof navigator.share==='function';
    share.addEventListener('click',async()=>{
      // Inside the Android app: use the phone's own share sheet (needs an app build with 'nativeShare').
      if(window.RivuneApp?.canNativeShare?.()&&window.RivuneApp.nativeShare(playlist.name,shareText,link))return;
      if(canShare){
        try{await navigator.share({title:playlist.name,text:shareText,url:link});return;}
        catch(e){if(e&&e.name==='AbortError')return;}
        social.hidden=false;return;
      }
      social.hidden=!social.hidden;
    });
    stop.addEventListener('click',async()=>{
      stop.disabled=true;
      try{await request('',{action:'unshare',playlist_id:playlist.id});dialog.close();notify('Sharing stopped. The old link no longer works.');}
      catch(error){stop.disabled=false;notify(error.message);}
    });
  }
  async function showSharedPreview(token){
    let data;
    try{
      const response=await fetch('playlist-share.php?t='+encodeURIComponent(token),{credentials:'same-origin',cache:'no-store',headers:{'Accept':'application/json'}});
      data=await response.json().catch(()=>null);
      if(!response.ok||!data||!data.ok)throw new Error((data&&data.error)||'This shared playlist is not available.');
    }catch(error){
      try{sessionStorage.removeItem(PENDING_SHARE_KEY);}catch(_){}
      notify(error.message);return;
    }
    renderSharedPage(token,data);
  }
  let sharedPage=null;
  function closeSharedPage(){
    if(!sharedPage)return false;
    if(sharedPage._observer)sharedPage._observer.disconnect();
    sharedPage.remove();sharedPage=null;
    document.body.classList.remove('shared-page-open');
    return true;
  }
  function renderSharedPage(token,data){
    closeSharedPage();
    const tracks=data.tracks||[];
    const page=el('section','shared-page');
    page.setAttribute('role','dialog');page.setAttribute('aria-label','Shared playlist: '+data.playlist.name);
    const inner=el('div','shared-inner');
    // Same building blocks as a personal playlist, so it looks and behaves like one.
    const top=el('div','playlist-detail-top');
    const back=el('button','playlist-back','‹  Back');back.type='button';
    back.addEventListener('click',closeSharedPage);
    top.append(back,el('span','playlist-sync-status','Shared with you'));
    const header=el('div','playlist-detail-head');
    const artwork=el('div','playlist-detail-art');
    const firstArt=tracks.find(track=>track.artwork_url);
    if(firstArt){const image=el('img');image.src=firstArt.artwork_url;image.alt='';artwork.append(image);}else artwork.textContent='♫';
    const info=el('div','playlist-detail-copy');
    info.append(el('p','eyebrow','SHARED PLAYLIST'),el('h3','',data.playlist.name),el('span','',tracks.length+' '+(tracks.length===1?'song':'songs')));
    header.append(artwork,info);
    const tools=el('div','playlist-detail-tools');
    const play=actionButton('play','Play playlist','playlist-action-play');play.disabled=!tracks.length;
    play.addEventListener('click',()=>window.RivuneApp?.playTracks(tracks));
    const random=actionButton('random','Play a random song','playlist-action-random');random.disabled=!tracks.length;
    random.addEventListener('click',()=>window.RivuneApp?.randomTracks?.(tracks));
    const add=el('button','playlist-create shared-add',auth.user?'Add to my playlists':'Sign in to add');add.type='button';
    add.addEventListener('click',async()=>{
      if(!auth.user){
        try{sessionStorage.setItem(PENDING_SHARE_KEY,token);}catch(_){}
        closeSharedPage();
        if(typeof auth.signIn==='function'){auth.signIn('google').catch(error=>notify(error.message));}
        return;
      }
      add.disabled=true;
      try{
        const result=await request('',{action:'import',token});
        try{sessionStorage.removeItem(PENDING_SHARE_KEY);}catch(_){}
        add.textContent='Added ✓';
        listLoaded=false;loadPlaylists();
        notify('Added "'+result.playlist.name+'" to your playlists.');
      }catch(error){add.disabled=false;notify(error.message);}
    });
    tools.append(play,random,add);
    // Android browser (not the app): offer to hand the link to the installed RIVUNE app. A browser
    // cannot tell whether the app is installed, so this is a button: if it is, the app opens straight
    // on this playlist; if not, the browser returns here and nothing is lost.
    if(/Android/i.test(navigator.userAgent)&&!window.RivuneNative){
      const here=location.origin+location.pathname+'?pl='+token;
      const open=el('a','playlist-create shared-open-app','Open in the RIVUNE app');
      open.href='intent://'+location.host+location.pathname+'?pl='+token+'#Intent;scheme=https;package=com.logicrealm.rivune;S.browser_fallback_url='+encodeURIComponent(here)+';end';
      open.rel='noopener';
      tools.append(open);
    }
    const list=el('div','playlist-track-list');
    // Long playlists are drawn in chunks so a 1,000-song list never builds 1,000 rows at once.
    const CHUNK=60;
    const rows=[];
    let rendered=0,currentId='',currentPlaying=false;
    const paintRow=(row,index)=>{
      const current=currentId!==''&&row.dataset.trackId===String(currentId);
      row.classList.toggle('is-current',current);
      const button=row.querySelector('.playlist-track-play');
      button.textContent=current&&currentPlaying?'❚❚':'▶';
      button.setAttribute('aria-label',(current&&currentPlaying?'Now playing: ':'Play ')+(tracks[index].title||'song'));
    };
    const sentinel=el('div','shared-sentinel');sentinel.setAttribute('aria-hidden','true');
    const renderChunk=()=>{
      const end=Math.min(tracks.length,rendered+CHUNK);
      const fragment=document.createDocumentFragment();
      for(let index=rendered;index<end;index++){
        const track=tracks[index];
        const row=el('div','playlist-track-row shared-track-row');row.dataset.trackId=String(track.id);
        const cover=el('div','playlist-track-art');
        if(track.artwork_url){const image=el('img');image.src=track.artwork_url;image.alt='';image.loading='lazy';cover.append(image);}else cover.textContent='♫';
        const text=el('div','playlist-track-copy');text.append(el('strong','',track.title||'Untitled'),el('span','',track.artist||'Unknown artist'));
        const start=el('button','playlist-track-play','▶');start.type='button';
        row.append(cover,text,start);
        row.addEventListener('click',()=>window.RivuneApp?.playTracks(tracks,index));
        paintRow(row,index);fragment.append(row);rows.push(row);
      }
      rendered=end;
      sentinel.remove();
      list.append(fragment);
      if(rendered<tracks.length)list.append(sentinel);
    };
    renderChunk();
    if('IntersectionObserver' in window){
      const observer=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting)&&rendered<tracks.length)renderChunk();},{root:page,rootMargin:'400px'});
      observer.observe(sentinel);page._observer=observer;
    }else{
      while(rendered<tracks.length)renderChunk();
    }
    const mirror=(id,playing)=>{currentId=id;currentPlaying=playing;rows.forEach((row,index)=>paintRow(row,index));};
    page._mirror=mirror;
    inner.append(top,header,tools,list);
    page.append(inner);
    document.body.append(page);
    document.body.classList.add('shared-page-open');
    sharedPage=page;
    const now=window.RivuneApp?.currentTrackState?.();
    if(now)mirror(now.id,now.playing);
  }
  document.addEventListener('rivune:track-changed',event=>{
    if(sharedPage&&sharedPage._mirror)sharedPage._mirror(event.detail?.id||'',!!event.detail?.playing);
  });
  function checkIncomingShare(){
    let token=null;
    try{
      const params=new URLSearchParams(window.location.search);
      const incoming=params.get('pl');
      if(incoming){
        params.delete('pl');
        const query=params.toString();
        window.history.replaceState(null,'',window.location.pathname+(query?'?'+query:'')+window.location.hash);
        if(SHARE_RE.test(incoming)){token=incoming;sessionStorage.setItem(PENDING_SHARE_KEY,incoming);}
      }else{
        const saved=sessionStorage.getItem(PENDING_SHARE_KEY);
        if(saved&&SHARE_RE.test(saved)&&auth.user)token=saved;
      }
    }catch(_){}
    if(token)showSharedPreview(token);
  }
  // The shell asks this before leaving the Playlists tab or navigating Home.
  // A playlist detail is a nested page and should unwind to the playlist list first.
  window.RivunePlaylists={
    handleBack(){
      if(closeSharedPage())return true;
      if(activePlaylistId===null)return false;
      activePlaylistId=null;
      viewToken++;
      renderPlaylistList();
      return true;
    }
  };
  document.addEventListener('rivune:favorites-updated',()=>{if(activePlaylistId!==null){const playlist=getPlaylist(activePlaylistId);if(playlist)renderPlaylistDetail(playlist);}});
  document.addEventListener('rivune:add-track',event=>{if(event.detail?.track)openAddTrack(event.detail.track);});
  document.addEventListener('rivune:auth-changed',event=>{
    viewToken++;accountEpoch++;accountId=null;accountRequest=null;playlists=[];details={};listLoaded=false;activeTracks=[];activePlaylistId=null;
    try { localStorage.removeItem(CACHE_PREFIX + 'signed-in-user'); } catch (_) {}
    if(event.detail){loadPlaylists();try{const saved=sessionStorage.getItem(PENDING_SHARE_KEY);if(saved&&SHARE_RE.test(saved))showSharedPreview(saved);}catch(_){}}
    else{root.replaceChildren(el('p','muted','Sign in to create and manage your playlists.'));}
  });
  try { localStorage.removeItem(CACHE_PREFIX + 'signed-in-user'); } catch (_) {}
  if(auth.user)loadPlaylists();
  else root.append(el('p','muted','Sign in to create and manage your playlists.'));
  document.addEventListener('rivune:library-tab',event=>{if(event.detail==='playlists'&&auth.user)loadPlaylists();});
  checkIncomingShare();
})();
