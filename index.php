<?php
declare(strict_types=1);
require __DIR__ . '/lib/bootstrap.php';
require_once __DIR__ . '/lib/maintenance.php';
rivune_maintenance_enforce($pdo, 'html');
header('Cache-Control: no-cache, must-revalidate');
// Changes whenever the page markup or any asset changes; the Android app compares it on pull-to-refresh.
$rivuneBuildFiles = [__FILE__, __DIR__ . '/assets/js/app.js', __DIR__ . '/assets/js/pull-refresh.js', __DIR__ . '/assets/js/auth.js', __DIR__ . '/assets/js/firebase-config.js', __DIR__ . '/assets/js/playlists.js', __DIR__ . '/assets/js/uploads.js', __DIR__ . '/assets/js/favorites.js'];
foreach (glob(__DIR__ . '/assets/css/*.css') ?: [] as $rivuneCss) $rivuneBuildFiles[] = $rivuneCss;
$rivuneBuild = 0;
foreach ($rivuneBuildFiles as $rivuneFile) $rivuneBuild = max($rivuneBuild, (int) @filemtime($rivuneFile));
?><!doctype html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><script>
// On Android Chrome-style browsers, hand the first visit of each browser session to the installed
// RIVUNE app. If the app is not installed, Chrome opens the same page in the browser (fallback URL),
// and the sessionStorage flag stops that from looping. Never runs inside the app's own WebView.
(function(){
  try{
    if(window.RivuneNative||/;\s*wv\)/.test(navigator.userAgent))return;
    if(location.hostname!=='rivune.page.gd'||!/Android/i.test(navigator.userAgent))return;
    var flag='rivune-app-handoff';
    if(sessionStorage.getItem(flag))return;
    sessionStorage.setItem(flag,'1');
    var fallback=encodeURIComponent(location.href.split('#')[0]);
    location.replace('intent://'+location.host+location.pathname+location.search+'#Intent;scheme=https;package=com.logicrealm.rivune;S.browser_fallback_url='+fallback+';end');
  }catch(e){}
})();
</script><script>try{if(window.RivuneNative)document.documentElement.classList.add("native-insets")}catch(e){}
try{var pm=localStorage.getItem("rivune-perf"),lite=pm==="lite"||(pm!=="full"&&((window.RivuneNative&&RivuneNative.isLowEndDevice&&RivuneNative.isLowEndDevice())||(navigator.deviceMemory&&navigator.deviceMemory<=2)));if(lite)document.documentElement.classList.add("perf-lite")}catch(e){}</script>
<meta name="theme-color" content="#11111d"><meta name="description" content="RIVUNE — discover and stream music.">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="RIVUNE">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="application-name" content="RIVUNE">
<meta name="rivune-build" content="<?= $rivuneBuild ?>">
<title>RIVUNE | Music Without Boundaries</title>
<link rel="manifest" href="/site.webmanifest">
<link rel="icon" type="image/png" href="/public/assets/rivune-logo.png">
<link rel="apple-touch-icon" href="/public/assets/rivune-logo.png"><link rel="preload" as="image" href="public/assets/rivune-logo-96.png" fetchpriority="high">
<link rel="stylesheet" href="assets/css/tokens.css?v=<?= (int) @filemtime(__DIR__ . '/assets/css/tokens.css') ?>">
<link rel="stylesheet" href="assets/css/app.css?v=<?= (int) @filemtime(__DIR__ . '/assets/css/app.css') ?>">
<link rel="stylesheet" href="assets/css/controls.css?v=<?= (int) @filemtime(__DIR__ . '/assets/css/controls.css') ?>">
<link rel="stylesheet" href="assets/css/forms.css?v=<?= (int) @filemtime(__DIR__ . '/assets/css/forms.css') ?>">
<link rel="stylesheet" href="assets/css/library.css?v=<?= (int) @filemtime(__DIR__ . '/assets/css/library.css') ?>">
<link rel="stylesheet" href="assets/css/player.css?v=<?= (int) @filemtime(__DIR__ . '/assets/css/player.css') ?>">
<link rel="stylesheet" href="assets/css/shell.css?v=<?= (int) @filemtime(__DIR__ . '/assets/css/shell.css') ?>">
<link rel="stylesheet" href="assets/css/playlists.css?v=<?= (int) @filemtime(__DIR__ . '/assets/css/playlists.css') ?>">
<link rel="stylesheet" href="assets/css/favorites.css?v=<?= (int) @filemtime(__DIR__ . '/assets/css/favorites.css') ?>">
<link rel="stylesheet" href="assets/css/navbar.css?v=<?= (int) @filemtime(__DIR__ . '/assets/css/navbar.css') ?>">
<link rel="stylesheet" href="assets/css/glass.css?v=<?= (int) @filemtime(__DIR__ . '/assets/css/glass.css') ?>">
</head><body>
<header class="app-top" id="app-top"><a class="app-brand" href="./" aria-label="RIVUNE home"><img class="app-brand-mark" src="public/assets/rivune-logo-96.png" alt="" width="32" height="32" decoding="async" fetchpriority="high" onerror="if(!this.dataset.r){this.dataset.r=1;this.src=this.src.split('?')[0]+'?r='+Date.now()}"><span class="app-brand-lockup"><span class="app-brand-word">RIVUNE</span><span class="app-eq" aria-hidden="true"><i></i><i></i><i></i><i></i></span></span></a><div class="top-search" id="top-search"><button class="top-search-toggle" id="nav-search" type="button" aria-expanded="false" aria-controls="search" aria-label="Search songs"><svg class="ui-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg></button><label class="bottom-search-field top-search-field"><span class="search-icon"><svg class="ui-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg></span><input id="search" type="search" inputmode="search" enterkeyhint="search" autocapitalize="off" spellcheck="false" placeholder="Search songs, artists or albums" autocomplete="off"><button id="search-close" class="bs-close" type="button" aria-label="Close search"><svg class="ui-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18 6-12 12M6 6l12 12"/></svg></button></label></div><button class="top-avatar" id="top-avatar" type="button" data-view="settings" aria-label="Account and settings"><span class="avatar" id="nav-avatar"><svg class="ui-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/></svg></span></button></header>
<div class="app-top-spacer" aria-hidden="true"></div>
<main class="wrap" id="home-view">
<section class="home-head" aria-label="Welcome"><p class="home-greeting" id="home-greeting">Welcome</p><h1 class="home-title" id="home-title">What are we listening to?</h1><button id="random-play" class="lucky-card" type="button" aria-label="Play a random song"><span class="lucky-rings" aria-hidden="true"></span><span class="lucky-icon"><svg class="ui-icon" viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="3.5" width="17" height="17" rx="4.5"/><circle cx="8.5" cy="8.5" r="1.1" fill="currentColor"/><circle cx="15.5" cy="8.5" r="1.1" fill="currentColor"/><circle cx="12" cy="12" r="1.1" fill="currentColor"/><circle cx="8.5" cy="15.5" r="1.1" fill="currentColor"/><circle cx="15.5" cy="15.5" r="1.1" fill="currentColor"/></svg></span><span class="lucky-copy"><span class="lucky-kicker">Random pick</span><strong>Feeling lucky?</strong><span>Tap for a surprise song from the library</span></span><span class="lucky-go"><svg class="ui-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" aria-hidden="true"><path d="m8 5 11 7-11 7z" fill="currentColor" stroke="none"/></svg></span></button></section>
<section id="library" class="library"><div class="section-head"><div><p class="eyebrow">THE COLLECTION</p><h2>All music</h2></div><div class="library-tools"><span id="count" class="muted">Loading…</span><div class="sort-control"><span id="library-sort-label">Sort</span><select id="library-sort" aria-labelledby="library-sort-label"><option value="popular">Most viewed</option><option value="alphabetical">Alphabetical</option><option value="newest">Recently Added</option></select></div></div></div>
<div id="tracks" class="tracks" aria-live="polite"><div class="library-skeleton" aria-hidden="true"><div class="skeleton-row" aria-hidden="true"><span></span><div><i></i><b></b></div></div><div class="skeleton-row" aria-hidden="true"><span></span><div><i></i><b></b></div></div><div class="skeleton-row" aria-hidden="true"><span></span><div><i></i><b></b></div></div><div class="skeleton-row" aria-hidden="true"><span></span><div><i></i><b></b></div></div><div class="skeleton-row" aria-hidden="true"><span></span><div><i></i><b></b></div></div><div class="skeleton-row" aria-hidden="true"><span></span><div><i></i><b></b></div></div></div></div><div id="load-more-sentinel" class="load-more-sentinel" aria-hidden="true"></div><button id="load-more" class="secondary load-more-btn" type="button" hidden>Load more songs</button><p id="library-status" class="muted library-status" aria-live="polite"></p></section>
</main>
<section class="wrap library-view" id="library-view" aria-label="Your library" hidden>
<div class="section-head"><div><p class="eyebrow">YOUR LIBRARY</p><h2>Your library</h2></div></div>
<div class="segmented" role="tablist" aria-label="Library sections"><button class="seg is-active" type="button" role="tab" aria-selected="true" data-lib="favorites">Favorites</button><button class="seg" type="button" role="tab" aria-selected="false" data-lib="playlists">Playlists</button></div>
<div class="lib-panel" data-lib-panel="favorites"><div id="favorites-app"></div></div>
<div class="lib-panel" data-lib-panel="playlists" hidden><div id="playlist-app"></div></div>
</section>
<section class="wrap library-view upload-view" id="upload-view" aria-label="Upload" hidden>
<div class="section-head"><div><p class="eyebrow">YOUR MUSIC</p><h2>Upload music</h2></div></div>
<label class="rights-check"><input type="checkbox" id="upload-rights"><span>I own this music or have permission to share it. Songs you upload join the public library, so everyone can listen.</span></label>
<input id="upload-input" type="file" accept=".mp3,audio/mpeg" multiple hidden>
<button class="new-playlist" id="upload-pick" type="button"><span class="new-playlist-icon"><svg class="ui-icon" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/></svg></span><span class="setting-copy"><strong>Upload MP3 files</strong><span id="upload-quota">Up to 20 songs, 15 MB each</span></span></button>
<ul class="upload-status" id="upload-status" aria-live="polite"></ul>
<div class="upload-list" id="upload-list"></div>
<div class="empty-state" id="upload-empty" hidden><span class="empty-icon"><svg class="ui-icon" viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></span><strong>No uploads yet</strong><p>Songs you add show up here, and in the main library for everyone.</p></div>
</section>
<section class="wrap library-view pair-view" id="pair-view" aria-label="Pair Play" hidden>
  <div class="section-head"><div><p class="eyebrow">LISTEN TOGETHER</p><h2>Pair Play</h2></div></div>
  <div class="empty-state pair-coming-soon"><span class="empty-icon" aria-hidden="true"><svg class="ui-icon" viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="3"/><circle cx="16" cy="8" r="3"/><path d="M2.5 19c.5-3 2.3-4.5 5.5-4.5M21.5 19c-.5-3-2.3-4.5-5.5-4.5M9 15c.8-.4 1.8-.6 3-.6s2.2.2 3 .6"/></svg></span><strong>Coming soon</strong><p>Pair Play is on its way. A new way to listen together is coming to RIVUNE.</p></div>
