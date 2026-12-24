/* Listener uploads: pick songs (MP3, or M4A/AAC/WAV/OGG/FLAC converted to MP3 in the browser),
   send them one at a time with progress,
   and list / remove the songs this listener added. Songs join the public library. */
(() => {
  const auth = window.RivuneAuth;
  const input = document.getElementById('upload-input');
  if (!auth || !input) return;
  const $ = id => document.getElementById(id);
  const pick = $('upload-pick'), rights = $('upload-rights'), quota = $('upload-quota');
  const statusList = $('upload-status'), list = $('upload-list'), empty = $('upload-empty');
  const state = { count: 0, max: 20, maxBytes: 15 * 1024 * 1024, maxFiles: 5, maxBatch: 25 * 1024 * 1024, busy: false, tracks: null };
  // Match the admin upload success chime and unlock Web Audio during the user's
  // tap, before the native file picker and asynchronous upload begin.
  let uploadAudioContext = null;
  let uploadSoundReady = Promise.resolve(false);
  function prepareUploadSound() {
    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return uploadSoundReady;
      if (!uploadAudioContext) uploadAudioContext = new AudioContextClass();
      if (uploadAudioContext.state === 'running') {
        uploadSoundReady = Promise.resolve(true);
        return uploadSoundReady;
      }
      const resume = uploadAudioContext.resume();
      const buffer = uploadAudioContext.createBuffer(1, 1, uploadAudioContext.sampleRate);
      const source = uploadAudioContext.createBufferSource();
      const silentGain = uploadAudioContext.createGain();
      silentGain.gain.value = 0;
      source.buffer = buffer;
      source.connect(silentGain);
      silentGain.connect(uploadAudioContext.destination);
      source.start(0);
      uploadSoundReady = Promise.resolve(resume)
        .then(() => uploadAudioContext.state === 'running')
        .catch(() => false);
    } catch (error) {
      uploadSoundReady = Promise.resolve(false);
    }
    return uploadSoundReady;
  }
  async function playUploadSuccessSound() {
    try {
      if (!uploadAudioContext) return;
      await uploadSoundReady;
      if (uploadAudioContext.state !== 'running') await uploadAudioContext.resume();
      if (uploadAudioContext.state !== 'running') return;
      const now = uploadAudioContext.currentTime;
      [[659.25, 0], [880, 0.14]].forEach(([frequency, offset]) => {
        const oscillator = uploadAudioContext.createOscillator();
        const gain = uploadAudioContext.createGain();
        oscillator.type = 'sine';
        oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime(0.0001, now + offset);
        gain.gain.exponentialRampToValueAtTime(0.16, now + offset + 0.025);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.22);
        oscillator.connect(gain);
        gain.connect(uploadAudioContext.destination);
        oscillator.start(now + offset);
        oscillator.stop(now + offset + 0.24);
      });
    } catch (error) {
      // Sound is optional; a browser audio restriction must not affect uploads.
    }
  }
  const notify = message => { if (auth.notify) auth.notify(message); };
  const mb = bytes => (Math.round(bytes / 104857.6) / 10).toString().replace(/\.0$/, '');
  const headers = { 'X-Requested-With': 'rivune' };
  // Formats converted to MP3 in the browser (see audio-convert.js). The server still stores MP3 only.
  const MP3_NAME = /\.mp3$/i, CONVERTIBLE_NAME = /\.(m4a|mp4|aac|wav|ogg|oga|flac)$/i;
  // A 7-minute song at 128 kbps plus its tags and cover is about 6.7 MB; 8 MB is a safe estimate for the batch check.
  const CONVERTED_ESTIMATE = 8 * 1024 * 1024;
  const sizeForBatch = file => (MP3_NAME.test(file.name) ? file.size : CONVERTIBLE_NAME.test(file.name) ? CONVERTED_ESTIMATE : file.size);

  function renderQuota() {
    quota.textContent = state.count + ' of ' + state.max + ' songs used · ' + mb(state.maxBytes) + ' MB each';
    pick.classList.toggle('is-disabled', state.busy || state.count >= state.max);
  }
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }
  function renderTracks(tracks) {
    list.replaceChildren();
    empty.hidden = tracks.length > 0;
    tracks.forEach(track => {
      const row = el('div', 'upload-row');
      const art = el('span', 'upload-art');
      if (track.artwork_url) { const img = document.createElement('img'); img.alt = ''; img.loading = 'lazy'; img.src = track.artwork_url; art.appendChild(img); }
      else art.textContent = '♪';
      const copy = el('span', 'upload-copy');
      copy.append(el('strong', '', track.title), el('span', '', track.artist));
      const remove = el('button', 'upload-remove', 'Remove');
      remove.type = 'button';
      remove.setAttribute('aria-label', 'Remove ' + track.title);
      let armed = null;
      remove.addEventListener('click', async () => {
        if (!armed) {
          remove.textContent = 'Tap to confirm'; remove.classList.add('is-armed');
          armed = setTimeout(() => { armed = null; remove.textContent = 'Remove'; remove.classList.remove('is-armed'); }, 3000);
          return;
        }
        clearTimeout(armed); remove.disabled = true; remove.textContent = 'Removing…';
        try {
          const response = await fetch('upload.php?action=delete', { method: 'POST', credentials: 'same-origin', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: track.id }) });
          const data = await response.json();
          if (!data.ok) throw new Error(data.error || 'Couldn’t remove that song.');
          notify('Song removed.');
          await loadMine();
          refreshLibrary();
        } catch (error) { notify(error.message || 'Couldn’t remove that song.'); remove.disabled = false; remove.textContent = 'Remove'; }
      });
      row.append(art, copy, remove);
      list.appendChild(row);
    });
  }
  function refreshLibrary() { if (window.RivuneApp && window.RivuneApp.refreshLibrary) window.RivuneApp.refreshLibrary().catch(() => {}); }

  async function loadMine() {
    try {
      const response = await fetch('upload.php?action=mine', { credentials: 'same-origin', headers, cache: 'no-store' });
      const data = await response.json();
      if (!data.ok) { renderTracks([]); return; }
      const freshTracks=Array.isArray(data.tracks)?data.tracks:[];
      const quotaChanged=state.count!==data.count||state.max!==data.max_tracks||state.maxBytes!==data.max_file_bytes;
      if(JSON.stringify(state.tracks)!==JSON.stringify(freshTracks)){state.tracks=freshTracks;renderTracks(freshTracks);}
      if(quotaChanged){state.count=data.count;state.max=data.max_tracks;state.maxBytes=data.max_file_bytes;renderQuota();}
      if(data.max_files)state.maxFiles=data.max_files;
      if(data.max_batch_bytes)state.maxBatch=data.max_batch_bytes;
    } catch (error) { /* offline: keep what is shown */ }
  }

  function sendFile(file, row) {
    return new Promise(resolve => {
      const bar = row.querySelector('.upload-bar > i'), note = row.querySelector('.upload-note');
      const done = (ok, message) => { row.classList.add(ok ? 'is-done' : 'is-failed'); note.textContent = message; bar.style.width = ok ? '100%' : bar.style.width; resolve(ok); };
      const form = new FormData();
      form.append('mp3', file); form.append('rights', '1');
      const xhr = new XMLHttpRequest();
      xhr.open('POST', 'upload.php?action=upload');
      xhr.setRequestHeader('X-Requested-With', 'rivune');
      xhr.upload.onprogress = event => { if (event.lengthComputable) { bar.style.width = Math.round(event.loaded / event.total * 100) + '%'; } };
      xhr.upload.onload = () => { note.textContent = 'Processing…'; };
      xhr.onerror = () => done(false, 'No connection. Try again.');
      xhr.ontimeout = () => done(false, 'Took too long. Try again.');
      xhr.onload = () => {
        let data = null;
        try { data = JSON.parse(xhr.responseText); } catch (error) {}
        if (data && data.ok) done(true, 'Added to the library');
        else done(false, (data && data.error) || 'Couldn’t upload this song.');
      };
      xhr.timeout = 180000;
      xhr.send(form);
    });
  }

  async function processQueuedSongs() {
    for (let step = 0; step < 2000; step++) {
      let data = null;
      try {
        const response = await fetch('upload.php?action=process', { method: 'POST', credentials: 'same-origin', headers, cache: 'no-store' });
        data = await response.json();
      } catch (error) { break; }
      if (!data || !data.ok) break;
      if (data.processed && step % 5 === 4) await loadMine();
      if (!data.progress || data.remaining <= 0) break;
    }
    await loadMine();
  }

  async function handleFiles(files) {
    if (state.busy || !files.length) return;
    // One upload is at most state.maxFiles songs and state.maxBatch bytes together.
    const batchBytes = files.reduce((sum, file) => sum + sizeForBatch(file), 0);
    if (files.length > state.maxFiles) {
      input.value = '';
      notify('Choose up to ' + state.maxFiles + ' songs at a time.');
      return;
    }
    if (batchBytes > state.maxBatch) {
      input.value = '';
      notify('Those songs add up to ' + mb(batchBytes) + ' MB. The limit per upload is ' + mb(state.maxBatch) + ' MB.');
      return;
    }
    state.busy = true; renderQuota();
    let added = 0, room = state.max - state.count;
    for (const file of files) {
      const row = el('li', 'upload-item');
      row.append(el('span', 'upload-name', file.name), el('span', 'upload-note', 'Waiting…'));
      const bar = el('span', 'upload-bar'); bar.appendChild(document.createElement('i')); row.appendChild(bar);
      statusList.appendChild(row);
      const note = row.querySelector('.upload-note');
      const fail = message => { row.classList.add('is-failed'); note.textContent = message; };
      const isMp3 = MP3_NAME.test(file.name);
      if (!isMp3 && !CONVERTIBLE_NAME.test(file.name)) { fail('Only MP3, M4A, AAC, WAV, OGG and FLAC songs can be uploaded.'); continue; }
      if (isMp3 && file.size > state.maxBytes) { fail('Too big. The limit is ' + mb(state.maxBytes) + ' MB per song.'); continue; }
      if (room <= 0) { fail('You’ve reached your limit of ' + state.max + ' songs.'); continue; }
      let upload = file;
      if (!isMp3) {
        if (!window.RivuneConvert) { fail('Conversion isn’t available. Refresh the page and try again.'); continue; }
        try {
          note.textContent = 'Converting…';
          const bar = row.querySelector('.upload-bar > i');
          upload = await window.RivuneConvert.toMp3(file, status => {
            note.textContent = status + '…';
            const percent = /(\d+)%/.exec(status);
            if (percent) bar.style.width = percent[1] + '%';
          });
        } catch (error) { fail(error && error.message ? error.message : 'Couldn’t convert this song.'); continue; }
        if (upload.size > state.maxBytes) { fail('Too big after converting. The limit is ' + mb(state.maxBytes) + ' MB per song.'); continue; }
      }
      row.querySelector('.upload-bar > i').style.width = '0%';
      note.textContent = 'Uploading…';
      if (await sendFile(upload, row)) { added++; room--; }
    }
    state.busy = false;
    input.value = '';
    await loadMine();
    if (added) {
      await playUploadSuccessSound();
      notify(added === 1 ? 'Song added to the library.' : added + ' songs added to the library.');
      refreshLibrary();
    }
    // Tags and covers are read after the upload, one song per request, like the admin uploads.
    await processQueuedSongs();
    refreshLibrary();
    // Clear finished rows after a moment so the list does not grow forever.
    setTimeout(() => { statusList.querySelectorAll('.is-done').forEach(item => item.remove()); }, 6000);
  }

  pick.addEventListener('click', () => {
    if (!auth.requireLogin('Log in to upload your own music.')) return;
    if (state.busy) return;
    if (state.count >= state.max) { notify('You’ve reached your limit of ' + state.max + ' songs. Remove one to add another.'); return; }
    if (!rights.checked) { notify('Tick the box to confirm you have the right to share this music.'); rights.focus(); return; }
    prepareUploadSound();
    input.click();
  });
  input.addEventListener('change', () => handleFiles(Array.from(input.files || [])));
  document.addEventListener('rivune:upload-view', () => loadMine());

  // Songs shared to RIVUNE from another app (Android share sheet). The Android app copies the MP3
  // and asks the listener to confirm their rights; this page then uploads it with the same
  // signed-in session and limits as the browser upload. Nothing happens in browsers.
  const sharedBridge = () => window.RivuneShare || null;
  let sharedBusy = false;
  function waitForSignIn(ms) {
    return new Promise(resolve => {
      if (auth.user) return resolve(true);
      const onChange = () => { if (auth.user) finish(true); };
      const timer = setTimeout(() => finish(!!auth.user), ms);
      function finish(ok) {
        clearTimeout(timer);
        document.removeEventListener('rivune:auth-changed', onChange);
        resolve(ok);
      }
      document.addEventListener('rivune:auth-changed', onChange);
    });
  }
  function pendingShare() {
    const bridge = sharedBridge();
    if (!bridge) return null;
    try {
      const info = JSON.parse(bridge.pending() || 'null');
      return info && info.name ? info : null;
    } catch (error) { return null; }
  }
  async function onSharedSong() {
    if (sharedBusy || !pendingShare()) return;
    if (!(await waitForSignIn(4000))) {
      sharedBridge().clear();
      auth.requireLogin('Sign in to upload songs to RIVUNE, then share the song again.');
      return;
    }
    // Asks the Android app to confirm rights; the app calls uploadShared() on Upload.
    sharedBridge().confirm();
  }
  async function uploadShared() {
    const info = pendingShare();
    const bridge = sharedBridge();
    if (!info || !bridge || sharedBusy) return;
    if (!auth.user) { bridge.clear(); auth.requireLogin('Sign in to upload songs to RIVUNE.'); return; }
    sharedBusy = true;
    notify('Uploading ' + info.name + '…');
    try {
      const parts = [];
      for (let offset = 0; offset < info.size; offset += 1048576) {
        const chunk = bridge.chunk(offset, 1048576);
        if (!chunk) break;
        const binary = atob(chunk);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        parts.push(bytes);
      }
      const file = new File(parts, info.name, { type: 'audio/mpeg' });
      if (file.size !== info.size) throw new Error('Could not read the shared song. Try sharing it again.');
      if (file.size > state.maxBytes) throw new Error('Too big. The limit is ' + mb(state.maxBytes) + ' MB per song.');
      const form = new FormData();
      form.append('mp3', file, info.name);
      form.append('rights', '1');
      const response = await fetch('upload.php?action=upload', { method: 'POST', credentials: 'same-origin', headers, body: form });
      let data = null;
      try { data = await response.json(); } catch (error) {}
      if (!data || !data.ok) throw new Error((data && data.error) || 'Couldn’t upload this song.');
      await playUploadSuccessSound();
      notify('Song added to the library.');
      await loadMine();
      refreshLibrary();
      await processQueuedSongs();
      refreshLibrary();
    } catch (error) {
      notify(error.message || 'Couldn’t upload this song.');
    } finally {
      bridge.clear();
      sharedBusy = false;
    }
  }
  window.RivuneUploads = Object.assign(window.RivuneUploads || {}, { uploadShared });
  window.addEventListener('rivune:shared-song', onSharedSong);
  if (document.readyState === 'complete') onSharedSong();
  else window.addEventListener('load', onSharedSong, { once: true });
})();
