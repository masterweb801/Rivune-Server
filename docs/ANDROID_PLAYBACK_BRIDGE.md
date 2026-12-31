# RIVUNE Android Playback Bridge — Contract v2

Status: implemented on both sides. The website side lives in `assets/js/app.js`; the Android side lives in the `Rivune` repository (`NativePlaybackBridge`, `PlaybackService`, `ShuffleCoordinator`, `TrackMedia`). Contract **v1 is still fully supported** in both directions, so the app and the website can be released independently.

## 1. Architecture

- Browser visitors keep using the HTML audio player. Nothing changes for them.
- The Android app injects a JavaScript interface named `RivuneNative` into its trusted WebView. It exposes one method, `postMessage(String)`.
- After the page has loaded and the Media3 service is connected, Android calls `window.RivunePlayback.setNativeMode(true, info)` (the **handshake**). The page pauses and clears its audio element so only one player exists.
- **Native state is authoritative.** The web UI sends user commands and mirrors the state Android reports; it never decides what is playing.
- The Media3 service owns the queue, the repeat mode and the shuffle cursor. A WebView reload, renderer crash or Activity recreation is a *UI reconnection*, never a new playback session.

## 2. Versioning and handshake

Android calls:

```js
window.RivunePlayback.setNativeMode(true, {
  version: 2, minVersion: 1,
  capabilities: ["trackSync", "queueDiff", "repeatMode", "nativeShuffle", "bufferedPosition"]
})
```

The page uses `min(its own max version, info.version)`, defaulting to **1** when `info` is missing (a v1 app calls it with no argument). Every web→native envelope then carries that version. Android accepts versions 1 and 2 and ignores unknown message types, so adding message types or fields is not a breaking change.

| Combination | Result |
|---|---|
| New app + new site | v2 |
| Old app (v1) + new site | Page speaks v1, wire format unchanged (library is now sent in chunks of 150) |
| New app + old site | Site sends v1; app handles it (a missing `reason` is treated as an explicit user change) |
| No bridge object (browser) | `setNativeMode` returns `false`; the web player stays in control |

`window.RivunePlayback` exposes `contractVersion` (2), `supportedVersions` ([1, 2]), `getState()`, `setNativeMode(enabled, info)`, `onNativeStateChanged(state)` and `onNativeError(error)`.

## 3. Web → Android messages

Envelope (JSON string passed to `RivuneNative.postMessage`, max 2 MB):

```json
{ "contract": "rivune.playback", "version": 2, "type": "playTrack", "payload": {} }
```

| Type | Payload | Meaning |
|---|---|---|
| `webReady` | queue snapshot (`reason: "reconnect"`), `bridgeVersion`, `webVersion`, `capabilities` | Page is ready. If the native queue is non-empty it is kept. |
| `libraryChanged` | `{ tracks: [...] }` (≤150 per message) | Track metadata. v2 sends each track **once per page**; it is additive. |
| `queueChanged` | `{ reason, queueTrackIds, currentIndex, repeatMode, shuffleSession, volume }` | See *queue reasons* below. |
| `playTrack` | `{ track, queueTrackIds, currentIndex, repeatMode, shuffleSession }` | Start a track with this queue. Replaces the native queue. |
| `play` / `pause` / `next` / `previous` | `{}` | Transport. `play` re-prepares after an error. |
| `seek` | `{ positionMs }` | Absolute seek. |
| `setVolume` | `{ volume }` | 0.0–1.0. |
| `repeatModeChanged` | `{ mode }` | `"loop-all"`, `"loop-one"` or `"shuffle"`. Leaving `"shuffle"` stops the native shuffle session. |
| `shuffleChanged` | `{ enabled }` | `false` stops the native shuffle session. Media3's built-in shuffle is **never** enabled. |

### Queue reasons (`queueChanged.reason`)

| Reason | Sent when | Android behaviour |
|---|---|---|
| `user` | An explicit queue change (mode switch, full library loaded) | The native queue is made to match using a diff: items around the playing track are added/removed, so the playing track is not re-prepared and audio does not glitch. |
| `library` | The visible library grew (infinite scroll) | Missing tracks are appended; nothing is removed or reordered. |
| `reconnect` | A fresh or reloaded page describing itself | Ignored unless the native queue is empty. A stale page can never replace a service-owned queue. |

While a native shuffle session is active, Android ignores web queue snapshots entirely.

