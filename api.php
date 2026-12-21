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
  $limitState = rivune_rate_limit($pdo, 'public-library-api', 240, 600);
  if (!$limitState['allowed']) rivune_rate_limit_reject($limitState, 'Library requests are temporarily rate-limited. Please wait a moment.');
  // One song, for a shared link (?track=ID on the site). Returns 404 when the song was removed.
  if (isset($_GET['track'])) {
    $trackId = filter_var($_GET['track'], FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
    if ($trackId === false) { http_response_code(400); echo json_encode(['error' => 'This song link is not valid.']); exit; }
    $trackStmt = $pdo->prepare('SELECT id,title,artist,album FROM tracks WHERE id=?');
    $trackStmt->execute([(int)$trackId]);
    $trackRow = $trackStmt->fetch();
    if (!$trackRow) { http_response_code(404); echo json_encode(['error' => 'This song is no longer available.']); exit; }
    $trackRow['id'] = (int)$trackRow['id'];
    $trackRow['stream_url'] = 'stream.php?id='.$trackRow['id'];
    $trackRow['artwork_url'] = rivune_artwork_url($trackRow['id']);
    $trackRow['artwork_media_url'] = rivune_artwork_media_url($trackRow['id']);
    echo json_encode(['track' => $trackRow], JSON_UNESCAPED_SLASHES|JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
  }
  $paginated = isset($_GET['limit']) || isset($_GET['page']) || isset($_GET['q']) || isset($_GET['sort']);
  $limit = max(1, min(100, (int)($_GET['limit'] ?? 50)));
  $page = max(1, (int)($_GET['page'] ?? 1));
  $offset = ($page - 1) * $limit;
  $search = substr(trim((string)($_GET['q'] ?? '')), 0, 100);
  $sort = (string)($_GET['sort'] ?? 'popular');
  if (!in_array($sort, ['popular','alphabetical','newest'], true)) $sort = 'popular';
  $hasPlayStats = (int)$pdo->query("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='track_plays'")->fetchColumn() > 0;
  $playCountExpr = $hasPlayStats ? 'COALESCE(tp.play_count,0)' : '0';
  $playJoin = $hasPlayStats ? ' LEFT JOIN track_plays tp ON tp.track_id=t.id' : '';
  // Do not use the literal fallback "0" in ORDER BY: MySQL treats numeric ORDER BY values as column positions, and position 0 is invalid. Without analytics, use a stable ID order.
  $order = $sort === 'newest' ? 't.id DESC' : ($sort === 'alphabetical' ? 't.title COLLATE utf8mb4_unicode_ci ASC, t.id ASC' : ($hasPlayStats ? 'COALESCE(tp.play_count,0) DESC, t.title COLLATE utf8mb4_unicode_ci ASC, t.id DESC' : 't.title COLLATE utf8mb4_unicode_ci ASC, t.id ASC'));
  $where = $search !== '' ? " WHERE t.title LIKE ? OR t.artist LIKE ? OR t.album LIKE ?" : '';
  $countStmt = $pdo->prepare('SELECT COUNT(*) FROM tracks t'.$where);
  if ($search !== '') { $term = '%'.addcslashes($search, '\\%_').'%'; $countStmt->execute([$term,$term,$term]); } else { $countStmt->execute(); }
  $total = (int)$countStmt->fetchColumn();
  $sql = 'SELECT t.id,t.title,t.artist,t.album,t.created_at,'.$playCountExpr.' AS play_count FROM tracks t'.$playJoin.$where.' ORDER BY '.$order;
  if ($paginated) $sql .= ' LIMIT '.$limit.' OFFSET '.$offset;
  $stmt = $pdo->prepare($sql);
  if ($search !== '') $stmt->execute([$term,$term,$term]); else $stmt->execute();
  $tracks=[]; $rows=$stmt->fetchAll();
  foreach ($rows as $row) {
    $id=(int)$row['id'];
    $row['play_count']=(int)$row['play_count'];
    $row['stream_url']='stream.php?id='.$id;
    $row['artwork_url']=rivune_artwork_url($id);
    $row['artwork_media_url']=rivune_artwork_media_url($id);
    $tracks[]=$row;
  }
  $response=['tracks'=>$tracks];
  if ($paginated) $response['pagination']=['page'=>$page,'limit'=>$limit,'total'=>$total,'has_more'=>($offset+count($tracks))<$total];
  $body = json_encode($response, JSON_UNESCAPED_SLASHES|JSON_INVALID_UTF8_SUBSTITUTE);
  if (!is_string($body)) throw new RuntimeException('Unable to encode library response.');
  echo $body;
} catch (Throwable $e) {
  header('Cache-Control: no-store');
  http_response_code(500);
  echo json_encode(['error'=>'Unable to load the library.']);
}
