<?php
declare(strict_types=1);
require __DIR__ . '/lib/bootstrap.php';
require_once __DIR__ . '/lib/user_auth.php';
require_once __DIR__ . '/lib/user_uploads.php';
require_once __DIR__ . '/lib/track_processing.php';
require_once __DIR__ . '/lib/mp3_artwork.php';
require_once __DIR__ . '/lib/artwork_public.php';
require_once __DIR__ . '/lib/rate_limit.php';

// Listener uploads: signed-in listeners add MP3s to the public library, up to a per-person quota.
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, private, max-age=0');
header('Vary: Cookie');
header('X-Content-Type-Options: nosniff');
@ini_set('display_errors', '0');
@set_time_limit(120);
ignore_user_abort(true);

function upload_reply(array $data, int $status = 200) {
  http_response_code($status);
  echo json_encode($data, JSON_INVALID_UTF8_SUBSTITUTE | JSON_UNESCAPED_SLASHES);
  exit;
}
function upload_mb(int $bytes): string { return rtrim(rtrim(number_format($bytes / 1048576, 1), '0'), '.'); }
function upload_track_payload(array $row): array {
  $id = (int)$row['id'];
  return ['id' => $id, 'title' => (string)$row['title'], 'artist' => (string)$row['artist'], 'album' => (string)$row['album'], 'artwork_url' => rivune_artwork_url($id)];
}

