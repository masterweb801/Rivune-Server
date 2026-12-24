/*
 * Browser-side conversion of uploads to MP3, keeping title, artist, album and cover.
 * Used by the upload page only; the libraries in assets/vendor load on first use.
 * The server still accepts only MP3 files (upload.php), so this is the only place other formats are converted.
 */
(function () {
  'use strict';

  const MAX_SECONDS = 7 * 60;      // longer songs are refused before decoding
  const STEREO_BITRATE = 112;      // kbps; below about 104 kbps LAME writes 32 kHz and stereo songs go silent
  const MONO_BITRATE = 96;         // kbps
  const MAX_COVER_BYTES = 512 * 1024;
  const ENCODER_RATES = [8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000];
  const LAME_SRC = 'assets/vendor/lamejs/lame.min.js';
  const TAGS_SRC = 'assets/vendor/jsmediatags/jsmediatags.min.js';
  const WORKER_SRC = 'assets/js/audio-encode-worker.js';

  const loaded = {};
  function loadScript(src) {
    if (!loaded[src]) {
      loaded[src] = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = src;
        script.onload = resolve;
        script.onerror = () => { delete loaded[src]; reject(new Error('The converter could not be loaded. Check your connection and try again.')); };
        document.head.appendChild(script);
      });
    }
    return loaded[src];
  }
  function ready() { return Promise.all([loadScript(LAME_SRC), loadScript(TAGS_SRC)]); }

  // Length from the browser's own metadata reader, before anything is decoded into memory.
  function readDuration(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const audio = new Audio();
      const finish = (fn, value) => { URL.revokeObjectURL(url); audio.removeAttribute('src'); fn(value); };
      audio.preload = 'metadata';
      audio.onloadedmetadata = () => finish(resolve, audio.duration);
      audio.onerror = () => finish(reject, new Error('This file can’t be read.'));
      audio.src = url;
    });
  }

  function readTags(file) {
    return new Promise(resolve => {
      try {
        window.jsmediatags.read(file, {
          onSuccess: result => resolve((result && result.tags) || {}),
          onError: () => resolve({})
        });
      } catch (error) { resolve({}); }
    });
  }

  // Ogg Vorbis comments (title, artist, album, cover). jsmediatags does not read Ogg, so the
  // first two packets (identification and comments) are read directly from the Ogg pages.
  function oggPackets(bytes, maxPackets) {
    const packets = [];
    let current = [];
    let pos = 0;
    while (pos + 27 <= bytes.length && packets.length < maxPackets) {
      if (bytes[pos] !== 0x4f || bytes[pos + 1] !== 0x67 || bytes[pos + 2] !== 0x67 || bytes[pos + 3] !== 0x53) break; // 'OggS'
      const segments = bytes[pos + 26];
      let dataPos = pos + 27 + segments;
      for (let i = 0; i < segments; i++) {
        const len = bytes[pos + 27 + i];
        if (dataPos + len > bytes.length) return packets;
        current.push(bytes.subarray(dataPos, dataPos + len));
        dataPos += len;
        if (len < 255) {
          packets.push(concat(current));
          current = [];
          if (packets.length >= maxPackets) break;
        }
      }
      pos = dataPos;
    }
    return packets;
  }
  function parseVorbisComments(packet) {
    const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
    const decoder = new TextDecoder('utf-8');
    const tags = {};
    let p = 7; // '\x03vorbis'
    if (p + 4 > packet.length) return tags;
    p += 4 + view.getUint32(p, true); // vendor string
    const count = view.getUint32(p, true); p += 4;
    for (let i = 0; i < count && p + 4 <= packet.length; i++) {
      const len = view.getUint32(p, true); p += 4;
      const entry = decoder.decode(packet.subarray(p, p + len)); p += len;
      const eq = entry.indexOf('=');
      if (eq < 0) continue;
      const key = entry.slice(0, eq).toUpperCase();
      const value = entry.slice(eq + 1);
      if (key === 'TITLE' && !tags.title) tags.title = value;
      else if (key === 'ARTIST' && !tags.artist) tags.artist = value;
      else if (key === 'ALBUM' && !tags.album) tags.album = value;
      else if (key === 'METADATA_BLOCK_PICTURE' && !tags.picture) tags.picture = pictureFromBlock(value);
    }
    return tags;
  }
  // METADATA_BLOCK_PICTURE is a base64 FLAC picture block.
  function pictureFromBlock(base64) {
    try {
      const bytes = Uint8Array.from(atob(base64), ch => ch.charCodeAt(0));
      const view = new DataView(bytes.buffer);
      let p = 4;
      const mimeLength = view.getUint32(p); p += 4;
      const mime = new TextDecoder().decode(bytes.subarray(p, p + mimeLength)); p += mimeLength;
      const descLength = view.getUint32(p); p += 4 + descLength + 16;
      const dataLength = view.getUint32(p); p += 4;
      return { format: mime, data: Array.from(bytes.subarray(p, p + dataLength)) };
    } catch (error) { return null; }
  }
  async function readOggTags(file) {
    const bytes = new Uint8Array(await file.slice(0, 2 * 1024 * 1024).arrayBuffer());
    const packets = oggPackets(bytes, 2);
    if (packets.length < 2 || packets[1][0] !== 0x03) return {};
    return parseVorbisComments(packets[1]);
  }
  function isOgg(file) {
    return file.slice(0, 4).arrayBuffer().then(buf => new Uint8Array(buf)).then(b => b[0] === 0x4f && b[1] === 0x67 && b[2] === 0x67 && b[3] === 0x53);
  }
  async function readAnyTags(file) {
    if (await isOgg(file)) return readOggTags(file);
    return readTags(file);
  }

  async function decode(file) {
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) throw new Error('This browser can’t convert audio.');
    const context = new Context();
    try {
      const data = await file.arrayBuffer();
      return await new Promise((resolve, reject) => {
        const result = context.decodeAudioData(data, resolve, reject);
        if (result && typeof result.then === 'function') result.then(resolve, reject);
      });
    } catch (error) {
      throw new Error('This audio format can’t be read by this browser. Try exporting it as MP3.');
    } finally {
      if (context.close) context.close();
    }
  }

  // Use a rate and channel count the encoder accepts; otherwise render to 44.1 kHz stereo.
  async function toEncoderFormat(buffer) {
    if (ENCODER_RATES.includes(buffer.sampleRate) && buffer.numberOfChannels <= 2) return buffer;
    const rate = 44100;
    const offline = new OfflineAudioContext(2, Math.max(1, Math.ceil(buffer.duration * rate)), rate);
    const source = offline.createBufferSource();
    source.buffer = buffer;
    source.connect(offline.destination);
    source.start();
    return offline.startRendering();
  }


  // Encoding runs in a worker so the page keeps responding; the main-thread version is a fallback.
  function encodeInWorker(buffer, onProgress) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(WORKER_SRC);
      const left = buffer.getChannelData(0).slice();
      const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1).slice() : null;
      worker.onmessage = event => {
        const data = event.data;
        if (data.progress != null) { onProgress && onProgress(data.progress); return; }
        worker.terminate();
        if (data.error) reject(new Error(data.error));
        else resolve(data.parts.map(buf => new Uint8Array(buf)));
      };
      worker.onerror = () => { worker.terminate(); reject(new Error('Conversion failed. Try again.')); };
      const transfer = right ? [left.buffer, right.buffer] : [left.buffer];
      worker.postMessage({ left, right, sampleRate: buffer.sampleRate }, transfer);
    });
  }
  async function encodeOnPage(buffer, onProgress) {
    const channels = buffer.numberOfChannels === 1 ? 1 : 2;
    const encoder = new lamejs.Mp3Encoder(channels, buffer.sampleRate, channels === 2 ? STEREO_BITRATE : MONO_BITRATE);
    const left = buffer.getChannelData(0);
    const right = channels === 2 ? buffer.getChannelData(1) : null;
    const parts = [];
    const block = 1152 * 32;
    for (let start = 0, step = 0; start < left.length; start += block, step++) {
      const end = Math.min(left.length, start + block);
      const out = channels === 2
        ? encoder.encodeBuffer(toInt16(left, start, end), toInt16(right, start, end))
        : encoder.encodeBuffer(toInt16(left, start, end));
      if (out.length) parts.push(out);
      if (step % 4 === 3) {
        onProgress && onProgress(end / left.length);
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    }
    const last = encoder.flush();
    if (last.length) parts.push(last);
    return parts;
  }
  function toInt16(source, start, end) {
    const out = new Int16Array(end - start);
    for (let i = 0; i < out.length; i++) {
      const v = source[start + i] * 32767;
      out[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
    }
    return out;
  }
  async function encode(buffer, onProgress) {
    if (typeof Worker !== 'undefined') {
      try { return await encodeInWorker(buffer, onProgress); } catch (error) { /* fall back to the page */ }
    }
    return encodeOnPage(buffer, onProgress);
  }
  function ascii(text) { return Array.from(text, ch => ch.charCodeAt(0) & 0xff); }
  function utf16(text) {
    const bytes = [0xff, 0xfe]; // BOM, little-endian
    for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); bytes.push(c & 0xff, c >> 8); }
    return bytes;
  }
  function frame(id, body) {
    const bytes = new Uint8Array(10 + body.length);
    for (let i = 0; i < 4; i++) bytes[i] = id.charCodeAt(i);
    const n = body.length;
    bytes[4] = (n >>> 24) & 0xff; bytes[5] = (n >>> 16) & 0xff; bytes[6] = (n >>> 8) & 0xff; bytes[7] = n & 0xff;
    bytes.set(body, 10);
    return bytes;
  }
  function concat(parts) {
    const total = parts.reduce((sum, part) => sum + part.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) { out.set(part, offset); offset += part.length; }
    return out;
  }
  function buildId3(tags) {
    const frames = [];
    const text = (id, value) => { if (value) frames.push(frame(id, Uint8Array.from([1, ...utf16(String(value))]))); };
    text('TIT2', tags.title);
    text('TPE1', tags.artist);
    text('TALB', tags.album);
    const picture = tags.picture;
    if (picture && picture.data && picture.data.length && picture.data.length <= MAX_COVER_BYTES) {
      const mime = /png/i.test(picture.format || '') ? 'image/png' : 'image/jpeg';
      frames.push(frame('APIC', Uint8Array.from([0, ...ascii(mime), 0, 3, 0, ...picture.data])));
    }
    if (!frames.length) return null;
    const size = frames.reduce((sum, part) => sum + part.length, 0);
    const header = Uint8Array.from([0x49, 0x44, 0x33, 3, 0, 0,
      (size >>> 21) & 127, (size >>> 14) & 127, (size >>> 7) & 127, size & 127]);
    return concat([header, ...frames]);
  }

  // Converts one song to MP3. Resolves a File named like the original with an .mp3 extension.
  async function toMp3(file, onStatus) {
    const status = onStatus || (() => {});
    await ready();
    status('Checking length');
    const seconds = await readDuration(file);
    if (!isFinite(seconds) || seconds <= 0) throw new Error('This file’s length can’t be read.');
    if (seconds > MAX_SECONDS) throw new Error('Songs longer than 7 minutes can’t be converted. Trim the song and try again.');
    status('Reading tags');
    const tags = await readAnyTags(file);
    status('Converting');
    const decoded = await toEncoderFormat(await decode(file));
    const parts = await encode(decoded, fraction => status('Converting ' + Math.round(fraction * 100) + '%'));
    const id3 = buildId3(tags);
    const blob = new Blob([...(id3 ? [id3] : []), ...parts], { type: 'audio/mpeg' });
    const name = file.name.replace(/\.[^.]+$/, '') + '.mp3';
    return new File([blob], name, { type: 'audio/mpeg' });
  }

  window.RivuneConvert = { toMp3, MAX_SECONDS };
})();
