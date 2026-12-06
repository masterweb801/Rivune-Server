<?php
declare(strict_types=1);

/**
 * Public artwork delivery.
 *
 * storage/artwork is the private source of truth. Each cover is mirrored once
 * as a version-named static file in public/artwork/. Static image URLs:
 *  - need no PHP, database or session per image (a library page requests ~50),
 *  - are not subject to the host's cookie challenge that blocks cookie-less
 *    clients such as the iOS lock screen and the Android notification,
 *  - never change content under the same URL (version is part of the name).
 */
function rivune_artwork_source(int $trackId): ?array {
  foreach (['jpg','png','webp'] as $extension) {
    $candidate=__DIR__.'/../storage/artwork/'.$trackId.'.'.$extension;
    if (is_file($candidate) && is_readable($candidate)) return ['path'=>$candidate,'extension'=>$extension];
  }
  return null;
}

function rivune_artwork_public_purge(int $trackId, ?string $keep=null): void {
  foreach (glob(__DIR__.'/../public/artwork/'.$trackId.'-*') ?: [] as $old) {
    if ($keep!==null && basename($old)===$keep) continue;
    if (is_file($old) && !is_link($old)) @unlink($old);
  }
}

/** Relative URL of the track's artwork, or null when it has none. */
function rivune_artwork_url(int $trackId): ?string {
  $source=rivune_artwork_source($trackId);
  if ($source===null) return null;
  $path=$source['path'];
  $mtime=(int)@filemtime($path); $size=(int)@filesize($path);
  $version=dechex($mtime).'-'.dechex($size);
  $name=$trackId.'-'.$version.'.'.$source['extension'];
  $directory=__DIR__.'/../public/artwork';
  $public=$directory.'/'.$name;
  if (!is_file($public)) {
    $published=false;
    if ((is_dir($directory) || @mkdir($directory,0755,true) || is_dir($directory))) {
      $temporary=$directory.'/'.bin2hex(random_bytes(8)).'.tmp';
      if (@copy($path,$temporary) && @rename($temporary,$public)) { $published=true; @chmod($public,0644); rivune_artwork_public_purge($trackId,$name); }
      else @unlink($temporary);
    }
    // Fall back to the PHP endpoint if the public folder is not writable.
    if (!$published) return 'artwork.php?id='.$trackId.'&v='.$version;
  }
  return 'public/artwork/'.$name;
}
