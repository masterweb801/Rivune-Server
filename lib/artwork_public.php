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

/** Delete published copies for a track; files of $keepVersion (if given) are kept. */
function rivune_artwork_public_purge(int $trackId, ?string $keepVersion=null): void {
  foreach (glob(__DIR__.'/../public/artwork/'.$trackId.'-*') ?: [] as $old) {
    if ($keepVersion!==null && strpos(basename($old),$trackId.'-'.$keepVersion.'.')===0) continue;
    if ($keepVersion!==null && strpos(basename($old),$trackId.'-'.$keepVersion.'-')===0) continue;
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
      if (@copy($path,$temporary) && @rename($temporary,$public)) { $published=true; @chmod($public,0644); rivune_artwork_public_purge($trackId,$version); }
      else @unlink($temporary);
    }
    // Fall back to the PHP endpoint if the public folder is not writable.
    if (!$published) return 'artwork.php?id='.$trackId.'&v='.$version;
  }
  return 'public/artwork/'.$name;
}

/**
 * URL for lock-screen / media-session artwork. iOS lock screens often cannot
 * decode WebP, so WebP covers get a JPEG companion. JPEG/PNG covers are used as-is.
 */
function rivune_artwork_media_url(int $trackId): ?string {
  $url=rivune_artwork_url($trackId);
  if ($url===null || substr($url,-5)!=='.webp') return $url;
  $webp=__DIR__.'/../'.$url;
  $jpeg=substr($webp,0,-5).'-m.jpg';
  if (!is_file($jpeg)) {
    if (!function_exists('imagecreatefromwebp') || !function_exists('imagejpeg') || !is_file($webp)) return $url;
    $image=@imagecreatefromwebp($webp);
    if (!$image) return $url;
    $canvas=imagecreatetruecolor(imagesx($image),imagesy($image));
    if (!$canvas) { imagedestroy($image); return $url; }
    imagefill($canvas,0,0,imagecolorallocate($canvas,24,24,32));
    imagecopy($canvas,$image,0,0,0,0,imagesx($image),imagesy($image));
    $temporary=dirname($jpeg).'/'.bin2hex(random_bytes(8)).'.tmp';
    $ok=@imagejpeg($canvas,$temporary,86) && @rename($temporary,$jpeg);
    imagedestroy($canvas); imagedestroy($image);
    if (!$ok) { @unlink($temporary); return $url; }
    @chmod($jpeg,0644);
  }
  return substr($url,0,-5).'-m.jpg';
}