</section>
<section class="wrap settings-view" id="settings-view" aria-label="Settings" hidden>
<div class="section-head"><div><p class="eyebrow">ACCOUNT</p><h2>Account &amp; settings</h2></div></div>
<div class="account-card" id="account-card">
<div class="avatar avatar-lg" id="account-avatar"><svg class="ui-icon" viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/></svg></div>
<div class="account-copy"><strong id="account-name">Guest</strong><span id="account-sub">You're listening as a guest. Log in or sign up to upload your own music and unlock more.</span></div>
</div>
<div class="auth-actions" id="auth-actions">
<button class="auth-btn" type="button" data-provider="google"><svg viewBox="0 0 48 48" width="20" height="20" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 8 3l5.7-5.7C34 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.6-.4-3.9z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 8 3l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z"/></svg><span>Continue with Google</span></button>
<p class="muted auth-note">Listening never needs an account. Sign in with Google. There is no password to remember, and your account is created automatically the first time.</p>
</div>
<h3 class="settings-heading">Your music</h3>
<div class="setting-row upload-card" id="upload-card"><div class="upload-icon" aria-hidden="true"><svg class="ui-icon" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/></svg></div><div class="setting-copy"><strong>Your music</strong><span id="upload-sub">Log in to upload your own songs to the library.</span></div><button id="upload-btn" class="secondary upload-btn" type="button">Log in to upload</button></div>
<h3 class="settings-heading">Appearance</h3>
<div class="setting-row"><div class="setting-copy"><strong>Dark mode</strong><span>Switch between the dark and light colour schemes.</span></div><button id="theme" class="switch" type="button" role="switch" aria-checked="true" aria-label="Dark mode"><span class="switch-knob"></span></button></div>
<h3 class="settings-heading">Share</h3>
<div class="setting-row"><div class="setting-copy"><strong>Share RIVUNE</strong><span>Send the app and its download link to a friend.</span></div><button id="share-app" class="share-app-icon" type="button" aria-label="Share app" title="Share app"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7"/><path d="M16 6l-4-4-4 4"/><path d="M12 2v13"/></svg></button></div>
<h3 class="settings-heading">About</h3>
<div class="about-card"><div class="about-head"><img src="public/assets/rivune-logo-96.png" alt="" width="44" height="44" decoding="async" onerror="if(!this.dataset.r){this.dataset.r=1;this.src=this.src.split('?')[0]+'?r='+Date.now()}else{console.error('[RIVUNE about] logo failed to load: '+this.src);this.style.visibility='hidden'}"><div><strong>RIVUNE</strong><span>Music without boundaries</span></div></div><p>RIVUNE is a free music streaming space built for listening. Browse the full library, search by song, artist or album, shuffle the whole collection and keep playing while you use other apps. Everyone can listen as a guest; signing in with Google sign-in unlocks playlists, favourites and uploading your own MP3 files.</p><dl class="about-list"><div><dt>Developer</dt><dd>Logic Realm</dd></div><div><dt>Contact</dt><dd><a href="mailto:logicrealm.official@gmail.com">logicrealm.official@gmail.com</a></dd></div></dl></div>
<h3 class="settings-heading">Legal</h3>
<nav class="legal-card" aria-label="Legal"><a href="privacy-policy.php"><span class="legal-icon"><svg class="ui-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6z"/><path d="m9 12 2 2 4-4"/></svg></span><span class="setting-copy"><strong>Privacy policy</strong><span>How your information is handled</span></span><svg class="ui-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg></a><a href="terms-of-service.php"><span class="legal-icon"><svg class="ui-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/><path d="M10 13h6M10 17h6"/></svg></span><span class="setting-copy"><strong>Terms of service</strong><span>The rules for using RIVUNE</span></span><svg class="ui-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg></a></nav>
<p class="copyright muted">&copy; <span id="copy-year">2026</span> RIVUNE &middot; Logic Realm. All rights reserved.</p>
<div class="signed-in-actions" id="signed-in-actions" hidden><button id="sign-out" class="sign-out-button" type="button"><svg class="ui-icon" viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 17l5-5-5-5"/><path d="M15 12H3"/><path d="M12 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-6"/></svg><span>Sign out</span></button></div>
</section>
<footer><span>RIVUNE</span><span>Music for everyone.</span></footer>
<aside class="player" id="player" aria-label="Audio player">
  <div class="player-inner player-placeholder" id="player-placeholder" aria-hidden="true"></div>
