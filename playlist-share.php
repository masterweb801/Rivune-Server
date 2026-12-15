<?php
declare(strict_types=1);
// Public, read-only preview of a shared playlist. Anyone with the link can read the playlist
// name and its songs (all songs are already public library tracks); no owner details are exposed.
require __DIR__ . '/lib/bootstrap.php';
require_once __DIR__ . '/lib/artwork_public.php';
require_once __DIR__ . '/lib/rate_limit.php';

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, private, max-age=0');
header('Referrer-Policy: no-referrer');

function share_reply(array $data, int $status = 200): void {
  http_response_code($status);
  echo json_encode($data, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
  exit;
}
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'GET') share_reply(['ok'=>false,'error'=>'Unknown request.'], 405);
$token = (string)($_GET['t'] ?? '');
if (preg_match('/\A[0-9a-f]{32}\z/', $token) !== 1) share_reply(['ok'=>false,'error'=>'This share link is not valid.'], 400);
try {
  $limit = rivune_rate_limit($pdo, 'playlist-share-view', 60, 600);
  if (!$limit['allowed']) rivune_rate_limit_reject($limit, 'Too many requests. Please try again shortly.');
  $find = $pdo->prepare('SELECT p.id,p.name FROM playlist_shares ps JOIN playlists p ON p.id=ps.playlist_id WHERE ps.token=? LIMIT 1');
  $find->execute([$token]);
  $playlist = $find->fetch();
  if (!$playlist) share_reply(['ok'=>false,'error'=>'This shared playlist is no longer available.'], 404);
  $stmt = $pdo->prepare("SELECT t.id,t.title,t.artist,t.album,t.created_at,pt.position
    FROM playlist_tracks pt JOIN tracks t ON t.id=pt.track_id
    WHERE pt.playlist_id=? ORDER BY pt.position ASC,pt.id ASC LIMIT 1000");
  $stmt->execute([(int)$playlist['id']]);
  $tracks = $stmt->fetchAll();
  foreach ($tracks as &$track) {
    $track['id'] = (int)$track['id'];
    $track['position'] = (int)$track['position'];
    $track['stream_url'] = 'stream.php?id=' . (int)$track['id'];
    $track['artwork_url'] = rivune_artwork_url((int)$track['id']);
    $track['artwork_media_url'] = rivune_artwork_media_url((int)$track['id']);
  }
  unset($track);
  share_reply(['ok'=>true,'playlist'=>['name'=>(string)$playlist['name'],'track_count'=>count($tracks)],'tracks'=>$tracks]);
} catch (Throwable $e) {
  // The share table is created on first use by playlists.php; before that no link can exist.
  if ($e instanceof PDOException && (string)$e->getCode() === '42S02') share_reply(['ok'=>false,'error'=>'This shared playlist is no longer available.'], 404);
  share_reply(['ok'=>false,'error'=>'Shared playlists are temporarily unavailable.'], 500);
}
