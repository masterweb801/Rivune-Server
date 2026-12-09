<?php
declare(strict_types=1);

/**
 * Listener accounts. Firebase Authentication remains the identity provider.
 * RIVUNE stores the Firebase UID, basic profile fields (name, email and photo URL)
 * for profile restoration, and per-device session hashes (never raw tokens).
 */

const RIVUNE_USER_COOKIE = 'rivune_session';
const RIVUNE_USER_SESSION_DAYS = 30;
const RIVUNE_FIREBASE_CERT_URL = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

function rivune_firebase_project_id(): string {
  global $config;
  $id = is_array($config ?? null) ? (string)($config['firebase_project_id'] ?? '') : '';
  return $id !== '' ? $id : 'rivune-ee193';
}

function rivune_users_ensure(PDO $pdo): void {
  static $done = false;
  if ($done) return;
  $done = true;
  $pdo->exec("CREATE TABLE IF NOT EXISTS users (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    firebase_uid VARCHAR(128) NOT NULL,
    display_name VARCHAR(120) NOT NULL DEFAULT '',
    email VARCHAR(200) NOT NULL DEFAULT '',
    photo_url VARCHAR(600) NOT NULL DEFAULT '',
    created_at BIGINT UNSIGNED NOT NULL,
    last_login_at BIGINT UNSIGNED NOT NULL,
    UNIQUE KEY uniq_users_firebase_uid (firebase_uid)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
  // Upgrade existing installations without dropping or rebuilding account data.
  foreach ([
    'display_name' => "VARCHAR(120) NOT NULL DEFAULT ''",
    'email' => "VARCHAR(200) NOT NULL DEFAULT ''",
    'photo_url' => "VARCHAR(600) NOT NULL DEFAULT ''"
  ] as $column => $definition) {
    $check = $pdo->query("SHOW COLUMNS FROM users LIKE " . $pdo->quote($column));
    if (!$check || !$check->fetch(PDO::FETCH_ASSOC)) {
      $pdo->exec("ALTER TABLE users ADD COLUMN " . $column . " " . $definition);
    }
  }

  $pdo->exec("CREATE TABLE IF NOT EXISTS user_sessions (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT UNSIGNED NOT NULL,
    token_hash CHAR(64) NOT NULL,
    created_at BIGINT UNSIGNED NOT NULL,
    expires_at BIGINT UNSIGNED NOT NULL,
    revoked_at BIGINT UNSIGNED NULL DEFAULT NULL,
    UNIQUE KEY uniq_user_sessions_hash (token_hash),
    INDEX idx_user_sessions_user (user_id),
    INDEX idx_user_sessions_expiry (expires_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
}

function rivune_b64url_decode(string $value) {
  $padded = strtr($value, '-_', '+/');
  $pad = strlen($padded) % 4;
  if ($pad) $padded .= str_repeat('=', 4 - $pad);
  return base64_decode($padded, true);
}

/** Google's public signing certificates for Firebase ID tokens, cached on disk until they expire. */
function rivune_firebase_certs(?string $cacheFile = null): array {
  $cacheFile ??= dirname(__DIR__) . '/storage/cache/firebase-certs.json';
  $cached = null;
  if (is_file($cacheFile)) {
    $decoded = json_decode((string)@file_get_contents($cacheFile), true);
    if (is_array($decoded) && isset($decoded['certs'], $decoded['expires']) && is_array($decoded['certs'])) $cached = $decoded;
  }
  if ($cached && (int)$cached['expires'] > time()) return $cached['certs'];

  $body = null; $maxAge = 3600;
  if (function_exists('curl_init')) {
    $ch = curl_init(RIVUNE_FIREBASE_CERT_URL);
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 8, CURLOPT_CONNECTTIMEOUT => 5, CURLOPT_HEADER => true, CURLOPT_SSL_VERIFYPEER => true]);
    $raw = curl_exec($ch);
    $status = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $headerSize = (int)curl_getinfo($ch, CURLINFO_HEADER_SIZE);
    curl_close($ch);
    if (is_string($raw) && $status === 200) {
      $headers = substr($raw, 0, $headerSize);
      $body = substr($raw, $headerSize);
      if (preg_match('/max-age=(\d+)/i', $headers, $m)) $maxAge = (int)$m[1];
    }
  }
  if ($body === null) {
    $context = stream_context_create(['http' => ['timeout' => 8]]);
    $raw = @file_get_contents(RIVUNE_FIREBASE_CERT_URL, false, $context);
    if (is_string($raw) && $raw !== '') {
      $body = $raw;
      foreach (($http_response_header ?? []) as $line) if (preg_match('/max-age=(\d+)/i', $line, $m)) $maxAge = (int)$m[1];
    }
  }
  $certs = is_string($body) ? json_decode($body, true) : null;
  if (is_array($certs) && $certs) {
    $dir = dirname($cacheFile);
    if (!is_dir($dir)) @mkdir($dir, 0750, true);
    @file_put_contents($cacheFile, json_encode(['certs' => $certs, 'expires' => time() + max(300, min($maxAge, 86400))]), LOCK_EX);
    return $certs;
  }
  // Google unreachable: a stale copy is still a valid set of public keys.
  return $cached['certs'] ?? [];
}

/** Verify a Firebase ID token (RS256). Returns its claims, or null when it is not valid. */
function rivune_verify_firebase_token(string $jwt, ?array $certs = null, ?string $projectId = null, ?int $now = null): ?array {
  if (strlen($jwt) > 4096) return null;
  $parts = explode('.', $jwt);
  if (count($parts) !== 3) return null;
  $header = json_decode((string)rivune_b64url_decode($parts[0]), true);
  $claims = json_decode((string)rivune_b64url_decode($parts[1]), true);
  $signature = rivune_b64url_decode($parts[2]);
  if (!is_array($header) || !is_array($claims) || $signature === false) return null;
  if (($header['alg'] ?? '') !== 'RS256' || empty($header['kid']) || !is_string($header['kid'])) return null;

  $certs ??= rivune_firebase_certs();
  $cert = $certs[$header['kid']] ?? null;
  if (!is_string($cert)) return null;
  $key = openssl_pkey_get_public($cert);
  if ($key === false) return null;
  if (openssl_verify($parts[0] . '.' . $parts[1], $signature, $key, OPENSSL_ALGO_SHA256) !== 1) return null;

  $projectId ??= rivune_firebase_project_id();
  $now ??= time();
  $leeway = 60;
  if (($claims['aud'] ?? null) !== $projectId) return null;
  if (($claims['iss'] ?? null) !== 'https://securetoken.google.com/' . $projectId) return null;
  $sub = $claims['sub'] ?? null;
  if (!is_string($sub) || $sub === '' || strlen($sub) > 128) return null;
  if (!isset($claims['exp'], $claims['iat']) || !is_int($claims['exp']) || !is_int($claims['iat'])) return null;
  if ($claims['exp'] < $now - $leeway || $claims['iat'] > $now + $leeway) return null;
  if (isset($claims['auth_time']) && is_int($claims['auth_time']) && $claims['auth_time'] > $now + $leeway) return null;
  // Only Google sign-in is accepted for listener accounts.
  if (($claims['firebase']['sign_in_provider'] ?? '') !== 'google.com') return null;
  return $claims;
}

function rivune_users_https(): bool { return !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off'; }

function rivune_users_set_cookie(string $value, int $expires): void {
  setcookie(RIVUNE_USER_COOKIE, $value, ['expires' => $expires, 'path' => '/', 'secure' => rivune_users_https(), 'httponly' => true, 'samesite' => 'Lax']);
}

/** Create/update a Firebase account and its restorable public profile. */
function rivune_user_upsert(PDO $pdo, string $firebaseUid, array $profile = []): int {
  rivune_users_ensure($pdo);
  $clean = static function ($value, int $max): string {
    if (!is_string($value)) return '';
    $value = trim(preg_replace('/[\\x00-\\x1F\\x7F]/u', '', $value) ?? '');
    return function_exists('mb_substr') ? mb_substr($value, 0, $max, 'UTF-8') : substr($value, 0, $max);
  };
  $name = $clean($profile['name'] ?? '', 120);
  $email = $clean($profile['email'] ?? '', 200);
  $photo = $clean($profile['photoURL'] ?? ($profile['picture'] ?? ''), 600);
  // Only retain secure image URLs from the verified Firebase token.
  if ($photo !== '' && (parse_url($photo, PHP_URL_SCHEME) !== 'https' || !filter_var($photo, FILTER_VALIDATE_URL))) $photo = '';

  $now = time();
  $pdo->prepare("INSERT INTO users (firebase_uid, display_name, email, photo_url, created_at, last_login_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE last_login_at = VALUES(last_login_at),
        display_name = IF(VALUES(display_name) <> '', VALUES(display_name), display_name),
        email = IF(VALUES(email) <> '', VALUES(email), email),
        photo_url = IF(VALUES(photo_url) <> '', VALUES(photo_url), photo_url)")
      ->execute([$firebaseUid, $name, $email, $photo, $now, $now]);
  $find = $pdo->prepare("SELECT id FROM users WHERE firebase_uid = ? LIMIT 1");
  $find->execute([$firebaseUid]);
  $userId = (int)$find->fetchColumn();
  if ($userId <= 0) throw new RuntimeException('Account could not be created.');
  return $userId;
}

/** Start a session for $userId on this device (ends any previous one) and set the cookie. */
function rivune_user_start_session(PDO $pdo, int $userId): void {
  rivune_users_ensure($pdo);
  $now = time();
  rivune_user_logout($pdo);
  $token = bin2hex(random_bytes(32));
  $expires = $now + RIVUNE_USER_SESSION_DAYS * 86400;
  $pdo->prepare("INSERT INTO user_sessions (user_id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?)")
      ->execute([$userId, hash('sha256', $token), $now, $expires]);
  // Routine maintenance: drop expired or long-revoked records in a small batch.
  try { $pdo->prepare("DELETE FROM user_sessions WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?) LIMIT 200")->execute([$now - 86400, $now - 7 * 86400]); } catch (Throwable $e) {}
  try { $pdo->prepare("DELETE FROM auth_handoffs WHERE expires_at < ? LIMIT 200")->execute([$now - 3600]); } catch (Throwable $e) {}
  rivune_users_set_cookie($token, $expires);
}

/** Create or update the account for a Firebase user and start a session on this device. */
function rivune_user_login(PDO $pdo, string $firebaseUid, array $profile = []): int {
  $userId = rivune_user_upsert($pdo, $firebaseUid, $profile);
  rivune_user_start_session($pdo, $userId);
  return $userId;
}

/**
 * App sign-in hand-off. The Android app signs in through the system browser; the browser
 * obtains a one-time code, and the app redeems it inside its own WebView to get its session.
 * The code is bound to a secret the app generated (the nonce), so a code is useless to
 * anyone who does not hold that nonce, and it works once within two minutes.
 */
function rivune_handoff_ensure(PDO $pdo): void {
  static $done = false;
  if ($done) return;
  $done = true;
  rivune_users_ensure($pdo);
  $pdo->exec("CREATE TABLE IF NOT EXISTS auth_handoffs (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    code_hash CHAR(64) NOT NULL,
    nonce_hash CHAR(64) NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    created_at BIGINT UNSIGNED NOT NULL,
    expires_at BIGINT UNSIGNED NOT NULL,
    used_at BIGINT UNSIGNED NULL DEFAULT NULL,
    UNIQUE KEY uniq_auth_handoffs_code (code_hash),
    INDEX idx_auth_handoffs_expiry (expires_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
}

function rivune_handoff_valid_nonce($nonce): bool { return is_string($nonce) && preg_match('/\A[0-9a-f]{32}\z/', $nonce) === 1; }

/** Issue a one-time code for $userId, bound to the app's nonce. */
function rivune_handoff_create(PDO $pdo, int $userId, string $nonce): string {
  rivune_handoff_ensure($pdo);
  $code = bin2hex(random_bytes(32));
  $now = time();
  $pdo->prepare("INSERT INTO auth_handoffs (code_hash, nonce_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
      ->execute([hash('sha256', $code), hash('sha256', $nonce), $userId, $now, $now + 120]);
  return $code;
}

/** Redeem a code (once). Returns the user id, or null when the code or nonce is wrong, used or expired. */
function rivune_handoff_redeem(PDO $pdo, string $code, string $nonce): ?int {
  if (!preg_match('/\A[0-9a-f]{64}\z/', $code) || !rivune_handoff_valid_nonce($nonce)) return null;
  rivune_handoff_ensure($pdo);
  $now = time();
  $claim = $pdo->prepare("UPDATE auth_handoffs SET used_at = ? WHERE code_hash = ? AND nonce_hash = ? AND used_at IS NULL AND expires_at > ?");
  $claim->execute([$now, hash('sha256', $code), hash('sha256', $nonce), $now]);
  if ($claim->rowCount() !== 1) return null;
  $find = $pdo->prepare("SELECT user_id FROM auth_handoffs WHERE code_hash = ? LIMIT 1");
  $find->execute([hash('sha256', $code)]);
  $userId = $find->fetchColumn();
  return $userId === false ? null : (int)$userId;
}

/** Revoke this device's session and clear its cookie. */
function rivune_user_logout(PDO $pdo): void {
  $token = $_COOKIE[RIVUNE_USER_COOKIE] ?? null;
  if (is_string($token) && preg_match('/^[0-9a-f]{64}$/', $token)) {
    try { $pdo->prepare("UPDATE user_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL")->execute([time(), hash('sha256', $token)]); } catch (Throwable $e) {}
  }
  rivune_users_set_cookie('', time() - 3600);
  unset($_COOKIE[RIVUNE_USER_COOKIE]);
}

/** The signed-in listener for this request, or null (guest). */
function rivune_current_user(PDO $pdo): ?array {
  $token = $_COOKIE[RIVUNE_USER_COOKIE] ?? null;
  if (!is_string($token) || !preg_match('/^[0-9a-f]{64}$/', $token)) return null;
  try {
    rivune_users_ensure($pdo);
    $stmt = $pdo->prepare("SELECT u.id, u.display_name, u.email, u.photo_url
      FROM user_sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? LIMIT 1");
    $stmt->execute([hash('sha256', $token), time()]);
    $user = $stmt->fetch(PDO::FETCH_ASSOC);
    return !$user ? null : [
      'id' => (int)$user['id'],
      'name' => (string)$user['display_name'],
      'email' => (string)$user['email'],
      'photoURL' => (string)$user['photo_url']
    ];
  } catch (Throwable $e) { return null; }
}

/**
 * Guard for state-changing JSON/multipart requests from the page: a custom header
 * (forces a CORS preflight) and, when the browser sends one, a same-site Origin.
 * Returns an error message, or null when the request is acceptable.
 */
function rivune_same_origin_post_error(): ?string {
  if (($_SERVER['HTTP_X_REQUESTED_WITH'] ?? '') !== 'rivune') return 'Bad request.';
  $origin = $_SERVER['HTTP_ORIGIN'] ?? '';
  if ($origin !== '') {
    $originHost = parse_url($origin, PHP_URL_HOST);
    $host = preg_replace('/:\d+$/', '', (string)($_SERVER['HTTP_HOST'] ?? ''));
    if (!is_string($originHost) || strcasecmp($originHost, $host) !== 0) return 'Bad request.';
  }
  return null;
}
