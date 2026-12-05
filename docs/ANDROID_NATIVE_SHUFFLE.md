# RIVUNE Android Native Shuffle — Implementation Handoff

**Target:** Android repository `masterweb801/Rivune`  
**Website source:** `masterweb801/Rivune-Server`, branch `dev`  
**Status:** Implemented. The website side and the Android side (`ShuffleCoordinator` in the `Rivune` repository, running inside `PlaybackService`) both follow this document. The bridge itself is described in [ANDROID_PLAYBACK_BRIDGE.md](ANDROID_PLAYBACK_BRIDGE.md) (contract v2; v1 messages in the examples below remain valid).

## 1. Required architecture

The Android Media3 playback service must own the shuffle queue and its network cursor. The WebView is only the controller/UI.

Do not make the WebView responsible for fetching future batches. Android must continue to fetch batches when the WebView is backgrounded, renderer-suspended, navigated away, or destroyed.

Responsibilities:

- **Website:** starts playback, sends the selected track and shuffle cursor seed, sends user commands, displays state/metadata returned by Android.
- **Android Activity / WebView bridge:** forwards bridge messages to the playback service and reconnects the page to the service state.
- **Android Media3 service:** owns the queue, shuffle cursor, batch requests, prefetch, next/previous behaviour, and playback independently of the WebView.
- **Server:** returns one random starting track or the next cursor batch from the public catalogue.

Browser-only playback remains website-managed and continues using the existing browser batch logic.

## 2. Server API — already available

Endpoint:

`https://rivune.page.gd/api-shuffle.php`

It is a public, read-only JSON endpoint. It does not require an admin session, login, CSRF token, or WebView cookie. Website bootstrap has been changed so this endpoint does not start a PHP session or hold a session lock. It still respects the site's maintenance mode.

Use HTTPS and validate that every returned stream URL resolves to the trusted RIVUNE host. No CORS configuration is needed for Android's native HTTP client.

### 2.1 Start a shuffle cycle

Request:

```http
GET /api-shuffle.php?mode=random&avoid=42
Accept: application/json
```

- `avoid` is optional. Pass the currently playing track ID to avoid immediately selecting it again.
- Response contains one random starting track.
- Store `start_id` and `cursor` from the response.
- Initialize `wrapped=false`.
- The returned track is the first item in the new cycle and must be marked as already consumed/queued.

Example response (track fields abbreviated):

```json
{
  "tracks": [
    {
      "id": 71,
      "title": "Example track",
      "artist": "Example artist",
      "album": "",
      "stream_url": "stream.php?id=71",
      "artwork_url": null
    }
  ],
  "total": 240,
  "start_id": 71,
  "cursor": 71,
  "wrapped": false,
  "cycle_complete": false
}
```

### 2.2 Fetch the next batch

Request:

```http
GET /api-shuffle.php?mode=batch&limit=24&start=71&cursor=71&wrapped=0
Accept: application/json
```

Parameters:

| Parameter | Meaning |
|---|---|
| `mode=batch` | Fetch the next batch |
| `limit` | Batch size; server clamps it to 1–24. Use 24 |
| `start` | Fixed `start_id` for this cycle |
| `cursor` | Last database ID returned by the previous request |
| `wrapped` | `0` before the ID range wraps; `1` after wrapping |

Example response:

```json
{
  "tracks": [
    {
      "id": 72,
      "title": "Another track",
      "artist": "Another artist",
      "album": "",
      "stream_url": "stream.php?id=72",
      "artwork_url": null
    }
  ],
  "total": 240,
  "start_id": 71,
  "cursor": 95,
  "wrapped": false,
  "cycle_complete": false
}
```

The real response contains up to 24 track objects. The example is abbreviated.

### 2.3 Cursor algorithm — follow exactly

The server walks the existing track IDs in ascending order after the cursor. When it reaches the end, it wraps once and continues from the lowest IDs strictly below `start_id`. It never returns the starting ID a second time in the same cycle.

After every non-empty batch:
1. Save the response's `cursor`, `wrapped`, and `start_id` before changing the returned track order.
2. Shuffle the tracks locally within this batch, then append them to the native queue. Never shuffle across batches or derive the cursor from the locally shuffled order.
3. Do not reset the cursor because the WebView reconnects.
4. Do not request a batch concurrently with another batch request for the same session.

The final non-empty batch may have fewer than 24 items. The server signals the end with `cycle_complete=true` on the subsequent empty batch response. When that happens, start a new cycle using `mode=random`, passing the last played track as `avoid`. Do not repeatedly call the exhausted old cursor.

No large list of every played ID is required: the cursor traversal guarantees one pass through the catalogue per cycle as long as the catalogue is not being heavily modified during that cycle. Keep a small recent-ID set locally as an extra duplicate guard, not as the primary traversal mechanism.

### 2.4 Errors and maintenance

