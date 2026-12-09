(() => {
  const root = document.getElementById('playlist-app');
  const auth = window.RivuneAuth;
  if (!root || !auth) return;

  let playlists = [];
  let activePlaylistId = null;
  let activeTracks = [];
  let pendingTrack = null;
  let busy = false;

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const request = async (action, body) => {
    const url = body ? 'playlists.php' : 'playlists.php?action=' + encodeURIComponent(action);
    const response = await fetch(url, {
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
    const dialog = showModal(title,content,actions);
    input.focus();
    return dialog;
  }
  function renderPlaylistList() {
    root.replaceChildren();
    const top = el('div','playlist-topline');
    const copy = el('div','');
    copy.append(el('p','eyebrow','YOUR COLLECTION'),el('h3','playlist-heading','Your playlists'));
    top.append(copy);
    const create = el('button','playlist-create','＋  New playlist');
    create.type='button'; create.addEventListener('click',createPlaylist);
    top.append(create); root.append(top);

    if (!playlists.length) {
      const empty = el('div','empty-state playlist-empty');
      empty.append(el('span','empty-icon','♫'),el('strong','','No playlists yet'),el('p','','Create your first playlist and collect songs for every mood.'));
      root.append(empty);
      return;
    }
    const grid = el('div','playlist-grid');
    playlists.forEach(playlist=>{
      const card = el('article','playlist-card');
      const art = el('div','playlist-card-art');
      if (playlist.artwork_url) {
        const image = el('img'); image.src=playlist.artwork_url; image.alt=''; image.loading='lazy'; art.append(image);
      } else art.textContent='♫';
      const details = el('div','playlist-card-copy');
      details.append(el('strong','',playlist.name),el('span','',Number(playlist.track_count)+' '+(Number(playlist.track_count)===1?'song':'songs')));
      const open = el('button','playlist-open');
      open.type='button'; open.setAttribute('aria-label','Open '+playlist.name);
      open.append(art,details,el('span','playlist-chevron','›'));
      open.addEventListener('click',()=>openPlaylist(playlist.id));
      card.append(open);
      grid.append(card);
    });
    root.append(grid);
  }
  async function loadPlaylists() {
    if (!auth.user || busy) return;
    busy=true;
    root.replaceChildren(el('p','muted playlist-loading','Loading your playlists…'));
    try {
      const data=await request('list');
      playlists=data.playlists || [];
      activePlaylistId=null;
      renderPlaylistList();
    } catch(error) {
      root.replaceChildren();
      const empty=el('div','empty-state');
      empty.append(el('strong','',error.message),el('p','','Try opening Playlists again.'));
      const retry=el('button','secondary','Retry'); retry.type='button'; retry.addEventListener('click',loadPlaylists);
      empty.append(retry); root.append(empty);
    } finally { busy=false; }
  }
  async function createPlaylist() {
    if (!auth.requireLogin('Sign in to create playlists.')) return;
    askName('Create playlist','',async name=>{
      await request('',{action:'create',name});
      await loadPlaylists();
      notify('Playlist created.');
    });
  }
  async function openPlaylist(id) {
    if (busy) return;
    busy=true;
    activePlaylistId=Number(id);
    root.replaceChildren(el('p','muted playlist-loading','Opening playlist…'));
    try {
      const data=await request('get');
      // Re-run with the requested playlist ID; the GET helper keeps action parameters explicit.
      const response=await fetch('playlists.php?action=get&id='+encodeURIComponent(id),{credentials:'same-origin',cache:'no-store',headers:{'Accept':'application/json'}});
      const payload=await response.json();
      if (!response.ok || !payload.ok) throw new Error((payload&&payload.error)||'Could not open playlist.');
      activeTracks=payload.tracks || [];
      renderPlaylistDetail(payload.playlist);
    } catch(error) {
      activePlaylistId=null;
      root.replaceChildren();
      const message=el('p','error',error.message); root.append(message);
      const back=el('button','secondary','Back to playlists'); back.type='button'; back.addEventListener('click',loadPlaylists); root.append(back);
    } finally { busy=false; }
  }
  function renderPlaylistDetail(playlist) {
    root.replaceChildren();
    const back=el('button','playlist-back','‹  All playlists');
    back.type='button'; back.addEventListener('click',loadPlaylists);
    const header=el('div','playlist-detail-head');
    const artwork=el('div','playlist-detail-art');
    const first=activeTracks[0];
    if (first && first.artwork_url) {const image=el('img');image.src=first.artwork_url;image.alt='';artwork.append(image);}
    else artwork.textContent='♫';
    const info=el('div','playlist-detail-copy');
    info.append(el('p','eyebrow','PLAYLIST'),el('h3','',playlist.name),el('span','',activeTracks.length+' '+(activeTracks.length===1?'song':'songs')));
    header.append(artwork,info); root.append(back,header);
    const tools=el('div','playlist-detail-tools');
    const play=el('button','primary','▶  Play playlist');
    play.type='button'; play.disabled=!activeTracks.length;
    play.addEventListener('click',()=>{if(window.RivuneApp?.playTracks)window.RivuneApp.playTracks(activeTracks);else notify('Player is not ready yet.');});
    const rename=el('button','secondary','Rename'); rename.type='button';
    rename.addEventListener('click',()=>askName('Rename playlist',playlist.name,async name=>{await request('',{action:'rename',playlist_id:playlist.id,name});await openPlaylist(playlist.id);await loadPlaylists();}));
    const remove=el('button','playlist-delete','Delete'); remove.type='button';
    remove.addEventListener('click',async()=>{
      if(!window.confirm('Delete "'+playlist.name+'" and remove its songs from this playlist?'))return;
      try{await request('',{action:'delete',playlist_id:playlist.id});activePlaylistId=null;await loadPlaylists();notify('Playlist deleted.');}
      catch(error){notify(error.message);}
    });
    tools.append(play,rename,remove); root.append(tools);
    if (!activeTracks.length) {
      const empty=el('div','empty-state playlist-empty');
      empty.append(el('strong','','This playlist is empty'),el('p','','Return to the music library and tap the ＋ button on a song to add it here.'));
      root.append(empty);
      return;
    }
    const list=el('div','playlist-track-list');
    activeTracks.forEach((track,index)=>{
      const row=el('div','playlist-track-row');
      const cover=el('div','playlist-track-art');
      if(track.artwork_url){const image=el('img');image.src=track.artwork_url;image.alt='';image.loading='lazy';cover.append(image);}else cover.textContent='♫';
      const text=el('div','playlist-track-copy');
      text.append(el('strong','',track.title||'Untitled'),el('span','',track.artist||'Unknown artist'));
      const start=el('button','playlist-track-play','▶');start.type='button';start.setAttribute('aria-label','Play '+track.title);
      start.addEventListener('click',()=>window.RivuneApp?.playTracks(activeTracks,index));
      const del=el('button','playlist-track-remove','×');del.type='button';del.setAttribute('aria-label','Remove '+track.title);
      del.addEventListener('click',async()=>{
        try{await request('',{action:'remove',playlist_id:playlist.id,track_id:track.id});await openPlaylist(playlist.id);await loadPlaylists();}
        catch(error){notify(error.message);}
      });
      row.append(cover,text,start,del);list.append(row);
    });
    root.append(list);
  }
  function openAddTrack(track) {
    if (!auth.requireLogin('Sign in to save songs to playlists.')) return;
    pendingTrack=track;
    const content=el('div','playlist-picker-list');
    if (!playlists.length) content.append(el('p','muted','Create a playlist first.'));
    playlists.forEach(playlist=>{
      const button=el('button','playlist-picker-item');
      button.type='button';
      button.append(el('span','playlist-picker-icon','♫'),el('span','',playlist.name),el('span','playlist-picker-count',String(playlist.track_count)));
      button.addEventListener('click',async()=>{
        try{await request('',{action:'add',playlist_id:playlist.id,track_id:pendingTrack.id});document.getElementById('playlist-dialog')?.close();notify('Added to '+playlist.name+'.');await loadPlaylists();}
        catch(error){notify(error.message);}
      });
      content.append(button);
    });
    const create=el('button','playlist-picker-create','＋  Create a new playlist');
    create.type='button';create.addEventListener('click',()=>{
      document.getElementById('playlist-dialog')?.close();
      askName('Create playlist','',async name=>{
        const created=await request('',{action:'create',name});
        await request('',{action:'add',playlist_id:created.playlist.id,track_id:pendingTrack.id});
        await loadPlaylists();notify('Playlist created and song added.');
      });
    });
    content.append(create);
    showModal('Add to playlist',content,null);
  }
  document.addEventListener('rivune:add-track',event=>{if(event.detail?.track)openAddTrack(event.detail.track);});
  document.addEventListener('rivune:auth-changed',event=>{
    if(event.detail){loadPlaylists();}
    else{playlists=[];activeTracks=[];activePlaylistId=null;root.replaceChildren(el('p','muted','Sign in to create and manage your playlists.'));}
  });
  if (auth.user) loadPlaylists();
  else root.append(el('p','muted','Sign in to create and manage your playlists.'));
  document.addEventListener('rivune:library-tab',event=>{if(event.detail==='playlists'&&auth.user&&!playlists.length)loadPlaylists();});
})();
