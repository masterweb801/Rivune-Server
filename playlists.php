<?php
declare(strict_types=1);
require __DIR__ . '/lib/bootstrap.php';
require __DIR__ . '/lib/user_auth.php';
require_once __DIR__ . '/lib/artwork_public.php';
require_once __DIR__ . '/lib/rate_limit.php';

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, private, max-age=0');
header('Vary: Cookie');

function playlist_reply(array $data, int $status = 200): void {
  http_response_code($status);
  echo json_encode($data, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
  exit;
}
function playlist_tables(PDO $pdo): void {
  static $ready = false;
  if ($ready) return;
  rivune_users_ensure($pdo);
  $pdo->exec("CREATE TABLE IF NOT EXISTS playlists (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT UNSIGNED NOT NULL,
    name VARCHAR(80) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_playlists_owner_updated (user_id, updated_at),
    CONSTRAINT fk_playlists_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
  $pdo->exec("CREATE TABLE IF NOT EXISTS playlist_tracks (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    playlist_id BIGINT UNSIGNED NOT NULL,
    track_id BIGINT UNSIGNED NOT NULL,
    position INT UNSIGNED NOT NULL DEFAULT 0,
    added_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uniq_playlist_track (playlist_id, track_id),
    INDEX idx_playlist_order (playlist_id, position, id),
    CONSTRAINT fk_playlist_tracks_playlist FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE,
    CONSTRAINT fk_playlist_tracks_track FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
  $pdo->exec("CREATE TABLE IF NOT EXISTS playlist_shares (
    playlist_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
    token CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uniq_playlist_share_token (token),
    CONSTRAINT fk_playlist_shares_playlist FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
  $ready = true;
}
function playlist_name($value): string {
  if (!is_string($value)) return '';
  $name = trim(preg_replace('/\s+/u', ' ', $value) ?? '');
  if (function_exists('mb_strlen')) {
    if (mb_strlen($name, 'UTF-8') > 80) return '';
  } elseif (strlen($name) > 80) return '';
  return $name;
}
try {
  playlist_tables($pdo);
  $user = rivune_current_user($pdo);
  if (!$user) playlist_reply(['ok'=>false,'error'=>'Sign in to use playlists.'], 401);
  $userId = (int)$user['id'];
  $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
  $action = (string)($_GET['action'] ?? '');
  if ($method === 'GET' && $action === 'list') {
    $stmt = $pdo->prepare("SELECT p.id,p.name,p.created_at,p.updated_at,COUNT(pt.id) AS track_count,
      (SELECT t.title FROM playlist_tracks ptx JOIN tracks t ON t.id=ptx.track_id WHERE ptx.playlist_id=p.id ORDER BY ptx.position,ptx.id LIMIT 1) AS first_title,
      (SELECT ptx.track_id FROM playlist_tracks ptx WHERE ptx.playlist_id=p.id ORDER BY ptx.position,ptx.id LIMIT 1) AS first_track_id
      FROM playlists p LEFT JOIN playlist_tracks pt ON pt.playlist_id=p.id
      WHERE p.user_id=? GROUP BY p.id ORDER BY p.updated_at DESC,p.id DESC");
    $stmt->execute([$userId]);
    $rows = $stmt->fetchAll();
    foreach ($rows as &$row) {
      $row['id'] = (int)$row['id'];
      $row['track_count'] = (int)$row['track_count'];
      $row['artwork_url'] = $row['first_track_id'] ? rivune_artwork_url((int)$row['first_track_id']) : '';
      unset($row['first_track_id']);
    }
    unset($row);
    playlist_reply(['ok'=>true,'playlists'=>$rows]);
  }
  if ($method === 'GET' && $action === 'get') {
    $id = filter_var($_GET['id'] ?? null, FILTER_VALIDATE_INT);
    if (!$id || $id < 1) playlist_reply(['ok'=>false,'error'=>'Invalid playlist.'], 400);
    $find = $pdo->prepare('SELECT id,name,created_at,updated_at FROM playlists WHERE id=? AND user_id=? LIMIT 1');
    $find->execute([$id,$userId]);
    $playlist = $find->fetch();
    if (!$playlist) playlist_reply(['ok'=>false,'error'=>'Playlist not found.'], 404);
    $stmt = $pdo->prepare("SELECT t.id,t.title,t.artist,t.album,t.created_at,pt.position
      FROM playlist_tracks pt JOIN tracks t ON t.id=pt.track_id
      WHERE pt.playlist_id=? ORDER BY pt.position ASC,pt.id ASC");
    $stmt->execute([$id]);
    $tracks = $stmt->fetchAll();
    foreach ($tracks as &$track) {
      $track['id'] = (int)$track['id'];
      $track['position'] = (int)$track['position'];
      $track['stream_url'] = 'stream.php?id='.(int)$track['id'];
      $track['artwork_url'] = rivune_artwork_url((int)$track['id']);
      $track['artwork_media_url'] = rivune_artwork_media_url((int)$track['id']);
    }
    unset($track);
    $shareStmt = $pdo->prepare('SELECT token FROM playlist_shares WHERE playlist_id=? LIMIT 1');
    $shareStmt->execute([$id]);
    $playlist['share_token'] = $shareStmt->fetchColumn() ?: null;
    playlist_reply(['ok'=>true,'playlist'=>$playlist,'tracks'=>$tracks]);
  }
  if ($method !== 'POST') playlist_reply(['ok'=>false,'error'=>'Unknown request.'], 404);
  $originError = rivune_same_origin_post_error();
  if ($originError !== null) playlist_reply(['ok'=>false,'error'=>$originError], 400);
  $limitState = rivune_rate_limit($pdo, 'playlist-write', 60, 60, 'user:' . $userId);
  if (!$limitState['allowed']) rivune_rate_limit_reject($limitState, 'Playlist changes are happening too quickly. Please wait a moment.');
  $input = json_decode((string)file_get_contents('php://input', false, null, 0, 16384), true);
  if (!is_array($input)) playlist_reply(['ok'=>false,'error'=>'Invalid request.'], 400);
  $action = (string)($input['action'] ?? '');
  $playlistId = filter_var($input['playlist_id'] ?? null, FILTER_VALIDATE_INT);
  if ($action === 'create') {
    $name = playlist_name($input['name'] ?? null);
    if ($name === '') playlist_reply(['ok'=>false,'error'=>'Enter a playlist name (up to 80 characters).'], 422);
    $stmt = $pdo->prepare('INSERT INTO playlists (user_id,name) VALUES (?,?)');
    $stmt->execute([$userId,$name]);
    playlist_reply(['ok'=>true,'playlist'=>['id'=>(int)$pdo->lastInsertId(),'name'=>$name,'track_count'=>0]]);
  }
  if ($action === 'import') {
    $token = (string)($input['token'] ?? '');
    if (preg_match('/\A[0-9a-f]{32}\z/', $token) !== 1) playlist_reply(['ok'=>false,'error'=>'This share link is not valid.'], 400);
    $importLimit = rivune_rate_limit($pdo, 'playlist-import', 10, 3600, 'user:' . $userId);
    if (!$importLimit['allowed']) rivune_rate_limit_reject($importLimit, 'You are importing playlists too quickly. Please try again later.');
    $count = $pdo->prepare('SELECT COUNT(*) FROM playlists WHERE user_id=?');
    $count->execute([$userId]);
    if ((int)$count->fetchColumn() >= 100) playlist_reply(['ok'=>false,'error'=>'You have reached the limit of 100 playlists.'], 422);
    $source = $pdo->prepare('SELECT p.id,p.name FROM playlist_shares ps JOIN playlists p ON p.id=ps.playlist_id WHERE ps.token=? LIMIT 1');
    $source->execute([$token]);
    $found = $source->fetch();
    if (!$found) playlist_reply(['ok'=>false,'error'=>'This shared playlist is no longer available.'], 404);
    $pdo->beginTransaction();
    try {
      $pdo->prepare('INSERT INTO playlists (user_id,name) VALUES (?,?)')->execute([$userId, playlist_name($found['name']) ?: 'Shared playlist']);
      $newId = (int)$pdo->lastInsertId();
      $pdo->prepare('INSERT INTO playlist_tracks (playlist_id,track_id,position)
        SELECT ?, track_id, position FROM playlist_tracks WHERE playlist_id=? ORDER BY position, id LIMIT 1000')->execute([$newId,(int)$found['id']]);
      $pdo->commit();
    } catch (Throwable $e) { if ($pdo->inTransaction()) $pdo->rollBack(); throw $e; }
    $tracksCount = $pdo->prepare('SELECT COUNT(*) FROM playlist_tracks WHERE playlist_id=?');
    $tracksCount->execute([$newId]);
    playlist_reply(['ok'=>true,'playlist'=>['id'=>$newId,'name'=>(string)$found['name'],'track_count'=>(int)$tracksCount->fetchColumn()]]);
  }
  if (!$playlistId || $playlistId < 1) playlist_reply(['ok'=>false,'error'=>'Invalid playlist.'], 400);
  $owner = $pdo->prepare('SELECT id FROM playlists WHERE id=? AND user_id=? LIMIT 1');
  $owner->execute([$playlistId,$userId]);
  if (!$owner->fetchColumn()) playlist_reply(['ok'=>false,'error'=>'Playlist not found.'], 404);
  if ($action === 'rename') {
    $name = playlist_name($input['name'] ?? null);
    if ($name === '') playlist_reply(['ok'=>false,'error'=>'Enter a playlist name (up to 80 characters).'], 422);
    $pdo->prepare('UPDATE playlists SET name=? WHERE id=? AND user_id=?')->execute([$name,$playlistId,$userId]);
    playlist_reply(['ok'=>true]);
  }
  if ($action === 'share') {
    $existing = $pdo->prepare('SELECT token FROM playlist_shares WHERE playlist_id=? LIMIT 1');
    $existing->execute([$playlistId]);
    $token = $existing->fetchColumn();
    if (!$token) {
      $token = bin2hex(random_bytes(16));
      $pdo->prepare('INSERT INTO playlist_shares (playlist_id,token) VALUES (?,?)')->execute([$playlistId,$token]);
    }
    playlist_reply(['ok'=>true,'token'=>(string)$token]);
  }
  if ($action === 'unshare') {
    $pdo->prepare('DELETE FROM playlist_shares WHERE playlist_id=?')->execute([$playlistId]);
    playlist_reply(['ok'=>true]);
  }
  if ($action === 'delete') {
    $pdo->prepare('DELETE FROM playlists WHERE id=? AND user_id=?')->execute([$playlistId,$userId]);
    playlist_reply(['ok'=>true]);
  }
  if ($action === 'add') {
    $trackId = filter_var($input['track_id'] ?? null, FILTER_VALIDATE_INT);
    if (!$trackId || $trackId < 1) playlist_reply(['ok'=>false,'error'=>'Invalid song.'], 400);
    $exists = $pdo->prepare('SELECT id FROM tracks WHERE id=? LIMIT 1');
    $exists->execute([$trackId]);
    if (!$exists->fetchColumn()) playlist_reply(['ok'=>false,'error'=>'Song not found.'], 404);
    $pdo->beginTransaction();
    try {
      $duplicate = $pdo->prepare('SELECT id FROM playlist_tracks WHERE playlist_id=? AND track_id=? LIMIT 1');
      $duplicate->execute([$playlistId,$trackId]);
      if (!$duplicate->fetchColumn()) {
        $position = $pdo->prepare('SELECT COALESCE(MAX(position),0)+1 FROM playlist_tracks WHERE playlist_id=?');
        $position->execute([$playlistId]);
        $next = (int)$position->fetchColumn();
        $pdo->prepare('INSERT INTO playlist_tracks (playlist_id,track_id,position) VALUES (?,?,?)')->execute([$playlistId,$trackId,$next]);
        $pdo->prepare('UPDATE playlists SET updated_at=CURRENT_TIMESTAMP WHERE id=?')->execute([$playlistId]);
      }
      $pdo->commit();
    } catch (Throwable $e) { if ($pdo->inTransaction()) $pdo->rollBack(); throw $e; }
    playlist_reply(['ok'=>true]);
  }
  if ($action === 'remove') {
    $trackId = filter_var($input['track_id'] ?? null, FILTER_VALIDATE_INT);
    if (!$trackId || $trackId < 1) playlist_reply(['ok'=>false,'error'=>'Invalid song.'], 400);
    $pdo->prepare('DELETE FROM playlist_tracks WHERE playlist_id=? AND track_id=?')->execute([$playlistId,$trackId]);
    $pdo->prepare('UPDATE playlists SET updated_at=CURRENT_TIMESTAMP WHERE id=?')->execute([$playlistId]);
    playlist_reply(['ok'=>true]);
  }
  playlist_reply(['ok'=>false,'error'=>'Unknown request.'], 404);
} catch (Throwable $e) {
  playlist_reply(['ok'=>false,'error'=>'Playlists are temporarily unavailable. Please try again.'], 500);
}
