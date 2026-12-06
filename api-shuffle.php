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
  $stats = $pdo->query('SELECT COUNT(*) AS total, MIN(id) AS min_id, MAX(id) AS max_id FROM tracks')->fetch();
  $total = (int)($stats['total'] ?? 0);
  if ($total === 0) {
    echo json_encode(['tracks' => [], 'total' => 0, 'cycle_complete' => true]);
    exit;
  }

  if ($mode === 'random') {
    $avoidId = max(0, (int)($_GET['avoid'] ?? 0));
    // Uniform pick over existing tracks (an id-range pivot over-weights tracks
    // that follow gaps left by deleted ids).
    $countStmt = $pdo->prepare('SELECT COUNT(*) FROM tracks WHERE id <> ?');
    $countStmt->execute([$avoidId]);
    $candidates = (int)$countStmt->fetchColumn();
    $startId = 0;
    if ($candidates > 0) {
      $offset = random_int(0, $candidates - 1);
      $stmt = $pdo->prepare('SELECT id FROM tracks WHERE id <> ? ORDER BY id ASC LIMIT 1 OFFSET ' . $offset);
      $stmt->execute([$avoidId]);
      $startId = (int)$stmt->fetchColumn();
    }
    if ($startId <= 0) $startId = (int)$stats['min_id'];
    $cursor = $startId;
    $wrapped = false;
  } else {
    $startId = max(1, (int)($_GET['start'] ?? 0));
    $cursor = max(0, (int)($_GET['cursor'] ?? 0));
    $wrapped = (string)($_GET['wrapped'] ?? '0') === '1';
    if ($startId <= 0 || $cursor <= 0) {
      http_response_code(400);
      echo json_encode(['error' => 'Shuffle cursor is missing.']);
      exit;
    }
  }

  if ($mode === 'random') {
    $sql = 'SELECT id,title,artist,album,original_name,created_at,0 AS play_count
            FROM tracks WHERE id = ? LIMIT 1';
    $stmt = $pdo->prepare($sql);
    $stmt->execute([$startId]);
    $rows = $stmt->fetchAll();
    $cycleComplete = false;
  } else {
    $rows = [];
    $nextWrapped = $wrapped;

    if (!$wrapped) {
      $stmt = $pdo->prepare(
        'SELECT id,title,artist,album,original_name,created_at,0 AS play_count
         FROM tracks WHERE id > ? ORDER BY id ASC LIMIT ' . $limit
      );
      $stmt->execute([$cursor]);
      $rows = $stmt->fetchAll();

      if (count($rows) < $limit) {
        $remaining = $limit - count($rows);
        $stmt = $pdo->prepare(
          'SELECT id,title,artist,album,original_name,created_at,0 AS play_count
           FROM tracks WHERE id < ? ORDER BY id ASC LIMIT ' . $remaining
        );
        $stmt->execute([$startId]);
        $rows = array_merge($rows, $stmt->fetchAll());
        $nextWrapped = true;
      }
    } else {
      $stmt = $pdo->prepare(
        'SELECT id,title,artist,album,original_name,created_at,0 AS play_count
         FROM tracks WHERE id > ? AND id < ? ORDER BY id ASC LIMIT ' . $limit
      );
      $stmt->execute([$cursor, $startId]);
      $rows = $stmt->fetchAll();
    }

    $wrapped = $nextWrapped;
    $cycleComplete = count($rows) === 0;
  }

  foreach ($rows as &$row) {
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

  $lastId = $rows ? (int)$rows[count($rows) - 1]['id'] : $cursor;
  echo json_encode([
    'tracks' => $rows,
    'total' => $total,
    'start_id' => $startId,
    'cursor' => $lastId,
    'wrapped' => $wrapped,
    'cycle_complete' => $cycleComplete
  ], JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
} catch (Throwable $e) {
  http_response_code(500);
  echo json_encode(['error' => 'Unable to load shuffled tracks.']);
}
