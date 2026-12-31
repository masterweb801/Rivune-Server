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

/** Longest side of the lock-screen copy. iOS 16 shows no artwork for covers larger than about 384 px. */
const RIVUNE_LOCKSCREEN_ARTWORK_SIZE = 384;

/**
 * URL for lock-screen / media-session artwork (iOS lock screen and Control Center).
 * A JPEG no larger than 384 px on its longest side, named by the cover's version, so
 * it is purged together with the cover. Only this URL is downscaled: artwork_url keeps
 * the full cover for the app's own screens. Falls back to artwork_url when the copy
 * cannot be made (no GD, or the public folder is not writable).
 */
function rivune_artwork_media_url(int $trackId): ?string {
  $url=rivune_artwork_url($trackId);
  if ($url===null || strpos($url,'public/artwork/')!==0) return $url;
  $name=substr($url,strlen('public/artwork/'));
  $dot=strrpos($name,'.');
  if ($dot===false) return $url;
  $copyName=substr($name,0,$dot).'-m'.RIVUNE_LOCKSCREEN_ARTWORK_SIZE.'.jpg';
  $directory=__DIR__.'/../public/artwork';
  $copy=$directory.'/'.$copyName;
  if (is_file($copy)) return 'public/artwork/'.$copyName;
  if (!function_exists('imagecreatefromstring') || !function_exists('imagejpeg')) return $url;
  $data=@file_get_contents($directory.'/'.$name);
  if ($data===false || $data==='') return $url;
  $image=@imagecreatefromstring($data);
  if (!$image) return $url;
  $width=imagesx($image); $height=imagesy($image);
  $scale=min(1,RIVUNE_LOCKSCREEN_ARTWORK_SIZE/max($width,$height));
  $targetWidth=max(1,(int)round($width*$scale));
  $targetHeight=max(1,(int)round($height*$scale));
  $canvas=imagecreatetruecolor($targetWidth,$targetHeight);
  if (!$canvas) { imagedestroy($image); return $url; }
  // JPEG has no alpha: transparent pixels are flattened onto the app's dark background.
  imagefilledrectangle($canvas,0,0,$targetWidth,$targetHeight,imagecolorallocate($canvas,24,24,32));
  imagealphablending($canvas,true);
  imagecopyresampled($canvas,$image,0,0,0,0,$targetWidth,$targetHeight,$width,$height);
  imagedestroy($image);
  $temporary=$directory.'/'.bin2hex(random_bytes(8)).'.tmp';
  $ok=@imagejpeg($canvas,$temporary,86) && @rename($temporary,$copy);
  imagedestroy($canvas);
  if (!$ok) { @unlink($temporary); return $url; }
  @chmod($copy,0644);
  return 'public/artwork/'.$copyName;
}