### Track object

`id` (integer), `title`, `artist`, `album`, `stream_url` (relative, e.g. `stream.php?id=42`), `artwork_url` (relative or `null`). Android resolves both URLs against the trusted page and **rejects anything that is not https on `rivune.page.gd`**.

## 4. Android → Web

Android calls `window.RivunePlayback.onNativeStateChanged(state)` with an object:

```json
{
  "trackId": 42,
  "currentIndex": 0,
  "isPlaying": true,
  "playbackState": "ready",
  "positionMs": 12500,
  "durationMs": 213000,
  "bufferedPositionMs": 31000,
  "volume": 0.8,
  "shuffleEnabled": true,
  "repeatMode": "shuffle",
  "shuffleSession": { "enabled": true, "start_id": 71, "cursor": 95, "wrapped": false },
  "bridgeVersion": 2,
  "queueTrackIds": [42, 19, 8],
  "tracks": [ { "id": 42, "title": "…", "stream_url": "https://rivune.page.gd/stream.php?id=42" } ]
}
```

- **Light updates** (progress every ~750 ms, play/pause, volume) omit `queueTrackIds` and `tracks`. The page keeps its current queue.
- **Full updates** (queue, track change, repeat/shuffle change, reconnect, app resume) include `queueTrackIds` plus `tracks` metadata for queue items this page has not received yet (a window around the current track). This is what lets a reloaded page render a queue it never loaded.
- `isPlaying` means "playing or about to play" (play-when-ready while buffering/ready), so the play/pause icon does not flicker between tracks. `playbackState` is `idle`, `buffering`, `ready` or `ended`; the page shows its loading indicator while `buffering`.
- `repeatMode` is `shuffle` while a native shuffle session is active, otherwise `loop-one` or `loop-all`.

Errors: `onNativeError({ code, message, trackId, recoverable })`. A plain string is also accepted. When `recoverable` is true, Android is skipping to the next track on its own (at most 3 consecutive automatic skips, so a network outage cannot burn through the queue).

All JSON handed to JavaScript is serialized by Android (never built from untrusted strings), with U+2028/U+2029 escaped.

## 5. Lifecycle

1. The Activity connects a `MediaController` to `PlaybackService` and loads the WebView.
2. On `onPageFinished` for the trusted origin, Android refreshes the shared user-agent/cookie, then performs the handshake.
3. The page's `webReady` and library messages arrive *during* `setNativeMode`, before its return value is known; Android buffers them (max 100) and replays them in order once the handshake succeeds.
4. On every new page load (`onPageStarted`) native mode, buffered messages and the "already sent tracks" set are reset, so a reload simply re-handshakes and adopts the native state.
5. Playback continues independently of the WebView, Activity and bridge. When the app comes back to the foreground, Android pushes a full state update.
6. If the WebView renderer dies, the bridge is rebuilt; the service keeps playing and the new page adopts its state.

## 6. Native shuffle

Cursor shuffle runs entirely in the playback service (`ShuffleCoordinator`) and keeps working while the WebView is suspended or gone. The page only sends a seed. See [ANDROID_NATIVE_SHUFFLE.md](ANDROID_NATIVE_SHUFFLE.md) for the server API and cursor rules; key points of the implementation:

- Seed comes from `playTrack.shuffleSession` (or from `queueChanged` when switching into shuffle from the current track). It is delivered to the service as an ordered session command **after** the queue is set, so there is no race with the queue update.
- One request in flight, 24 tracks per batch, prefetch when ≤5 upcoming tracks remain, minimum 1 s between requests, exponential backoff (up to 60 s) on failure or maintenance mode. Already queued audio keeps playing.
- Batches are shuffled locally; the server cursor is saved *before* shuffling. Items are appended with `addMediaItems`; the queue keeps ~8 previous tracks and prunes the rest.
- When the cycle completes, a new one starts with `mode=random&avoid=<current>`.
- If the queue ran dry before a batch arrived, playback continues with the first appended track.

## 7. Security

- `RivuneNative` calls are accepted only while the main frame is on `https://rivune.page.gd` (default port); navigation elsewhere is blocked by the app. The site sends `X-Frame-Options: SAMEORIGIN`, so other origins cannot frame it and reach the bridge.
- Message size, queue size and library size are bounded; ids must match `[A-Za-z0-9_-]{1,128}`.
- All stream and artwork URLs are validated against the trusted host before reaching Media3. The shuffle endpoint is public, read-only and requested over https with a response size cap.
- The session cookie is attached to stream requests per request (not once at service start), and only for the trusted host.

