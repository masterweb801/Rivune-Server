/* Encodes decoded PCM to MP3 off the page's main thread (see audio-convert.js). */
importScripts('../vendor/lamejs/lame.min.js');
(function () {
  'use strict';
  // LAME drops to a 32 kHz output below about 104 kbps stereo, which made stereo songs nearly silent at 96.
  const STEREO_BITRATE = 112;
  const MONO_BITRATE = 96;
  const BLOCK = 1152 * 32;
  function toInt16(source, start, end) {
    const out = new Int16Array(end - start);
    for (let i = 0; i < out.length; i++) {
      const v = source[start + i] * 32767;
      out[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
    }
    return out;
  }
  self.onmessage = function (event) {
    try {
      const { left, right, sampleRate } = event.data;
      const channels = right ? 2 : 1;
      const encoder = new lamejs.Mp3Encoder(channels, sampleRate, channels === 2 ? STEREO_BITRATE : MONO_BITRATE);
      const parts = [];
      const total = left.length;
      for (let start = 0; start < total; start += BLOCK) {
        const end = Math.min(total, start + BLOCK);
        const out = channels === 2
          ? encoder.encodeBuffer(toInt16(left, start, end), toInt16(right, start, end))
          : encoder.encodeBuffer(toInt16(left, start, end));
        if (out.length) parts.push(out.slice().buffer);
        self.postMessage({ progress: end / total });
      }
      const last = encoder.flush();
      if (last.length) parts.push(last.slice().buffer);
      self.postMessage({ done: true, parts }, parts);
    } catch (error) {
      self.postMessage({ error: error && error.message ? error.message : 'Conversion failed.' });
    }
  };
})();
