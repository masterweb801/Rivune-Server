<?php
declare(strict_types=1);
require __DIR__ . '/lib/bootstrap.php';
require __DIR__ . '/lib/user_auth.php';
require_once __DIR__ . '/lib/rate_limit.php';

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
  $originError = rivune_same_origin_post_error();
  if ($originError !== null) auth_reply(['ok' => false, 'error' => $originError], 400);
}

if ($action === 'redeem' && !$isPost) {
  // Only the RIVUNE app's WebView sends this header; a link opened in a normal browser cannot, which stops
  // login-CSRF (forcing a victim into an attacker's account with a pre-made code + nonce).
  if (($_SERVER['HTTP_X_RIVUNE_APP'] ?? '') !== '1') {
    http_response_code(400);
    header('Content-Type: text/plain; charset=utf-8');
    exit('Open this sign-in from the RIVUNE app.');
  }
  try {
    $limitState = rivune_rate_limit($pdo, 'auth-redeem', 12, 600);
    if (!$limitState['allowed']) rivune_rate_limit_reject($limitState, 'Too many sign-in attempts. Please wait before trying again.');
  } catch (Throwable $e) { http_response_code(503); exit('Sign-in is temporarily unavailable. Try again shortly.'); }
  // Runs inside the app's WebView: trade the one-time code for this device's session, then open the app.
  header('Content-Type: text/html; charset=utf-8');
  header('Referrer-Policy: no-referrer');
  $userId = null;
  try { $userId = rivune_handoff_redeem($pdo, (string)($_GET['code'] ?? ''), (string)($_GET['n'] ?? '')); } catch (Throwable $e) {}
  if ($userId === null) {
    http_response_code(400);
    echo '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>RIVUNE</title><body style="font-family:system-ui;background:#11111d;color:#fff;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center;padding:24px"><div><h1 style="font-size:20px">That sign-in link has expired</h1><p style="color:#aaa">Go back and try logging in again.</p><p><a style="color:#b9a2ff" href="./">Back to RIVUNE</a></p></div>';
    exit;
  }
  try { rivune_user_start_session($pdo, $userId); } catch (Throwable $e) { http_response_code(500); exit('Sign-in failed. Try again.'); }
  // The profile (name, photo) travels in the URL fragment, which never reaches the server; keep it on this device.
  echo '<!doctype html><meta charset="utf-8"><title>RIVUNE</title><script>try{var m=/[#&]p=([A-Za-z0-9_-]+)/.exec(location.hash);if(m){var j=decodeURIComponent(escape(atob(m[1].replace(/-/g,"+").replace(/_/g,"/"))));var o=JSON.parse(j);localStorage.setItem("rivune-auth-profile",JSON.stringify({name:String(o.name||"").slice(0,120),email:String(o.email||"").slice(0,200),photoURL:String(o.photoURL||"").slice(0,600)}));}}catch(e){}location.replace("./");</script>';
  exit;
}

