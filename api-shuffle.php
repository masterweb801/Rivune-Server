<?php
declare(strict_types=1);

require __DIR__ . '/lib/bootstrap.php';
require_once __DIR__ . '/lib/maintenance.php';
require_once __DIR__ . '/lib/artwork_public.php';
require_once __DIR__ . '/lib/rate_limit.php';
rivune_maintenance_enforce($pdo, 'json');

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

try {
  $limitState = rivune_rate_limit($pdo, 'public-shuffle-api', 120, 600);
  if (!$limitState['allowed']) rivune_rate_limit_reject($limitState, 'Shuffle requests are temporarily rate-limited. Please wait a moment.');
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
    // Optional: Alphabetical / Most Viewed / Recently Added order. Without it the cursor is a track id.
    $sortKey = (string)($_GET['sort'] ?? '');
    if ($sortKey !== '' && !in_array($sortKey, ['popular', 'alphabetical', 'newest'], true)) {
      http_response_code(400);
      echo json_encode(['error' => 'Invalid shuffle sort.']);
      exit;
    }
    $cursor = (int)($_GET['cursor'] ?? 0);
    $wrapped = (string)($_GET['wrapped'] ?? '0') === '1';
    if ($sortKey === '') $cursor = max(0, $cursor);
    if ($startId <= 0 || ($sortKey === '' && $cursor <= 0)) {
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
    $outCursor = null;
    $startCursor = 0;

    if ($sortKey !== '') {
      // Position-based paging in the chosen order. The cursor is a position (0 = first song).
      // -1 means "begin at the session's song", which the server locates in that order.
      $hasPlayStats = (int)$pdo->query("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='track_plays'")->fetchColumn() > 0;
      $playJoin = $hasPlayStats ? ' LEFT JOIN track_plays tp ON tp.track_id=t.id' : '';
      $playCountExpr = $hasPlayStats ? 'COALESCE(tp.play_count,0)' : '0';
      if ($sortKey === 'newest') {
        $order = 't.id DESC';
      } elseif ($sortKey === 'alphabetical') {
        $order = 't.title COLLATE utf8mb4_unicode_ci ASC, t.id ASC';
      } else {
        $order = $hasPlayStats
          ? 'COALESCE(tp.play_count,0) DESC, t.title COLLATE utf8mb4_unicode_ci ASC, t.id DESC'
          : 't.title COLLATE utf8mb4_unicode_ci ASC, t.id ASC';
      }
      $posStmt = $pdo->prepare('SELECT ranked.pos FROM (SELECT t.id, ROW_NUMBER() OVER (ORDER BY ' . $order . ') - 1 AS pos FROM tracks t' . $playJoin . ') ranked WHERE ranked.id = ? LIMIT 1');
      $posStmt->execute([$startId]);
      $startPos = (int)($posStmt->fetchColumn() ?: 0);
      $startCursor = $startPos;
      if ($cursor < 0) $cursor = $startPos;

      $fetch = function (int $offset, int $count) use ($pdo, $playJoin, $playCountExpr, $order): array {
        $stmt = $pdo->prepare('SELECT t.id,t.title,t.artist,t.album,t.original_name,t.created_at,' . $playCountExpr . ' AS play_count FROM tracks t' . $playJoin . ' ORDER BY ' . $order . ' LIMIT ' . $count . ' OFFSET ' . $offset);
        $stmt->execute();
        return $stmt->fetchAll();
      };
      if (!$wrapped) {
        $part = $fetch($cursor, $limit);
        $rows = $part;
        $outCursor = $cursor + count($part);
        if (count($part) < $limit) {
          // End of the list: wrap to the start, up to the session's song.
          $take = min($limit - count($part), $startPos);
          $second = $take > 0 ? $fetch(0, $take) : [];
          $rows = array_merge($part, $second);
          $outCursor = count($second);
          $nextWrapped = true;
        }
      } else {
        $take = min($limit, max(0, $startPos - $cursor));
        $rows = $take > 0 ? $fetch($cursor, $take) : [];
        $outCursor = $cursor + count($rows);
        $nextWrapped = true;
      }
    } elseif (!$wrapped) {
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

    $row['artwork_url'] = rivune_artwork_url($id);
    $row['artwork_media_url'] = rivune_artwork_media_url($id);
  }
  unset($row);

  $lastId = $rows ? (int)$rows[count($rows) - 1]['id'] : $cursor;
  echo json_encode([
    'tracks' => $rows,
    'total' => $total,
    'start_id' => $startId,
    'cursor' => $outCursor ?? $lastId,
    'start_cursor' => $startCursor,
    'wrapped' => $wrapped,
    'cycle_complete' => $cycleComplete
  ], JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
} catch (Throwable $e) {
  http_response_code(500);
  echo json_encode(['error' => 'Unable to load shuffled tracks.']);
}
