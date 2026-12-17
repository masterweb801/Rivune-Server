/* Google sign-in (Firebase Authentication) for RIVUNE listeners.
   - Firebase handles the Google account; the server verifies the ID token
     (auth.php) and starts a per-device session cookie.
   - Name and photo come from Firebase and are only cached on this device.
   - The Firebase SDK is loaded on demand: guests never download it. */
(() => {
  const auth = window.RivuneAuth;
  if (!auth) return;
  const firebaseConfig = window.RIVUNE_FIREBASE_CONFIG;
  if (!firebaseConfig) return;
  const SDK = 'https://www.gstatic.com/firebasejs/10.12.2/';
  const HINT_KEY = 'rivune-auth-profile';

  const readHint = () => { try { return JSON.parse(localStorage.getItem(HINT_KEY) || 'null'); } catch (e) { return null; } };
  const writeHint = profile => { try { localStorage.setItem(HINT_KEY, JSON.stringify(profile)); } catch (e) {} };
  const clearHint = () => { try { localStorage.removeItem(HINT_KEY); } catch (e) {} };
  const fail = (message, cause) => Object.assign(new Error(message), { userMessage: message, cause });

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src; script.async = true;
      script.onload = resolve;
      script.onerror = () => reject(fail('Couldn’t reach Google sign-in. Check your connection and try again.'));
      document.head.appendChild(script);
    });
  }
  let firebaseAuth = null, loading = null;
  function loadFirebase() {
    if (firebaseAuth) return Promise.resolve(firebaseAuth);
    if (!loading) {
      loading = loadScript(SDK + 'firebase-app-compat.js')
        .then(() => loadScript(SDK + 'firebase-auth-compat.js'))
        .then(() => {
          if (!window.firebase.apps.length) window.firebase.initializeApp(firebaseConfig);
          firebaseAuth = window.firebase.auth();
          if (firebaseAuth.useDeviceLanguage) firebaseAuth.useDeviceLanguage();
          firebaseAuth.onAuthStateChanged(onUserChanged); // one listener for the life of the page
          return firebaseAuth;
        })
        .catch(error => { loading = null; throw error; });
    }
    return loading;
  }

  async function api(action, body) {
    const response = await fetch('auth.php?action=' + action, {
      method: body ? 'POST' : 'GET',
      credentials: 'same-origin',
      headers: { 'X-Requested-With': 'rivune', 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store'
    });
    let data = null;
    try { data = await response.json(); } catch (e) {}
    if (!data || !data.ok) throw fail((data && data.error) || 'Sign-in failed. Try again.');
    return data;
  }
  const profileOf = user => ({ name: user.displayName || '', email: user.email || '', photoURL: user.photoURL || '' });
  const profileFromServer = me => {
    const profile = me && me.profile;
    if (!profile || typeof profile !== 'object') return null;
    return {
      name: String(profile.name || '').slice(0, 120),
      email: String(profile.email || '').slice(0, 200),
      photoURL: String(profile.photoURL || '').slice(0, 600)
    };
  };

  // Make sure the server has a session for this Firebase user.
  let explicitSignIn = false;
  let explicitSignOut = false;
  let authStateRevision = 0;
  async function establishSession(user) {
    if (!explicitSignIn) {
      const me = await api('me');
      if (me.loggedIn) {
        // Keep the existing session cookie, but refresh its server-side profile from
        // the verified Firebase token (also upgrades accounts created before this feature).
        await api('profile', { idToken: await user.getIdToken() });
        return;
      }
    }
    explicitSignIn = false;
    await api('login', { idToken: await user.getIdToken() });
  }

  async function onUserChanged(user) {
    const revision = ++authStateRevision;

    if (!user) {
      // Firebase client state can be unavailable after a reload (notably in mobile browsers).
      // The RIVUNE server cookie is independent, so never revoke it just because Firebase
      // reports null. Confirm the server session before clearing the cached profile.
      if (explicitSignOut) {
        auth.setUser(null);
        return;
      }

      const remembered = readHint();
      let me;
      try {
        me = await api('me');
      } catch (error) {
        // A temporary network/API failure is not proof that the server session expired.
        if (revision === authStateRevision && remembered) auth.setUser(remembered);
        return;
      }

      // Ignore an older null-state check if Firebase has since reported a signed-in user.
      if (revision !== authStateRevision) return;

      if (me.loggedIn) {
        const serverProfile = profileFromServer(me);
        const restored = serverProfile && (serverProfile.name || serverProfile.email || serverProfile.photoURL)
          ? serverProfile
          : remembered;
        if (restored) writeHint(restored);
        auth.setUser(restored || { name: '', email: '', photoURL: '' });
      } else {
        clearHint();
        auth.setUser(null);
      }
      return;
    }

    explicitSignOut = false;
    try {
      await establishSession(user);
      if (revision !== authStateRevision) return;
      const profile = profileOf(user);
      writeHint(profile);
      auth.setUser(profile);
    } catch (error) {
      if (revision !== authStateRevision) return;
      clearHint();
      try { await firebaseAuth.signOut(); } catch (e) {}
      if (revision !== authStateRevision) return;
      auth.setUser(null);
      if (auth.notify) auth.notify(error.userMessage || 'Couldn’t finish signing in. Try again.');
    }
  }

  // The Google popup must open straight from the tap, or iPhone Safari blocks it. So the SDK is
  // preloaded when the account page opens, and signIn() calls the popup before any await.
  auth.preload = () => { loadFirebase().catch(() => {}); };
  function friendlySignInError(error) {
    const code = (error && error.code) || '';
    if (code === 'auth/unauthorized-domain') return fail('This address isn\u2019t approved for Google sign-in yet.', error);
    if (code === 'auth/network-request-failed') return fail('No connection. Check your network and try again.', error);
    if (code === 'auth/popup-blocked') return fail('Your browser blocked the sign-in window. Tap the button again.', error);
    if (code === 'auth/account-exists-with-different-credential') return fail('This Google account is linked to a different sign-in method. Contact support for help.', error);
    if (code === 'auth/operation-not-allowed') return fail('This sign-in isn\u2019t switched on yet.', error);
    if (error && error.userMessage) return error;
    return fail('Couldn\u2019t sign in (' + (code || 'unknown') + ').', error);
  }
  function makeProvider() {
    const google = new window.firebase.auth.GoogleAuthProvider();
    google.setCustomParameters({ prompt: 'select_account' });
    return google;
  }
  function popupSignIn(fb) {
    const googleProvider = makeProvider();
    explicitSignIn = true;
    return fb.signInWithPopup(googleProvider).catch(async error => {
      explicitSignIn = false;
      const code = (error && error.code) || '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return;
      if (code === 'auth/operation-not-supported-in-this-environment') {
        explicitSignIn = true;
        try { sessionStorage.setItem('rivune-auth-redirect', '1'); } catch (e) {}
        await fb.signInWithRedirect(googleProvider);
        return;
      }
      throw friendlySignInError(error);
    });
  }
  auth.signIn = provider => {
    if (provider !== 'google') return Promise.reject(fail('Only Google sign-in is available.'));
    if (firebaseAuth) return popupSignIn(firebaseAuth); // popup opens inside the tap
    return loadFirebase().then(fb => popupSignIn(fb));
  };

  auth.signOut = async () => {
    explicitSignOut = true;
    clearHint();
    try { await api('logout', {}); } catch (e) {}
    if (firebaseAuth) { try { await firebaseAuth.signOut(); } catch (e) {} }
    else if (window.firebase && window.firebase.apps && window.firebase.apps.length) { try { await window.firebase.auth().signOut(); } catch (e) {} }
    auth.setUser(null);
    try { if (window.RivuneApp && window.RivuneApp.nativeCan && window.RivuneApp.nativeCan('googleSignIn')) window.RivuneApp.nativeSend('googleSignOut'); } catch (e) {}
  };

  // Inside the Android app Google sign-in cannot open in the WebView. The app signs in through the
  // system browser and hands back a server session, so here the server session is the truth.
  const inApp = typeof window.RivuneNative !== 'undefined';
  if (inApp) {
    auth.signIn = () => Promise.reject(fail('Sign-in opens in your browser. Update the app if nothing happens.'));
    // Result of the Android account sheet: { ok, idToken, profile } or { ok:false, code }.
    // The Firebase ID token goes to auth.php exactly like the website's popup sign-in.
    auth.onNativeSignIn = async result => {
      document.querySelectorAll('.auth-btn.is-busy').forEach(button => button.classList.remove('is-busy'));
      const app = window.RivuneApp;
      if (!result || !result.ok) {
        const code = result && result.code;
        if (code === 'cancelled') return;
        // No Google account on the phone, or the app isn't set up for it yet: use the browser instead.
        if (['no_account', 'setup', 'unavailable', 'unsupported'].includes(code) && app && app.nativeCan && app.nativeCan('externalAuth')) {
          // The reason is shown so a failing phone can be diagnosed without a debugger.
          if (auth.notify) auth.notify('Google sheet unavailable (' + code + (result.detail ? ': ' + String(result.detail).slice(0, 90) : '') + '). Opening your browser\u2026');
          app.nativeSend('openAuth', { provider: 'google' });
          return;
        }
        if (auth.notify) auth.notify('Couldn\u2019t sign in with Google. Try again.');
        return;
      }
      try {
        await api('login', { idToken: String(result.idToken || '') });
        const p = result.profile || {};
        const profile = {
          name: String(p.name || '').slice(0, 120),
          email: String(p.email || '').slice(0, 200),
          photoURL: String(p.photoURL || '').slice(0, 600)
        };
        writeHint(profile);
        auth.setUser(profile);
      } catch (error) {
        if (auth.notify) auth.notify(error.userMessage || 'Couldn\u2019t finish signing in. Try again.');
      }
    };
    const known = readHint();
    if (known) auth.setUser(known);
    api('me').then(me => {
      if (me.loggedIn) {
        const serverProfile = profileFromServer(me);
        const restored = serverProfile && (serverProfile.name || serverProfile.email || serverProfile.photoURL)
          ? serverProfile
          : known;
        if (restored) writeHint(restored);
        auth.setUser(restored || { name: '', email: '', photoURL: '' });
      } else if (known) {
        clearHint();
        auth.setUser(null);
      }
    }).catch(() => {});
    return;
  }

  // Returning listener: show their profile at once, then confirm with Firebase and the server.
  const remembered = readHint();
  if (remembered) {
    auth.setUser(remembered);
    loadFirebase().catch(() => {});
  } else {
    // Restore the profile from the server even when this browser has no local profile cache.
    api('me').then(me => {
      if (!me.loggedIn) return;
      const profile = profileFromServer(me);
      if (profile && (profile.name || profile.email || profile.photoURL)) {
        writeHint(profile);
        auth.setUser(profile);
      } else {
        auth.setUser({ name: '', email: '', photoURL: '' });
      }
    }).catch(() => {});
  }
  // After a redirect sign-in the page reloads with no remembered profile; pick the result up.
  let returningFromRedirect = false;
  try { returningFromRedirect = sessionStorage.getItem('rivune-auth-redirect') === '1'; sessionStorage.removeItem('rivune-auth-redirect'); } catch (e) {}
  if (!remembered && returningFromRedirect) {
    explicitSignIn = true;
    loadFirebase()
      .then(fb => fb.getRedirectResult())
      .catch(error => { if (auth.notify) auth.notify(friendlySignInError(error).userMessage); });
  }
})();