try {
  if ($isPost && in_array($action, ['login','handoff','profile','logout'], true)) {
    $limits = ['login'=>[10,600], 'handoff'=>[10,600], 'profile'=>[30,600], 'logout'=>[20,600]];
    [$maximum,$window] = $limits[$action];
    $limitState = rivune_rate_limit($pdo, 'auth-' . $action, $maximum, $window);
    if (!$limitState['allowed']) rivune_rate_limit_reject($limitState, 'Too many sign-in requests. Please wait before trying again.');
  }
  if ($action === 'me' && !$isPost) {
    $user = rivune_current_user($pdo);
    auth_reply([
      'ok' => true,
      'loggedIn' => $user !== null,
      'accountId' => $user !== null ? (string)$user['id'] : null,
      'profile' => $user !== null ? [
        'name' => (string)($user['name'] ?? ''),
        'email' => (string)($user['email'] ?? ''),
        'photoURL' => (string)($user['photoURL'] ?? '')
      ] : null
    ]);
  }
  if ($action === 'login' && $isPost) {
    $input = json_decode((string)file_get_contents('php://input', false, null, 0, 8192), true);
    $token = is_array($input) ? ($input['idToken'] ?? null) : null;
    if (!is_string($token) || $token === '') auth_reply(['ok' => false, 'error' => 'Missing sign-in token.'], 400);
    $certs = rivune_firebase_certs();
    if (!$certs) auth_reply(['ok' => false, 'error' => 'Sign-in is temporarily unavailable. Try again shortly.'], 503);
    $claims = rivune_verify_firebase_token($token, $certs);
    if ($claims === null) auth_reply(['ok' => false, 'error' => 'Your sign-in could not be verified. Try again.'], 401);
    rivune_user_login($pdo, (string)$claims['sub'], [
      'name' => (string)($claims['name'] ?? ''),
      'email' => (string)($claims['email'] ?? ''),
      'photoURL' => (string)($claims['picture'] ?? '')
    ]);
    auth_reply(['ok' => true, 'loggedIn' => true]);
  }
  if ($action === 'profile' && $isPost) {
    // Refresh profile fields for an existing session without rotating its session cookie.
    $input = json_decode((string)file_get_contents('php://input', false, null, 0, 8192), true);
    $token = is_array($input) ? ($input['idToken'] ?? null) : null;
    if (!is_string($token) || $token === '') auth_reply(['ok' => false, 'error' => 'Missing sign-in token.'], 400);
    $certs = rivune_firebase_certs();
    if (!$certs) auth_reply(['ok' => false, 'error' => 'Sign-in is temporarily unavailable. Try again shortly.'], 503);
    $claims = rivune_verify_firebase_token($token, $certs);
    if ($claims === null) auth_reply(['ok' => false, 'error' => 'Your sign-in could not be verified. Try again.'], 401);

    $current = rivune_current_user($pdo);
    if ($current === null) auth_reply(['ok' => false, 'error' => 'Your session has expired. Sign in again.'], 401);
    $owner = $pdo->prepare("SELECT firebase_uid FROM users WHERE id = ? LIMIT 1");
    $owner->execute([(int)$current['id']]);
    if (!hash_equals((string)$owner->fetchColumn(), (string)$claims['sub'])) {
      auth_reply(['ok' => false, 'error' => 'This account does not match the active session.'], 403);
    }
    rivune_user_upsert($pdo, (string)$claims['sub'], [
      'name' => (string)($claims['name'] ?? ''),
      'email' => (string)($claims['email'] ?? ''),
      'photoURL' => (string)($claims['picture'] ?? '')
    ]);
    auth_reply(['ok' => true, 'profileUpdated' => true]);
  }
  if ($action === 'handoff' && $isPost) {
    // Browser step of the app sign-in: verify Firebase, then hand the app a one-time code.
    $input = json_decode((string)file_get_contents('php://input', false, null, 0, 8192), true);
    $token = is_array($input) ? ($input['idToken'] ?? null) : null;
    $nonce = is_array($input) ? ($input['nonce'] ?? null) : null;
    if (!is_string($token) || $token === '' || !rivune_handoff_valid_nonce($nonce)) auth_reply(['ok' => false, 'error' => 'Missing sign-in details.'], 400);
    $certs = rivune_firebase_certs();
    if (!$certs) auth_reply(['ok' => false, 'error' => 'Sign-in is temporarily unavailable. Try again shortly.'], 503);
    $claims = rivune_verify_firebase_token($token, $certs);
    if ($claims === null) auth_reply(['ok' => false, 'error' => 'Your sign-in could not be verified. Try again.'], 401);
    $userId = rivune_user_upsert($pdo, (string)$claims['sub'], [
      'name' => (string)($claims['name'] ?? ''),
      'email' => (string)($claims['email'] ?? ''),
      'photoURL' => (string)($claims['picture'] ?? '')
    ]);
    auth_reply(['ok' => true, 'code' => rivune_handoff_create($pdo, $userId, (string)$nonce)]);
  }
  if ($action === 'logout' && $isPost) {
    rivune_user_logout($pdo);
    auth_reply(['ok' => true, 'loggedIn' => false]);
  }
  auth_reply(['ok' => false, 'error' => 'Unknown request.'], 404);
} catch (Throwable $e) {
  auth_reply(['ok' => false, 'error' => 'Sign-in failed. Try again.'], 500);
}
