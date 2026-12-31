<?php
declare(strict_types=1);
require __DIR__ . '/lib/bootstrap.php';
require __DIR__ . '/lib/user_auth.php';
require_once __DIR__ . '/lib/artwork_public.php';
require_once __DIR__ . '/lib/rate_limit.php';

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, private, max-age=0');
header('Vary: Cookie');

function favorites_reply(array $data, int $status = 200): void {
  http_response_code($status);
  echo json_encode($data, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
  exit;
}
function favorites_table(PDO $pdo): void {
  static $ready = false;
  if ($ready) return;
  rivune_users_ensure($pdo);
  $pdo->exec("CREATE TABLE IF NOT EXISTS user_favorites (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT UNSIGNED NOT NULL,
    track_id BIGINT UNSIGNED NOT NULL,
    added_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uniq_user_favorite (user_id, track_id),
    INDEX idx_user_favorites_order (user_id, added_at, id),
    CONSTRAINT fk_user_favorites_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_user_favorites_track FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
  $ready = true;
}
try {
  favorites_table($pdo);
  $user = rivune_current_user($pdo);
  if (!$user) favorites_reply(['ok'=>false,'error'=>'Sign in to use favorites.'], 401);
  $userId = (int)$user['id'];
  $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
  if ($method === 'GET') {
    $action = (string)($_GET['action'] ?? 'list');
    if ($action === 'ids') {
      // Every favourite id, so the app knows which hearts are on without loading the whole list.
      $stmt = $pdo->prepare('SELECT track_id FROM user_favorites WHERE user_id=?');
      $stmt->execute([$userId]);
      favorites_reply(['ok'=>true,'ids'=>array_map('intval', $stmt->fetchAll(PDO::FETCH_COLUMN))]);
    }
    if ($action !== 'list') favorites_reply(['ok'=>false,'error'=>'Unknown request.'], 404);
    // Pages run newest first. "before" is the "next" cursor of the previous page: "<added_at>|<favorite id>".
    // Without limit/before the whole list is returned, as before.
    $paged = isset($_GET['limit']) || isset($_GET['before']);
    $limit = min(100, max(1, (int)($_GET['limit'] ?? 50)));
    $where = 'uf.user_id=?';
    $params = [$userId];
    if (isset($_GET['before'])) {
      $parts = explode('|', (string)$_GET['before'], 2);
      $beforeAdded = $parts[0];
      $beforeId = (int)($parts[1] ?? 0);
      if (!preg_match('/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/', $beforeAdded) || $beforeId < 1) {
        favorites_reply(['ok'=>false,'error'=>'Invalid page.'], 400);
      }
      $where .= ' AND (uf.added_at < ? OR (uf.added_at = ? AND uf.id < ?))';
      array_push($params, $beforeAdded, $beforeAdded, $beforeId);
    }
    $sql = "SELECT t.id,t.title,t.artist,t.album,t.created_at,uf.added_at,uf.id AS favorite_id
      FROM user_favorites uf JOIN tracks t ON t.id=uf.track_id
      WHERE $where ORDER BY uf.added_at DESC,uf.id DESC";
    if ($paged) $sql .= ' LIMIT ' . ($limit + 1); // one extra row tells whether another page exists
    $stmt = $pdo->prepare($sql);
    $stmt->execute($params);
    $rows = $stmt->fetchAll();
    $hasMore = $paged && count($rows) > $limit;
    if ($hasMore) $rows = array_slice($rows, 0, $limit);
    $next = '';
    if ($hasMore) {
      $last = $rows[count($rows) - 1];
      $next = $last['added_at'] . '|' . (int)$last['favorite_id'];
    }
    $tracks = $rows;
    foreach ($tracks as &$track) {
      $track['id'] = (int)$track['id'];
      unset($track['favorite_id']);
      $track['stream_url'] = 'stream.php?id='.(int)$track['id'];
      $track['artwork_url'] = rivune_artwork_url((int)$track['id']);
      $track['artwork_media_url'] = rivune_artwork_media_url((int)$track['id']);
    }
    unset($track);
    favorites_reply(['ok'=>true,'tracks'=>$tracks,'has_more'=>$hasMore,'next'=>$next]);
  }
  if ($method !== 'POST') favorites_reply(['ok'=>false,'error'=>'Unknown request.'], 404);
  $originError = rivune_same_origin_post_error();
  if ($originError !== null) favorites_reply(['ok'=>false,'error'=>$originError], 400);
  $limitState = rivune_rate_limit($pdo, 'favorites-write', 120, 60, 'user:' . $userId);
  if (!$limitState['allowed']) rivune_rate_limit_reject($limitState, 'You are changing favorites too quickly. Please wait a moment.');
  $input = json_decode((string)file_get_contents('php://input', false, null, 0, 8192), true);
  if (!is_array($input)) favorites_reply(['ok'=>false,'error'=>'Invalid request.'], 400);
  $action = (string)($input['action'] ?? '');
  $trackId = filter_var($input['track_id'] ?? null, FILTER_VALIDATE_INT);
  if (!$trackId || $trackId < 1) favorites_reply(['ok'=>false,'error'=>'Invalid song.'], 400);
  if ($action === 'add') {
    $exists = $pdo->prepare('SELECT id FROM tracks WHERE id=? LIMIT 1');
    $exists->execute([$trackId]);
    if (!$exists->fetchColumn()) favorites_reply(['ok'=>false,'error'=>'Song not found.'], 404);
    $stmt = $pdo->prepare('INSERT IGNORE INTO user_favorites (user_id,track_id) VALUES (?,?)');
    $stmt->execute([$userId,$trackId]);
    favorites_reply(['ok'=>true,'favorite'=>true]);
  }
  if ($action === 'remove') {
    $pdo->prepare('DELETE FROM user_favorites WHERE user_id=? AND track_id=?')->execute([$userId,$trackId]);
    favorites_reply(['ok'=>true,'favorite'=>false]);
  }
  favorites_reply(['ok'=>false,'error'=>'Unknown request.'], 404);
} catch (Throwable $e) {
  favorites_reply(['ok'=>false,'error'=>'Favorites are temporarily unavailable. Please try again.'], 500);
}
