<?php
declare(strict_types=1);
// Artwork is public, read-only and requested in bursts (one request per visible
// track). Keep this endpoint free of sessions and database connections so a
// full library page cannot exhaust the host's connection/process limits.
$id=filter_input(INPUT_GET,'id',FILTER_VALIDATE_INT);
if (!$id || $id<1) { http_response_code(404); exit; }
$directory=__DIR__.'/storage/artwork';
$file=null; $mime=null;
$types=['jpg'=>'image/jpeg','png'=>'image/png','webp'=>'image/webp'];
foreach ($types as $extension=>$contentType) {
  $candidate=$directory.'/'.$id.'.'.$extension;
  if (is_file($candidate) && is_readable($candidate)) { $file=$candidate; $mime=$contentType; break; }
}
if (!$file || !$mime) { http_response_code(404); header('Cache-Control: no-cache'); exit; }
$size=filesize($file);
if ($size===false || $size<1) { http_response_code(404); header('Cache-Control: no-cache'); exit; }
$mtime=(int)@filemtime($file);
$etag='"'.dechex($size).'-'.dechex($mtime).'"';
header('ETag: '.$etag);
header('Last-Modified: '.gmdate('D, d M Y H:i:s',$mtime).' GMT');
// URLs carry ?v=mtime-size, so a changed image always has a new URL.
header('Cache-Control: public, max-age=31536000, immutable');
header('X-Content-Type-Options: nosniff');
if (($_SERVER['HTTP_IF_NONE_MATCH'] ?? '')===$etag) { http_response_code(304); exit; }
header('Content-Type: '.$mime);
header('Content-Length: '.$size);
header('Content-Disposition: inline; filename="rivune-artwork-'.$id.'.'.pathinfo($file,PATHINFO_EXTENSION).'"');
while (ob_get_level()>0) { ob_end_clean(); }
readfile($file);
