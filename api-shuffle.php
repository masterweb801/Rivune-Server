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

  $selected = [];
  $selectedIds = $excluded;
  $target = random_int((int)$stats['min_id'], (int)$stats['max_id']);
  $notInSql = $selectedIds
    ? ' AND t.id NOT IN (' . implode(',', array_fill(0, count($selectedIds), '?')) . ')'
    : '';
  $selectSql = 'SELECT t.id,t.title,t.artist,t.album,t.original_name,t.created_at,0 AS play_count
                FROM tracks t WHERE t.id >= ?' . $notInSql . ' ORDER BY t.id ASC LIMIT ' . $limit;
  $stmt = $pdo->prepare($selectSql);
  $stmt->execute(array_merge([$target], $selectedIds));
  $selected = $stmt->fetchAll();

  if (count($selected) < $limit) {
    foreach ($selected as $row) $selectedIds[] = (int)$row['id'];
    $wrapNotInSql = $selectedIds
      ? ' AND t.id NOT IN (' . implode(',', array_fill(0, count($selectedIds), '?')) . ')'
      : '';
    $wrap = $pdo->prepare(
      'SELECT t.id,t.title,t.artist,t.album,t.original_name,t.created_at,0 AS play_count
       FROM tracks t WHERE 1=1' . $wrapNotInSql . ' ORDER BY t.id ASC LIMIT ' . ($limit - count($selected))
    );
    $wrap->execute($selectedIds);
    $selected = array_merge($selected, $wrap->fetchAll());
  }

  foreach ($selected as &$row) {
    $id = (int)$row['id'];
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
  }
  unset($row);
  $selectedCount = count($selected);
  

  echo json_encode([
    'tracks' => $selected,
    'total' => $total,
    'has_more' => $selectedCount > 0 && count($excluded) + $selectedCount < $total
  ], JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
} catch (Throwable $e) {
  http_response_code(500);
  echo json_encode(['error' => 'Unable to load shuffled tracks.']);
}
