<?php
declare(strict_types=1);
require __DIR__ . '/lib/bootstrap.php';
require __DIR__ . '/lib/user_auth.php';

// Listener sign-in API. The page signs in with Firebase (Google), then posts the
// Firebase ID token here; the server verifies it and starts a per-device session.
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, private, max-age=0');
header('Vary: Cookie');

function auth_reply(array $payload, int $status = 200) {
  http_response_code($status);
  echo json_encode($payload, JSON_UNESCAPED_SLASHES);
  exit;
}

$action = (string)($_GET['action'] ?? 'me');
$isPost = ($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST';

if ($isPost) {
  // A custom header forces a CORS preflight, and the Origin must be this site.
  if (($_SERVER['HTTP_X_REQUESTED_WITH'] ?? '') !== 'rivune') auth_reply(['ok' => false, 'error' => 'Bad request.'], 400);
  $origin = $_SERVER['HTTP_ORIGIN'] ?? '';
  if ($origin !== '') {
    $originHost = parse_url($origin, PHP_URL_HOST);
    $host = preg_replace('/:\d+$/', '', (string)($_SERVER['HTTP_HOST'] ?? ''));
    if (!is_string($originHost) || strcasecmp($originHost, $host) !== 0) auth_reply(['ok' => false, 'error' => 'Bad request.'], 403);
  }
}

try {
  if ($action === 'me' && !$isPost) {
    $user = rivune_current_user($pdo);
    auth_reply(['ok' => true, 'loggedIn' => $user !== null]);
  }
  if ($action === 'login' && $isPost) {
    $input = json_decode((string)file_get_contents('php://input', false, null, 0, 8192), true);
    $token = is_array($input) ? ($input['idToken'] ?? null) : null;
    if (!is_string($token) || $token === '') auth_reply(['ok' => false, 'error' => 'Missing sign-in token.'], 400);
    $certs = rivune_firebase_certs();
    if (!$certs) auth_reply(['ok' => false, 'error' => 'Sign-in is temporarily unavailable. Try again shortly.'], 503);
    $claims = rivune_verify_firebase_token($token, $certs);
    if ($claims === null) auth_reply(['ok' => false, 'error' => 'Your sign-in could not be verified. Try again.'], 401);
    rivune_user_login($pdo, (string)$claims['sub']);
    auth_reply(['ok' => true, 'loggedIn' => true]);
  }
  if ($action === 'logout' && $isPost) {
    rivune_user_logout($pdo);
    auth_reply(['ok' => true, 'loggedIn' => false]);
  }
  auth_reply(['ok' => false, 'error' => 'Unknown request.'], 404);
} catch (Throwable $e) {
  auth_reply(['ok' => false, 'error' => 'Sign-in failed. Try again.'], 500);
}