</aside>
<nav class="bottom-nav" id="bottom-nav" aria-label="Main navigation">
<button class="nav-item is-active" type="button" data-view="home" aria-current="page"><svg class="ui-icon" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 11.5 12 4l9 7.5"/><path d="M5 10v10h14V10"/><path d="M10 20v-5h4v5"/></svg><span>Home</span></button>
<button class="nav-item" id="nav-library" type="button" data-view="library"><svg class="ui-icon" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h12"/><path d="M3 12h12"/><path d="M3 18h8"/><path d="M19 8v10"/><circle cx="17" cy="18" r="2"/><path d="M19 8l3 1"/></svg><span>Playlists</span></button>
<button class="nav-item" id="nav-pair" type="button" data-view="pair" aria-label="Pair Play"><svg class="ui-icon" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.2 19.7C9.8 18.4 2.4 13.2 2.4 8.2c0-2.5 1.8-4.2 4.1-4.2 2.1 0 3.7 1.4 4.7 3.3 1 1.9 2.6 3.3 4.7 3.3 2.3 0 4.1-1.7 4.1-4.2"/><path d="M12.8 19.7c1.4-1.3 8.8-6.5 8.8-11.5 0-2.5-1.8-4.2-4.1-4.2-2.1 0-3.7 1.4-4.7 3.3-1 1.9-2.6 3.3-4.7 3.3-2.3 0-4.1-1.7-4.1-4.2"/></svg><span>Pair</span></button>
<button class="nav-item" id="nav-upload" type="button" data-view="upload"><svg class="ui-icon" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/></svg><span>Upload</span></button>
</nav>
<section class="np" id="expanded-player" aria-hidden="true" aria-label="Now playing">
  <div class="player-inner" id="mini-player">
    <div class="mini-now" id="mini-now" role="button" tabindex="0" aria-label="Open full screen player">
      <div id="cover" class="cover"><svg class="ui-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></div>
      <div class="now-copy"><strong id="now-title">Nothing playing</strong><span id="now-artist">Choose a track</span></div>
    </div>
    <div class="mini-controls" aria-label="Playback controls">
      <button id="prev" class="control" type="button" aria-label="Previous"><svg class="ui-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 5v14"/><path d="m19 5-10 7 10 7z"/></svg></button>
      <button id="toggle" class="play" type="button" aria-label="Play"><svg class="ui-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m8 5 11 7-11 7z" fill="currentColor" stroke="none"/></svg></button>
      <button id="next" class="control" type="button" aria-label="Next"><svg class="ui-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 5v14"/><path d="m5 5 10 7-10 7z"/></svg></button>
    </div>
    <div class="mini-progress"><span id="mini-buffered" class="mini-buffered"></span><span id="mini-progress" class="mini-played"></span></div>
  </div>
  <div class="np-backdrop" aria-hidden="true"></div>
  <header class="np-top">
    <button id="collapse-player" class="np-icon-btn" type="button" aria-label="Close player"><svg class="ui-icon" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>
    <span class="np-top-title">Now playing</span>
    <div class="np-top-actions"><span id="expanded-favorite" class="track-favorite" role="button" tabindex="0" aria-pressed="false" aria-label="Add to favourites" title="Add to favourites" hidden><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.8 8.8c0 5.1-8.8 10.2-8.8 10.2S3.2 13.9 3.2 8.8A4.7 4.7 0 0 1 12 6.1a4.7 4.7 0 0 1 8.8 2.7Z"/></svg></span><div class="np-more-wrap"><button id="np-more" class="np-icon-btn" type="button" aria-label="More options" aria-haspopup="menu" aria-expanded="false" title="More options"><svg class="ui-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M5 12h.01M12 12h.01M19 12h.01"/></svg><span id="sleep-badge" class="sleep-badge" hidden></span></button><div id="np-menu" class="np-menu" role="menu" aria-label="Song options" hidden><button type="button" role="menuitem" id="np-menu-playlist" class="np-menu-item"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h12M3 12h12M3 18h7M17 15v6M14 18h6"/></svg><span>Add to playlist</span></button><button type="button" role="menuitem" id="np-menu-sleep" class="np-menu-item"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg><span>Sleep timer</span><span id="np-menu-sleep-sub" class="np-menu-sub"></span></button><button type="button" role="menuitem" id="np-menu-share" class="np-menu-item"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4"/></svg><span>Share song</span></button></div></div></div>
  </header>
  <div id="sleep-sheet" class="sleep-sheet" hidden>
  <div class="sleep-sheet-card" role="dialog" aria-modal="true" aria-labelledby="sleep-title">
    <h3 id="sleep-title">Sleep timer</h3>
    <p id="sleep-status" class="sleep-status">Music stops after the time you pick.</p>
    <div class="sleep-options">
      <button type="button" data-sleep="15">15 min</button>
      <button type="button" data-sleep="30">30 min</button>
      <button type="button" data-sleep="45">45 min</button>
      <button type="button" data-sleep="60">1 hour</button>
      <button type="button" data-sleep="end">End of track</button>
      <button type="button" data-sleep="off" class="sleep-off">Turn off</button>
    </div>
  </div>
