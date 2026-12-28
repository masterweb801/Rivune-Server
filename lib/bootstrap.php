<?php
declare(strict_types=1);
// Public audio delivery, library/shuffle metadata, and artwork are
// stateless; avoid session I/O and session-lock contention (including for
// Media3's background batch requests).
$isStatelessPublicRequest = in_array(
  basename($_SERVER['SCRIPT_NAME'] ?? ''),
  ['stream.php', 'api-shuffle.php', 'api.php', 'artwork.php', 'auth.php', 'upload.php', 'playlists.php', 'favorites.php', 'playlist-share.php', 'pair.php'],
  true
);
if (!$isStatelessPublicRequest && session_status() !== PHP_SESSION_ACTIVE) {
  ini_set('session.use_strict_mode', '1');
  ini_set('session.use_only_cookies', '1');
  session_set_cookie_params(['httponly'=>true,'secure'=>!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS']!=='off','samesite'=>'Lax']);
  session_start();
}
/** Replace invalid UTF-8 byte sequences so text is always safe for utf8mb4 columns and /u regexes. */
function rivune_utf8_clean(string $value): string {
  if (preg_match('//u', $value)) return $value;
  if (function_exists('iconv')) { $out = @iconv('UTF-8', 'UTF-8//IGNORE', $value); if (is_string($out)) return $out; }
  if (function_exists('mb_convert_encoding')) return (string)mb_convert_encoding($value, 'UTF-8', 'UTF-8');
  return preg_replace('/[^\x09\x0A\x0D\x20-\x7E]/', '?', $value) ?? '';
}

/**
 * Truncate to at most $maxBytes bytes without cutting a UTF-8 character in half
 * (a plain substr() on multibyte text yields invalid UTF-8, which MySQL rejects).
 */
function rivune_utf8_truncate(string $value, int $maxBytes): string {
  if ($maxBytes <= 0) return '';
  if (strlen($value) <= $maxBytes) return $value;
  $cut = substr($value, 0, $maxBytes);
  // Drop a trailing incomplete multibyte sequence, if any.
  for ($i = 0; $i < 4 && $cut !== '' && !preg_match('//u', $cut); $i++) $cut = substr($cut, 0, -1);
  return preg_match('//u', $cut) ? $cut : '';
}
$configFile = dirname(__DIR__) . '/storage/config.php';
// Deployments exclude storage/, so make sure the private folder is never web-readable.
if (is_dir(dirname(__DIR__) . '/storage') && !is_file(dirname(__DIR__) . '/storage/.htaccess')) {
  @file_put_contents(dirname(__DIR__) . '/storage/.htaccess', "<IfModule mod_authz_core.c>\n  Require all denied\n</IfModule>\n<IfModule !mod_authz_core.c>\n  Deny from all\n</IfModule>\n");
}
if (!is_file($configFile)) {
  if (basename($_SERVER['SCRIPT_NAME'] ?? '') !== 'install.php') { http_response_code(503); exit('RIVUNE is not installed yet. Open /install.php to configure it.'); }
  return;
}
$config = require $configFile;
try {
  $pdo = new PDO(
    'mysql:host='.$config['db_host'].';dbname='.$config['db_name'].';charset=utf8mb4',
    $config['db_user'], $config['db_pass'],
    [PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE=>PDO::FETCH_ASSOC, PDO::ATTR_EMULATE_PREPARES=>false]
  );
} catch (Throwable $e) { http_response_code(500); exit('Database connection failed. Check the database settings.'); }
function csrf_token(): string { if (empty($_SESSION['csrf'])) $_SESSION['csrf']=bin2hex(random_bytes(32)); return $_SESSION['csrf']; }
function csrf_check(): void {
  $sessionToken = $_SESSION['csrf'] ?? null;
  $postedToken = $_POST['csrf'] ?? null;
  if (!is_string($sessionToken) || $sessionToken === '' || !is_string($postedToken) || !hash_equals($sessionToken, $postedToken)) {
    http_response_code(419);
    exit('Invalid security token. Refresh and try again.');
  }
}
function is_admin(): bool { return !empty($_SESSION['admin_id']); }
function require_admin(): void {
  // Protected routes must never be cached, including denied/expired responses.
  header('Cache-Control: no-store, private, max-age=0');
  header('Pragma: no-cache');
  header('Vary: Cookie');

  if (!is_admin()) {
    header('Location: admin.php?login=required', true, 303);
    exit;
  }

  // A config-backed version revokes every previously issued admin session
  // without needing access to PHP's server-managed session files.
  global $config;
  $expectedVersion = max(1, (int)($config['admin_session_version'] ?? 1));
  $sessionVersion = isset($_SESSION['admin_session_version']) ? (int)$_SESSION['admin_session_version'] : 0;
  if ($sessionVersion !== $expectedVersion) {
    unset($_SESSION['admin_id'], $_SESSION['admin_authenticated_at'], $_SESSION['admin_last_activity'], $_SESSION['admin_session_version']);
    session_regenerate_id(true);
    header('Location: admin.php?session=revoked', true, 303);
    exit;
  }

  $now = time();
  $lastActivity = (int)($_SESSION['admin_last_activity'] ?? $now);
  $authenticatedAt = (int)($_SESSION['admin_authenticated_at'] ?? $now);
  if ($now - $lastActivity > 1800 || $now - $authenticatedAt > 43200) {
    unset($_SESSION['admin_id'], $_SESSION['admin_last_activity'], $_SESSION['admin_authenticated_at'], $_SESSION['admin_session_version']);
    session_regenerate_id(true);
    header('Location: admin.php?session=expired', true, 303);
    exit;
  }
  $_SESSION['admin_authenticated_at'] = $authenticatedAt;
  $_SESSION['admin_last_activity'] = $now;
}
function rivune_music_storage_path(string $storedName): ?string {
  // Uploads generate exactly 40 lowercase hexadecimal characters plus .mp3.
  // Enforce that invariant before any database value becomes a filesystem path.
  if (!preg_match('/^[a-f0-9]{40}\\.mp3$/D', $storedName)) return null;
  $directory = __DIR__ . '/../storage/music';
  $base = realpath($directory);
  if ($base === false || !is_dir($base)) return null;
  $candidate = $base . DIRECTORY_SEPARATOR . $storedName;
  if (is_link($candidate)) return null;
  $resolved = realpath($candidate);
  if ($resolved !== false) {
    $prefix = rtrim($base, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR;
    if (strpos($resolved, $prefix) !== 0 || !is_file($resolved)) return null;
    return $resolved;
  }
  // A missing but syntactically valid file may still be deleted from its DB row.
  return $candidate;
}
function h(string $v): string { return htmlspecialchars($v, ENT_QUOTES|ENT_SUBSTITUTE, 'UTF-8'); }