## 8. App refresh (pull-to-refresh)

Additive messages, advertised through the handshake capabilities `appRefresh` and `softReload`. Apps that do not advertise them are simply never sent these messages.

| Direction | Type | Meaning |
|---|---|---|
| web → native | `appRefresh` | Native renews the session cookie/user-agent used by playback requests, resyncs the page with a full state update, and answers via `window.RivunePlayback.onNativeRefresh({ ok, connected })`. The page treats no answer within 2 s as "old app". |
| web → native | `softReload` | The page found newer JavaScript/markup (asset versions or the `rivune-build` meta in `index.php` differ) and has already pre-fetched the new files. Native lays a screenshot of the current UI over the WebView, reloads the page, and removes the screenshot on `pageSettled` (8 s safety timeout). Playback is service-owned and is not interrupted. |
| web → native | `pageSettled` (v2) | Sent once per page load when the first library request has finished (success or failure). |

Flow on release of the pull gesture (`assets/js/pull-refresh.js`, Android app only): native half, then `index.php` is fetched and compared; CSS-only changes are hot-swapped in place, JS/markup changes use `softReload`, otherwise only the library is re-read in place (`RivuneApp.refreshLibrary`). If the network or server is unavailable nothing on screen changes.

## 9. Limitations

- Native queue and shuffle cursor live in memory for the lifetime of the service; they are not restored after process death.
- Artwork shown in the notification depends on `artwork_url` being present for the track.

## 10. Logging in from the app (`externalAuth`)

Google and Facebook refuse to run inside a WebView, so the app signs the listener in through the
system browser and brings a server session back.

1. The page sends `openAuth` with `{ "provider": "google" | "facebook" }`, only when the app announced
   the `externalAuth` capability. Older apps simply don't announce it and the page shows an update note.
2. Native creates a random **nonce**, keeps it in private preferences (10 minute lifetime, single use) and
   opens `https://<site>/auth-app.php?provider=<provider>&n=<nonce>` in the browser.
3. `auth-app.php` signs in with Firebase, posts the ID token and nonce to `auth.php?action=handoff`, and
   gets a one-time code (valid 2 minutes, bound to the nonce). It then opens
   `rivune://auth?code=<code>&p=<profile>` (as an Android intent URL). `p` is the display name, email and
   photo URL, base64url-encoded; it never reaches the server.
4. The app (`singleTask`, `onNewIntent`) loads `auth.php?action=redeem&code=<code>&n=<nonce>#p=<profile>`
   in the WebView. The server trades the code for the same `rivune_session` cookie a browser gets, and the
   returned page stores the profile in `localStorage` (on the device only) before opening the site.

The code is useless without the nonce that only the app holds, so a link opened by someone else cannot log
a different person in.

## 11. Sharing a playlist (`nativeShare`)

WebView has no Web Share API, so the page asks the app to open Android's own share sheet.

- The app announces the `nativeShare` capability in the `setNativeMode` handshake. Older apps do not, and
  the page then shows its own WhatsApp, Telegram, Facebook and X links instead.
- The page sends `share` with `{ "title": string, "text": string, "url": string, "kind": string }`
  (`window.RivuneApp.nativeShare(title, text, url, kind)`). `kind` is `song`, `playlist` or `app`; the app uses it
  to label the sheet ("Share song", "Share playlist", "Share app"). For `app`, the app shares its own fixed
  download link instead of the `url` sent. `url` must be on the trusted RIVUNE host; the app
  ignores anything else, and truncates `title` to 120 and `text` to 300 characters.
- The app opens an `ACTION_SEND` (`text/plain`) chooser whose text is `text` followed by `url`.

## 12. Home-screen widget

The Android app has a resizable "now playing" widget (previous, play/pause, next). It is fed by the
playback service and controls the media session directly, so the website is only involved when nothing
is queued:

- The widget's play button then opens `https://<site>/?play=shuffle` (or, if the page is already running,
  the app calls `window.RivuneApp.playRandom()`).
- On load the page notes `?play=shuffle`, removes it from the address bar and, **only inside the app**,
  calls `playRandom()` as soon as the native handshake completes. If the handshake does not happen
  within 10 seconds the request is dropped, so a browser never autoplays.