</div>
<div id="queue-sheet" class="sleep-sheet queue-sheet" hidden>
  <div class="sleep-sheet-card queue-card" role="dialog" aria-modal="true" aria-labelledby="queue-title">
    <div class="queue-head"><div><h3 id="queue-title">Up next</h3><p id="queue-subtitle" class="sleep-status"></p></div><button type="button" class="np-icon-btn queue-close" data-queue-close aria-label="Close">×</button></div>
    <div id="queue-list" class="queue-list"></div>
  </div>
</div>
<div class="np-body">
    <div class="np-stage"><div class="np-art" id="expanded-art"><svg class="ui-icon" viewBox="0 0 24 24" width="44" height="44" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></div></div>
    <div class="np-panel">
      <div class="np-track"><strong id="expanded-title">Nothing playing</strong><span id="expanded-artist">Choose a track</span></div>
      <div class="np-seek"><input id="expanded-seek" type="range" min="0" max="1000" value="0" aria-label="Seek"><div class="np-times"><time id="expanded-elapsed">0:00</time><time id="expanded-duration">0:00</time></div></div>
      <div class="np-controls">
        <button id="expanded-shuffle" class="np-icon-btn" type="button" aria-label="Loop all" aria-pressed="false"><svg class="ui-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m17 2 4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="m7 22-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/></svg></button>
        <button id="expanded-prev" class="np-skip" type="button" aria-label="Previous"><svg class="ui-icon" viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 5v14"/><path d="m19 5-10 7 10 7z"/></svg></button>
        <button id="expanded-toggle" class="np-play" type="button" aria-label="Play"><svg class="ui-icon" viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m8 5 11 7-11 7z" fill="currentColor" stroke="none"/></svg></button>
        <button id="expanded-next" class="np-skip" type="button" aria-label="Next"><svg class="ui-icon" viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 5v14"/><path d="m5 5 10 7-10 7z"/></svg></button>
        <button id="queue-btn" class="np-icon-btn" type="button" aria-label="Up next" aria-haspopup="dialog" aria-expanded="false"><svg class="ui-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h12M4 12h12M4 18h7"/><path d="M18 14l4 3-4 3z" fill="currentColor"/></svg></button>
      </div>
    </div>
  </div>
</section>
<audio id="audio" preload="none" playsinline></audio><script src="assets/js/app.js?v=<?= (int) @filemtime(__DIR__ . '/assets/js/app.js') ?>" defer></script><script src="assets/js/firebase-config.js?v=<?= (int) @filemtime(__DIR__ . '/assets/js/firebase-config.js') ?>" defer></script><script src="assets/js/auth.js?v=<?= (int) @filemtime(__DIR__ . '/assets/js/auth.js') ?>" defer></script><script src="assets/js/playlists.js?v=<?= (int) @filemtime(__DIR__ . '/assets/js/playlists.js') ?>" defer></script><script src="assets/js/favorites.js?v=<?= (int) @filemtime(__DIR__ . '/assets/js/favorites.js') ?>" defer></script><script src="assets/js/uploads.js?v=<?= (int) @filemtime(__DIR__ . '/assets/js/uploads.js') ?>" defer></script><script src="assets/js/pull-refresh.js?v=<?= (int) @filemtime(__DIR__ . '/assets/js/pull-refresh.js') ?>" defer></script>
</body></html>
