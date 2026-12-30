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
  // Existing installs: the editor/view mode column (default view, so nothing becomes editable by accident).
  try { $pdo->exec("ALTER TABLE playlist_shares ADD COLUMN IF NOT EXISTS access VARCHAR(8) NOT NULL DEFAULT 'view'"); } catch (Throwable $e) {}
  // Someone who added a shared playlist follows the owner's playlist: no copy is made, the owner's
  // list is always what they see. Deleting the playlist or the user removes the rows.
  $pdo->exec("CREATE TABLE IF NOT EXISTS playlist_followers (
    user_id BIGINT UNSIGNED NOT NULL,
    playlist_id BIGINT UNSIGNED NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, playlist_id),
    INDEX idx_followers_playlist (playlist_id),
    CONSTRAINT fk_followers_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_followers_playlist FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE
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
// 'view' or 'edit' for a shared playlist; null when it is not shared.
function playlist_access(PDO $pdo, int $playlistId): ?string {
  $stmt = $pdo->prepare('SELECT access FROM playlist_shares WHERE playlist_id=? LIMIT 1');
  $stmt->execute([$playlistId]);
  $value = $stmt->fetchColumn();
  if ($value === false) return null;
  return $value === 'edit' ? 'edit' : 'view';
}
try {
  playlist_tables($pdo);
  $user = rivune_current_user($pdo);
  if (!$user) playlist_reply(['ok'=>false,'error'=>'Sign in to use playlists.'], 401);
  $userId = (int)$user['id'];
  $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
  $action = (string)($_GET['action'] ?? '');
  if ($method === 'GET' && $action === 'list') {
    $listSql = "SELECT p.id,p.name,p.created_at,p.updated_at,COUNT(pt.id) AS track_count,
      (SELECT t.title FROM playlist_tracks ptx JOIN tracks t ON t.id=ptx.track_id WHERE ptx.playlist_id=p.id ORDER BY ptx.position,ptx.id LIMIT 1) AS first_title,
      (SELECT ptx.track_id FROM playlist_tracks ptx WHERE ptx.playlist_id=p.id ORDER BY ptx.position,ptx.id LIMIT 1) AS first_track_id";
    $stmt = $pdo->prepare($listSql . "
      FROM playlists p LEFT JOIN playlist_tracks pt ON pt.playlist_id=p.id
      WHERE p.user_id=? GROUP BY p.id ORDER BY p.updated_at DESC,p.id DESC");
    $stmt->execute([$userId]);
    $rows = $stmt->fetchAll();
    // Playlists other people shared with this user: read-only, always the owner's current list.
    $followed = $pdo->prepare($listSql . ",u.display_name AS owner_name,(SELECT ps.access FROM playlist_shares ps WHERE ps.playlist_id=p.id LIMIT 1) AS access
      FROM playlist_followers pf JOIN playlists p ON p.id=pf.playlist_id JOIN users u ON u.id=p.user_id
      LEFT JOIN playlist_tracks pt ON pt.playlist_id=p.id
      WHERE pf.user_id=? GROUP BY p.id,u.display_name");
    $followed->execute([$userId]);
    $sharedRows = $followed->fetchAll();
    foreach ($rows as &$row) $row['shared'] = false;
    unset($row);
    foreach ($sharedRows as &$row) {
      $row['shared'] = true;
      $row['owner_name'] = trim((string)($row['owner_name'] ?? '')) ?: 'Someone';
      $row['access'] = $row['access'] === 'edit' ? 'edit' : 'view';
      $row['can_edit'] = $row['access'] === 'edit';
    }
    unset($row);
    $rows = array_merge($rows, $sharedRows);
    usort($rows, static fn($a, $b) => strcmp((string)$b['updated_at'], (string)$a['updated_at']) ?: ((int)$b['id'] <=> (int)$a['id']));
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
    $isShared = false;
    if (!$playlist) {
      // Not the owner: allowed only if this user added the owner's shared playlist.
      $find = $pdo->prepare('SELECT p.id,p.name,p.created_at,p.updated_at,u.display_name AS owner_name
        FROM playlist_followers pf JOIN playlists p ON p.id=pf.playlist_id JOIN users u ON u.id=p.user_id
        WHERE pf.user_id=? AND p.id=? LIMIT 1');
      $find->execute([$userId,$id]);
      $playlist = $find->fetch();
      if (!$playlist) playlist_reply(['ok'=>false,'error'=>'Playlist not found.'], 404);
      $isShared = true;
      $playlist['owner_name'] = trim((string)($playlist['owner_name'] ?? '')) ?: 'Someone';
    }
    $playlist['shared'] = $isShared;
    $playlist['access'] = playlist_access($pdo, (int)$playlist['id']); // null when not shared
    $playlist['can_edit'] = $isShared && $playlist['access'] === 'edit';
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
    // The owner and the people following the playlist both get the link, so a follower can share it too.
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
  if ($action === 'follow' || $action === 'import') { // "import" kept for older cached pages
    $token = (string)($input['token'] ?? '');
    if (preg_match('/\A[0-9a-f]{32}\z/', $token) !== 1) playlist_reply(['ok'=>false,'error'=>'This share link is not valid.'], 400);
    $importLimit = rivune_rate_limit($pdo, 'playlist-import', 30, 3600, 'user:' . $userId);
    if (!$importLimit['allowed']) rivune_rate_limit_reject($importLimit, 'You are adding playlists too quickly. Please try again later.');
    $source = $pdo->prepare('SELECT p.id,p.name,p.user_id FROM playlist_shares ps JOIN playlists p ON p.id=ps.playlist_id WHERE ps.token=? LIMIT 1');
    $source->execute([$token]);
    $found = $source->fetch();
    if (!$found) playlist_reply(['ok'=>false,'error'=>'This shared playlist is no longer available.'], 404);
    if ((int)$found['user_id'] === $userId) playlist_reply(['ok'=>false,'error'=>'This is your own playlist.'], 422);
    $count = $pdo->prepare('SELECT COUNT(*) FROM playlist_followers WHERE user_id=?');
    $count->execute([$userId]);
    $already = $pdo->prepare('SELECT 1 FROM playlist_followers WHERE user_id=? AND playlist_id=? LIMIT 1');
    $already->execute([$userId,(int)$found['id']]);
    $alreadyAdded = (bool)$already->fetchColumn();
    if (!$alreadyAdded && (int)$count->fetchColumn() >= 100) playlist_reply(['ok'=>false,'error'=>'You have reached the limit of 100 shared playlists.'], 422);
    if (!$alreadyAdded) $pdo->prepare('INSERT IGNORE INTO playlist_followers (user_id,playlist_id) VALUES (?,?)')->execute([$userId,(int)$found['id']]);
    $tracksCount = $pdo->prepare('SELECT COUNT(*) FROM playlist_tracks WHERE playlist_id=?');
    $tracksCount->execute([(int)$found['id']]);
    playlist_reply(['ok'=>true,'already'=>$alreadyAdded,'playlist'=>['id'=>(int)$found['id'],'name'=>(string)$found['name'],'track_count'=>(int)$tracksCount->fetchColumn(),'shared'=>true]]);
  }
  if (!$playlistId || $playlistId < 1) playlist_reply(['ok'=>false,'error'=>'Invalid playlist.'], 400);
  $owner = $pdo->prepare('SELECT id FROM playlists WHERE id=? AND user_id=? LIMIT 1');
  $owner->execute([$playlistId,$userId]);
  $isOwner = (bool)$owner->fetchColumn();
  if (!$isOwner) {
    // A playlist someone else shared: a follower can always remove it from their own list, and can
    // add or remove songs only when the owner has set it to Editor.
    $follow = $pdo->prepare('SELECT 1 FROM playlist_followers WHERE user_id=? AND playlist_id=? LIMIT 1');
    $follow->execute([$userId,$playlistId]);
    if ($follow->fetchColumn()) {
      if ($action === 'delete' || $action === 'unfollow') {
        $pdo->prepare('DELETE FROM playlist_followers WHERE user_id=? AND playlist_id=?')->execute([$userId,$playlistId]);
        playlist_reply(['ok'=>true]);
      }
      if (!in_array($action, ['add','remove'], true)) playlist_reply(['ok'=>false,'error'=>'Only the owner can change this playlist.'], 403);
      if (playlist_access($pdo,$playlistId) !== 'edit') playlist_reply(['ok'=>false,'error'=>'This playlist is View only. Its owner has not allowed changes.'], 403);
    } else {
      playlist_reply(['ok'=>false,'error'=>'Playlist not found.'], 404);
    }
  }
  // Everything except adding and removing songs belongs to the owner.
  if (!$isOwner && !in_array($action, ['add','remove'], true)) playlist_reply(['ok'=>false,'error'=>'Only the owner can change this playlist.'], 403);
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
    playlist_reply(['ok'=>true,'token'=>(string)$token,'access'=>playlist_access($pdo,$playlistId)]);
  }
  if ($action === 'set_access') {
    $mode = (string)($input['access'] ?? '');
    if (!in_array($mode, ['view','edit'], true)) playlist_reply(['ok'=>false,'error'=>'Choose View only or Editor.'], 400);
    $update = $pdo->prepare('UPDATE playlist_shares SET access=? WHERE playlist_id=?');
    $update->execute([$mode,$playlistId]);
    if (!playlist_access($pdo,$playlistId)) playlist_reply(['ok'=>false,'error'=>'Share this playlist first.'], 404);
    playlist_reply(['ok'=>true,'access'=>$mode]);
  }
  if ($action === 'unshare') {
    // Stopping sharing also ends access for everyone who had added the playlist.
    $pdo->beginTransaction();
    try {
      $pdo->prepare('DELETE FROM playlist_shares WHERE playlist_id=?')->execute([$playlistId]);
      $pdo->prepare('DELETE FROM playlist_followers WHERE playlist_id=?')->execute([$playlistId]);
      $pdo->commit();
    } catch (Throwable $e) { if ($pdo->inTransaction()) $pdo->rollBack(); throw $e; }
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
