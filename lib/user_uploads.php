<?php
declare(strict_types=1);

/** Listener uploads: songs added by signed-in listeners join the public library at once. */

const RIVUNE_LISTENER_MAX_TRACKS = 20;
const RIVUNE_LISTENER_MAX_FILE_BYTES = 15 * 1024 * 1024;
const RIVUNE_LISTENER_MAX_PER_HOUR = 10;
/** One upload (selection) is at most 5 songs and 25 MB together; each song is still capped at 15 MB. */
const RIVUNE_LISTENER_MAX_FILES = 5;
const RIVUNE_LISTENER_MAX_BATCH_BYTES = 25 * 1024 * 1024;
/** Library-wide ceiling on songs added by listeners, so many accounts cannot fill the hosting disk. */
const RIVUNE_LISTENER_GLOBAL_MAX_TRACKS = 600;

/** Add the owner column to tracks (additive; existing rows keep NULL = added by the admin). */
function rivune_uploads_ensure(PDO $pdo): void {
  static $done = false;
  if ($done) return;
  $done = true;
  if (!$pdo->query("SHOW COLUMNS FROM tracks LIKE 'owner_user_id'")->fetch(PDO::FETCH_ASSOC)) {
    $pdo->exec("ALTER TABLE tracks ADD COLUMN owner_user_id BIGINT UNSIGNED NULL DEFAULT NULL");
  }
  if (!$pdo->query("SHOW INDEX FROM tracks WHERE Key_name = 'idx_tracks_owner'")->fetch(PDO::FETCH_ASSOC)) {
    $pdo->exec("CREATE INDEX idx_tracks_owner ON tracks (owner_user_id, id)");
  }
}

/** Per-file limit: 15 MB, or less when the host's PHP limits are lower. */
function rivune_listener_upload_limits(): array {
  require_once __DIR__ . '/upload_limits.php';
  $maxFile = RIVUNE_LISTENER_MAX_FILE_BYTES;
  $phpFile = rivune_ini_size_bytes(ini_get('upload_max_filesize'));
  if ($phpFile > 0) $maxFile = min($maxFile, $phpFile);
  $phpPost = rivune_ini_size_bytes(ini_get('post_max_size'));
  if ($phpPost > 0) $maxFile = min($maxFile, max(0, $phpPost - 512 * 1024));
  $maxBatch = RIVUNE_LISTENER_MAX_BATCH_BYTES;
  if ($phpPost > 0) $maxBatch = min($maxBatch, max(0, $phpPost - 512 * 1024));
  return [
    'max_tracks' => RIVUNE_LISTENER_MAX_TRACKS,
    'max_file_bytes' => $maxFile,
    'max_batch_bytes' => $maxBatch,
    'max_files' => RIVUNE_LISTENER_MAX_FILES,
    'max_per_hour' => RIVUNE_LISTENER_MAX_PER_HOUR
  ];
}

function rivune_listener_track_count(PDO $pdo, int $userId): int {
  $stmt = $pdo->prepare('SELECT COUNT(*) FROM tracks WHERE owner_user_id = ?');
  $stmt->execute([$userId]);
  return (int)$stmt->fetchColumn();
}

function rivune_listener_global_count(PDO $pdo): int {
  return (int)$pdo->query('SELECT COUNT(*) FROM tracks WHERE owner_user_id IS NOT NULL')->fetchColumn();
}

function rivune_listener_recent_uploads(PDO $pdo, int $userId): int {
  $stmt = $pdo->prepare('SELECT COUNT(*) FROM tracks WHERE owner_user_id = ? AND created_at > (NOW() - INTERVAL 1 HOUR)');
  $stmt->execute([$userId]);
  return (int)$stmt->fetchColumn();
}

/** True when the file starts with a valid ID3 tag (optional) followed by an MPEG audio frame. */
function rivune_is_valid_mp3(string $path): bool {
  $fp = @fopen($path, 'rb');
  if (!$fp) return false;
  $header = fread($fp, 10);
  if ($header === false) { fclose($fp); return false; }
  if (strlen($header) >= 3 && substr($header, 0, 3) === 'ID3') {
    if (strlen($header) !== 10 || !in_array(ord($header[3]), [2, 3, 4], true)) { fclose($fp); return false; }
    $tagSize = 0;
    for ($i = 6; $i < 10; $i++) {
      $byte = ord($header[$i]);
      if (($byte & 0x80) !== 0) { fclose($fp); return false; }
      $tagSize = ($tagSize << 7) | $byte;
    }
    if (fseek($fp, 10 + $tagSize, SEEK_SET) !== 0) { fclose($fp); return false; }
  } else { rewind($fp); }
  $data = fread($fp, 1048576);
  fclose($fp);
  if ($data === false || strlen($data) < 4) return false;
  for ($i = 0, $n = strlen($data) - 3; $i <= $n; $i++) {
    $b1 = ord($data[$i]); $b2 = ord($data[$i + 1]); $b3 = ord($data[$i + 2]);
    if ($b1 !== 0xFF || ($b2 & 0xE0) !== 0xE0) continue;
    $version = ($b2 >> 3) & 3; $layer = ($b2 >> 1) & 3;
    $bitrate = ($b3 >> 4) & 15; $sampleRate = ($b3 >> 2) & 3;
    if ($version !== 1 && $layer !== 0 && $bitrate !== 0 && $bitrate !== 15 && $sampleRate !== 3) return true;
  }
  return false;
}

/** Remove a track's audio file, cover art and row. Plays cascade with the row. */
function rivune_delete_track_files(PDO $pdo, int $trackId, string $storedName): void {
  $root = dirname(__DIR__);
  if (preg_match('/\A[a-f0-9]{40}\.mp3\z/i', $storedName)) {
    $path = $root . '/storage/music/' . $storedName;
    if (is_file($path) && !is_link($path)) @unlink($path);
  }
  foreach (['webp', 'jpg', 'png'] as $extension) {
    $art = $root . '/storage/artwork/' . $trackId . '.' . $extension;
    if (is_file($art) && !is_link($art)) @unlink($art);
  }
  require_once __DIR__ . '/artwork_public.php';
  rivune_artwork_public_purge($trackId);
  $pdo->prepare('DELETE FROM tracks WHERE id = ?')->execute([$trackId]);
}
