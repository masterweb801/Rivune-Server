<?php
declare(strict_types=1);

/**
 * Shared database-backed fixed-window rate limiter.
 * Client addresses are HMACed before storage; raw IP addresses are never persisted.
 */
function rivune_rate_limit(PDO $pdo, string $scope, int $maximum, int $windowSeconds, string $subject = ''): array {
  static $tableReady = false;
  if ($maximum < 1 || $windowSeconds < 1) throw new InvalidArgumentException('Invalid rate limit.');
  if (!$tableReady) {
    $pdo->exec("CREATE TABLE IF NOT EXISTS rivune_rate_limits (
      bucket_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
      window_started_at BIGINT UNSIGNED NOT NULL,
      hits INT UNSIGNED NOT NULL DEFAULT 0,
      updated_at BIGINT UNSIGNED NOT NULL,
      INDEX idx_rivune_rate_limits_updated (updated_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
    $tableReady = true;
  }

  global $config;
  $secret = (string)($config['admin_pass_hash'] ?? '');
  if ($secret === '') $secret = (string)($config['db_pass'] ?? '');
  if ($secret === '') throw new RuntimeException('Rate-limit secret unavailable.');

  $address = (string)($_SERVER['REMOTE_ADDR'] ?? 'unknown');
  $identity = hash_hmac('sha256', $scope . "\n" . $address . "\n" . $subject, $secret);
  $now = time();
  $cutoff = $now - $windowSeconds;

  // The single upsert is atomic under concurrent requests.
  $stmt = $pdo->prepare("INSERT INTO rivune_rate_limits (bucket_hash, window_started_at, hits, updated_at)
    VALUES (?, ?, 1, ?)
    ON DUPLICATE KEY UPDATE
      hits = IF(window_started_at <= ?, 1, LEAST(hits + 1, 4294967295)),
      window_started_at = IF(window_started_at <= ?, VALUES(window_started_at), window_started_at),
      updated_at = VALUES(updated_at)");
  $stmt->execute([$identity, $now, $now, $cutoff, $cutoff]);

  $read = $pdo->prepare('SELECT hits, window_started_at FROM rivune_rate_limits WHERE bucket_hash = ? LIMIT 1');
  $read->execute([$identity]);
  $row = $read->fetch(PDO::FETCH_ASSOC);
  if (!$row) throw new RuntimeException('Rate-limit state unavailable.');

  if (random_int(1, 100) === 1) {
    try { $pdo->prepare('DELETE FROM rivune_rate_limits WHERE updated_at < ? LIMIT 200')->execute([$now - 86400]); } catch (Throwable $ignored) {}
  }

  $started = (int)$row['window_started_at'];
  return [
    'allowed' => (int)$row['hits'] <= $maximum,
    'retry_after' => max(1, $windowSeconds - max(0, $now - $started))
  ];
}

/** Emit a consistent JSON 429 response and stop the request. */
function rivune_rate_limit_reject(array $limit, string $message = 'Too many requests. Please wait and try again.'): void {
  http_response_code(429);
  header('Retry-After: ' . (int)($limit['retry_after'] ?? 1));
  header('Cache-Control: no-store, private, max-age=0');
  echo json_encode(['ok' => false, 'error' => $message, 'retry_after' => (int)($limit['retry_after'] ?? 1)], JSON_UNESCAPED_SLASHES);
  exit;
}