- Treat non-2xx responses as failed batch requests; do not clear the existing queue.
- HTTP 503 with JSON `maintenance: true` means maintenance mode. Keep already queued audio playable, back off, and retry later.
- Handle empty `tracks` safely (the catalogue may be empty).
- Use a bounded timeout and a single in-flight request.
- Never block the playback thread or the Media3 player thread with network I/O.
- Retry transient network errors with bounded exponential backoff. Do not spin or continuously poll.
- If a batch request fails while there are queued tracks, continue playback through those tracks and retry before the queue is exhausted.

## 3. Website-to-Android bridge changes already made

The bridge envelope remains `contract: "rivune.playback"`, `version: 1`. Existing message types remain compatible.

### 3.1 `playTrack` now includes a shuffle cursor seed

When shuffle is enabled, website sends:

```json
{
  "contract": "rivune.playback",
  "version": 1,
  "type": "playTrack",
  "payload": {
    "track": {
      "id": 71,
      "title": "Example track",
      "artist": "Example artist",
      "stream_url": "stream.php?id=71"
    },
    "queueTrackIds": [71],
    "currentIndex": 0,
    "shuffleSession": {
      "enabled": true,
      "start_id": 71,
      "cursor": 71,
      "wrapped": false
    }
  }
}
```

When shuffle is disabled, `shuffleSession.enabled` is false.

**Important:** In native shuffle mode the website intentionally sends only the selected track, not the full library or a locally generated full shuffle queue. Android must initialize its own queue from that selected item and fetch future batches from the server.

For a user-selected track when shuffle is already enabled, the selected track becomes the cycle's starting point: `start_id=cursor=selectedTrack.id`. The subsequent cursor pass will traverse IDs after it and then wrap to IDs below it.

### 3.2 `queueChanged` snapshot includes `shuffleSession`

When shuffle is active, a website state snapshot includes:

```json
{
  "shuffleEnabled": true,
  "repeatMode": "shuffle",
  "shuffleSession": {
    "enabled": true,
    "start_id": 71,
    "cursor": 71,
    "wrapped": false
  }
}
```

Treat this as initial/configuration state from the website. The website currently sends `playTrack` followed by a `queueChanged` snapshot for a new selection; these two messages may contain the same seed. Handle that duplicate idempotently. Once native shuffle has taken ownership, native cursor state is authoritative. Do not reset it on every ordinary UI state update or WebView reconnect.

### 3.3 Native state callback must return metadata for native-fetched tracks

The website cannot display a queue item if Android reports only an ID that the current page has never loaded. Therefore, include a `tracks` array in every state callback that reports a queue, containing metadata for the queue items (at minimum current item and all upcoming items). Example:

```json
{
  "trackId": 71,
  "queueTrackIds": [71, 95, 83],
  "currentIndex": 0,
  "tracks": [
    {
      "id": 71,
      "title": "Example track",
      "artist": "Example artist",
      "album": "",
      "stream_url": "stream.php?id=71",
      "artwork_url": null
    },
    {
      "id": 95,
      "title": "Next track",
      "artist": "Artist",
      "album": "",
      "stream_url": "stream.php?id=95",
      "artwork_url": null
    },
    {
      "id": 83,
      "title": "Later track",
      "artist": "Artist",
      "album": "",
      "stream_url": "stream.php?id=83",
      "artwork_url": null
    }
  ],
  "isPlaying": true,
  "positionMs": 12500,
  "durationMs": 213000,
  "shuffleEnabled": true,
  "repeatMode": "shuffle",
  "volume": 0.8
}
```

The website now caches up to 120 native-provided track metadata objects and uses them to reconstruct its displayed queue. Do not omit the `tracks` array when the queue contains items fetched natively.

Keep the existing fields `trackId`, `queueTrackIds`, `currentIndex`, `isPlaying`, `positionMs`, `durationMs`, `shuffleEnabled`, and `volume`.

## 4. Native queue and prefetch requirements

Recommended initial implementation:

- Keep the currently playing item, a small recently-played history (e.g. 5 items), and up to 24 upcoming items.
- Fetch the next batch when 5 upcoming items remain, not when the queue is already empty.
- Allow only one batch request in flight.
- Append new `MediaItem` objects to the existing ExoPlayer queue using the Media3 append API (e.g. `addMediaItems`); do not call `setMediaItems` to replace the active queue for every batch.
- Preserve the current item, playback position, play/pause state, repeat mode and audio focus while appending.
- If the queue is exhausted and the request is still pending, do not crash or skip to an invalid index. Keep the player in a safe ended/paused state and resume/append when the response arrives.
- On each media transition, update the queue state and trigger prefetch if the threshold is reached.
- Keep network work in a service-owned coroutine/executor. It must not depend on Activity callbacks or a live WebView.
- Use the existing trusted RIVUNE host validation when resolving `stream_url`. Use the same request headers that are required by the hosting environment for stream playback. The shuffle endpoint itself is public and sessionless.
- Do not download audio files as part of shuffle. Only fetch small JSON metadata batches; Media3 streams audio from each track's `stream_url`.

### Queue pruning

