/* Google sign-in (Firebase Authentication) for RIVUNE listeners.
   - Firebase handles the Google account; the server verifies the ID token
     (auth.php) and starts a per-device session cookie.
   - Name and photo come from Firebase and are only cached on this device.
   - The Firebase SDK is loaded on demand: guests never download it. */
(() => {
  const auth = window.RivuneAuth;
  if (!auth) return;
  const firebaseConfig = {
    apiKey: 'AIzaSyBgww2C8vih2LRuVe8bg0E_agK6u8zaEu8',
    authDomain: 'rivune-ee193.firebaseapp.com',
    projectId: 'rivune-ee193',
    storageBucket: 'rivune-ee193.firebasestorage.app',
    messagingSenderId: '159631856317',
    appId: '1:159631856317:web:b5ac42cc5cb557c422ddd4'
  };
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

  // Make sure the server has a session for this Firebase user.
  let explicitSignIn = false;
  async function establishSession(user) {
    if (!explicitSignIn) {
      const me = await api('me');
      if (me.loggedIn) return;
    }
    explicitSignIn = false;
    await api('login', { idToken: await user.getIdToken() });
  }

  async function onUserChanged(user) {
    if (!user) {
      if (readHint()) { clearHint(); try { await api('logout', {}); } catch (e) {} }
      auth.setUser(null);
      return;
    }
    try {
      await establishSession(user);
      const profile = profileOf(user);
      writeHint(profile);
      auth.setUser(profile);
    } catch (error) {
      clearHint();
      try { await firebaseAuth.signOut(); } catch (e) {}
      auth.setUser(null);
      if (auth.notify) auth.notify(error.userMessage || 'Couldn’t finish signing in. Try again.');
    }
  }

  auth.signIn = async provider => {
    if (provider !== 'google') throw fail('Only Google sign-in is available right now.');
    const fb = await loadFirebase();
    const googleProvider = new window.firebase.auth.GoogleAuthProvider();
    googleProvider.setCustomParameters({ prompt: 'select_account' });
    explicitSignIn = true;
    try {
      await fb.signInWithPopup(googleProvider);
    } catch (error) {
      explicitSignIn = false;
      const code = (error && error.code) || '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return;
      if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
        explicitSignIn = true;
        try { sessionStorage.setItem('rivune-auth-redirect', '1'); } catch (e) {}
        await fb.signInWithRedirect(googleProvider);
        return;
      }
      if (code === 'auth/unauthorized-domain') throw fail('This address isn’t approved for Google sign-in yet.', error);
      if (code === 'auth/network-request-failed') throw fail('No connection. Check your network and try again.', error);
      throw fail('Couldn’t sign in with Google. Try again.', error);
    }
  };

  auth.signOut = async () => {
    clearHint();
    try { await api('logout', {}); } catch (e) {}
    if (firebaseAuth) { try { await firebaseAuth.signOut(); } catch (e) {} }
    else if (window.firebase && window.firebase.apps && window.firebase.apps.length) { try { await window.firebase.auth().signOut(); } catch (e) {} }
  };

  // Returning listener: show their profile at once, then confirm with Firebase and the server.
  const remembered = readHint();
  if (remembered) {
    auth.setUser(remembered);
    loadFirebase().catch(() => {});
  }
  // After a redirect sign-in the page reloads with no remembered profile; pick the result up.
  let returningFromRedirect = false;
  try { returningFromRedirect = sessionStorage.getItem('rivune-auth-redirect') === '1'; sessionStorage.removeItem('rivune-auth-redirect'); } catch (e) {}
  if (!remembered && returningFromRedirect) {
    explicitSignIn = true;
    loadFirebase().catch(() => {});
  }
})();
