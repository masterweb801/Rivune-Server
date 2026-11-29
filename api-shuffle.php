<?php
declare(strict_types=1);

require __DIR__ . '/lib/bootstrap.php';
require_once __DIR__ . '/lib/maintenance.php';
rivune_maintenance_enforce($pdo, 'json');

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

try {
  $mode = (string)($_GET['mode'] ?? 'batch');
  if (!in_array($mode, ['random', 'batch'], true)) {
    http_response_code(400);
    echo json_encode(['error' => 'Invalid shuffle mode.']);
    exit;
  }

  $limit = $mode === 'random' ? 1 : max(1, min(24, (int)($_GET['limit'] ?? 24)));
  $rawExcluded = explode(',', substr((string)($_GET['exclude'] ?? ''), 0, 2000));
  $excluded = [];
  foreach (array_slice($rawExcluded, 0, 100) as $value) {
    if (ctype_digit($value)) {
      $id = (int)$value;
      if ($id > 0) $excluded[$id] = $id;
    }
  }
  $excluded = array_values($excluded);

  $stats = $pdo->query('SELECT COUNT(*) AS total, MIN(id) AS min_id, MAX(id) AS max_id FROM tracks')->fetch();
  $total = (int)($stats['total'] ?? 0);
  if ($total === 0) {
    echo json_encode(['tracks' => [], 'total' => 0, 'has_more' => false]);
    exit;
  }

  $baseSql = 'SELECT t.id,t.title,t.artist,t.album,t.original_name,t.created_at,0 AS play_count
              FROM tracks t WHERE t.id >= ?';
  $excludeSql = '';
  if ($excluded) {
    $excludeSql = ' AND t.id NOT IN (' . implode(',', array_fill(0, count($excluded), '?')) . ')';
  }
  $seek = $pdo->prepare($baseSql . $excludeSql . ' ORDER BY t.id ASC LIMIT 1');
  $wrap = $pdo->prepare('SELECT t.id,t.title,t.artist,t.album,t.original_name,t.created_at,0 AS play_count
                         FROM tracks t WHERE 1=1' .
                         ($excluded ? ' AND t.id NOT IN (' . implode(',', array_fill(0, count($excluded), '?')) . ')' : '') .
                         ' ORDER BY t.id ASC LIMIT 1');

  $selected = [];
  $selectedIds = $excluded;
  $maxAttempts = max(12, $limit * 8);
  for ($attempt = 0; $attempt < $maxAttempts && count($selected) < $limit; $attempt++) {
    $target = random_int((int)$stats['min_id'], (int)$stats['max_id']);
    $params = array_merge([$target], $selectedIds);
    $seek->execute($params);
    $row = $seek->fetch();

    if (!$row) {
      $wrap->execute($selectedIds);
      $row = $wrap->fetch();
    }
    if (!$row) break;

    $id = (int)$row['id'];
    if (in_array($id, $selectedIds, true)) break;
    $selectedIds[] = $id;
    $row['id'] = $id;
    $row['play_count'] = 0;
    $row['stream_url'] = 'stream.php?id=' . $id;

    $artworkDir = __DIR__ . '/storage/artwork';
    $artworkFile = null;
    foreach (['jpg', 'png', 'webp'] as $extension) {
      $candidate = $artworkDir . '/' . $id . '.' . $extension;
      if (is_file($candidate) && is_readable($candidate)) {
        $artworkFile = $candidate;
        break;
      }
    }
    $row['artwork_url'] = $artworkFile
      ? 'artwork.php?id=' . $id . '&v=' . (int)filemtime($artworkFile) . '-' . (int)filesize($artworkFile)
      : null;
    $selected[] = $row;
  }

  echo json_encode([
    'tracks' => $selected,
    'total' => $total,
    'has_more' => count($selected) > 0 && count($selectedIds) < $total
  ], JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
} catch (Throwable $e) {
  http_response_code(500);
  echo json_encode(['error' => 'Unable to load shuffled tracks.']);
}