if (!isset($pdo)) upload_reply(['ok' => false, 'error' => 'RIVUNE is not installed.'], 503);
$isPost = ($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST';
$action = (string)($_GET['action'] ?? ($isPost ? 'upload' : 'mine'));
$limits = rivune_listener_upload_limits();

if ($isPost) {
  // PHP empties $_FILES/$_POST when post_max_size is exceeded; say so clearly.
  $contentLength = (int)($_SERVER['CONTENT_LENGTH'] ?? 0);
  if ($contentLength > $limits['max_file_bytes'] + 512 * 1024) {
    upload_reply(['ok' => false, 'error' => 'That file is too big. The limit is ' . upload_mb($limits['max_file_bytes']) . ' MB per song.'], 413);
  }
  $originError = rivune_same_origin_post_error();
  if ($originError !== null) upload_reply(['ok' => false, 'error' => $originError], 400);
}

$user = rivune_current_user($pdo);
if ($user === null) upload_reply(['ok' => false, 'error' => 'Log in to upload music.', 'login' => true], 401);
$userId = (int)$user['id'];

try {
  if ($isPost && in_array($action, ['upload','delete'], true)) {
    $maximum = $action === 'upload' ? 15 : 30;
    $limitState = rivune_rate_limit($pdo, 'listener-' . $action, $maximum, 3600, 'user:' . $userId);
    if (!$limitState['allowed']) rivune_rate_limit_reject($limitState, $action === 'upload' ? 'Upload requests are temporarily limited. Please try again later.' : 'Too many delete requests. Please wait before trying again.');
  } elseif ($isPost && $action === 'process') {
    $limitState = rivune_rate_limit($pdo, 'listener-process', 1000, 3600, 'user:' . $userId);
    if (!$limitState['allowed']) rivune_rate_limit_reject($limitState, 'Too many processing requests. Please wait a moment.');
  } elseif (!$isPost && $action === 'mine') {
    $limitState = rivune_rate_limit($pdo, 'listener-upload-list', 120, 600, 'user:' . $userId);
    if (!$limitState['allowed']) rivune_rate_limit_reject($limitState, 'Too many upload-list requests. Please wait a moment.');
  }
  rivune_uploads_ensure($pdo);

  if ($action === 'process' && $isPost) {
    // Works through this listener's own queued songs, one per request: tags, then cover.
    rivune_processing_ensure_schema($pdo);
    $pdo->prepare("UPDATE track_processing_jobs j JOIN tracks t ON t.id = j.track_id SET j.status = 'pending' WHERE t.owner_user_id = ? AND j.status = 'processing' AND j.updated_at < (NOW() - INTERVAL 10 MINUTE)")->execute([$userId]);
    $next = $pdo->prepare("SELECT j.track_id FROM track_processing_jobs j JOIN tracks t ON t.id = j.track_id WHERE t.owner_user_id = ? AND j.status = 'pending' ORDER BY j.created_at, j.track_id LIMIT 1");
    $next->execute([$userId]);
    $trackId = (int)($next->fetchColumn() ?: 0);
    $progress = false;
    $processed = null;
    if ($trackId > 0) {
      $claim = $pdo->prepare("UPDATE track_processing_jobs SET status = 'processing', attempts = attempts + 1, last_error = NULL WHERE track_id = ? AND status = 'pending'");
      $claim->execute([$trackId]);
      if ($claim->rowCount() === 1) {
        $progress = true;
        try {
          rivune_process_track_job($pdo, $trackId);
        } catch (Throwable $e) {
          error_log('[RIVUNE listener upload] Track #' . $trackId . ' processing failed: ' . $e->getMessage());
          $pdo->prepare("UPDATE track_processing_jobs SET status = 'failed', last_error = ? WHERE track_id = ?")->execute([substr($e->getMessage(), 0, 255), $trackId]);
        }
        $stmt = $pdo->prepare('SELECT id, title, artist, album FROM tracks WHERE id = ?');
        $stmt->execute([$trackId]);
        $row = $stmt->fetch();
        $processed = $row ? upload_track_payload($row) : null;
      }
    }
    $remainingStmt = $pdo->prepare("SELECT COUNT(*) FROM track_processing_jobs j JOIN tracks t ON t.id = j.track_id WHERE t.owner_user_id = ? AND j.status IN ('pending','processing')");
    $remainingStmt->execute([$userId]);
    upload_reply(['ok' => true, 'progress' => $progress, 'processed' => $processed, 'remaining' => (int)$remainingStmt->fetchColumn()]);
  }

  if ($action === 'mine' && !$isPost) {
    $stmt = $pdo->prepare('SELECT id, title, artist, album FROM tracks WHERE owner_user_id = ? ORDER BY id DESC LIMIT 100');
    $stmt->execute([$userId]);
    $tracks = array_map('upload_track_payload', $stmt->fetchAll());
    upload_reply(['ok' => true, 'tracks' => $tracks, 'count' => count($tracks), 'max_tracks' => $limits['max_tracks'], 'max_file_bytes' => $limits['max_file_bytes'], 'max_batch_bytes' => $limits['max_batch_bytes'], 'max_files' => $limits['max_files']]);
  }

  if ($action === 'delete' && $isPost) {
    $input = json_decode((string)file_get_contents('php://input', false, null, 0, 2048), true);
    $trackId = is_array($input) ? (int)($input['id'] ?? 0) : 0;
    if ($trackId < 1) upload_reply(['ok' => false, 'error' => 'Choose a song to remove.'], 400);
    $stmt = $pdo->prepare('SELECT id, stored_name FROM tracks WHERE id = ? AND owner_user_id = ? LIMIT 1');
    $stmt->execute([$trackId, $userId]);
    $row = $stmt->fetch();
    if (!$row) upload_reply(['ok' => false, 'error' => 'That song isn’t in your uploads.'], 404);
    rivune_delete_track_files($pdo, $trackId, (string)$row['stored_name']);
    upload_reply(['ok' => true]);
  }

  if ($action === 'upload' && $isPost) {
    if (($_POST['rights'] ?? '') !== '1') upload_reply(['ok' => false, 'error' => 'Confirm that you have the right to share this music.'], 400);
    $file = $_FILES['mp3'] ?? null;
    if (!is_array($file) || is_array($file['name'] ?? null)) upload_reply(['ok' => false, 'error' => 'Choose an MP3 file.'], 400);
    $code = (int)($file['error'] ?? UPLOAD_ERR_NO_FILE);
    if ($code === UPLOAD_ERR_INI_SIZE || $code === UPLOAD_ERR_FORM_SIZE) upload_reply(['ok' => false, 'error' => 'That file is too big. The limit is ' . upload_mb($limits['max_file_bytes']) . ' MB per song.'], 413);
    if ($code !== UPLOAD_ERR_OK) upload_reply(['ok' => false, 'error' => 'The upload didn’t finish. Try again.'], 400);

    $name = rivune_utf8_clean(basename((string)$file['name']));
    $tmp = (string)$file['tmp_name'];
    $size = (int)$file['size'];
    if (!is_uploaded_file($tmp) || $size < 1) upload_reply(['ok' => false, 'error' => 'That file is empty.'], 400);
    if ($size > $limits['max_file_bytes']) upload_reply(['ok' => false, 'error' => 'That file is too big. The limit is ' . upload_mb($limits['max_file_bytes']) . ' MB per song.'], 413);
    if (strtolower(pathinfo($name, PATHINFO_EXTENSION)) !== 'mp3' || !rivune_is_valid_mp3($tmp)) upload_reply(['ok' => false, 'error' => 'Only MP3 files can be uploaded.'], 415);

    if (rivune_listener_track_count($pdo, $userId) >= $limits['max_tracks']) {
      upload_reply(['ok' => false, 'error' => 'You’ve reached the limit of ' . $limits['max_tracks'] . ' songs. Remove one to add another.', 'full' => true], 403);
    }
    if (rivune_listener_global_count($pdo) >= RIVUNE_LISTENER_GLOBAL_MAX_TRACKS) {
      upload_reply(['ok' => false, 'error' => 'Community uploads are paused because the library is full right now.'], 503);
    }
    $ipLimit = rivune_rate_limit($pdo, 'listener-upload-ip', 20, 3600);
    if (!$ipLimit['allowed']) rivune_rate_limit_reject($ipLimit, 'Too many uploads from this network. Please try again later.');
    if (rivune_listener_recent_uploads($pdo, $userId) >= $limits['max_per_hour']) {
      upload_reply(['ok' => false, 'error' => 'You’ve uploaded a lot in the last hour. Try again a little later.'], 429);
    }

    $hash = hash_file('sha256', $tmp);
    if ($hash === false) upload_reply(['ok' => false, 'error' => 'That file couldn’t be read.'], 400);
    $dir = __DIR__ . '/storage/music';
    if (!is_dir($dir) && !@mkdir($dir, 0750, true) && !is_dir($dir)) upload_reply(['ok' => false, 'error' => 'Music storage isn’t available right now.'], 500);

    $lockName = 'rivune_upload_' . substr($hash, 0, 50);
    $lock = $pdo->prepare('SELECT GET_LOCK(?, 5)');
    $lock->execute([$lockName]);
    if ((int)$lock->fetchColumn() !== 1) upload_reply(['ok' => false, 'error' => 'Busy right now. Try again in a moment.'], 503);
    $stored = '';
    try {
      $dupe = $pdo->prepare('SELECT id FROM tracks WHERE file_hash = ? LIMIT 1');
      $dupe->execute([$hash]);
      if ($dupe->fetch()) upload_reply(['ok' => false, 'duplicate' => true, 'error' => 'That song is already in the library.'], 409);

      $stored = bin2hex(random_bytes(20)) . '.mp3';
      if (!move_uploaded_file($tmp, $dir . '/' . $stored)) upload_reply(['ok' => false, 'error' => 'The song couldn’t be saved. Try again.'], 500);
      try {
        $insert = $pdo->prepare('INSERT INTO tracks (title, artist, album, original_name, stored_name, file_hash, owner_user_id) VALUES (?, ?, ?, ?, ?, ?, ?)');
        $insert->execute([rivune_utf8_truncate(rivune_normalize_track_title(pathinfo($name, PATHINFO_FILENAME)), 190), 'Unknown artist', 'Unknown album', rivune_utf8_truncate($name, 255), $stored, $hash, $userId]);
      } catch (Throwable $e) {
        @unlink($dir . '/' . $stored);
        throw $e;
      }
      $trackId = (int)$pdo->lastInsertId();
    } finally {
      try { $pdo->prepare('SELECT RELEASE_LOCK(?)')->execute([$lockName]); } catch (Throwable $ignored) {}
    }

    // Tags and cover are read in the background (action=process), like the admin uploads, so the reply
    // comes straight after the file is saved.
    try {
      rivune_processing_ensure_schema($pdo);
      $pdo->prepare("INSERT INTO track_processing_jobs(track_id,status) VALUES(?,'pending')")->execute([$trackId]);
    } catch (Throwable $e) { error_log('[RIVUNE listener upload] could not queue processing for #' . $trackId . ': ' . $e->getMessage()); }

    $stmt = $pdo->prepare('SELECT id, title, artist, album FROM tracks WHERE id = ?');
    $stmt->execute([$trackId]);
    upload_reply(['ok' => true, 'track' => upload_track_payload($stmt->fetch()), 'count' => rivune_listener_track_count($pdo, $userId), 'max_tracks' => $limits['max_tracks']]);
  }

  upload_reply(['ok' => false, 'error' => 'Unknown request.'], 404);
} catch (Throwable $e) {
  error_log('[RIVUNE listener upload] ' . $e->getMessage());
  upload_reply(['ok' => false, 'error' => 'The upload couldn’t be completed. Try again.'], 500);
}