Do not allow the Media3 queue to grow without bound. Keep a small number of previous items for Previous behaviour and a bounded upcoming window. When pruning, preserve the current item and adjust the current index naturally through Media3's playlist operations. The cursor, not the in-memory queue length, tracks cycle progress.

### Repeat/shuffle semantics

- Shuffle enabled: native service follows the cursor batches and starts a new random cycle after the current cycle is exhausted.
- Shuffle disabled: retain the existing non-shuffle queue behaviour and website control semantics. If the user exits native shuffle, the website may load the full library at that point to rebuild the ordinary loop queue; the full-library load must not happen merely to start or continue shuffle.
- Do not use Media3's built-in random shuffle order. Keep Media3 shuffle mode disabled and implement shuffle ordering by locally randomizing each fetched batch before appending it. The server cursor must always follow the original API response, not the randomized local order.
- Handle the existing `repeatModeChanged` message (or safely ignore it if `shuffleChanged` plus the `shuffleSession` payload already conveys the state). Do not let the current legacy `shuffleChanged` handler enable Media3's built-in shuffle order for cursor-based shuffle.
- The website's Random button starts a new shuffle session with a random server-selected starting track.
- Tapping a track while shuffle is active starts a new cursor cycle from that selected track.

## 5. WebView lifecycle and reconnect

The service must not require a WebView to continue playback or fetch more tracks.

When the WebView becomes available again:
1. Re-enable native mode after the bridge is ready.
2. Android sends the latest native state through `onNativeStateChanged`.
3. Include the current queue IDs and matching track metadata.
4. Keep the existing native cursor/session unchanged.
5. Do not send a stale website `queueChanged` snapshot that replaces the service-owned queue.

A page reload/recreation is a UI reconnection, not a new playback session. Only an explicit user action that starts a new track or changes shuffle mode should reconfigure the native queue/cursor.

The service should keep its state in memory for the lifetime of playback. If process-death recovery is part of the app's existing design, persist enough state to restore the queue and cursor (`start_id`, `cursor`, `wrapped`, current track ID, position, and shuffle enabled state). Do not persist the entire catalogue.

## 6. Implementation checklist for Android team

- [ ] Add a service-owned shuffle session model: `enabled`, `startId`, `cursor`, `wrapped`, `cycleComplete`.
- [ ] Parse `shuffleSession` from `playTrack` and `queueChanged`.
- [ ] On shuffle start, use the selected item already sent by the website; do not fetch the whole library.
- [ ] Implement native HTTP GET for `api-shuffle.php?mode=batch...`.
- [ ] Append returned items to Media3 without replacing the active queue.
- [ ] Prefetch with at least 5 upcoming items remaining.
- [ ] Start a new random cycle after `cycle_complete=true`, avoiding the last played ID.
- [ ] Keep cursor state when WebView is suspended, destroyed, or recreated.
- [ ] Return `tracks` metadata with `queueTrackIds` in native state callbacks.
- [ ] Ensure the website's stale snapshot cannot overwrite native-owned queue state after reconnect.
- [ ] Test with WebView process destruction while audio is playing, then verify at least two further batch transitions complete.
- [ ] Test a catalogue smaller than 24 tracks, an empty catalogue, maintenance mode, offline recovery, and deleted tracks during a cycle.

## 7. Acceptance tests

1. Start Random in the Android app. Only one selected track should be sent by the website; no full-library API pagination should occur.
2. Let the WebView become inactive or destroy its renderer while a track is playing. Media3 must continue and the service must fetch batches independently.
3. Continue playback past the original queue and through at least two fetched batches with no manual WebView interaction.
4. Verify no duplicate track IDs within a shuffle cycle when the catalogue is unchanged.
5. Verify a new cycle starts only after the previous cursor reports completion, and it does not immediately repeat the last track.
6. Reopen/reload the website while native playback is active. The website UI must show the correct current track, progress, shuffle state and queue without resetting playback.
7. Verify normal browser playback and browser shuffle still work without Android.
8. Verify the app does not fetch or buffer audio files in advance; only JSON metadata is prefetched.

## 8. Files changed on the website side

- `assets/js/app.js`
  - Native shuffle no longer calls `ensureFullLibrary()` or creates a full in-memory shuffle queue.
  - Native `playTrack` sends a one-track initial queue and a cursor seed.
  - Native Random uses the server's `mode=random` endpoint.
  - Shuffle cursor state is included in snapshots.
  - Native state callback accepts and caches metadata for service-fetched queue tracks.
- `lib/bootstrap.php`
  - `api-shuffle.php` is now treated as a stateless public endpoint, avoiding PHP session startup/locking for background batch requests.
- `api-shuffle.php`
  - Existing random/batch endpoint is reused; its request/response contract is documented above. No database schema change was made.

The Android implementation shipped as a separate change in the `Rivune` repository (`ShuffleCoordinator`, `PlaybackService`, `NativePlaybackBridge`). Section 6 is kept as the acceptance checklist; it still needs an on-device pass (see the Android change notes).
