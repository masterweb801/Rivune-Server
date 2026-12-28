<?php
declare(strict_types=1);
require __DIR__ . '/lib/bootstrap.php';
require __DIR__ . '/lib/user_auth.php';

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, private, max-age=0');
header('Vary: Cookie');

// Pair Play, phase 1: proposals, linking, unlinking. Playback state lives in Realtime Database (phase 2).
const PAIR_PROTOCOL = 1;
const PAIR_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0, O, 1 or I
const PAIR_CODE_LENGTH = 8;
const PAIR_PROPOSAL_SECONDS = 900;          // a proposal code expires 15 minutes after it is sent
const PAIR_UNLINK_COOLDOWN_SECONDS = 0;     // 24 hours before launch; off while testing
const PAIR_MIN_AGE = 18;                    // Pair Play is for 18 and older

function pair_reply(array $data, int $status = 200): void {
  http_response_code($status);
  echo json_encode($data, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
  exit;
}

function pair_tables(PDO $pdo): void {
  static $ready = false;
  if ($ready) return;
  $ready = true;
  rivune_users_ensure($pdo);
  $pdo->exec("CREATE TABLE IF NOT EXISTS pairs (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_a_id BIGINT UNSIGNED NOT NULL,
    user_b_id BIGINT UNSIGNED NOT NULL,
    created_at BIGINT UNSIGNED NOT NULL,
    unlinked_at BIGINT UNSIGNED NULL,
    INDEX idx_pairs_a (user_a_id, unlinked_at),
    INDEX idx_pairs_b (user_b_id, unlinked_at),
    CONSTRAINT fk_pairs_a FOREIGN KEY (user_a_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_pairs_b FOREIGN KEY (user_b_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
  $pdo->exec("CREATE TABLE IF NOT EXISTS pair_proposals (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    sender_user_id BIGINT UNSIGNED NOT NULL,
    code_hash CHAR(64) NOT NULL,
    created_at BIGINT UNSIGNED NOT NULL,
    expires_at BIGINT UNSIGNED NOT NULL,
    used_at BIGINT UNSIGNED NULL,
    UNIQUE KEY uniq_pair_proposals_code (code_hash),
    INDEX idx_pair_proposals_sender (sender_user_id),
    CONSTRAINT fk_pair_proposals_sender FOREIGN KEY (sender_user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
  $pdo->exec("CREATE TABLE IF NOT EXISTS pair_queue (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    pair_id BIGINT UNSIGNED NOT NULL,
    position INT UNSIGNED NOT NULL DEFAULT 0,
    track_id BIGINT UNSIGNED NOT NULL,
    added_by_user_id BIGINT UNSIGNED NOT NULL,
    INDEX idx_pair_queue_pair (pair_id, position),
    CONSTRAINT fk_pair_queue_pair FOREIGN KEY (pair_id) REFERENCES pairs(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
  // One birth date per account, set once. Only the date is kept here, not in the users table.
  $pdo->exec("CREATE TABLE IF NOT EXISTS pair_ages (
    user_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
    birth_date DATE NOT NULL,
    saved_at BIGINT UNSIGNED NOT NULL,
    CONSTRAINT fk_pair_ages_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
}

/** Removes codes that were never used and have expired. Runs on each request that makes a code, so no scheduled job is needed. */
function pair_sweep(PDO $pdo): void {
  $pdo->prepare('DELETE FROM pair_proposals WHERE used_at IS NULL AND expires_at < ?')->execute([time()]);
}

/** The open pair for a user, with the partner's public profile (name and photo only). */
function pair_open_for(PDO $pdo, int $userId): ?array {
  $stmt = $pdo->prepare("SELECT p.id, p.user_a_id, p.user_b_id, p.created_at FROM pairs p
    WHERE p.unlinked_at IS NULL AND (p.user_a_id = ? OR p.user_b_id = ?) LIMIT 1");
  $stmt->execute([$userId, $userId]);
  $pair = $stmt->fetch(PDO::FETCH_ASSOC);
  if (!$pair) return null;
  $partnerId = (int)$pair['user_a_id'] === $userId ? (int)$pair['user_b_id'] : (int)$pair['user_a_id'];
  $partner = $pdo->prepare('SELECT display_name, photo_url FROM users WHERE id = ? LIMIT 1');
  $partner->execute([$partnerId]);
  $row = $partner->fetch(PDO::FETCH_ASSOC) ?: ['display_name' => '', 'photo_url' => ''];
  return [
    'id' => (int)$pair['id'],
    'created_at' => (int)$pair['created_at'],
    'partner' => ['id' => $partnerId, 'name' => (string)$row['display_name'], 'photoURL' => (string)$row['photo_url']],
  ];
}

function pair_open_proposal(PDO $pdo, int $userId): ?array {
  $stmt = $pdo->prepare('SELECT expires_at FROM pair_proposals WHERE sender_user_id = ? AND used_at IS NULL AND expires_at > ? ORDER BY id DESC LIMIT 1');
  $stmt->execute([$userId, time()]);
  $expires = $stmt->fetchColumn();
  return $expires === false ? null : ['expires_at' => (int)$expires];
}

/** Codes are typed or pasted, so spaces, dashes and case do not matter. */
function pair_normal_code(string $value): ?string {
  $code = strtoupper((string)preg_replace('/[\s-]+/', '', $value));
  return preg_match('/^[' . PAIR_CODE_ALPHABET . ']{' . PAIR_CODE_LENGTH . '}$/', $code) ? $code : null;
}

function pair_new_code(): string {
  $alphabet = PAIR_CODE_ALPHABET;
  $code = '';
  for ($i = 0; $i < PAIR_CODE_LENGTH; $i++) $code .= $alphabet[random_int(0, strlen($alphabet) - 1)];
  return $code;
}

function pair_birth_date(PDO $pdo, int $userId): ?string {
  $stmt = $pdo->prepare('SELECT birth_date FROM pair_ages WHERE user_id = ? LIMIT 1');
  $stmt->execute([$userId]);
  $value = $stmt->fetchColumn();
  return $value === false ? null : (string)$value;
}

/** Whole years for a YYYY-MM-DD date, or null when the date is not valid or not in the past. */
function pair_age_years(string $iso): ?int {
  $dob = DateTimeImmutable::createFromFormat('!Y-m-d', $iso);
  if (!$dob || $dob->format('Y-m-d') !== $iso) return null;
  $today = new DateTimeImmutable('today');
  if ($dob > $today || (int)$dob->format('Y') < 1900) return null;
  return (int)$dob->diff($today)->y;
}

/** The reason an account may not propose or accept yet, or null when it may. Checked on the server for every link. */
function pair_gate_error(PDO $pdo, int $userId): ?array {
  $dob = pair_birth_date($pdo, $userId);
  if ($dob === null) return ['error' => 'Add your birth date first.', 'code' => 'birth_date_required'];
  $age = pair_age_years($dob);
  if ($age === null || $age < PAIR_MIN_AGE) {
    return ['error' => 'Pair Play is for listeners aged ' . PAIR_MIN_AGE . ' or older.', 'code' => 'too_young'];
  }
  return null;
}

pair_tables($pdo);
$user = rivune_current_user($pdo);
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$action = (string)($_GET['action'] ?? '');

if ($method === 'GET' && $action === 'status') {
  if (!$user) pair_reply(['ok' => true, 'protocol' => PAIR_PROTOCOL, 'signedIn' => false]);
  $pair = pair_open_for($pdo, $user['id']);
  pair_reply([
    'ok' => true,
    'protocol' => PAIR_PROTOCOL,
    'signedIn' => true,
    'birthDateSet' => pair_birth_date($pdo, $user['id']) !== null,
    'adult' => pair_gate_error($pdo, $user['id']) === null,
    'pair' => $pair,
    'proposal' => $pair ? null : pair_open_proposal($pdo, $user['id']),
  ]);
}

if ($method !== 'POST') pair_reply(['ok' => false, 'error' => 'Unknown request.'], 404);
if (!$user) pair_reply(['ok' => false, 'error' => 'Sign in to pair with a listener.'], 401);
$originError = rivune_same_origin_post_error();
if ($originError !== null) pair_reply(['ok' => false, 'error' => $originError], 400);

$input = json_decode((string)file_get_contents('php://input', false, null, 0, 4096), true);
if (!is_array($input)) pair_reply(['ok' => false, 'error' => 'Invalid request.'], 400);
$action = (string)($input['action'] ?? '');
$me = $user['id'];

if ($action === 'birth_date') {
  $iso = trim((string)($input['birth_date'] ?? ''));
  if (pair_birth_date($pdo, $me) !== null) pair_reply(['ok' => false, 'error' => 'Your birth date is already saved.'], 409);
  $age = pair_age_years($iso);
  if ($age === null) pair_reply(['ok' => false, 'error' => 'Enter a valid birth date.'], 422);
  $pdo->prepare('INSERT INTO pair_ages (user_id, birth_date, saved_at) VALUES (?,?,?)')->execute([$me, $iso, time()]);
  pair_reply(['ok' => true, 'adult' => $age >= PAIR_MIN_AGE]);
}

if ($action === 'create') {
  $gate = pair_gate_error($pdo, $me);
  if ($gate !== null) pair_reply(['ok' => false] + $gate, 403);
  if (pair_open_for($pdo, $me)) pair_reply(['ok' => false, 'error' => 'Unlink your current pair before pairing with someone else.'], 409);
  pair_sweep($pdo);
  $pdo->prepare('DELETE FROM pair_proposals WHERE sender_user_id = ? AND used_at IS NULL')->execute([$me]);
  $now = time();
  for ($attempt = 0; $attempt < 5; $attempt++) {
    $code = pair_new_code();
    try {
      $pdo->prepare('INSERT INTO pair_proposals (sender_user_id, code_hash, created_at, expires_at) VALUES (?,?,?,?)')
        ->execute([$me, hash('sha256', $code), $now, $now + PAIR_PROPOSAL_SECONDS]);
      // The code is shown once; only its hash is stored.
      pair_reply(['ok' => true, 'code' => $code, 'expires_at' => $now + PAIR_PROPOSAL_SECONDS]);
    } catch (PDOException $e) {
      if ($e->getCode() !== '23000') throw $e; // retry only on a code clash
    }
  }
  pair_reply(['ok' => false, 'error' => 'Could not make a proposal code. Please try again.'], 500);
}

if ($action === 'cancel') {
  $pdo->prepare('DELETE FROM pair_proposals WHERE sender_user_id = ? AND used_at IS NULL')->execute([$me]);
  pair_reply(['ok' => true]);
}

if ($action === 'decline') {
  $code = pair_normal_code((string)($input['code'] ?? ''));
  if ($code === null) pair_reply(['ok' => false, 'error' => 'That code is not valid.'], 422);
  // Declining removes the proposal. The sender sees that it is gone and is not told who declined.
  $stmt = $pdo->prepare('DELETE FROM pair_proposals WHERE code_hash = ? AND used_at IS NULL AND expires_at > ? AND sender_user_id <> ?');
  $stmt->execute([hash('sha256', $code), time(), $me]);
  if ($stmt->rowCount() === 0) pair_reply(['ok' => false, 'error' => 'That code is not valid or has expired.'], 404);
  pair_reply(['ok' => true]);
}

if ($action === 'accept') {
  $code = pair_normal_code((string)($input['code'] ?? ''));
  if ($code === null) pair_reply(['ok' => false, 'error' => 'That code is not valid.'], 422);
  $gate = pair_gate_error($pdo, $me);
  if ($gate !== null) pair_reply(['ok' => false] + $gate, 403);
  if (pair_open_for($pdo, $me)) pair_reply(['ok' => false, 'error' => 'Unlink your current pair first.'], 409);
  $pdo->beginTransaction();
  try {
    $find = $pdo->prepare('SELECT id, sender_user_id FROM pair_proposals WHERE code_hash = ? AND used_at IS NULL AND expires_at > ? LIMIT 1 FOR UPDATE');
    $find->execute([hash('sha256', $code), time()]);
    $proposal = $find->fetch(PDO::FETCH_ASSOC);
    if (!$proposal) { $pdo->rollBack(); pair_reply(['ok' => false, 'error' => 'That code is not valid or has expired.'], 404); }
    $sender = (int)$proposal['sender_user_id'];
    if ($sender === $me) { $pdo->rollBack(); pair_reply(['ok' => false, 'error' => 'You cannot accept your own proposal.'], 422); }
    if (pair_open_for($pdo, $sender)) { $pdo->rollBack(); pair_reply(['ok' => false, 'error' => 'That listener is already paired.'], 409); }
    if (PAIR_UNLINK_COOLDOWN_SECONDS > 0) {
      $recent = $pdo->prepare('SELECT 1 FROM pairs WHERE unlinked_at > ? AND ((user_a_id=? AND user_b_id=?) OR (user_a_id=? AND user_b_id=?)) LIMIT 1');
      $recent->execute([time() - PAIR_UNLINK_COOLDOWN_SECONDS, $sender, $me, $me, $sender]);
      if ($recent->fetchColumn()) { $pdo->rollBack(); pair_reply(['ok' => false, 'error' => 'You cannot pair with this listener again yet.'], 423); }
    }
    $pdo->prepare('INSERT INTO pairs (user_a_id, user_b_id, created_at) VALUES (?,?,?)')->execute([$sender, $me, time()]);
    // A linked pair ends every other open proposal for both accounts.
    $pdo->prepare('DELETE FROM pair_proposals WHERE used_at IS NULL AND (sender_user_id = ? OR sender_user_id = ?)')->execute([$sender, $me]);
    $pdo->commit();
  } catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    throw $e;
  }
  pair_reply(['ok' => true, 'pair' => pair_open_for($pdo, $me)]);
}

if ($action === 'leave') {
  $pair = pair_open_for($pdo, $me);
  if (!$pair) pair_reply(['ok' => false, 'error' => 'You are not paired.'], 404);
  $pdo->beginTransaction();
  $pdo->prepare('DELETE FROM pair_queue WHERE pair_id = ?')->execute([$pair['id']]);
  $pdo->prepare('UPDATE pairs SET unlinked_at = ? WHERE id = ? AND unlinked_at IS NULL')->execute([time(), $pair['id']]);
  $pdo->commit();
  pair_reply(['ok' => true]);
}

pair_reply(['ok' => false, 'error' => 'Unknown request.'], 404);
