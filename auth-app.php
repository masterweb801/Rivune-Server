<?php
declare(strict_types=1);
// Browser step of signing in from the RIVUNE Android app. The app opens this page in the system
// browser (where Google/Facebook sign-in works), then this page returns to the app with a one-time code.
header('Cache-Control: no-store, private, max-age=0');
header('Referrer-Policy: no-referrer');
header('X-Frame-Options: DENY');
$provider = ($_GET['provider'] ?? '') === 'facebook' ? 'facebook' : 'google';
$nonce = (string)($_GET['n'] ?? '');
$validNonce = preg_match('/\A[0-9a-f]{32}\z/', $nonce) === 1;
$label = $provider === 'facebook' ? 'Facebook' : 'Google';
?><!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<meta name="color-scheme" content="dark">
<title>Log in to RIVUNE</title>
<style>
  :root{color-scheme:dark}
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#f3f0ff;
    background:radial-gradient(80% 50% at 50% 0%,#33256b 0%,transparent 70%),#10101b}
  main{width:min(380px,100%);text-align:center}
  img{width:72px;height:72px;border-radius:20px;box-shadow:0 0 0 2px rgba(211,175,55,.6),0 14px 40px rgba(121,85,220,.5)}
  h1{margin:22px 0 8px;font-size:24px;letter-spacing:-.01em}
  p{margin:0 0 22px;color:#b4aed0;line-height:1.55;font-size:15px}
  button,a.btn{display:flex;align-items:center;justify-content:center;gap:10px;width:100%;min-height:54px;border:0;border-radius:16px;font:inherit;font-weight:700;font-size:16px;cursor:pointer;text-decoration:none}
  button.primary,a.btn{background:linear-gradient(145deg,#8a62ee,#6240c8);color:#fff;box-shadow:0 12px 28px -8px rgba(121,85,220,.8)}
  button[disabled]{opacity:.55;cursor:default}
  .note{margin-top:18px;font-size:13px;color:#8d87aa}
  .err{color:#ff8a8f}
  [hidden]{display:none!important}
</style>
</head>
<body>
<main>
  <img src="public/assets/rivune-logo.png" alt="" width="72" height="72">
  <h1>Log in to RIVUNE</h1>
  <?php if (!$validNonce): ?>
    <p class="err">This page is opened from the RIVUNE app. Go back to the app and tap log in.</p>
  <?php else: ?>
    <p id="msg">Continue with <?= htmlspecialchars($label, ENT_QUOTES) ?> to sign in. You'll come straight back to the app.</p>
    <button class="primary" id="go" type="button" disabled>Continue with <?= htmlspecialchars($label, ENT_QUOTES) ?></button>
    <a class="btn" id="open" hidden href="#">Open RIVUNE</a>
    <p class="note" id="note"></p>
  <?php endif; ?>
</main>
<?php if ($validNonce): ?>
<script src="assets/js/firebase-config.js?v=<?= (int) @filemtime(__DIR__ . '/assets/js/firebase-config.js') ?>"></script>
<script>
(function () {
  var provider = <?= json_encode($provider) ?>, nonce = <?= json_encode($nonce) ?>;
  var SDK = 'https://www.gstatic.com/firebasejs/10.12.2/';
  var go = document.getElementById('go'), msg = document.getElementById('msg'), note = document.getElementById('note'), openLink = document.getElementById('open');
  var fb = null;
  function say(text, isError) { msg.textContent = text; msg.className = isError ? 'err' : ''; }
  function load(src) { return new Promise(function (res, rej) { var s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = function () { rej(new Error('load')); }; document.head.appendChild(s); }); }
  load(SDK + 'firebase-app-compat.js').then(function () { return load(SDK + 'firebase-auth-compat.js'); }).then(function () {
    firebase.initializeApp(window.RIVUNE_FIREBASE_CONFIG);
    fb = firebase.auth();
    go.disabled = false;
  }).catch(function () { say('Couldn’t reach the sign-in service. Check your connection and reload this page.', true); });

  function friendly(code) {
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return '';
    if (code === 'auth/popup-blocked') return 'Your browser blocked the sign-in window. Tap the button again.';
    if (code === 'auth/account-exists-with-different-credential') return 'That email already has an account through a different sign-in. Go back and use the other option.';
    if (code === 'auth/operation-not-allowed') return 'This sign-in isn’t switched on yet.';
    if (code === 'auth/unauthorized-domain') return 'This address isn’t approved for sign-in yet.';
    return 'Couldn’t sign in (' + (code || 'unknown') + ').';
  }
  function b64url(text) { return btoa(unescape(encodeURIComponent(text))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }

  go.addEventListener('click', function () {
    if (!fb) return;
    var p = provider === 'facebook' ? new firebase.auth.FacebookAuthProvider() : new firebase.auth.GoogleAuthProvider();
    if (provider === 'facebook') p.addScope('email'); else p.setCustomParameters({ prompt: 'select_account' });
    go.disabled = true;
    fb.signInWithPopup(p).then(function (result) {
      var user = result.user;
      say('Finishing up…');
      return user.getIdToken().then(function (token) {
        return fetch('auth.php?action=handoff', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'rivune' }, body: JSON.stringify({ idToken: token, nonce: nonce }) });
      }).then(function (r) { return r.json(); }).then(function (data) {
        if (!data || !data.ok) throw { code: '', message: (data && data.error) || 'Sign-in failed.' };
        var profile = b64url(JSON.stringify({ name: user.displayName || '', email: user.email || '', photoURL: user.photoURL || '' }));
        var query = 'code=' + encodeURIComponent(data.code) + '&p=' + profile;
        var intent = 'intent://auth?' + query + '#Intent;scheme=rivune;package=com.logicrealm.rivune;end';
        openLink.href = intent; openLink.hidden = false; go.hidden = true;
        say('You’re signed in. Open RIVUNE to continue.');
        note.textContent = 'If the app doesn’t open by itself, tap the button.';
        fb.signOut().catch(function () {});
        location.href = intent;
      });
    }).catch(function (error) {
      go.disabled = false;
      var text = error && error.code !== undefined && error.code !== '' ? friendly(error.code) : (error && error.message) || 'Couldn’t sign in.';
      if (error && error.code === '') text = error.message;
      if (text) say(text, true);
    });
  });
})();
</script>
<?php endif; ?>
</body>
</html>
