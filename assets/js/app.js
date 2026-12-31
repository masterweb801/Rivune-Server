(() => {
  const audio=document.getElementById('audio'), list=document.getElementById('tracks');
  const search=document.getElementById('search');
  // App shell: a sticky top bar (brand, search, account avatar) and bottom navigation
  // (Home / Playlists / Pair / Upload). The search field sits in the top bar; on phones it
  // opens from a search icon. Playlists and Upload need a login. Settings opens from the avatar.
  const topSearch=document.getElementById('top-search');
  const searchClose=document.getElementById('search-close');
  const navSearch=document.getElementById('nav-search');
  const uploadView=document.getElementById('upload-view');
  const pairView=document.getElementById('pair-view');
  const navViewButtons=[...document.querySelectorAll('[data-view]')];
  // The active tab's highlight is one pill that slides between tabs, so it never disappears.
  let navPill=null;
  function placeNavPill(instant){
    const bar=document.getElementById('bottom-nav');
    if(!bar)return;
    const tabs=[...bar.querySelectorAll('.nav-item[data-view]')];
    if(!tabs.length)return;
    const created=!navPill;
    if(created){
      navPill=document.createElement('span');
      navPill.className='nav-pill no-anim';
      navPill.setAttribute('aria-hidden','true');
      bar.prepend(navPill);
    }
    const active=tabs.find(b=>b.classList.contains('is-active'));
    navPill.style.opacity=active?'1':'0'; // pages without a tab (Account & settings) show no pill
    if(!active)return;
    navPill.style.width=active.offsetWidth+'px';
    navPill.style.transform='translate3d('+active.offsetLeft+'px,0,0)';
    if(instant||created){navPill.offsetWidth;navPill.classList.remove('no-anim');}
  }
  window.addEventListener('resize',()=>placeNavPill(true));
  const settingsView=document.getElementById('settings-view');
  // The circle grows from (or shrinks into) the avatar button in the top bar
  function setSettingsOrigin(){
    const avatar=document.getElementById('top-avatar');
    if(!avatar)return;
    const r=avatar.getBoundingClientRect();
    settingsView.style.setProperty('--ox',(r.left+r.width/2)+'px');
    settingsView.style.setProperty('--oy',(r.top+r.height/2)+'px');
    // reach the far corner exactly, instead of an oversized radius that some browsers mishandle
    settingsView.style.setProperty('--r',Math.ceil(Math.hypot(window.innerWidth,window.innerHeight))+'px');
  }
  function closeSettings(){
    if(currentView!=='settings'||settingsView.classList.contains('is-closing'))return;
    setSettingsOrigin();
    // Keep the page on screen where it was: the settings view becomes a fixed overlay at its
    // current position, and the page underneath is shown at once while the circle shrinks.
    const contentTop=settingsView.getBoundingClientRect().top+24; // 24px = the view's top padding
    const back=settingsReturnView;
    settingsReturnView=null;
    settingsView.classList.remove('is-opening');
    settingsView.classList.add('is-closing');
    settingsView.style.paddingTop=Math.max(0,contentTop)+'px';
    settingsView.scrollTop=Math.max(0,-contentTop);
    settingsView.offsetWidth;
    settingsView.classList.add('is-undrawing');
    showView(back&&back!=='settings'?back:'home');
  }
  settingsView.addEventListener('animationend',e=>{
    if(e.target!==settingsView)return;
    if(settingsView.classList.contains('is-closing')){
      settingsView.classList.remove('is-closing','is-undrawing');
      settingsView.style.paddingTop='';
      settingsView.scrollTop=0;
      settingsView.hidden=currentView!=='settings';
      return;
    }
    settingsView.classList.remove('is-opening');
    // Safari (iPhone 8) can leave the page lifted until a scroll repaints it: nudge the page by 1px
    window.scrollBy(0,1);window.scrollBy(0,-1);
  });
  const libraryView=document.getElementById('library-view');
  let currentView='home';
  let currentLibraryTab='favorites';
  const navigationStack=[{view:'home',tab:'favorites',scrollY:0}];
  let restoringNavigation=false;
  const navigationSnapshot=()=>({
    view:currentView,
    tab:currentLibraryTab,
    scrollY:Math.max(0,window.scrollY||window.pageYOffset||0)
  });
  // Large screens: the clear button shows only while the field has text.
  function syncSearchHasValue(){search.closest('.top-search-field')?.classList.toggle('has-value',search.value.trim()!=='');}
  function clearSearchOnClose(){
    clearTimeout(searchTimer);
    searchQuery='';
    search.value='';
    syncSearchHasValue();
    if(!searchDirty)return;
    searchDirty=false;
    if(searchQuery===''&&activeRequestController&&activeRequestQuery==='')return;
    if(searchQuery===''&&hasFetchedDefaultPage&&lastFetchedQuery==='')return;
    fetchPage({reset:true});
  }
  // Put the Music library section at the top of the screen (just under the top bar).
  // While searching the library is given a minimum height (CSS), so this always works,
  // even when there is only one result.
  function scrollLibraryIntoView(smooth){
    const library=document.getElementById('library');
    if(!library)return;
    if(isSearchOpen()){if(searchPinned())library.scrollTop=0;return;} // phones: the pinned results list is the scroller; wide screens keep the page
    library.scrollIntoView({block:'start',behavior:smooth?'smooth':'auto'});
  }
  // The scroller for the library: the window normally; the pinned results list while searching.
  let searchPageY=0;
  // The results list is pinned (and is the scroller) only on phones.
  function searchPinned(){return isSearchOpen()&&window.matchMedia('(max-width:620px)').matches;}
  function scrollMetrics(){
    const list=searchPinned()?document.getElementById('library'):null;
    if(list)return{pos:list.scrollTop,origin:list.getBoundingClientRect().top,view:list.clientHeight,set:y=>{list.scrollTop=y;}};
    return{pos:window.pageYOffset||document.documentElement.scrollTop||0,origin:0,view:window.innerHeight,set:y=>window.scrollTo(0,y)};
  }
  function isSearchOpen(){return document.body.classList.contains('search-open');}
  // Keyboard handling carried over from main: re-align the library when the keyboard opens or the viewport resizes.
  let realignTimers=[];
  const realignLibrary=()=>{if(isSearchOpen()&&currentView==='home')scrollLibraryIntoView(false);};
  const scheduleRealign=()=>{realignTimers.forEach(clearTimeout);realignTimers=[0,120,280,520].map(delay=>setTimeout(realignLibrary,delay));};
  const vv=window.visualViewport;
  let nativeKb=0;
  function setSearchOpen(open){
    if(open===isSearchOpen())return;
    if(open&&currentView!=='home')showView('home'); // results are shown on Home
    if(!open)clearSearchOnClose();
    const wasPinned=!open&&searchPinned();
    if(open)searchPageY=window.pageYOffset||document.documentElement.scrollTop||0;
    document.body.classList.toggle('search-open',open);
    virtualBaseTop=null; // the list's origin changes with the mode
    topSearch.classList.toggle('is-open',open);
    navSearch.setAttribute('aria-expanded',open?'true':'false');
    // Android app: keep the WebView at full height while the keyboard is up (see setNativeKeyboard).
    if(nativeCapabilities.has('searchKeyboard')){nativeKb=0;sendNative('searchKeyboard',{active:open});}
    if(open)scrollLibraryIntoView(false);
    else{search.blur();if(wasPinned)window.scrollTo(0,searchPageY);}
    scheduleVirtualRender();
  }
  // The Android app's upload flow asks for the Upload page once a shared song is in the library.
  document.addEventListener('rivune:show-upload',()=>showView('upload'));
  // Home keeps its scroll position while another page is open; other pages open at the top.
  let homeScrollY=0;
  let homeViewportTop=0; // where Home's top edge sat on screen when it was left
  let settingsReturnView=null; // the page Account & settings was opened from
  // Move the window without the site's smooth scrolling, so the change is not animated.
  function jumpTo(y){
    const root=document.documentElement,smooth=root.style.scrollBehavior;
    root.style.scrollBehavior='auto';
    window.scrollTo(0,y);
    root.style.scrollBehavior=smooth;
  }
  // Moves the active tab highlight to a view without showing it yet, so the tab changes
  // the moment a slide starts instead of when it ends.
  function highlightNavTab(view){
    navViewButtons.forEach(button=>{
      const active=button.dataset.view===view;
      button.classList.toggle('is-active',active);
      if(active)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');
    });
    placeNavPill(false);
  }
  function showView(view){
    const previousView=currentView;
    if(!['settings','library','upload','pair'].includes(view))view='home';
    if((view==='library'||view==='upload')&&!auth.user)view='home'; // playlists and uploads are for signed-in users only
    if(view!==currentView&&!restoringNavigation)navigationStack.push(navigationSnapshot());
    if(currentView==='home'&&view!=='home'){
      homeScrollY=window.pageYOffset||document.documentElement.scrollTop||0;
      homeViewportTop=document.getElementById('home-view').getBoundingClientRect().top;
    }
    if(view!=='home'&&isSearchOpen())setSearchOpen(false);
    currentView=view;
    document.body.dataset.view=view;
    document.body.classList.toggle('view-settings',view==='settings');
    document.body.classList.toggle('view-library',view==='library');
    document.body.classList.toggle('view-pair',view==='pair');
    settingsView.hidden=view!=='settings'&&!settingsView.classList.contains('is-closing');
    if(view==='settings'&&previousView!=='settings'){
      // Account & settings opens as a circle growing out of the avatar button
      settingsReturnView=previousView;
      setSettingsOrigin();
      settingsView.classList.remove('is-opening');
      settingsView.offsetWidth; // restart the animation
      settingsView.classList.add('is-opening');
    }
    if(view==='settings'&&!nativeMode&&typeof auth.preload==='function')auth.preload();
    libraryView.hidden=view!=='library';
    uploadView.hidden=view!=='upload';
    pairView.hidden=view!=='pair';
    if(view==='pair')loadPair();
    document.body.classList.toggle('view-upload',view==='upload');
    if(view==='upload')document.dispatchEvent(new CustomEvent('rivune:upload-view'));
    highlightNavTab(view);
    jumpTo(view==='home'?homeScrollY:0);
  }
  // Signed-in users can drag between the main pages, like Instagram: the next page follows the finger.
  const swipePages=[
    {view:'home',el:()=>document.getElementById('home-view')},
    {view:'library',el:()=>libraryView},
    {view:'pair',el:()=>pairView},
    {view:'upload',el:()=>uploadView}
  ];
  const SWIPE_LOCK_PX=10;
  const SWIPE_RESIST=0.3;
  const SWIPE_SETTLE_MS=260;
  const swipe={active:false,locked:false,startX:0,startY:0,dx:0,startT:0,index:-1,target:null,curEl:null,peekEl:null};

  function swipeIgnored(target){
    if(!target||!target.closest)return true;
    if(target.closest('input,textarea,select,[contenteditable],footer,.app-top,.np,[data-no-swipe]'))return true;
    // Horizontal carousels keep their own sideways scrolling.
    for(let el=target;el&&el!==document.body;el=el.parentElement){
      if(el.scrollWidth>el.clientWidth+2){
        const overflow=getComputedStyle(el).overflowX;
        if(overflow==='auto'||overflow==='scroll')return true;
      }
    }
    return false;
  }

  function resetSwipePeek(el){
    el.classList.remove('is-peek','is-settling');
    el.style.transform='';el.style.top='';el.style.bottom='';el.style.height='';
  }
  function setSwipePeek(el){
    if(swipe.peekEl===el)return;
    if(swipe.peekEl)resetSwipePeek(swipe.peekEl);
    swipe.peekEl=el;
    if(el){
      // Home is shown where it was left (scrolled), not from the top of the screen
      el.classList.add('is-peek');
      el.style.top=(el.id==='home-view'?homeViewportTop:0)+'px';
      el.style.bottom='auto';el.style.height='auto';
    }
  }

  function swipeStart(event){
    if(!auth.user||event.touches.length!==1||!window.matchMedia('(max-width: 760px)').matches)return;
    const index=swipePages.findIndex(page=>page.view===currentView);
    if(index<0||swipeIgnored(event.target))return;
    const touch=event.touches[0];
    Object.assign(swipe,{active:true,locked:false,startX:touch.clientX,startY:touch.clientY,dx:0,startT:performance.now(),index});
  }

  function swipeMove(event){
    if(!swipe.active)return;
    if(event.touches.length!==1){swipeCancel();return;}
    const touch=event.touches[0];
    const dx=touch.clientX-swipe.startX;
    const dy=touch.clientY-swipe.startY;
    if(!swipe.locked){
      if(Math.abs(dx)<SWIPE_LOCK_PX&&Math.abs(dy)<SWIPE_LOCK_PX)return;
      if(Math.abs(dy)>Math.abs(dx)){swipe.active=false;return;} // vertical scrolling wins
      swipe.locked=true;
      swipe.curEl=swipePages[swipe.index].el();
    }
    event.preventDefault(); // this gesture is ours now, so the page does not scroll sideways
    swipe.dx=dx;
    const width=window.innerWidth;
    const dir=dx<0?1:-1;
    const page=swipePages[swipe.index+dir];
    if(!page){
      swipe.target=null;
      setSwipePeek(null);
      swipe.curEl.style.transform=`translate3d(${dx*SWIPE_RESIST}px,0,0)`;
      return;
    }
    swipe.target=page.view;
    swipe.dir=dir;
    setSwipePeek(page.el());
    swipe.curEl.style.transform=`translate3d(${dx}px,0,0)`;
    swipe.peekEl.style.transform=`translate3d(${dx+dir*width}px,0,0)`;
  }

  function swipeEnd(){
    if(!swipe.active)return;
    const wasLocked=swipe.locked;
    swipe.active=false;
    if(!wasLocked){swipe.curEl=null;return;}
    const width=window.innerWidth;
    const elapsed=Math.max(1,performance.now()-swipe.startT);
    const fast=Math.abs(swipe.dx)>40&&Math.abs(swipe.dx)/elapsed>0.5;
    const commit=!!swipe.target&&(Math.abs(swipe.dx)>width/3||fast);
    if(commit)highlightNavTab(swipe.target);
    const cur=swipe.curEl;
    const peek=swipe.peekEl;
    const target=swipe.target;
    const dir=swipe.dir||1;
    const finish=()=>{
      cur.classList.remove('is-settling');
      cur.style.transform='';
      if(peek)resetSwipePeek(peek);
      swipe.peekEl=null;
      swipe.curEl=null;
      if(commit)showView(target);
    };
    if(!peek){finish();return;}
    cur.classList.add('is-settling');
    peek.classList.add('is-settling');
    cur.style.transform=commit?`translate3d(${-dir*width}px,0,0)`:'translate3d(0,0,0)';
    peek.style.transform=commit?'translate3d(0,0,0)':`translate3d(${dir*width}px,0,0)`;
    setTimeout(finish,SWIPE_SETTLE_MS);
  }

  function swipeCancel(){
    if(!swipe.active)return;
    swipe.dx=0;
    swipe.target=null;
    swipeEnd();
  }

  document.addEventListener('touchstart',swipeStart,{passive:true});
  document.addEventListener('touchmove',swipeMove,{passive:false});
  document.addEventListener('touchend',swipeEnd,{passive:true});
  document.addEventListener('touchcancel',swipeCancel,{passive:true});

  // Keep the brand mark as an in-app Home control; never reload the document.
  const appBrand=document.querySelector('.app-brand');
  if(appBrand)appBrand.addEventListener('click',event=>{
    event.preventDefault();
    if(isSearchOpen())setSearchOpen(false);
    if(currentView!=='home')showView('home');
    else window.scrollTo({top:0,behavior:'smooth'});
  });
  function openMobileSearch(){
    if(!isSearchOpen())setSearchOpen(true);
    // Focus must happen inside the original touch gesture on Chromium;
    // deferring it to requestAnimationFrame can lose the user activation.
    // Reading layout after opening also makes the newly visible input focusable.
    void search.offsetWidth;
    try{search.focus({preventScroll:true});}
    catch(_){search.focus();}
  }
  navSearch.addEventListener('pointerdown',openMobileSearch);
  navSearch.addEventListener('click',()=>{
    // Fallback for browsers without Pointer Events and keyboard activation.
    if(!isSearchOpen()||document.activeElement!==search)openMobileSearch();
  });
  // Keep the clear/close control tappable on mobile without the input blur
  // consuming the gesture before its click handler runs.
  searchClose.addEventListener('pointerdown',event=>event.preventDefault());
  searchClose.addEventListener('click',()=>setSearchOpen(false));
  search.addEventListener('focus',()=>setSearchOpen(true));
  search.addEventListener('focus',scheduleRealign);
  if(vv)vv.addEventListener('resize',()=>{if(document.activeElement===search)scheduleRealign();});
  else window.addEventListener('resize',()=>{if(document.activeElement===search)scheduleRealign();});
  // Results change the page height as you type; keep the library section where the eye expects it.
  search.addEventListener('input',syncSearchHasValue);
  search.addEventListener('input',()=>{
    if(!isSearchOpen())return;
    const library=document.getElementById('library');
    const bar=document.getElementById('app-top');
    if(library&&bar&&Math.abs(library.getBoundingClientRect().top-bar.getBoundingClientRect().bottom)>24)scrollLibraryIntoView(false);
  });
  // Top bar gains weight once the page scrolls under it.
  const appTop=document.getElementById('app-top');
  const syncTopBar=()=>appTop.classList.toggle('is-scrolled',(window.pageYOffset||document.documentElement.scrollTop||0)>6);
  document.addEventListener('scroll',syncTopBar,{passive:true});
  syncTopBar();
  search.addEventListener('keydown',event=>{if(event.key==='Escape')setSearchOpen(false);});
  // A nav tap slides to the new page the same way a swipe does (phones only).
  let navSliding=false;
  function slideToView(target,after){
    const from=swipePages.findIndex(page=>page.view===currentView);
    const to=swipePages.findIndex(page=>page.view===target);
    const width=window.innerWidth;
    if(from<0||to<0||from===to||navSliding||swipe.active||!window.matchMedia('(max-width: 760px)').matches){
      showView(target);if(after)after();return;
    }
    navSliding=true;
    highlightNavTab(target);
    const dir=to>from?1:-1;
    const cur=swipePages[from].el();
    swipe.peekEl=null;
    setSwipePeek(swipePages[to].el());
    const peek=swipe.peekEl;
    peek.style.transform=`translate3d(${dir*width}px,0,0)`;
    peek.offsetWidth; // apply the start position before animating
    cur.classList.add('is-settling');peek.classList.add('is-settling');
    cur.style.transform=`translate3d(${-dir*width}px,0,0)`;
    peek.style.transform='translate3d(0,0,0)';
    setTimeout(()=>{
      cur.classList.remove('is-settling');cur.style.transform='';
      resetSwipePeek(peek);swipe.peekEl=null;
      navSliding=false;
      showView(target);
      if(after)after();
    },SWIPE_SETTLE_MS);
  }
  navViewButtons.forEach(button=>button.addEventListener('click',()=>{
    if(isSearchOpen())setSearchOpen(false);
    const target=button.dataset.view;
    if(target==='settings'&&currentView==='settings'){closeSettings();return;}
    if(target==='home'&&currentView==='home'){window.scrollTo({top:0,behavior:'smooth'});return;}
    if(target==='library'&&!auth.requireLogin('Log in to use your playlists and favourites.'))return;
    if(target==='upload'&&!auth.requireLogin('Log in to upload your own music.'))return;
    slideToView(target,()=>{if(target==='library')selectLibraryTab('playlists',false);});
  }));
    // Library tabs: favourites | playlists.
  function selectLibraryTab(name,recordHistory=true){
    if(!['favorites','playlists'].includes(name))name='favorites';
    if(name!==currentLibraryTab&&currentView==='library'&&recordHistory&&!restoringNavigation){
      navigationStack.push(navigationSnapshot());
    }
    currentLibraryTab=name;
    document.querySelectorAll('.seg[data-lib]').forEach(other=>{
      const on=other.dataset.lib===name;other.classList.toggle('is-active',on);other.setAttribute('aria-selected',on?'true':'false');
    });
    document.querySelectorAll('[data-lib-panel]').forEach(panel=>{panel.hidden=panel.dataset.libPanel!==name;});
    document.dispatchEvent(new CustomEvent('rivune:library-tab',{detail:name}));
  }
  function openLibraryTab(name){
    if(!auth.user)return;
    showView('library');
    selectLibraryTab(name,false);
  }
  document.querySelectorAll('.seg[data-lib]').forEach(tab=>tab.addEventListener('click',()=>selectLibraryTab(tab.dataset.lib)));


  // Pair Play, phase 1: send a proposal with a code, accept or decline one, and link the two accounts.
  const pairPanel=document.getElementById('pair-panel');
  let pairState=null, pairMessage='', pairLastCode='', pairPrefill='';
  const pairEl=(tag,cls,text)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(text!=null)el.textContent=text;return el;};
  const pairClock=ts=>new Date(ts*1000).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'});
  const pairFormatCode=code=>code.slice(0,4)+' '+code.slice(4);
  async function pairApi(action,body){
    let res;
    try{
      res=body
        ? await fetch('pair.php',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},credentials:'same-origin',cache:'no-store',body:JSON.stringify(Object.assign({action},body))})
        : await fetch('pair.php?action='+encodeURIComponent(action),{headers:{Accept:'application/json'},credentials:'same-origin',cache:'no-store'});
    }catch(_){return {ok:false,error:'You appear to be offline.'};}
    try{return await res.json();}catch(_){return {ok:false,error:'Something went wrong. Please try again.'};}
  }
  async function loadPair(){
    pairState=await pairApi('status');
    if(pairState&&pairState.ok===false&&pairState.error)pairMessage=pairState.error;
    renderPair();
  }
  function pairCopy(text,done){
    const fail=()=>{pairMessage='Copy is not available here.';renderPair();};
    if(!navigator.clipboard||!window.isSecureContext)return fail();
    navigator.clipboard.writeText(text).then(()=>{pairMessage=done;renderPair();},fail);
  }
  async function pairShare(code){
    const link=location.origin+location.pathname+'?pair='+code;
    if(navigator.share){
      try{await navigator.share({title:'Rivune',text:'Pair with me on Rivune',url:link});}
      catch(_){}
      return;
    }
    pairCopy(link,'Link copied.');
  }
  // Asked once, before the first proposal or acceptance, as a single yes or no. The server enforces the same rule.
  function pairAgeForm(){
    const box=pairEl('div','pair-age');
    box.append(pairEl('p','pair-intro','Are you 18 or older?'));
    const row=pairEl('div','pair-actions');
    const yes=pairEl('button','auth-btn','Yes');yes.type='button';
    const no=pairEl('button','auth-btn pair-secondary','No');no.type='button';
    yes.addEventListener('click',async()=>{
      const result=await pairApi('confirm_age',{adult:true});
      pairMessage=result.ok?'':(result.error||'Could not save your answer.');
      loadPair();
    });
    no.addEventListener('click',()=>{pairMessage='Pair Play is for listeners aged 18 or older.';renderPair();});
    row.append(yes,no);
    box.append(row);
    return box;
  }
  function renderPair(){
    pairPanel.replaceChildren();
    const s=pairState||{};
    if(!s.signedIn){
      pairPanel.append(pairEl('p','muted','Sign in from Account & settings to pair with a listener.'));
      return;
    }
    if(s.pair){
      const partner=s.pair.partner;
      const card=pairEl('div','account-card');
      const avatar=pairEl('div','avatar avatar-lg');
      if(partner.photoURL){const img=document.createElement('img');img.src=partner.photoURL;img.alt='';avatar.append(img);}
      else avatar.textContent=(partner.name||'?').trim().charAt(0).toUpperCase()||'?';
      const copy=pairEl('div','account-copy');
      copy.append(pairEl('strong',null,partner.name||'Listener'),pairEl('span',null,'Paired. Shared queue and playback come in the next step.'));
      card.append(avatar,copy);
      const unlink=pairEl('button','auth-btn','Unlink');
      unlink.type='button';
      unlink.addEventListener('click',async()=>{
        if(!confirm('Unlink from this listener? The shared queue is deleted for both of you.'))return;
        const result=await pairApi('leave',{});
        pairMessage=result.ok?'You are unlinked.':(result.error||'Could not unlink. Please try again.');
        pairLastCode='';
        loadPair();
      });
      pairPanel.append(card,unlink);
    }else if(!s.ageConfirmed){
      pairPanel.append(pairAgeForm());
    }else{
      pairPanel.append(pairEl('p','pair-intro','Propose using Rivune! If everything goes well you might get a chance to listen music together \ud83d\ude0d'));
      if(s.proposal){
        if(pairLastCode){
          pairPanel.append(pairEl('p','muted','Share this code or link. It expires at '+pairClock(s.proposal.expires_at)+'.'));
          pairPanel.append(pairEl('div','pair-code',pairFormatCode(pairLastCode)));
          const row=pairEl('div','pair-actions');
          const copyBtn=pairEl('button','auth-btn','Copy code');copyBtn.type='button';
          copyBtn.addEventListener('click',()=>pairCopy(pairLastCode,'Code copied.'));
          const shareBtn=pairEl('button','auth-btn','Share');shareBtn.type='button';
          shareBtn.addEventListener('click',()=>pairShare(pairLastCode));
          row.append(copyBtn,shareBtn);
          pairPanel.append(row);
        }else{
          pairPanel.append(pairEl('p','muted','Your proposal is waiting. It expires at '+pairClock(s.proposal.expires_at)+'. Codes are shown only when sent, so cancel to get a new one.'));
        }
        const cancel=pairEl('button','auth-btn','Cancel proposal');
        cancel.type='button';
        cancel.addEventListener('click',async()=>{await pairApi('cancel',{});pairLastCode='';pairMessage='';loadPair();});
        pairPanel.append(cancel);
      }else{
        const send=pairEl('button','auth-btn','Send a proposal');
        send.type='button';
        send.addEventListener('click',async()=>{
          const result=await pairApi('create',{});
          pairMessage=result.ok?'':(result.error||'Could not send a proposal.');
          pairLastCode=result.ok?result.code:'';
          loadPair();
        });
        const form=pairEl('form','pair-form');
        const input=document.createElement('input');
        input.type='text';input.placeholder='Enter a proposal code';input.maxLength=11;
        input.autocomplete='off';input.autocapitalize='characters';input.spellcheck=false;input.className='pair-input';
        input.setAttribute('aria-label','Proposal code');
        if(pairPrefill){input.value=pairPrefill;pairPrefill='';}
        const row=pairEl('div','pair-actions');
        const accept=pairEl('button','auth-btn','Accept');accept.type='submit';
        const decline=pairEl('button','auth-btn pair-secondary','Decline');decline.type='button';
        decline.addEventListener('click',async()=>{
          if(!input.value.trim()){pairMessage='Enter the code first.';renderPair();return;}
          const result=await pairApi('decline',{code:input.value});
          pairMessage=result.ok?'Proposal declined.':(result.error||'Could not decline the proposal.');
          input.value='';
          loadPair();
        });
        row.append(accept,decline);
        form.append(input,row);
        form.addEventListener('submit',async e=>{
          e.preventDefault();
          const result=await pairApi('accept',{code:input.value});
          pairMessage=result.ok?'You are paired.':(result.error||'Could not pair. Please try again.');
          pairLastCode='';
          loadPair();
        });
        pairPanel.append(send,pairEl('p','muted','or'),form);
      }
    }
    if(pairMessage){pairPanel.append(pairEl('p','muted pair-message',pairMessage));pairMessage='';}
  }
  // A shared link (?pair=CODE) opens Pair with the code filled in, so the listener only taps Accept.
  const pairUrlCode=new URLSearchParams(location.search).get('pair');
  if(pairUrlCode){
    pairPrefill=pairUrlCode.toUpperCase();
    try{history.replaceState(null,'',location.pathname);}catch(_){}
    setTimeout(()=>{if(typeof showView==='function')showView('pair');},0);
  }

  // Short notices above the dock.
  // A tiny copy of the artwork, scaled back up, reads as the soft backdrop. It is drawn once per track, so the
  // player morph never has to run a CSS blur over the whole screen on every frame. '' when the canvas can't be read.
  function softArtwork(img){
    try{
      if(!img.naturalWidth)return '';
      const w=16,h=Math.max(1,Math.round(w*img.naturalHeight/img.naturalWidth));
      const small=document.createElement('canvas');small.width=w;small.height=h;
      const smallContext=small.getContext('2d');smallContext.drawImage(img,0,0,w,h);
      // the old backdrop used saturate(1.5); push the colour out the same way while the copy is tiny
      const pixels=smallContext.getImageData(0,0,w,h);
      for(let i=0;i<pixels.data.length;i+=4){
        const r=pixels.data[i],g=pixels.data[i+1],b=pixels.data[i+2],gray=.2126*r+.7152*g+.0722*b;
        for(let c=0;c<3;c++)pixels.data[i+c]=Math.min(255,Math.max(0,gray+(pixels.data[i+c]-gray)*1.5));
      }
      smallContext.putImageData(pixels,0,0);
      const big=document.createElement('canvas');big.width=160;big.height=Math.round(160*h/w);
      const context=big.getContext('2d');context.imageSmoothingEnabled=true;context.imageSmoothingQuality='high';
      context.drawImage(small,0,0,big.width,big.height);
      return big.toDataURL('image/jpeg',0.9);
    }catch(error){return '';}
  }
  let shellToastTimer=0;
  function shellToast(message){
    let toast=document.getElementById('shell-toast');
    if(!toast){
      toast=document.createElement('div');
      toast.id='shell-toast';toast.className='shell-toast';toast.setAttribute('role','status');
      // popover: the browser's top layer, so the toast stays above open dialogs (playlist popup)
      if('popover' in HTMLElement.prototype)toast.setAttribute('popover','manual');
      document.body.appendChild(toast);
    }
    toast.textContent=message;
    if(!toast.hasAttribute('popover')){
      // Without the Popover API (older WebViews) a fixed box in the page sits under an open modal's backdrop,
      // so put the toast inside that modal; it goes back to the page once no modal is open
      const modal=document.querySelector('dialog[open]');
      const host=modal||document.body;
      if(toast.parentNode!==host)host.appendChild(toast);
    }
    if(toast.hasAttribute('popover')){
      // showing again moves it to the top of the top layer
      try{if(toast.matches(':popover-open'))toast.hidePopover();toast.showPopover();}catch(__){}
      toast.classList.remove('show');
      toast.offsetWidth; // apply the hidden state first, so the fade runs
    }
    requestAnimationFrame(()=>toast.classList.add('show'));
    clearTimeout(shellToastTimer);
    shellToastTimer=setTimeout(()=>{
      toast.classList.remove('show');
      setTimeout(()=>{
        if(!toast.classList.contains('show')&&toast.hasAttribute('popover')){try{if(toast.matches(':popover-open'))toast.hidePopover();}catch(__){}}
      },260);
    },2600);
  }

  // Account. Firebase is wired in later by assigning RivuneAuth.signIn(provider) /
  // RivuneAuth.signOut() and calling RivuneAuth.setUser({name,email,photoURL}) (or null).
  // Providers are Google and Facebook only; there is no email/password flow.
  const accountAvatar=document.getElementById('account-avatar');
  const navAvatar=document.getElementById('nav-avatar');
  const defaultAvatars=[accountAvatar,navAvatar].map(el=>el.innerHTML);
  function avatarContent(user,size,fallbackHtml){
    if(user&&user.photoURL){
      const image=document.createElement('img');
      image.src=String(user.photoURL);image.alt='';image.referrerPolicy='no-referrer';image.decoding='async';
      image.addEventListener('error',()=>{image.replaceWith(Object.assign(document.createElement('span'),{innerHTML:fallbackHtml}));},{once:true});
      return image;
    }
    const holder=document.createElement('span');holder.style.display='contents';holder.innerHTML=fallbackHtml;return holder;
  }
  function renderAccount(){
    const user=auth.user;
    document.getElementById('account-name').textContent=user?(user.name||user.email||'RIVUNE listener'):'Guest';
    document.getElementById('account-sub').textContent=user
      ?(user.email||'Signed in')
      :'You\u2019re listening as a guest. Log in or sign up to upload your own music and unlock more.';
    document.getElementById('upload-sub').textContent=user
      ?'Add MP3 files to the library and manage your uploads.'
      :'Log in to upload your own songs to the library.';
    document.getElementById('upload-btn').textContent=user?'Manage uploads':'Log in to upload';
    document.getElementById('auth-actions').hidden=!!user;
    document.getElementById('signed-in-actions').hidden=!user;
    accountAvatar.replaceChildren(avatarContent(user,64,defaultAvatars[0]));
    navAvatar.replaceChildren(avatarContent(user,36,defaultAvatars[1]));
    renderHomeHead();
    if(!user&&currentView==='library')showView('home');
  }
  // Home header: a greeting for the time of day, and a title that knows who is listening.
  function renderHomeHead(){
    const hour=new Date().getHours();
    const part=hour<5?'Late night':hour<12?'Good morning':hour<18?'Good afternoon':'Good evening';
    const user=auth.user;
    const fullName=user&&(user.name||'').trim();
    document.getElementById('home-greeting').textContent=part;
    const title=document.getElementById('home-title');
    if(fullName){
      title.replaceChildren(document.createTextNode('Welcome back,'),document.createElement('br'));
      const name=document.createElement('span');
      name.className='home-title-name';
      name.textContent=fullName;
      title.append(name);
    }else{
      title.textContent='What are we listening to?';
    }
  }
  // About: the copyright year follows the clock.
  function renderAbout(){
    const year=document.getElementById('copy-year');
    if(year)year.textContent=String(new Date().getFullYear());
  }
  const auth={
    user:null,
    providers:['google'],
    signIn:null,
    signOut:null,
    setUser(user){const next=user&&typeof user==='object'?user:null;const same=JSON.stringify(auth.user)===JSON.stringify(next);auth.user=next;if(!same){renderAccount();document.dispatchEvent(new CustomEvent('rivune:auth-changed',{detail:auth.user}));}},
    isLoggedIn(){return !!auth.user;},
    // Gate for features that need an account (e.g. uploading your own MP3 files).
    // Everyone can browse and listen as a guest; call this before a gated action.
    // Returns true when signed in; otherwise it opens the sign-in options and returns false.
    requireLogin(message){
      if(auth.user)return true;
      showView('settings');
      const options=document.getElementById('auth-actions');
      if(options)options.scrollIntoView({block:'center',behavior:'smooth'});
      shellToast(message||'Log in to continue.');
      return false;
    }
  };
  auth.notify=shellToast;
  window.RivuneAuth=auth;
  document.getElementById('upload-btn').addEventListener('click',()=>{
    if(!auth.requireLogin('Log in to upload your own music.'))return;
    showView('upload');
  });
  document.querySelectorAll('.auth-btn[data-provider]').forEach(button=>button.addEventListener('click',()=>{
    const provider=button.dataset.provider;
    const label=provider==='facebook'?'Facebook':'Google';
    if(nativeMode){
      // Google and Facebook can't run inside a WebView, so the app opens the browser and brings the login back.
      if(provider==='google'&&nativeCapabilities.has('googleSignIn')){
        // Android's own Google account sheet. The result comes back through RivuneAuth.onNativeSignIn.
        if(button.classList.contains('is-busy'))return;
        button.classList.add('is-busy');sendNative('googleSignIn',{});
        setTimeout(()=>button.classList.remove('is-busy'),60000);
      }
      else if(nativeCapabilities.has('externalAuth')){sendNative('openAuth',{provider});shellToast('Opening your browser to log in\u2026');}
      else shellToast('Update the app to log in from here.');
      return;
    }
    if(typeof auth.signIn!=='function'){
      // auth.js did not start: report why instead of a vague message.
      const why='Sign-in did not load ('+(auth.lastError?auth.lastError.message||auth.lastError.stage:'auth.js missing')+'). Reload the page.';
      console.error('[RIVUNE auth] '+why);shellToast(why);return;
    }
    if(button.classList.contains('is-busy'))return;
    button.classList.add('is-busy');
    Promise.resolve().then(()=>auth.signIn(provider))
      .catch(error=>{
        console.error('[RIVUNE auth] '+label+' sign-in failed',error);
        shellToast((error&&error.userMessage)||('Couldn\u2019t sign in with '+label+': '+String((error&&(error.code||error.message))||'unknown error')+'.'));
      })
      .then(()=>button.classList.remove('is-busy'));
  }));
  document.getElementById('sign-out').addEventListener('click',()=>{
    Promise.resolve(typeof auth.signOut==='function'?auth.signOut():null).catch(()=>{}).then(()=>auth.setUser(null));
  });

  // Keep page content clear of the mini player: its height is measured, not guessed.
  function measureDock(){
    const player=document.getElementById('player');
    if(player&&player.offsetHeight)document.documentElement.style.setProperty('--player-h',player.offsetHeight+'px');
  }
  if('ResizeObserver' in window){const playerObserver=new ResizeObserver(measureDock);playerObserver.observe(document.getElementById('player'));}
  else window.addEventListener('resize',measureDock,{passive:true});

  var lastTrackEventKey='';
  let tracks=[], displayTracks=[], queue=[], current=-1, playbackMode='loop-all', shuffled=false, pointerStart=null, playlistQueue=null;
  // A shared song opened from a link, waiting for Play (see the sharing section below).
  let cuedTrack=null, cuedInNative=false;
  // Android bridge (contract "rivune.playback"). The app advertises the highest version it
  // speaks in setNativeMode(); the page uses the lower of the two, so old apps keep working.
  const BRIDGE_VERSION=2;
  const BRIDGE_CAPABILITIES=['trackSync','queueDiff','repeatMode','nativeShuffle','appRefresh'];
  let nativeCapabilities=new Set();
  let pageSettled=false;
  const nativeRefreshWaiters=[];
  let nativeMode=false, nativePlaybackState=null, nativeBridgeVersion=1, nativeSentIds=new Set();
  // The Android widget's play button opens ?play=shuffle when nothing is queued. Only the app honours it,
  // and only after the native handshake, so the HTML audio player never starts by itself.
  let autoShuffle=false;
  try{
    const launch=new URLSearchParams(window.location.search);
    if(launch.get('play')==='shuffle'){
      autoShuffle=!!window.RivuneNative;
      launch.delete('play');
      const rest=launch.toString();
      window.history.replaceState(null,'',window.location.pathname+(rest?'?'+rest:'')+window.location.hash);
      if(autoShuffle)setTimeout(()=>{autoShuffle=false;},10000);
    }
  }catch(_){}
  let isBuffering=false;
  const $=id=>document.getElementById(id);
  const fmt=n=>Number.isFinite(n)&&n>0?Math.floor(n/60)+':'+String(Math.floor(n%60)).padStart(2,'0'):'0:00';
  const iconPaths={
    music:'<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
    play:'<path d="m8 5 11 7-11 7z" fill="currentColor" stroke="none"/>',
    pause:'<path d="M8 5h3v14H8zM15 5h3v14h-3z" fill="currentColor" stroke="none"/>',
    previous:'<path d="M6 5v14"/><path d="m19 5-10 7 10 7z"/>',
    next:'<path d="M18 5v14"/><path d="m5 5 10 7-10 7z"/>',
    repeat:'<path d="m17 2 4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="m7 22-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/>',
    repeatOne:'<path d="m17 2 4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="m7 22-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/><path d="M12 10v5m-1.5-3.5L12 10l1.5 1.5"/>',
    shuffle:'<path d="m18 14 4 4-4 4"/><path d="M2 18h2.5a6 6 0 0 0 4.7-2.3l5.6-7.4A6 6 0 0 1 19.5 6H22"/><path d="m18 2 4 4-4 4"/><path d="M2 6h2.5a6 6 0 0 1 3.2.9"/>',
    moon:'<path d="M20.9 13A9 9 0 0 1 11 3.1 9 9 0 1 0 20.9 13Z"/>',
    sun:'<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/>'
  };
  function icon(name,size=20){
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('class','ui-icon');svg.setAttribute('viewBox','0 0 24 24');
    svg.setAttribute('width',String(size));svg.setAttribute('height',String(size));
    svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');
    svg.setAttribute('stroke-width','1.8');svg.setAttribute('stroke-linecap','round');
    svg.setAttribute('stroke-linejoin','round');svg.setAttribute('aria-hidden','true');
    svg.innerHTML=iconPaths[name]||iconPaths.music;return svg;
  }
  function setArtwork(element,url,alt,priority=false){
    if(!element)return;
    const normalizedUrl=url?String(url):'';
    if(element.dataset.artworkUrl===normalizedUrl)return;
    element.dataset.artworkUrl=normalizedUrl;
    element.replaceChildren();
    if(url){
      const image=document.createElement('img');image.src=String(url);image.alt=alt||'Track artwork';image.loading=priority?'eager':'lazy';image.decoding='async';if(priority)image.fetchPriority='high';
      // Hosting limits can reject a burst of image requests; retry briefly before showing the fallback icon.
      let attempts=0;
      image.addEventListener('error',()=>{
        if(attempts<2&&element.dataset.artworkUrl===normalizedUrl){
          attempts++;
          setTimeout(()=>{if(element.dataset.artworkUrl===normalizedUrl&&image.isConnected){const sep=normalizedUrl.includes('?')?'&':'?';image.src=normalizedUrl+sep+'retry='+attempts;}},700*attempts);
          return;
        }
        element.replaceChildren();element.append(icon('music',22));
      });
      element.append(image);
    }else{element.append(icon('music',22));}
  }

  function shuffledCopy(items,excludedId=null){
    const result=[];
    for(const item of items){
      if(excludedId!==null&&String(item.id)===String(excludedId))continue;
      result.push(item);
    }
    for(let i=result.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[result[i],result[j]]=[result[j],result[i]];}
    return result;
  }
  function shuffleSessionState(){
    const t=queue[current]||null;
    return shuffled?{
      enabled:true,
      start_id:Number(remoteShuffleStart)||Number(t?.id)||0,
      cursor:Number(remoteShuffleCursor)||Number(t?.id)||0,
      wrapped:!!remoteShuffleWrapped
    }:{enabled:false};
  }
  function snapshot(){
    const t=queue[current]||null;
    return {
      contract:'rivune.playback',version:1,
      tracks:tracks.map(track=>({...track})),
      queueTrackIds:queue.map(track=>Number(track.id)),
      currentTrackId:t?Number(t.id):null,currentIndex:current,
      shuffleEnabled:shuffled,
      repeatMode:playbackMode,
      shuffleSession:shuffleSessionState(),
      isPlaying:nativeMode?!!nativePlaybackState?.isPlaying:!audio.paused,
      positionMs:nativeMode?Number(nativePlaybackState?.positionMs||0):Math.round((audio.currentTime||0)*1000),
      durationMs:nativeMode?Number(nativePlaybackState?.durationMs||0):Math.round((audio.duration||0)*1000),
      volume:nativeMode?Number(nativePlaybackState?.volume??0.8):audio.volume
    };
  }
  function sendNative(type,payload={}){
    if(!nativeMode||!window.RivuneNative||typeof window.RivuneNative.postMessage!=='function')return false;
    try{window.RivuneNative.postMessage(JSON.stringify({contract:'rivune.playback',version:nativeBridgeVersion,type,payload}));return true;}
    catch(error){console.warn('RIVUNE native bridge message failed',error);return false;}
  }
  // Track metadata is sent in small chunks and only once per page (contract v2). Apps speaking
  // v1 keep receiving the whole library, now also chunked so no single message gets too large.
  function syncNativeTracks(candidates){
    if(!nativeMode)return;
    const fresh=[];
    for(const track of candidates){
      if(!track||track.id===undefined||track.id===null)continue;
      const id=String(track.id);
      if(nativeBridgeVersion>=2){if(nativeSentIds.has(id))continue;nativeSentIds.add(id);}
      fresh.push({...track});
    }
    for(let i=0;i<fresh.length;i+=150)sendNative('libraryChanged',{tracks:fresh.slice(i,i+150)});
  }
  // reason: 'user' (explicit change), 'library' (library grew; append only) or
  // 'reconnect' (fresh page describing itself; never replaces a native queue).
  function queueSnapshot(reason){
    const t=queue[current]||null;
    const state={
      reason,
      queueTrackIds:queue.map(track=>Number(track.id)),
      currentTrackId:t?Number(t.id):null,currentIndex:current,
      shuffleEnabled:shuffled,repeatMode:playbackMode,
      shuffleSession:shuffleSessionState(),
      volume:nativePlaybackState?.volume??audio.volume
    };
    if(nativeBridgeVersion<2)state.tracks=tracks.map(track=>({...track}));
    return state;
  }
  function publishQueue(reason='user'){
    if(!nativeMode)return;
    syncNativeTracks(nativeBridgeVersion>=2?queue:[]);
    sendNative('queueChanged',queueSnapshot(reason));
  }
  let page=1,hasMore=false,loadingPage=false,searchTimer=null,searchQuery='',searchDirty=false,sortMode='popular',libraryTotal=0,fullLibraryLoaded=false,requestSequence=0,activeRequestController=null,activeRequestQuery='',lastFetchedQuery='',hasFetchedDefaultPage=false,displayedQuery=null,displayedSort=null;
  // Virtual library window: keep only nearby track cards in the DOM.
  let virtualBaseTop=null,virtualStartRow=-1,virtualEndRow=-1,virtualColumns=0,virtualFrame=0;
  // Keep overlapping virtual rows alive while scrolling so their decoded artwork is not reloaded.
  let virtualRowNodes=new Map();
  // Remote shuffle keeps only small batches of track metadata in the browser.
  let remoteShuffleSeen=new Set(),remoteShuffleRequest=null,remoteShuffleStart=0,remoteShuffleCursor=0,remoteShuffleWrapped=false,remoteShuffleCycleComplete=false;
  const nativeTrackCache=new Map();
  const sameData=(a,b)=>{try{return JSON.stringify(a)===JSON.stringify(b);}catch(_){return false;}};

  const SEARCH_CACHE_STORAGE_KEY='rivune.search-cache.v1';
  const SEARCH_CACHE_TTL=3*24*60*60*1000;
  const SEARCH_CACHE_MAX_ENTRIES=30;
  function searchCacheEntryKey(query,sort,page){
    return JSON.stringify([String(query).trim().toLocaleLowerCase(),String(sort),Number(page),50]);
  }
  function readSearchCache(query,sort,page){
    if(!query)return null;
    try{
      const now=Date.now();
      const cache=JSON.parse(localStorage.getItem(SEARCH_CACHE_STORAGE_KEY)||'{}');
      let changed=false;
      Object.keys(cache).forEach(key=>{
        if(!cache[key]||!Number.isFinite(cache[key].savedAt)||now-cache[key].savedAt>SEARCH_CACHE_TTL){
          delete cache[key];changed=true;
        }
      });
      const key=searchCacheEntryKey(query,sort,page);
      const entry=cache[key];
      if(changed)localStorage.setItem(SEARCH_CACHE_STORAGE_KEY,JSON.stringify(cache));
      return entry&&entry.data?entry.data:null;
    }catch(_){return null;}
  }
  function writeSearchCache(query,sort,page,data){
    if(!query||!data||!Array.isArray(data.tracks))return;
    try{
      const now=Date.now();
      const cache=JSON.parse(localStorage.getItem(SEARCH_CACHE_STORAGE_KEY)||'{}');
      Object.keys(cache).forEach(key=>{
        if(!cache[key]||!Number.isFinite(cache[key].savedAt)||now-cache[key].savedAt>SEARCH_CACHE_TTL)delete cache[key];
      });
      cache[searchCacheEntryKey(query,sort,page)]={savedAt:now,data};
      const entries=Object.entries(cache).sort((a,b)=>b[1].savedAt-a[1].savedAt).slice(0,SEARCH_CACHE_MAX_ENTRIES);
      localStorage.setItem(SEARCH_CACHE_STORAGE_KEY,JSON.stringify(Object.fromEntries(entries)));
    }catch(_){
      try{localStorage.removeItem(SEARCH_CACHE_STORAGE_KEY);}catch(__){}
    }
  }
  function skeletonRows(count=5){list.innerHTML=Array.from({length:count},()=>'<div class="skeleton-row" aria-hidden="true"><span></span><div><i></i><b></b></div></div>').join('');}
  function createTrackRow(t,index){
    const row=document.createElement('button');
    row.type='button';
    row.dataset.trackId=String(t.id);
    row.setAttribute('aria-posinset',String(index+1));
    row.setAttribute('aria-setsize',String(displayTracks.length));
    row.className='track';
    const art=document.createElement('span');
    art.className='track-art';
    setArtwork(art,t.artwork_url,(t.title||'Track')+' artwork');
    const info=document.createElement('span');
    info.className='track-meta';
    const title=document.createElement('strong');
    title.textContent=String(t.title||'Untitled');
    const sub=document.createElement('small');
    sub.textContent=String(t.artist||'Unknown artist')+' · '+String(t.album||'Unknown album');
    const play=document.createElement('span');
    play.className='track-play';
    play.append(icon('play',17));
    info.append(title,sub);
const add=document.createElement('span');
    add.className='track-add-playlist';
    add.setAttribute('role','button');
    add.setAttribute('tabindex','0');
    add.setAttribute('aria-label','Add '+String(t.title||'track')+' to a playlist');
    add.title='Add to playlist';
    add.innerHTML='<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
    const addTrack=event=>{event.preventDefault();event.stopPropagation();document.dispatchEvent(new CustomEvent('rivune:add-track',{detail:{track:t}}));};
    add.addEventListener('click',addTrack);
    add.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){addTrack(event);}});
    const favorite=document.createElement('span');
    favorite.className='track-favorite';
    favorite.setAttribute('role','button');
    favorite.setAttribute('tabindex','0');
    syncTrackFavoriteButton(favorite,t);
    favorite.innerHTML='<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.8 8.8c0 5.1-8.8 10.2-8.8 10.2S3.2 13.9 3.2 8.8A4.7 4.7 0 0 1 12 6.1a4.7 4.7 0 0 1 8.8 2.7Z"/></svg>';
    const toggleFavorite=event=>{event.preventDefault();event.stopPropagation();document.dispatchEvent(new CustomEvent('rivune:toggle-favorite',{detail:{track:t}}));};
    favorite.addEventListener('click',toggleFavorite);
    favorite.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){toggleFavorite(event);}});
    row.append(art,info,play,add,favorite);

    row.addEventListener('click',()=>playTrack(t));
    return row;
  }
  function syncTrackFavoriteButton(button,t){
    const active=!!window.RivuneFavorites?.isFavorite(t.id);
    button.classList.toggle('is-favorite',active);
    button.setAttribute('aria-label',(active?'Remove ':'Add ')+String(t.title||'track')+' '+(active?'from':'to')+' favourites');
    button.setAttribute('aria-pressed',active?'true':'false');
    button.title=active?'Remove from favourites':'Add to favourites';
  }
  // A favourite change only flips the heart on rows already on screen. Rebuilding the
  // whole window here replaced every row and could move the page under the reader.
  document.addEventListener('rivune:favorites-updated',()=>{
    if(!displayTracks.length)return;
    displayTracks.forEach(track=>{
      const row=virtualRowNodes.get(String(track.id));
      const button=row&&row.querySelector('.track-favorite');
      if(button)syncTrackFavoriteButton(button,track);
    });
  });
    function renderVirtualWindow(force=false){
    const shown=displayTracks;
    if(!shown.length)return;
    const metrics=scrollMetrics();
    if(virtualBaseTop===null)virtualBaseTop=list.getBoundingClientRect().top-metrics.origin+metrics.pos;
    const columns=window.matchMedia('(min-width: 900px)').matches?2:1;
    const rowHeight=columns===2?80:(window.matchMedia('(max-width: 500px)').matches?64:70);
    const rowGap=columns===2?10:6;
    const rowPitch=rowHeight+rowGap;
    const totalRows=Math.ceil(shown.length/columns);
    const viewportTop=Math.max(0,metrics.pos-virtualBaseTop);
    const viewportBottom=viewportTop+Math.max(metrics.view,320);
    const overscanRows=6;
    let startRow=Math.max(0,Math.floor(viewportTop/rowPitch)-overscanRows);
    if(startRow>=totalRows)startRow=Math.max(0,totalRows-Math.ceil(window.innerHeight/rowPitch)-overscanRows);
    const endRow=Math.min(totalRows,Math.max(startRow+1,Math.ceil(viewportBottom/rowPitch)+overscanRows));
    if(!force&&startRow===virtualStartRow&&endRow===virtualEndRow&&columns===virtualColumns)return;
    virtualStartRow=startRow;
    virtualEndRow=endRow;
    virtualColumns=columns;
    // Read the reader's position and the list height before any row is moved. Moving rows
    // out of the live list shortens the page, and reading after that lets the browser
    // clamp the scroll position, which is the jump the reader sees.
    const keepY=metrics.pos;
    list.style.minHeight=list.getBoundingClientRect().height+'px';
    const fragment=document.createDocumentFragment();
    const activeRowNodes=new Map();
    const topHeight=startRow>0?Math.max(0,startRow*rowPitch-rowGap):0;
    if(topHeight>0){
      const spacer=document.createElement('div');
      spacer.className='track-virtual-spacer';
      spacer.setAttribute('aria-hidden','true');
      spacer.style.height=topHeight+'px';
      fragment.append(spacer);
    }
    const firstIndex=startRow*columns;
    const lastIndex=Math.min(shown.length,endRow*columns);
    for(let index=firstIndex;index<lastIndex;index++){
      const track=shown[index],key=String(track.id);
      let row=virtualRowNodes.get(key);
      if(!row)row=createTrackRow(track,index);
      else syncTrackFavoriteButton(row.querySelector('.track-favorite'),track);
      activeRowNodes.set(key,row);
      fragment.append(row);
    }
    const remainingRows=totalRows-endRow;
    const bottomHeight=remainingRows>0?Math.max(0,remainingRows*rowPitch-rowGap):0;
    if(bottomHeight>0){
      const spacer=document.createElement('div');
      spacer.className='track-virtual-spacer';
      spacer.setAttribute('aria-hidden','true');
      spacer.style.height=bottomHeight+'px';
      fragment.append(spacer);
    }
    // Drop rows outside the current overscan window, but reuse every overlapping row.
    // Moving existing nodes through a fragment preserves their loaded image surfaces.
    virtualRowNodes=activeRowNodes;
    // Swapping rows can shorten the page for a moment; keep the reader's position fixed.
    list.replaceChildren(fragment);
    if(Math.abs(scrollMetrics().pos-keepY)>0.5){
      const root=document.documentElement,previousBehavior=root.style.scrollBehavior;
      root.style.scrollBehavior='auto';
      metrics.set(keepY);
      root.style.scrollBehavior=previousBehavior;
    }
    list.style.minHeight='';
    updateActiveTrack();
  }
  function render(){
    $('count').textContent=libraryTotal+' '+(libraryTotal===1?'track':'tracks');
    if(!displayTracks.length){
      list.replaceChildren();
      virtualStartRow=-1;
      virtualEndRow=-1;
      virtualColumns=0;
      const p=document.createElement('p');
      p.className='empty';
      p.textContent=searchQuery?'No tracks match your search.':(libraryTotal?'No songs loaded yet.':'The library is empty for now. Check back soon.');
      list.append(p);
      return;
    }
    renderVirtualWindow(true);
  }
  async function fetchPage({reset=false}={}){
    // A new search must supersede an older library request, even if the
    // initial page or a previous search is still loading.
    if(loadingPage&&!reset)return;
    if(reset){
      if(activeRequestController)activeRequestController.abort();
      loadingPage=false;
      requestSequence++;
    }
    const requestId=++requestSequence;
    const controller=new AbortController();
    activeRequestController=controller;
    loadingPage=true;$('load-more').hidden=true;
    if(reset){page=1;hasMore=false;const cachedSnapshot=(!nativeMode&&searchQuery)?readSearchCache(searchQuery,sortMode,1):null;if(cachedSnapshot&&Array.isArray(cachedSnapshot.tracks)){const cacheDiffers=!sameData(displayTracks,cachedSnapshot.tracks)||displayedQuery!==searchQuery||displayedSort!==sortMode;if(cacheDiffers){displayTracks=cachedSnapshot.tracks;displayedQuery=searchQuery;displayedSort=sortMode;libraryTotal=Number(cachedSnapshot.pagination?.total??displayTracks.length);hasMore=!!cachedSnapshot.pagination?.has_more;virtualBaseTop=null;virtualStartRow=-1;virtualEndRow=-1;virtualColumns=0;virtualRowNodes.clear();render();}}else if(displayedQuery!==searchQuery||displayedSort!==sortMode||!displayTracks.length){displayTracks=[];virtualBaseTop=null;virtualStartRow=-1;virtualEndRow=-1;virtualColumns=0;virtualRowNodes.clear();if(!searchQuery)tracks=[];skeletonRows(6);}}else $('library-status').textContent='Loading more songs…';
    const requestedQuery=searchQuery;
    activeRequestQuery=requestedQuery;
    try{
      const params=new URLSearchParams({page:String(page),limit:'50',q:requestedQuery,sort:sortMode});
      const response=await fetch('api.php?'+params.toString(),{headers:{Accept:'application/json'},signal:controller.signal,cache:'no-store',credentials:'same-origin'});
      if(!response.ok)throw new Error('Library request failed (HTTP '+response.status+')');
      const data=await response.json();
      if(requestedQuery&&!nativeMode)writeSearchCache(requestedQuery,sortMode,page,data);
      if(requestId!==requestSequence)return;
      lastFetchedQuery=requestedQuery;
      if(requestedQuery==='')hasFetchedDefaultPage=true;
      // Native Android playback must not bypass the visible API result.
      // Search and reset requests still need to render the matching page in
      // the WebView; the native playback catalogue is managed separately.
      const incoming=Array.isArray(data.tracks)?data.tracks:[];
      const previousPage=reset?displayTracks:[];
      const incomingTotal=Number(data.pagination?.total??incoming.length);
      const viewChanged=!sameData(previousPage,incoming)||displayedQuery!==requestedQuery||displayedSort!==sortMode||libraryTotal!==incomingTotal;
      if(reset){displayTracks=incoming;displayedQuery=requestedQuery;displayedSort=sortMode;}else{const knownDisplay=new Set(displayTracks.map(t=>String(t.id)));displayTracks.push(...incoming.filter(t=>!knownDisplay.has(String(t.id))));}
      if(!searchQuery){
        if(reset)tracks=incoming;else{const known=new Set(tracks.map(t=>String(t.id)));tracks.push(...incoming.filter(t=>!known.has(String(t.id))));}
        // A shuffle queue is built from shuffle batches only; library pages must not leak into it.
        if(!shuffled){
          const activeId=queue[current]?.id==null?null:String(queue[current].id);
          const queued=new Set(queue.map(t=>String(t.id)));
          queue.push(...incoming.filter(t=>!queued.has(String(t.id))));
          if(activeId!==null)current=queue.findIndex(t=>String(t.id)===activeId);
        }
      }
      libraryTotal=Number(data.pagination?.total??displayTracks.length);hasMore=!!data.pagination?.has_more;page+=1;fullLibraryLoaded=!hasMore&&!searchQuery;if(viewChanged||!reset)render();
      $('library-status').textContent=hasMore?'Scroll to load more songs.':(libraryTotal+' songs loaded');$('load-more').hidden=!hasMore;
      if(nativeMode){syncNativeTracks(nativeBridgeVersion>=2?incoming:tracks);publishQueue('library');}
    }catch(error){
      if(error&&error.name==='AbortError')return;
      if(requestId!==requestSequence)return;
      if(reset){list.replaceChildren();const p=document.createElement('p');p.className='empty';p.textContent='Could not load the music library. Please refresh in a moment.';list.append(p);$('count').textContent='Unavailable';}
      $('library-status').textContent='Could not load songs. Please try again.';$('load-more').hidden=false;
      console.error('RIVUNE library request failed:',error);
    }finally{
      if(requestId===requestSequence){loadingPage=false;activeRequestController=null;activeRequestQuery='';announcePageSettled();}
    }
  }
  // The first library request finished (success or failure): the UI is in its settled state.
  // The Android app keeps a snapshot of the old UI over the WebView until it hears this.
  function announcePageSettled(){
    if(pageSettled)return;
    pageSettled=true;
    if(nativeMode&&nativeBridgeVersion>=2)sendNative('pageSettled');
  }
  // Pull-to-refresh: re-read the first library page in place. Unlike
  // fetchPage({reset:true}) it never clears the list first, so a failed refresh
  // (offline, server hiccup) leaves everything on screen and playback untouched.
  let libraryRefreshing=false;
  async function refreshLibrary(){
    if(libraryRefreshing||loadingPage)return false;
    libraryRefreshing=true;
    const requestedQuery=searchQuery,requestedSort=sortMode;
    try{
      const params=new URLSearchParams({page:'1',limit:'50',q:requestedQuery,sort:requestedSort});
      const response=await fetch('api.php?'+params.toString(),{headers:{Accept:'application/json'},cache:'no-store',credentials:'same-origin'});
      if(!response.ok)throw new Error('Library refresh failed (HTTP '+response.status+')');
      const data=await response.json();
      // The user searched, sorted or scrolled for more while we were waiting: drop this result.
      if(requestedQuery!==searchQuery||requestedSort!==sortMode||loadingPage)return false;
      const incoming=Array.isArray(data.tracks)?data.tracks:[];
      const incomingTotal=Number(data.pagination?.total??incoming.length);
      const changed=!sameData(displayTracks,incoming)||libraryTotal!==incomingTotal||displayedQuery!==requestedQuery||displayedSort!==requestedSort;
      if(!changed){hasMore=!!data.pagination?.has_more;page=2;fullLibraryLoaded=!hasMore&&!searchQuery;$('library-status').textContent=hasMore?'Scroll to load more songs.':(libraryTotal+' songs loaded');$('load-more').hidden=!hasMore;return true;}
      displayTracks=incoming;displayedQuery=requestedQuery;displayedSort=requestedSort;
      virtualBaseTop=null;virtualStartRow=-1;virtualEndRow=-1;virtualColumns=0;
      if(!searchQuery){
        tracks=incoming;
        // Keep the playing queue; only add tracks that are new to it.
        if(!shuffled){
          const activeId=queue[current]?.id==null?null:String(queue[current].id);
          const queued=new Set(queue.map(t=>String(t.id)));
          queue.push(...incoming.filter(t=>!queued.has(String(t.id))));
          if(activeId!==null)current=queue.findIndex(t=>String(t.id)===activeId);
        }
      }
      libraryTotal=Number(data.pagination?.total??displayTracks.length);
      hasMore=!!data.pagination?.has_more;page=2;
      fullLibraryLoaded=!hasMore&&!searchQuery;
      render();
      $('library-status').textContent=hasMore?'Scroll to load more songs.':(libraryTotal+' songs loaded');
      $('load-more').hidden=!hasMore;
      if(nativeMode){syncNativeTracks(nativeBridgeVersion>=2?incoming:tracks);publishQueue('library');}
      return true;
    }catch(error){
      console.warn('RIVUNE library refresh failed:',error);
      return false;
    }finally{libraryRefreshing=false;}
  }
  window.RivuneLibrary={refresh:refreshLibrary};
  // App refresh bridge: ask the native side to refresh its half (session cookie, playback
  // state resync, connectivity) and wait briefly for its answer. Older apps never answer.
  function requestNativeRefresh(){
    if(!nativeMode||!nativeCapabilities.has('appRefresh'))return Promise.resolve(null);
    return new Promise(resolve=>{
      const waiter={resolve};
      nativeRefreshWaiters.push(waiter);
      if(!sendNative('appRefresh',{reason:'pull'})){nativeRefreshWaiters.splice(nativeRefreshWaiters.indexOf(waiter),1);resolve(null);return;}
      setTimeout(()=>{const i=nativeRefreshWaiters.indexOf(waiter);if(i>=0){nativeRefreshWaiters.splice(i,1);resolve(null);}},2000);
    });
  }
  function onNativeRefresh(result){
    const waiters=nativeRefreshWaiters.splice(0);
    waiters.forEach(w=>w.resolve(result&&typeof result==='object'?result:{ok:true}));
    return true;
  }
  function requestSoftReload(){
    return nativeMode&&nativeCapabilities.has('softReload')&&sendNative('softReload',{reason:'update'});
  }
  window.RivuneApp={
    isNative:()=>nativeMode,
    setNativeKeyboard:px=>{nativeKb=Math.max(0,Math.round(Number(px)||0));if(nativeKb>80&&isSearchOpen())scheduleRealign();},
    nativeCan:name=>nativeMode&&nativeCapabilities.has(String(name)),
    nativeSend:(type,payload)=>{if(nativeMode)sendNative(type,payload||{});},
    currentTrackState:()=>{const t=queue[current];return t?{id:String(t.id),playing:nativeMode?!!nativePlaybackState?.isPlaying:!audio.paused}:null;},
    refreshLibrary,
    playRandom,
    // System assistant requests: search the library for the query and play the first match.
    playFromSearch:async query=>{
      const text=String(query||'').trim();
      if(!text)return false;
      try{
        const params=new URLSearchParams({page:'1',limit:'50',q:text,sort:'popular'});
        const response=await fetch('api.php?'+params.toString(),{headers:{Accept:'application/json'},cache:'no-store',credentials:'same-origin'});
        if(!response.ok)return false;
        const data=await response.json();
        const items=Array.isArray(data.tracks)?data.tracks:[];
        if(!items.length)return false;
        return window.RivuneApp.playTracks(items,0);
      }catch(error){return false;}
    },
    openLibraryTab,
    requestNativeRefresh,
    requestSoftReload,
    canSoftReload:()=>nativeMode&&nativeCapabilities.has('softReload'),
    // Opens Android's own share sheet. Only apps new enough to advertise 'nativeShare' support it.
    canNativeShare:()=>nativeMode&&nativeCapabilities.has('nativeShare'),
    nativeShare:(title,text,url)=>nativeMode&&nativeCapabilities.has('nativeShare')&&sendNative('share',{title:String(title||''),text:String(text||''),url:String(url||'')}),
    playTracks:(items,index=0)=>{
      if(!Array.isArray(items)||!items.length)return false;
      const safeIndex=Math.max(0,Math.min(items.length-1,Number(index)||0));
      playlistQueue=items.slice();
      if(playbackMode==='shuffle')playbackMode='loop-all';
      shuffled=false;current=-1;
      playTrack(items[safeIndex],items);
      return true;
    },
    randomTracks:(items)=>{
      if(!Array.isArray(items)||!items.length)return false;
      const start=Math.floor(Math.random()*items.length);
      playlistQueue=items.slice();
      playbackMode='loop-one';
      shuffled=false;current=-1;
      playTrack(items[start],items);
      cyclePlaybackMode();
      return true;
    }
  };
  async function ensureFullLibrary(){
    if(fullLibraryLoaded)return;
    const activeId=queue[current]?.id==null?null:String(queue[current].id);
    // Reuse pages already loaded by the visible library. Random/Shuffle should
    // fetch only the missing catalogue pages, not download page one again.
    const allTracks=tracks.slice();
    const known=new Set(allTracks.map(track=>String(track.id)));
    const pageSize=50;
    let nextPage=Math.floor(allTracks.length/pageSize)+1,total=libraryTotal,more=allTracks.length===0||allTracks.length<total;
    while(more){
      const params=new URLSearchParams({page:String(nextPage),limit:String(pageSize),sort:sortMode});
      const response=await fetch('api.php?'+params.toString(),{headers:{Accept:'application/json'}});
      if(!response.ok)throw new Error('Could not load full library (page '+nextPage+')');
      const data=await response.json();
      const incoming=Array.isArray(data.tracks)?data.tracks:[];
      incoming.forEach(track=>{const id=String(track.id);if(!known.has(id)){known.add(id);allTracks.push(track);}});
      total=Number(data.pagination?.total??total??allTracks.length);
      more=!!data.pagination?.has_more;
      nextPage++;
      if(nextPage>1000)throw new Error('Library pagination limit exceeded');
      if(!data.pagination)more=false;
    }
    const stillActive=activeId===null?-1:allTracks.findIndex(t=>String(t.id)===activeId);
    tracks=allTracks;
    queue=allTracks.slice();
    current=stillActive;
    libraryTotal=total;
    fullLibraryLoaded=true;
    if(nativeMode){syncNativeTracks(nativeBridgeVersion>=2?queue:tracks);publishQueue('user');}
  }
  function load(){fetchPage({reset:true});}
  function updateActiveTrack(){
    const activeId=queue[current]?String(queue[current].id):'';
    const isPlaying=nativeMode?!!nativePlaybackState?.isPlaying:!audio.paused;
    document.body.classList.toggle('is-playing',isPlaying&&current>=0);
    list.querySelectorAll('.track[data-track-id]').forEach(row=>{
      const isCurrent=row.dataset.trackId===activeId;
      // Rows whose state did not change are left alone: rebuilding every row's indicator on each
      // sync (several fire per mode change on Android) caused visible lag and restarted animations.
      const stateKey=(isCurrent?'1':'0')+(isCurrent&&isPlaying?'1':'0');
      if(row.dataset.activeKey===stateKey)return;
      row.dataset.activeKey=stateKey;
      row.classList.toggle('active',isCurrent);
      row.classList.toggle('is-playing',isCurrent&&isPlaying);
      const indicator=row.querySelector('.track-play');
      if(!indicator)return;
      indicator.replaceChildren();
      if(isCurrent&&isPlaying){
        indicator.classList.add('playing-indicator');
        indicator.setAttribute('aria-label','Now playing');
        indicator.title='Now playing';
        const bars=document.createElement('span');
        bars.className='playing-bars';
        bars.setAttribute('aria-hidden','true');
        for(let i=0;i<3;i++){const bar=document.createElement('i');bars.append(bar);}
        const label=document.createElement('small');label.textContent='PLAYING';
        indicator.append(bars,label);
      }else{
        indicator.classList.remove('playing-indicator');
        indicator.removeAttribute('aria-label');
        indicator.removeAttribute('title');
        indicator.append(icon('play',17));
      }
    });
    // Let other views (shared playlist page, queue sheet) mirror the playing song.
    const trackKey=activeId+'|'+(isPlaying?'1':'0');
    if(trackKey!==lastTrackEventKey){
      lastTrackEventKey=trackKey;
      document.dispatchEvent(new CustomEvent('rivune:track-changed',{detail:{id:activeId,playing:isPlaying}}));
    }
    if(typeof renderQueueSheet==='function')renderQueueSheet(false);
  }
  // Browser Lock Screen / notification metadata and transport controls.
  // Deliberately does not change the audio-session configuration or source-loading flow.
  const originalDocumentTitle=document.title;
  let mediaSessionMetadataKey='';
  function updateMediaSession(track,playing){
    const title=String(track?.title||'RIVUNE');
    const artist=String(track?.artist||'Unknown artist');
    const album=String(track?.album||'RIVUNE');
    // iOS 16 standalone sometimes falls back to the document title for its Lock Screen card.
    // Keep that fallback synchronized as well as the Media Session metadata.
    document.title=track?(title+' — '+artist+' | RIVUNE'):originalDocumentTitle;
    if(!('mediaSession' in navigator)||nativeMode)return;
    const session=navigator.mediaSession;
    const artworkSource=track?.artwork_media_url||track?.artwork_url||'';
    const artworkUrl=artworkSource?new URL(artworkSource,document.baseURI).href:'';
    const artworkType=/\.jpe?g(\?|$)/i.test(artworkUrl)?'image/jpeg':(/\.png(\?|$)/i.test(artworkUrl)?'image/png':(/\.webp(\?|$)/i.test(artworkUrl)?'image/webp':''));
    const metadataKey=track?[String(track.id??''),title,artist,album,artworkUrl].join('|'):'';
    if(metadataKey!==mediaSessionMetadataKey){
      mediaSessionMetadataKey=metadataKey;
      try{
        if(track&&'MediaMetadata' in window){
          // One entry: the server's lock-screen copy (384 px JPEG). iOS 16 shows no artwork for larger images.
          const artwork=artworkUrl?[
            {src:artworkUrl,sizes:'384x384',...(artworkType?{type:artworkType}:{})}
          ]:[];
          session.metadata=new MediaMetadata({title,artist,album,artwork});
        }else{session.metadata=null;}
      }catch(error){console.debug('RIVUNE media metadata unavailable:',error);}
    }
    try{session.playbackState=track?(playing?'playing':'paused'):'none';}catch(_){}
    updateMediaSessionPosition();
  }
  function updateMediaSessionPosition(){
    if(!('mediaSession' in navigator)||nativeMode||typeof navigator.mediaSession.setPositionState!=='function')return;
    const duration=Number(audio.duration),position=Number(audio.currentTime)||0;
    if(!Number.isFinite(duration)||duration<=0)return;
    try{navigator.mediaSession.setPositionState({duration,playbackRate:Number(audio.playbackRate)||1,position:Math.min(position,duration)});}catch(_){}
  }
  function setupMediaSession(){
    if(!('mediaSession' in navigator)||typeof navigator.mediaSession.setActionHandler!=='function')return;
    const handlers={
      play:()=>{
        if(nativeMode||!audio.paused)return;
        const attempt=audio.play();
        if(attempt&&typeof attempt.then==='function')attempt.then(()=>sync()).catch(error=>{console.warn('RIVUNE media-session resume was rejected:',error);sync();});
        sync();
      },
      pause:()=>{if(!nativeMode){audio.pause();sync();}},
      nexttrack:()=>next(),
      previoustrack:()=>previous(),
      seekto:details=>{if(Number.isFinite(details.seekTime)&&Number.isFinite(audio.duration)){audio.currentTime=Math.max(0,Math.min(details.seekTime,audio.duration));playbackRecovery.lastStablePosition=audio.currentTime;listenTracker.lastPositionMs=audio.currentTime*1000;updateTimeline();}},
      seekbackward:details=>{if(Number.isFinite(audio.duration)){audio.currentTime=Math.max(0,audio.currentTime-(details.seekOffset||10));updateTimeline();}},
      seekforward:details=>{if(Number.isFinite(audio.duration)){audio.currentTime=Math.min(audio.duration,audio.currentTime+(details.seekOffset||10));updateTimeline();}}
    };
    for(const [action,handler] of Object.entries(handlers)){try{navigator.mediaSession.setActionHandler(action,handler);}catch(_){}}
  }
  const syncUiKey={playing:null,mode:null};
  function sync(){
    const t=queue[current],playing=nativeMode?!!nativePlaybackState?.isPlaying:!audio.paused;
    updateMediaSession(t,playing);
    // Title and artist are only rewritten when they change: sync() runs on every play, pause and buffer event.
    const setText=(id,value)=>{const node=$(id);if(node.textContent!==value)node.textContent=value;};
    setText('now-title',t?.title||'Nothing playing');setText('now-artist',t?.artist||'Choose a track');
    setArtwork($('cover'),t?.artwork_url,(t?.title||'Track')+' artwork',true);
    setArtwork($('expanded-art'),t?.artwork_url,(t?.title||'Track')+' artwork',true);
    setText('expanded-title',t?.title||'Nothing playing');setText('expanded-artist',t?.artist||'Choose a track');
    const npPanel=$('expanded-player');
    const artKey=t?.artwork_url?String(t.artwork_url):'';
    // The blurred backdrop follows the *track*, not the URL string: a queue rebuild (e.g. changing
    // shuffle/repeat) can hand back the same song with a differently written artwork URL, and
    // swapping the CSS image drops the backdrop for a moment while the new one decodes.
    // A new image is preloaded and only then swapped in, so the old one stays visible meanwhile.
    const trackKey=t?String(t.id):'';
    if(npPanel.dataset.artTrack!==trackKey||(artKey&&!npPanel.dataset.artKey)){
      npPanel.dataset.artTrack=trackKey;
      const backdrop=npPanel.querySelector('.np-backdrop');
      if(!artKey){npPanel.dataset.artKey='';backdrop.classList.remove('is-soft');backdrop.style.backgroundImage='none';}
      else if(npPanel.dataset.artKey!==artKey){
        const safe=artKey.replace(/["\\\n]/g,'');const probe=new Image();
        const apply=()=>{
          if(npPanel.dataset.artTrack!==trackKey)return;
          npPanel.dataset.artKey=artKey;
          const soft=softArtwork(probe);
          backdrop.classList.toggle('is-soft',!!soft);
          backdrop.style.backgroundImage='url("'+(soft||safe)+'")';
        };
        probe.onload=apply;probe.onerror=apply;probe.src=safe;
        if(probe.complete)apply();
      }
    }
    npPanel.classList.toggle('is-playing',!!playing);
    if(syncUiKey.playing!==playing){syncUiKey.playing=playing;$('toggle').replaceChildren(icon(playing?'pause':'play',20));$('expanded-toggle').replaceChildren(icon(playing?'pause':'play',30));}
    const loading=nativeMode?nativePlaybackState?.playbackState==='buffering':isBuffering;
    $('toggle').classList.toggle('is-loading',loading);$('expanded-toggle').classList.toggle('is-loading',loading);
    const setAttr=(el,name,value)=>{if(el.getAttribute(name)!==value)el.setAttribute(name,value);};
    setAttr($('toggle'),'aria-label',playing?'Pause':'Play');setAttr($('expanded-toggle'),'aria-label',playing?'Pause':'Play');
    const modeButton=$('expanded-shuffle');
    const modePresentation={'loop-all':{icon:'repeat',label:'Loop all'},'loop-one':{icon:'repeatOne',label:'Loop one'},'shuffle':{icon:'shuffle',label:'Shuffle'}}[playbackMode];
    if(syncUiKey.mode!==playbackMode){syncUiKey.mode=playbackMode;modeButton.replaceChildren(icon(modePresentation.icon,20));}
    setAttr(modeButton,'aria-label',modePresentation.label);
    setAttr(modeButton,'title',modePresentation.label);
    setAttr(modeButton,'aria-pressed',playbackMode==='shuffle'?'true':'false');
    if(modeButton.dataset.mode!==playbackMode)modeButton.dataset.mode=playbackMode;
    modeButton.classList.toggle('selected',playbackMode!=='loop-all');
    updateActiveTrack();
    syncExpandedHeart();
  }
  const listenTracker={trackId:null,lastPositionMs:null,listenedMs:0,playId:null,recorded:false};
  function resetListenTracker(trackId,positionMs=0){
    listenTracker.trackId=trackId==null?null:String(trackId);
    listenTracker.lastPositionMs=Number.isFinite(Number(positionMs))?Number(positionMs):0;
    listenTracker.listenedMs=0;
    listenTracker.playId=(window.crypto&&crypto.randomUUID)?crypto.randomUUID():String(Date.now())+'-'+Math.random().toString(36).slice(2);
    listenTracker.recorded=false;
  }
  function accumulateListening(trackId,positionMs,isPlaying){
    if(!isPlaying||trackId==null||!Number.isFinite(positionMs))return;
    const id=String(trackId);
    if(listenTracker.trackId!==id)resetListenTracker(id,positionMs);
    if(listenTracker.lastPositionMs===null){listenTracker.lastPositionMs=positionMs;return;}
    const delta=positionMs-listenTracker.lastPositionMs;
    listenTracker.lastPositionMs=positionMs;
    // Ignore seeks, stalls and large timer gaps. Only count plausible forward playback.
    if(delta>0&&delta<=2500&&!listenTracker.recorded){
      listenTracker.listenedMs+=delta;
      if(listenTracker.listenedMs>=30000){
        listenTracker.recorded=true;
        const body=new URLSearchParams({track_id:id,play_id:listenTracker.playId,played_seconds:'30'});
        fetch('play-event.php',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body,keepalive:true}).catch(()=>{});
      }
    }
  }
  const playbackRecovery={trackId:null,retries:0,maxRetries:2,watchdog:null,advanceTimer:null,lastStablePosition:0,retryToken:0};
  function clearPlaybackRecoveryTimers(){
    clearTimeout(playbackRecovery.watchdog);playbackRecovery.watchdog=null;
    clearTimeout(playbackRecovery.advanceTimer);playbackRecovery.advanceTimer=null;
  }
  function resetPlaybackRecovery(trackId){
    clearPlaybackRecoveryTimers();
    playbackRecovery.trackId=trackId==null?null:String(trackId);
    playbackRecovery.retries=0;
    playbackRecovery.lastStablePosition=0;
    playbackRecovery.retryToken++;
    isBuffering=false;
  }
  function reportPlaybackFailure(track,reason){
    if(!track||!track.id)return;
    const payload=new URLSearchParams({
      event:'playback_error',
      track_id:String(track.id),
      reason:reason,
      position_seconds:String(Math.max(0,Math.floor(Number(audio.currentTime)||0))),
      duration_seconds:String(Math.max(0,Math.floor(Number(audio.duration)||0)))
    });
    fetch('play-event.php',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:payload.toString(),keepalive:true,credentials:'same-origin'}).catch(()=>{});
  }
  function recoverInterruptedPlayback(reason){
    if(nativeMode)return false;
    const track=queue[current];
    if(!track)return false;
    if(playbackRecovery.trackId!==String(track.id))resetPlaybackRecovery(track.id);
    if(playbackRecovery.advanceTimer)return true;
    if(playbackRecovery.retries>=playbackRecovery.maxRetries){
      reportPlaybackFailure(track,reason==='stream ended before duration'?'early_end':(reason==='media error'?'media_error':(reason==='stream stalled'?'stream_stalled':'recovery_failed')));
      $('library-status').textContent='Could not continue "'+(track.title||'this song')+'". Moving to the next song…';
      playbackRecovery.advanceTimer=setTimeout(()=>{playbackRecovery.advanceTimer=null;next();},1800);
      return true;
    }
    clearTimeout(playbackRecovery.watchdog);playbackRecovery.watchdog=null;
    const resumeAt=Math.max(0,Number(playbackRecovery.lastStablePosition)||0);
    playbackRecovery.retries++;
    const retryToken=++playbackRecovery.retryToken;
    isBuffering=true;
    audio.pause();
    $('library-status').textContent='Connection interrupted. Recovering the current song… (attempt '+playbackRecovery.retries+'/'+playbackRecovery.maxRetries+')';
    try{
      const retryUrl=new URL(track.stream_url,document.baseURI);
      retryUrl.searchParams.set('_rivune_retry',String(Date.now()));
      audio.addEventListener('loadedmetadata',()=>{
        if(playbackRecovery.trackId!==String(track.id)||retryToken!==playbackRecovery.retryToken)return;
        const target=Number.isFinite(audio.duration)&&audio.duration>0?Math.min(resumeAt,Math.max(0,audio.duration-0.25)):resumeAt;
        const startPlayback=()=>{
          if(playbackRecovery.trackId!==String(track.id)||retryToken!==playbackRecovery.retryToken)return;
          playbackRecovery.lastStablePosition=target;
          listenTracker.lastPositionMs=target*1000;
          audio.play().then(()=>{isBuffering=false;sync();updateTimeline();}).catch(()=>{isBuffering=true;sync();});
        };
        if(target>0.05&&Math.abs((audio.currentTime||0)-target)>0.25){
          const onSeeked=()=>{audio.removeEventListener('seeked',onSeeked);startPlayback();};
          audio.addEventListener('seeked',onSeeked);
          audio.currentTime=target;
        }else{startPlayback();}
      },{once:true});
      audio.src=retryUrl.toString();
      audio.load();
      sync();updateTimeline();
    }catch(error){
      console.warn('RIVUNE could not retry the interrupted stream:',error);
      recoverInterruptedPlayback('retry setup failed');
    }
    return true;
  }
  function armPlaybackWatchdog(){
    if(nativeMode||audio.paused)return;
    clearTimeout(playbackRecovery.watchdog);
    playbackRecovery.watchdog=setTimeout(()=>{
      if(!audio.paused&&audio.readyState<3)recoverInterruptedPlayback('stream stalled');
    },15000);
  }
  async function fetchRemoteShuffleBatch(){
    if(remoteShuffleRequest)return remoteShuffleRequest;
    if(remoteShuffleCycleComplete)return [];
    const request=(async()=>{
      const params=new URLSearchParams({mode:'batch',limit:'24',start:String(remoteShuffleStart),cursor:String(remoteShuffleCursor),wrapped:remoteShuffleWrapped?'1':'0'});
      const response=await fetch('api-shuffle.php?'+params.toString(),{headers:{Accept:'application/json'},cache:'no-store',credentials:'same-origin'});
      if(!response.ok)throw new Error('Shuffle request failed (HTTP '+response.status+')');
      const data=await response.json();
      if(Number.isFinite(Number(data.total)))libraryTotal=Number(data.total);
      const incoming=Array.isArray(data.tracks)?data.tracks:[];
      const batch=[];
      for(const track of incoming){
        const id=String(track.id);
        if(remoteShuffleSeen.has(id))continue;
        remoteShuffleSeen.add(id);
        batch.push(track);
      }
      if(incoming.length){
        remoteShuffleCursor=Number(data.cursor)||remoteShuffleCursor;
        remoteShuffleWrapped=Boolean(data.wrapped);
      }
      if(data.cycle_complete)remoteShuffleCycleComplete=true;
      for(let i=batch.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[batch[i],batch[j]]=[batch[j],batch[i]];}
      return batch;
    })();
    remoteShuffleRequest=request;
    try{return await request;}
    finally{if(remoteShuffleRequest===request)remoteShuffleRequest=null;}
  }
  function appendRemoteShuffleBatch(){
    fetchRemoteShuffleBatch().then(batch=>{
      if(!shuffled||!batch.length)return;
      const queued=new Set(queue.map(track=>String(track.id)));
      queue.push(...batch.filter(track=>!queued.has(String(track.id))));
      publishQueue();
    }).catch(error=>{console.warn('RIVUNE shuffle batch unavailable:',error);$('library-status').textContent='Could not load the next shuffled songs. Please try again.';});
  }
  function playTrack(t,customQueue=null){
    // Check the actual active track before replacing the current queue.
    const activeTrack=queue[current]||null;
    // Choosing a song replaces any shared song that was waiting to be played.
    cuedTrack=null;cuedInNative=false;
    const reselectingActive=!!(activeTrack&&String(activeTrack.id)===String(t.id));
    // A custom queue is a bounded collection, such as one playlist.
    if(Array.isArray(customQueue)&&customQueue.length){
      playlistQueue=customQueue.slice();
      queue=playlistQueue.slice();
      current=queue.findIndex(track=>String(track.id)===String(t.id));
    }else{
      playlistQueue=null;
    }
    // Re-selecting the active track must not reload its stream or reset listening progress.
    if(reselectingActive){
      if(nativeMode){
        if(!nativePlaybackState?.isPlaying)sendNative('play');
      }else if(audio.paused&&audio.src){
        isBuffering=true;
        audio.play().then(()=>{isBuffering=false;sync();}).catch(error=>{console.warn('RIVUNE could not resume the active track:',error);sync();});
      }
      if(nativeMode&&Array.isArray(customQueue)&&customQueue.length)publishQueue('user');
      sync();
      return;
    }
    resetPlaybackRecovery(t.id);
    resetListenTracker(t.id,0);
    const alreadyQueued=queue.findIndex(x=>String(x.id)===String(t.id));
    if(shuffled&&alreadyQueued>=0){
      // A song already in the queue: keep the queue and the shuffle seed, just move to it.
      current=alreadyQueued;
    }else if(shuffled){
      if(!remoteShuffleSeen.has(String(t.id)))remoteShuffleSeen.add(String(t.id));
      queue=[t];current=0;
      remoteShuffleStart=Number(t.id)||0;
      remoteShuffleCursor=Number(t.id)||0;
      remoteShuffleWrapped=false;
      remoteShuffleCycleComplete=false;
      if(!nativeMode)appendRemoteShuffleBatch();
    }else{
      queue=Array.isArray(customQueue)&&customQueue.length?customQueue.slice():[...tracks];
      if(!queue.some(x=>String(x.id)===String(t.id)))queue.unshift(t);
      current=queue.findIndex(x=>String(x.id)===String(t.id));
    }
    if(nativeMode){
      nativePlaybackState={...(nativePlaybackState||{}),isPlaying:true,positionMs:0};
      syncNativeTracks(nativeBridgeVersion>=2?[t,...queue]:[]);
      sendNative('playTrack',{
        track:{...t},
        queueTrackIds:queue.map(x=>Number(x.id)),
        currentIndex:current,
        repeatMode:playbackMode,
        shuffleSession:shuffled?{enabled:true,start_id:remoteShuffleStart,cursor:remoteShuffleCursor,wrapped:false}:{enabled:false}
      });
      // v1 apps needed a follow-up snapshot; v2 playTrack already carries queue, repeat mode and seed.
      sync();updateTimeline();if(nativeBridgeVersion<2)publishQueue('user');return;
    }
    isBuffering=true;playbackRecovery.lastStablePosition=0;
    // A shared song may already be loading from its link; keep that download instead of restarting it.
    if(!(audio.src&&audio.src.endsWith(String(t.stream_url)))){audio.src=t.stream_url;audio.load();}
    audio.play().then(()=>{isBuffering=false;sync();}).catch(()=>{sync();});sync();updateTimeline();
  }
  function next(){
    // Native playback owns its queue. The WebView's reconstructed queue can
    // briefly be empty during startup/reconnect, so never gate native Next on it.
    if(nativeMode){
      resetPlaybackRecovery(null);
      sendNative('next');
      return;
    }
    if(!queue.length)return;
    resetPlaybackRecovery(null);
    if(shuffled&&Array.isArray(playlistQueue)&&playlistQueue.length){
      if(current+1>=queue.length){
        const active=queue[current]||null;
        const remaining=playlistQueue.filter(track=>!active||String(track.id)!==String(active.id));
        for(let i=remaining.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[remaining[i],remaining[j]]=[remaining[j],remaining[i]];}
        queue=active?[active,...remaining]:remaining;
        current=active?0:-1;
        if(queue.length<=1)return;
        current=1;
      }else{current++;}
      resetPlaybackRecovery(queue[current].id);resetListenTracker(queue[current].id,0);isBuffering=true;
      audio.src=queue[current].stream_url;
      audio.play().then(()=>{isBuffering=false;sync();}).catch(error=>{console.warn('RIVUNE playlist shuffle next-track playback was rejected:',error);isBuffering=false;sync();});
      sync();updateTimeline();
      return;
    }
    if(shuffled){
      const advance=async()=>{
        if(current+1>=queue.length){
          let batch=await fetchRemoteShuffleBatch();
          if(!batch.length&&remoteShuffleCycleComplete){
            const avoidId=queue[current]?.id;
            const params=new URLSearchParams({mode:'random'});
            if(avoidId!=null)params.set('avoid',String(avoidId));
            const response=await fetch('api-shuffle.php?'+params.toString(),{headers:{Accept:'application/json'},cache:'no-store',credentials:'same-origin'});
            if(!response.ok)throw new Error('Could not start the next shuffle cycle (HTTP '+response.status+')');
            const data=await response.json();
            const selected=Array.isArray(data.tracks)?data.tracks[0]:null;
            if(selected){
              remoteShuffleStart=Number(data.start_id)||Number(selected.id);
              remoteShuffleCursor=Number(data.cursor)||Number(selected.id);
              remoteShuffleWrapped=false;
              remoteShuffleCycleComplete=false;
              remoteShuffleSeen=new Set([String(selected.id)]);
              batch=[selected];
            }
          }
          const queued=new Set(queue.map(track=>String(track.id)));
          queue.push(...batch.filter(track=>!queued.has(String(track.id))));
        }
        if(current+1>=queue.length)return;
        current++;
        if(current>30){queue.splice(0,current-20);current=20;}
        resetPlaybackRecovery(queue[current].id);resetListenTracker(queue[current].id,0);isBuffering=true;
        // Setting src starts media resource selection; do not reset WebKit with load() here.
        audio.src=queue[current].stream_url;
        audio.play().then(()=>{isBuffering=false;sync();}).catch(error=>{console.warn('RIVUNE shuffled next-track playback was rejected:',error);isBuffering=false;sync();});
        sync();updateTimeline();
        if(queue.length-current<=5)appendRemoteShuffleBatch();
      };
      advance().catch(error=>{console.warn('RIVUNE could not advance shuffle:',error);$('library-status').textContent='Could not load the next shuffled song.';});
      return;
    }
    current=(current+1)%queue.length;resetPlaybackRecovery(queue[current].id);resetListenTracker(queue[current].id,0);isBuffering=true;
    // Assigning src already starts resource selection. Avoid an explicit load() here:
    // it can reset WebKit's media-playback state during an ended-event background transition.
    audio.src=queue[current].stream_url;
    audio.play().then(()=>{isBuffering=false;sync();}).catch(error=>{console.warn('RIVUNE next-track playback was rejected:',error);isBuffering=false;sync();});
    sync();updateTimeline();
  }
  function previous(){
    if(nativeMode){if(Number(nativePlaybackState?.positionMs||0)>3000){sendNative('seek',{positionMs:0});return;}sendNative('previous');return;}
    if(audio.currentTime>3){audio.currentTime=0;return;}
    if(!queue.length)return;current=(current-1+queue.length)%queue.length;resetPlaybackRecovery(queue[current].id);resetListenTracker(queue[current].id,0);isBuffering=true;audio.src=queue[current].stream_url;audio.load();audio.play().then(()=>{isBuffering=false;sync();}).catch(sync);sync();updateTimeline();
  }
  // ---- Sharing songs and opening shared links (?track=ID) -------------------------------
  // A shared link opens the expanded player on that song and cues it. Nothing plays until the
  // listener taps play. Opening a link pauses whatever was playing before.
  const trackShareLink=t=>location.origin+'/?track='+encodeURIComponent(String(t.id));
  async function shareCurrentTrack(){
    const t=queue[current];
    if(!t){shellToast('Play a song first, then share it.');return;}
    const title=String(t.title||'Song');
    const text=title+' by '+String(t.artist||'Unknown artist')+' on RIVUNE';
    const link=trackShareLink(t);
    // Inside the Android app: the phone's own share sheet.
    if(window.RivuneApp?.canNativeShare?.()&&window.RivuneApp.nativeShare(title,text,link))return;
    if(typeof navigator.share==='function'){
      try{await navigator.share({title,text,url:link});return;}
      catch(error){if(error&&error.name==='AbortError')return;}
    }
    try{await navigator.clipboard.writeText(link);shellToast('Link copied.');}
    catch(error){shellToast(link);}
  }
  // The download link and text sent when someone shares the app from Account & settings.
  const APP_DOWNLOAD_URL='https://github.com/masterweb801/Rivune/releases/latest';
  const APP_SHARE_TEXT='Listen to music without boundaries on RIVUNE. Download the app:';
  async function shareApp(){
    const title='RIVUNE';
    // Inside the Android app: the phone's own share sheet, like songs and playlists.
    if(window.RivuneApp?.canNativeShare?.()&&window.RivuneApp.nativeShare(title,APP_SHARE_TEXT,APP_DOWNLOAD_URL))return;
    if(typeof navigator.share==='function'){
      try{await navigator.share({title,text:APP_SHARE_TEXT,url:APP_DOWNLOAD_URL});return;}
      catch(error){if(error&&error.name==='AbortError')return;}
    }
    try{await navigator.clipboard.writeText(APP_SHARE_TEXT+' '+APP_DOWNLOAD_URL);shellToast('Download link copied.');}
    catch(error){shellToast(APP_DOWNLOAD_URL);}
  }
  $('share-app').addEventListener('click',shareApp);
  function cueSharedTrack(t){
    if(nativeMode){
      // The Android player loads the song and keeps it paused until Play. Older app builds only pause.
      if(nativeCapabilities.has('cueTrack')){sendNative('cueTrack',{track:{...t}});cuedInNative=true;}
      else if(nativePlaybackState?.isPlaying)sendNative('pause');
    }
    else{
      if(!audio.paused)audio.pause();
      // Browsers: start downloading the song now, but keep it paused until the listener taps play.
      audio.preload='auto';audio.src=t.stream_url;audio.load();
    }
    cuedTrack=t;
    queue=[t];current=0;
    sync();
    setExpanded(true);
  }
  async function openSharedSongFromLink(){
    const params=new URLSearchParams(location.search);
    const id=params.get('track');
    if(id===null)return;
    const cleaned=new URL(location.href);cleaned.searchParams.delete('track');
    history.replaceState(null,'',cleaned.pathname+cleaned.search+cleaned.hash);
    if(!/^[1-9][0-9]{0,17}$/.test(id)){shellToast('This song link is not valid.');return;}
    try{
      const response=await fetch('api.php?track='+id,{headers:{Accept:'application/json'},cache:'no-store',credentials:'same-origin'});
      const data=await response.json().catch(()=>null);
      if(!response.ok||!data||!data.track){shellToast((data&&data.error)||'This song is no longer available.');return;}
      cueSharedTrack(data.track);
    }catch(error){shellToast('Could not open that song. Check your connection and try again.');}
  }
  function togglePlayback(){
    // A cued shared song starts here, and only here.
    if(cuedTrack){
      const t=cuedTrack,loadedInNative=cuedInNative;cuedTrack=null;cuedInNative=false;
      if(loadedInNative){queue=[t];current=0;sendNative('play');sync();return;}
      queue=[];current=-1;playTrack(t);return;
    }
    if(nativeMode){
      if(current<0&&queue.length){playTrack(queue[0]);return;}
      sendNative(nativePlaybackState?.isPlaying?'pause':'play');return;
    }
    if(!audio.src&&tracks.length){playTrack(tracks[0]);return;}
    if(audio.paused){isBuffering=true;audio.play().then(()=>{isBuffering=false;sync();}).catch(sync);}else audio.pause();sync();
  }
  // ---- Sleep timer ----------------------------------------------------------------------
  // In the Android app the playback service owns the countdown (it keeps working with the screen
  // off); the page only asks for it and mirrors the state it reports. In a browser the page runs it.
  const sleepTimer={endsAt:0,endOfTrack:false,webTimer:0,webFade:0,restoreVolume:null,tick:0};
  const sleepSupported=()=>!nativeMode||nativeCapabilities.has('sleepTimer');
  function sleepActive(){return sleepTimer.endOfTrack||sleepTimer.endsAt>Date.now();}
  function clearWebSleep(){
    clearTimeout(sleepTimer.webTimer);clearInterval(sleepTimer.webFade);sleepTimer.webTimer=0;sleepTimer.webFade=0;
    if(sleepTimer.restoreVolume!==null){audio.volume=sleepTimer.restoreVolume;sleepTimer.restoreVolume=null;}
  }
  function finishWebSleep(){
    audio.pause();clearWebSleep();sleepTimer.endsAt=0;sleepTimer.endOfTrack=false;renderSleep();
  }
  function setSleepTimer(option){
    clearWebSleep();
    let mode='off',durationMs=0;
    if(option==='end'){mode='end';}
    else if(option&&option!=='off'){mode='duration';durationMs=Math.max(1,Number(option)||0)*60000;}
    sleepTimer.endOfTrack=mode==='end';
    sleepTimer.endsAt=mode==='duration'?Date.now()+durationMs:0;
    if(nativeMode){sendNative('sleepTimer',{mode,durationMs});}
    else if(mode==='duration'){
      sleepTimer.webTimer=setTimeout(()=>{
        sleepTimer.restoreVolume=audio.volume;const start=Date.now(),from=audio.volume;
        sleepTimer.webFade=setInterval(()=>{
          const left=Math.max(0,1-(Date.now()-start)/10000);audio.volume=from*left;
          if(left<=0)finishWebSleep();
        },250);
      },Math.max(0,durationMs-10000));
    }
    renderSleep();
  }
  function setSleepFromNative(info){
    const endsAt=info&&Number(info.endsAt)>0?Number(info.endsAt):0,eot=!!(info&&info.endOfTrack);
    if(endsAt===sleepTimer.endsAt&&eot===sleepTimer.endOfTrack)return;
    sleepTimer.endsAt=endsAt;sleepTimer.endOfTrack=eot;renderSleep();
  }
  function sleepRemainingText(){
    const ms=Math.max(0,sleepTimer.endsAt-Date.now()),total=Math.ceil(ms/1000),m=Math.floor(total/60),sec=total%60;
    return m+':'+String(sec).padStart(2,'0');
  }
  function renderSleep(){
    const item=$('np-menu-sleep');if(!item)return;
    item.hidden=!sleepSupported();
    const active=sleepActive();
    const badge=$('sleep-badge');
    if(badge){badge.hidden=!active;badge.textContent=sleepTimer.endOfTrack?'End':String(Math.max(1,Math.ceil((sleepTimer.endsAt-Date.now())/60000)))+'m';}
    const sub=$('np-menu-sleep-sub');
    const subText=!active?'Off':(sleepTimer.endOfTrack?'End of track':sleepRemainingText()+' left');
    if(sub&&sub.textContent!==subText)sub.textContent=subText;
    const status=$('sleep-status');
    if(status)status.textContent=!active?'Music stops after the time you pick.':(sleepTimer.endOfTrack?'Music stops when this track ends.':'Music stops in '+sleepRemainingText()+'.');
    document.querySelectorAll('#sleep-sheet [data-sleep]').forEach(b=>b.classList.toggle('is-selected',active&&sleepTimer.endOfTrack&&b.dataset.sleep==='end'));
    if(active&&!sleepTimer.endOfTrack){if(!sleepTimer.tick)sleepTimer.tick=setInterval(renderSleep,1000);}
    else if(sleepTimer.tick){clearInterval(sleepTimer.tick);sleepTimer.tick=0;}
    if(!active&&sleepTimer.endsAt&&!nativeMode&&!sleepTimer.webTimer&&!sleepTimer.webFade)sleepTimer.endsAt=0;
  }
  // The player is a fixed, non-scrolling screen; make sure nothing ever leaves it scrolled.
  function resetPlayerScroll(){const np=document.getElementById('expanded-player');if(np&&np.scrollTop)np.scrollTop=0;}
  function setSleepSheet(open){
    const sheet=$('sleep-sheet');if(!sheet)return;
    sheet.hidden=!open;
    resetPlayerScroll();
    if(open){renderSleep();const first=sheet.querySelector('button');if(first)first.focus({preventScroll:true});}
  }
  renderSleep();
  $('sleep-sheet').addEventListener('click',e=>{
    if(e.target===$('sleep-sheet')){setSleepSheet(false);return;}
    const b=e.target.closest('[data-sleep]');if(!b)return;
    setSleepTimer(b.dataset.sleep);setSleepSheet(false);
  });
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('sleep-sheet').hidden)setSleepSheet(false);});
  // ---- Player options: the favourite heart and the three-dot menu ----------------------------
  // The heart is the same element and rules as the Home list heart. Its state is written only when
  // the track or the favourite changes, and never while the player is moving (the write waits).
  function syncExpandedHeart(){
    const heart=document.getElementById('expanded-favorite');
    if(!heart)return;
    const player=document.getElementById('expanded-player');
    if(player&&player.classList.contains('morphing')){heart.dataset.pending='1';return;}
    delete heart.dataset.pending;
    const t=queue[current];
    const key=t?String(t.id)+(window.RivuneFavorites?.isFavorite(t.id)?'1':'0'):'';
    if(heart.dataset.key===key)return;
    heart.dataset.key=key;
    if(!t){heart.hidden=true;return;}
    heart.hidden=false;
    syncTrackFavoriteButton(heart,t);
  }
  const npHeart=$('expanded-favorite');
  // Each tap flips the favourite at once (rivune:favorites-updated refreshes the heart); the
  // debounced sync then sends only the final state, so a burst of taps makes one request.
  const toggleNpFavorite=event=>{
    event.preventDefault();event.stopPropagation();
    const t=queue[current];
    if(t)document.dispatchEvent(new CustomEvent('rivune:toggle-favorite',{detail:{track:t}}));
  };
  npHeart.addEventListener('click',toggleNpFavorite);
  npHeart.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){toggleNpFavorite(event);}});
  document.addEventListener('rivune:favorites-updated',syncExpandedHeart);
  syncExpandedHeart();
  const npMore=$('np-more'),npMenu=$('np-menu');
  const npMenuItems=()=>[...npMenu.querySelectorAll('[role="menuitem"]')].filter(item=>!item.hidden);
  // Look elements up by id here: the morph can call these before this block has run.
  function closeNpMenu(returnFocus){
    const menu=document.getElementById('np-menu'),more=document.getElementById('np-more');
    if(!menu||menu.hidden)return;
    menu.hidden=true;more.setAttribute('aria-expanded','false');
    if(returnFocus)more.focus({preventScroll:true});
  }
  function openNpMenu(){
    npMenu.hidden=false;npMore.setAttribute('aria-expanded','true');
    const first=npMenuItems()[0];if(first)first.focus({preventScroll:true});
  }
  npMore.addEventListener('click',()=>{if(npMenu.hidden)openNpMenu();else closeNpMenu(true);});
  npMore.addEventListener('keydown',e=>{if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();openNpMenu();}});
  npMenu.addEventListener('keydown',e=>{
    const items=npMenuItems(),index=items.indexOf(document.activeElement);
    if(e.key==='ArrowDown'){e.preventDefault();items[Math.min(items.length-1,index+1)].focus();}
    else if(e.key==='ArrowUp'){e.preventDefault();items[Math.max(0,index-1)].focus();}
    else if(e.key==='Home'){e.preventDefault();items[0].focus();}
    else if(e.key==='End'){e.preventDefault();items[items.length-1].focus();}
    else if(e.key==='Escape'||e.key==='Tab'){closeNpMenu(true);}
  });
  document.addEventListener('click',e=>{if(!npMenu.hidden&&!npMore.parentElement.contains(e.target))closeNpMenu(false);});
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!npMenu.hidden)closeNpMenu(true);});
  $('np-menu-playlist').addEventListener('click',()=>{
    closeNpMenu(false);
    const t=queue[current];
    if(!t){shellToast('Play a song first, then add it.');return;}
    document.dispatchEvent(new CustomEvent('rivune:add-track',{detail:{track:t}}));
  });
  $('np-menu-sleep').addEventListener('click',()=>{closeNpMenu(false);setSleepSheet(true);});
  $('np-menu-share').addEventListener('click',()=>{closeNpMenu(false);shareCurrentTrack();});
  // ---- Up next (queue viewer) ------------------------------------------------------------
  // The queue can hold hundreds of songs, so only a small window of rows is ever in the DOM:
  // a few before the playing song and a chunk after it, with "earlier"/"more" loaded on demand.
  var queueSheetKey='';
  const QUEUE_BEFORE=8,QUEUE_AFTER=40,QUEUE_STEP=40;
  let queueWinStart=0,queueWinEnd=0,queueRef=null,queueLen=-1;
  function queueRowNode(t,index){
    const row=document.createElement('button');row.type='button';row.className='queue-row';row.dataset.index=String(index);
    const num=document.createElement('span');num.className='queue-num';num.textContent=String(index+1);
    const meta=document.createElement('span');meta.className='queue-meta';
    const title=document.createElement('strong');title.textContent=String(t.title||'Untitled');
    const sub=document.createElement('small');sub.textContent=String(t.artist||'Unknown artist');
    meta.append(title,sub);row.append(num,meta);return row;
  }
  function queueMoreNode(kind,count){
    const b=document.createElement('button');b.type='button';b.className='queue-more';b.dataset.more=kind;
    b.textContent=kind==='before'?'Show '+count+' earlier songs':'Show '+count+' more songs';return b;
  }
  function paintQueueCurrent(){
    const list=document.getElementById('queue-list');
    list.querySelectorAll('.queue-row').forEach(row=>{
      const index=Number(row.dataset.index),isCurrent=index===current;
      if(row.classList.contains('is-current')!==isCurrent){
        row.classList.toggle('is-current',isCurrent);
        if(isCurrent)row.setAttribute('aria-current','true');else row.removeAttribute('aria-current');
        row.firstChild.textContent=isCurrent?'▶':String(index+1);
      }
    });
    $('queue-subtitle').textContent=queue.length
      ?(current>=0?'Song '+(current+1)+' of '+queue.length:queue.length+' songs')+(shuffled?' · shuffle on':''):'';
  }
  function buildQueueWindow(center){
    const list=document.getElementById('queue-list');
    const fragment=document.createDocumentFragment();
    if(!queue.length){
      const empty=document.createElement('p');empty.className='queue-empty';empty.textContent='Nothing is queued yet. Pick a song to start.';
      fragment.append(empty);list.replaceChildren(fragment);paintQueueCurrent();return;
    }
    if(queueWinStart>0)fragment.append(queueMoreNode('before',Math.min(QUEUE_STEP,queueWinStart)));
    for(let i=queueWinStart;i<queueWinEnd;i++)fragment.append(queueRowNode(queue[i],i));
    if(queueWinEnd<queue.length)fragment.append(queueMoreNode('after',Math.min(QUEUE_STEP,queue.length-queueWinEnd)));
    list.replaceChildren(fragment);paintQueueCurrent();
    if(center){const here=list.querySelector('[aria-current]');if(here)list.scrollTop=Math.max(0,here.offsetTop-(list.clientHeight-here.offsetHeight)/2);}
  }
  function renderQueueSheet(force){
    const queueSheet=document.getElementById('queue-sheet');
    if(!queueSheet||queueSheet.hidden)return;
    const structureChanged=force||queueRef!==queue||queueLen!==queue.length;
    if(!structureChanged){paintQueueCurrent();return;}
    queueRef=queue;queueLen=queue.length;
    const list=document.getElementById('queue-list'),keepScroll=list.scrollTop;
    const anchor=current>=0?current:0;
    queueWinStart=Math.max(0,anchor-QUEUE_BEFORE);
    queueWinEnd=Math.min(queue.length,Math.max(queueWinStart,anchor)+QUEUE_AFTER);
    buildQueueWindow(force);
    if(!force)list.scrollTop=keepScroll;
  }
  function growQueueWindow(kind){
    const list=document.getElementById('queue-list');
    if(kind==='before'){
      const newStart=Math.max(0,queueWinStart-QUEUE_STEP),oldHeight=list.scrollHeight,oldTop=list.scrollTop;
      queueWinStart=newStart;buildQueueWindow(false);
      list.scrollTop=oldTop+(list.scrollHeight-oldHeight);
    }else{
      const keep=list.scrollTop;queueWinEnd=Math.min(queue.length,queueWinEnd+QUEUE_STEP);buildQueueWindow(false);list.scrollTop=keep;
    }
  }
  function setQueueSheet(open){
    const queueSheet=document.getElementById('queue-sheet');
    if(!queueSheet)return;
    queueSheet.hidden=!open;$('queue-btn').setAttribute('aria-expanded',open?'true':'false');
    resetPlayerScroll();
    if(open){renderQueueSheet(true);}
  }
  $('queue-btn').addEventListener('click',()=>setQueueSheet(true));
  $('queue-sheet').addEventListener('click',event=>{
    if(event.target===event.currentTarget||event.target.closest('[data-queue-close]')){setQueueSheet(false);return;}
    const more=event.target.closest('.queue-more');if(more){growQueueWindow(more.dataset.more);return;}
    const row=event.target.closest('.queue-row');if(!row)return;
    const index=Number(row.dataset.index),track=queue[index];if(!track)return;
    if(index===current){togglePlayback();return;}
    if(nativeMode&&nativeCapabilities.has('jumpTo')){
      // The song is already in the native queue: move to it. Rebuilding the queue would
      // restart a shuffle that is generated as it plays.
      current=index;resetPlaybackRecovery(track.id);resetListenTracker(track.id,0);
      nativePlaybackState={...(nativePlaybackState||{}),isPlaying:true,positionMs:0};
      sendNative('jumpTo',{trackId:Number(track.id),fallback:{track:{...track},queueTrackIds:queue.map(x=>Number(x.id)),currentIndex:index,repeatMode:playbackMode,shuffleSession:shuffled?{enabled:true,start_id:remoteShuffleStart,cursor:remoteShuffleCursor,wrapped:false}:{enabled:false}}});
      sync();updateTimeline();return;
    }
    // Shuffle builds its queue as it goes, so jumping there restarts it from the chosen song.
    if(!nativeMode){jumpInQueue(index);return;}
    if(shuffled)playTrack(track);else playTrack(track,queue.slice());
  });
  // Moves to a song that is already in the queue, without replacing the queue.
  function jumpInQueue(index){
    const t=queue[index];if(!t)return;
    current=index;resetPlaybackRecovery(t.id);resetListenTracker(t.id,0);
    isBuffering=true;playbackRecovery.lastStablePosition=0;
    audio.src=t.stream_url;audio.load();audio.play().then(()=>{isBuffering=false;sync();}).catch(()=>{sync();});
    sync();updateTimeline();
  }
  document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!$('queue-sheet').hidden)setQueueSheet(false);});
  // One morphing element: the mini bar and the full player are the same node.
  // --p is the progress from the bar (0) to full screen (1); every open, close and drag sets it.
  let playerTarget=0; // where the player is heading: 0 = bar, 1 = full screen
  let morphFrame=0;
  const setMorph=p=>expanded.style.setProperty('--p',String(Math.min(1,Math.max(0,p))));
  const morphNow=()=>parseFloat(expanded.style.getPropertyValue('--p'))||0;
  // The bar's rectangle is where the morph starts and ends
  const measureMorph=()=>{
    const r=$('player-placeholder').getBoundingClientRect();
    expanded.style.setProperty('--m-t',r.top+'px');
    expanded.style.setProperty('--m-l',r.left+'px');
    expanded.style.setProperty('--m-w',r.width+'px');
    expanded.style.setProperty('--m-h',r.height+'px');
  };
  const tweenMorph=(to,ms,done)=>{
    cancelAnimationFrame(morphFrame);
    expanded.classList.add('morphing');
    const from=morphNow();
    const duration=matchMedia('(prefers-reduced-motion: reduce)').matches?0:ms;
    const start=performance.now();
    const step=now=>{
      const k=duration?Math.min(1,(now-start)/duration):1;
      setMorph(from+(to-from)*(1-Math.pow(1-k,3)));
      if(k<1)morphFrame=requestAnimationFrame(step);
      else{morphFrame=0;expanded.classList.remove('morphing');updateTimeline();const heart=document.getElementById('expanded-favorite');if(heart&&heart.dataset.pending)syncExpandedHeart();if(done)done();}
    };
    morphFrame=requestAnimationFrame(step);
  };
  const openedState=on=>{
    expanded.classList.toggle('open',on);
    document.body.classList.toggle('player-expanded',on);
    expanded.setAttribute('aria-hidden',on?'false':'true');
    document.dispatchEvent(new CustomEvent('rivune:player-state',{detail:on}));
  };
  const finishClose=()=>{
    if(playerTarget!==0)return; // reopened while closing
    openedState(false);setQueueSheet(false);setSleepSheet(false);resetPlayerScroll();
  };
  function setExpanded(open){
    closeNpMenu(false);
    if(open){
      if(playerTarget===1)return;
      playerTarget=1;
      measureMorph();
      openedState(true);
      if(isSearchOpen())setSearchOpen(false);
      tweenMorph(1,420);
    }else{
      if(playerTarget===0)return;
      playerTarget=0;
      tweenMorph(0,380,finishClose);
    }
  }
  const minimizePlayer=()=>setExpanded(false);
  window.addEventListener('resize',()=>{if(playerTarget===0)measureMorph();});
  // The mode and the screen change at once. Restoring the full library (leaving shuffle for
  // Loop All) loads in the background and then refreshes the queue, instead of making the tap wait.
  function applyPlaybackMode(nextMode,playlistScoped){
    const now=queue[current]||null;
    playbackMode=nextMode;
    shuffled=playbackMode==='shuffle';
    if(playbackMode==='shuffle'){
      if(playlistScoped){
        const remaining=playlistQueue.filter(track=>!now||String(track.id)!==String(now.id));
        for(let i=remaining.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[remaining[i],remaining[j]]=[remaining[j],remaining[i]];}
        queue=now?[now,...remaining]:remaining;
        current=now?0:(queue.length?0:-1);
        remoteShuffleSeen=new Set(queue.map(track=>String(track.id)));
        remoteShuffleStart=now?Number(now.id)||0:0;
        remoteShuffleCursor=remoteShuffleStart;
        remoteShuffleWrapped=false;
        remoteShuffleCycleComplete=false;
      }else if(nativeMode){
        if(!now){
          queue=[];current=-1;
          sendNative('repeatModeChanged',{mode:'shuffle'});
          sendNative('shuffleChanged',{enabled:true});
          publishQueue('user');
          playRandom();
          sync();
          return;
        }
        queue=[now];current=0;
        remoteShuffleStart=Number(now.id)||0;
        remoteShuffleCursor=Number(now.id)||0;
        remoteShuffleWrapped=false;
        remoteShuffleCycleComplete=false;
        remoteShuffleSeen=new Set([String(now.id)]);
      }else{
        remoteShuffleSeen=new Set(now?[String(now.id)]:[]);
        remoteShuffleStart=now?Number(now.id):0;
        remoteShuffleCursor=now?Number(now.id):0;
        remoteShuffleWrapped=false;
        remoteShuffleCycleComplete=false;
        queue=now?[now]:[];
        current=now?0:-1;
        if(now)appendRemoteShuffleBatch();
        else playRandom();
      }
    }else if(playlistScoped){
      queue=playlistQueue.slice();
      current=now?queue.findIndex(track=>String(track.id)===String(now.id)):-1;
    }else{
      playlistQueue=null;
      queue=[...tracks];
      if(now&&!queue.some(track=>String(track.id)===String(now.id)))queue.unshift(now);
      current=now?queue.findIndex(track=>String(track.id)===String(now.id)):-1;
    }
    if(nativeMode){
      sendNative('repeatModeChanged',{mode:playbackMode});
      sendNative('shuffleChanged',{enabled:shuffled});
      publishQueue('user');
    }
    sync();
  }
  function cyclePlaybackMode(){
    const modes=['loop-all','loop-one','shuffle'];
    const nextMode=modes[(modes.indexOf(playbackMode)+1)%modes.length];
    const playlistScoped=Array.isArray(playlistQueue)&&playlistQueue.length>0;
    if(nativeMode&&shuffled&&nextMode!=='shuffle'&&!playlistScoped&&nativeCapabilities.has('sequentialShuffle')){
      // Leaving Shuffle: keep the songs already played and let the app continue through the library
      // in order from this song. Nothing is downloaded here, so it stays light however big the library is.
      const now=queue[current]||null;
      playbackMode=nextMode;shuffled=false;
      queue=now?queue.slice(0,current+1):queue;
      sendNative('repeatModeChanged',{mode:nextMode});
      sendNative('shuffleChanged',{enabled:false,continueFrom:now?Number(now.id):null,sort:sortMode});
      sync();
      return;
    }
    const needsFullLibrary=nativeMode&&shuffled&&nextMode!=='shuffle'&&!playlistScoped&&!fullLibraryLoaded;
    applyPlaybackMode(nextMode,playlistScoped);
    if(needsFullLibrary){
      ensureFullLibrary().then(()=>{
        // Only if the user has not moved on to another mode in the meantime.
        if(playbackMode===nextMode&&!shuffled)applyPlaybackMode(nextMode,false);
      }).catch(error=>console.warn('Could not restore the full native library queue:',error));
    }
  }
  async function playRandom(){
    try{
      const excluded=Array.from(remoteShuffleSeen).slice(-100);
      const currentId=queue[current]?.id;
      if(currentId!=null&&!excluded.includes(String(currentId)))excluded.push(String(currentId));
      const params=new URLSearchParams({mode:'random'});
      if(currentId!=null)params.set('avoid',String(currentId));
      const response=await fetch('api-shuffle.php?'+params.toString(),{headers:{Accept:'application/json'},cache:'no-store',credentials:'same-origin'});
      if(!response.ok)throw new Error('Random request failed (HTTP '+response.status+')');
      const data=await response.json();
      if(Number.isFinite(Number(data.total)))libraryTotal=Number(data.total);
      const selected=Array.isArray(data.tracks)?data.tracks[0]:null;
      if(!selected)return;
      remoteShuffleStart=Number(data.start_id)||Number(selected.id);
      remoteShuffleCursor=Number(data.cursor)||Number(selected.id);
      remoteShuffleWrapped=false;
      remoteShuffleCycleComplete=false;
      remoteShuffleSeen=new Set([String(selected.id)]);
      playbackMode='shuffle';shuffled=true;
      if(nativeMode){
        sendNative('repeatModeChanged',{mode:'shuffle'});
        sendNative('shuffleChanged',{enabled:true});
      }
      playTrack(selected);sync();
    }catch(error){console.warn('RIVUNE random play unavailable:',error);$('library-status').textContent='Could not choose a random song. Please try again.';}
  }
  function seekTo(value){
    if(nativeMode){const duration=Number(nativePlaybackState?.durationMs||0);if(duration){const target=Math.round(duration*Number(value)/1000);listenTracker.lastPositionMs=target;sendNative('seek',{positionMs:target});}return;}
    if(audio.duration){const target=audio.duration*Number(value)/1000;playbackRecovery.lastStablePosition=target;listenTracker.lastPositionMs=target*1000;audio.currentTime=target;}
  }
  function updateTimeline(){
    const duration=nativeMode?Number(nativePlaybackState?.durationMs||0)/1000:audio.duration;
    const livePosition=nativeMode?Number(nativePlaybackState?.positionMs||0)/1000:audio.currentTime;
    const position=!nativeMode&&isBuffering?playbackRecovery.lastStablePosition:livePosition;
    let bufferedEnd=0;
    if(!nativeMode&&Number.isFinite(duration)&&duration>0){
      for(let index=0;index<audio.buffered.length;index++)bufferedEnd=Math.max(bufferedEnd,audio.buffered.end(index));
    }else if(nativeMode){bufferedEnd=Math.max(livePosition,Number(nativePlaybackState?.bufferedPositionMs||0)/1000);}
    const playedPercent=duration>0?Math.max(0,Math.min(100,position/duration*100)):0;
    const bufferedPercent=duration>0?Math.max(playedPercent,Math.min(100,bufferedEnd/duration*100)):0;
    // The controls are only rewritten when something changed, and not while the player is still
    // morphing open or closed: tweenMorph calls updateTimeline again once the morph has finished.
    if(!$('expanded-player').classList.contains('morphing')){
      const elapsed=$('expanded-elapsed'),total=$('expanded-duration');
      if(elapsed.textContent!==fmt(position))elapsed.textContent=fmt(position);
      if(total.textContent!==fmt(duration))total.textContent=fmt(duration);
      const seek=$('expanded-seek');const value=String(playedPercent*10);
      if(seek.value!==value)seek.value=value;
      const played=playedPercent+'%',buffered=bufferedPercent+'%';
      if(seek.style.getPropertyValue('--played')!==played)seek.style.setProperty('--pct',played),seek.style.setProperty('--played',played);
      if(seek.style.getPropertyValue('--buffered')!==buffered)seek.style.setProperty('--buffered',buffered);
    }
    const miniPlayed=$('mini-progress');if(miniPlayed)miniPlayed.style.width=playedPercent+'%';
    const miniBuffered=$('mini-buffered');if(miniBuffered)miniBuffered.style.width=bufferedPercent+'%';
  }
  // info is optional and sent by apps speaking contract v2: {version, minVersion, capabilities}.
  // Apps that pass nothing (v1) get the v1 wire format unchanged.
  function setNativeMode(enabled,info){
    const available=!!(window.RivuneNative&&typeof window.RivuneNative.postMessage==='function');
    nativeMode=!!enabled&&available;
    if(nativeMode){
      const offered=Number(info&&info.version);
      nativeBridgeVersion=Number.isFinite(offered)&&offered>=1?Math.min(BRIDGE_VERSION,Math.floor(offered)):1;
      nativeSentIds=new Set();
      nativeCapabilities=new Set(Array.isArray(info&&info.capabilities)?info.capabilities.map(String):[]);
      renderSleep();
      audio.pause();audio.removeAttribute('src');audio.load();
      nativePlaybackState=nativePlaybackState||{isPlaying:false,positionMs:0,durationMs:0};
      if(nativeBridgeVersion>=2){
        // Metadata for the visible library first, then a snapshot that names this page as a
        // reconnect: a native queue that survived a reload is never replaced by it.
        syncNativeTracks(tracks);
        sendNative('webReady',{...queueSnapshot('reconnect'),bridgeVersion:nativeBridgeVersion,webVersion:BRIDGE_VERSION,capabilities:BRIDGE_CAPABILITIES});
      }else{
        sendNative('webReady',snapshot());publishQueue('reconnect');
      }
      if(pageSettled&&nativeBridgeVersion>=2)sendNative('pageSettled');
      if(autoShuffle){autoShuffle=false;setTimeout(playRandom,0);}
    }else{nativeBridgeVersion=1;nativePlaybackState=null;nativeCapabilities=new Set();sync();updateTimeline();}
    return nativeMode;
  }
  function onNativeStateChanged(input){
    if(!nativeMode)return false;
    const previousNativeTrackId=queue[current]?.id==null?null:String(queue[current].id);
    let state=input;
    if(typeof input==='string'){try{state=JSON.parse(input);}catch(_){return false;}}
    if(!state||typeof state!=='object')return false;
    if(Array.isArray(state.tracks)){
      for(const track of state.tracks){
        if(track&&track.id!==undefined&&track.id!==null)nativeTrackCache.set(String(track.id),track);
      }
      while(nativeTrackCache.size>400){
        const oldest=nativeTrackCache.keys().next().value;
        nativeTrackCache.delete(oldest);
      }
    }
    if(Array.isArray(state.queueTrackIds)){
      const byId=new Map(tracks.map(t=>[String(t.id),t]));
      for(const [id,track] of nativeTrackCache)byId.set(id,track);
      const nextQueue=state.queueTrackIds.map(id=>byId.get(String(id))).filter(Boolean);
      // Same songs in the same order: keep the existing array so the queue viewer is not rebuilt
      // (a rebuild resets its scroll position and window on every track change).
      const unchanged=nextQueue.length===queue.length&&nextQueue.every((t,i)=>String(t.id)===String(queue[i]?.id));
      if(!unchanged)queue=nextQueue;
      if(!queue.length)current=-1;
    }
    if(state.trackId!==undefined&&state.trackId!==null){
      const idx=queue.findIndex(t=>String(t.id)===String(state.trackId));
      current=idx;
    }else if(state.trackId===null){current=-1;}
    else if(Number.isInteger(state.currentIndex)&&state.currentIndex>=0&&state.currentIndex<queue.length){current=state.currentIndex;}
    if(typeof state.repeatMode==='string'&&['loop-all','loop-one','shuffle'].includes(state.repeatMode)){
      playbackMode=state.repeatMode;
      shuffled=playbackMode==='shuffle';
    }else if(typeof state.shuffleEnabled==='boolean'){
      shuffled=state.shuffleEnabled;
      if(shuffled)playbackMode='shuffle';
    }
    // The native service owns the shuffle cursor; mirror it so a reloaded page reports the real seed.
    if(state.shuffleSession&&state.shuffleSession.enabled){
      remoteShuffleStart=Number(state.shuffleSession.start_id)||remoteShuffleStart;
      remoteShuffleCursor=Number(state.shuffleSession.cursor)||remoteShuffleCursor;
      remoteShuffleWrapped=!!state.shuffleSession.wrapped;
    }
    nativePlaybackState={
      isPlaying:!!state.isPlaying,
      playbackState:typeof state.playbackState==='string'?state.playbackState:(nativePlaybackState?.playbackState||'idle'),
      positionMs:Math.max(0,Number(state.positionMs)||0),
      durationMs:Math.max(0,Number(state.durationMs)||0),
      bufferedPositionMs:Math.max(0,Number(state.bufferedPositionMs)||0),
      volume:Math.min(1,Math.max(0,Number(state.volume??0.8)))
    };
    setSleepFromNative(state.sleepTimer);
    const activeNativeTrackId=queue[current]?.id==null?null:String(queue[current].id);
    if(activeNativeTrackId&&activeNativeTrackId!==previousNativeTrackId)resetListenTracker(activeNativeTrackId,nativePlaybackState.positionMs);
    accumulateListening(activeNativeTrackId,nativePlaybackState.positionMs,nativePlaybackState.isPlaying);
    sync();updateTimeline();return true;
  }
  // Native errors are objects {code,message,trackId,recoverable} (v2) or plain strings (v1).
  function onNativeError(input){
    const message=typeof input==='string'?input:String(input?.message||'Native playback error');
    console.warn('RIVUNE native playback:',input&&input.code?input.code+': '+message:message);
    const status=$('library-status');
    if(status&&(typeof input==='string'||input?.recoverable!==true))status.textContent='Playback problem: '+message;
    else if(status)status.textContent='Skipping a track that could not be played…';
    return true;
  }
  // Called by the Android app on Back: close the topmost in-page layer first,
  // and only let the app exit when nothing is open. Returns true if handled.
  function restoreNavigationState(state){
    if(!state)return false;
    restoringNavigation=true;
    try{
      if(isSearchOpen())setSearchOpen(false);
      showView(state.view);
      if(state.view==='library')selectLibraryTab(state.tab||'favorites',false);
      requestAnimationFrame(()=>window.scrollTo({top:state.scrollY||0,behavior:'auto'}));
    }finally{
      restoringNavigation=false;
    }
    return true;
  }
  function handleBack(){
    try{
      // Dismiss the topmost native HTML dialog before navigating the page.
      const dialogs=[...document.querySelectorAll('dialog[open]')];
      if(dialogs.length){dialogs[dialogs.length-1].close();return true;}
      if(!$('queue-sheet').hidden){setQueueSheet(false);return true;}
      if(!$('sleep-sheet').hidden){setSleepSheet(false);return true;}
      if(document.body.classList.contains('player-expanded')){minimizePlayer(null);return true;}
      if(isSearchOpen()){setSearchOpen(false);return true;}
      // Playlist detail is nested inside the Playlists tab, not a separate URL.
      if(window.RivunePlaylists&&typeof window.RivunePlaylists.handleBack==='function'
          &&window.RivunePlaylists.handleBack())return true;
      if(navigationStack.length>1){
        const previous=navigationStack.pop();
        return restoreNavigationState(previous);
      }
    }catch(error){console.debug('RIVUNE back handling failed:',error);}
    return false;
  }
  window.RivunePlayback={
    contractVersion:BRIDGE_VERSION,
    supportedVersions:[1,2],
    getState:snapshot,
    handleBack,
    onNativeRefresh,
    setNativeMode,
    onNativeStateChanged,
    onNativeError
  };
  function handleSearchInput(){
    searchDirty=true;
    searchQuery=search.value.trim();
    clearTimeout(searchTimer);
    searchTimer=setTimeout(()=>fetchPage({reset:true}),350);
  }
  // Android WebView keyboards can report committed text through different
  // event sequences (especially IME composition and the search action).
  // A shared debounced handler keeps these events from issuing duplicate calls.
  search.addEventListener('input',handleSearchInput);
  search.addEventListener('search',handleSearchInput);
  search.addEventListener('change',handleSearchInput);
  search.addEventListener('compositionend',handleSearchInput);
  search.addEventListener('keyup',event=>{
    if(event.key==='Enter')handleSearchInput();
  });
  $('library-sort').addEventListener('change',event=>{sortMode=['alphabetical','newest'].includes(event.target.value)?event.target.value:'popular';fetchPage({reset:true});});
  // Sort menu: the same custom menu on every device. The native <select> stays hidden and remains the value holder.
  (function buildSortMenu(){
    const select=$('library-sort');
    const wrap=select&&select.closest('.sort-control');
    if(!select||!wrap||wrap.dataset.custom)return;
    wrap.dataset.custom='1';
    select.hidden=true;
    select.tabIndex=-1;
    select.setAttribute('aria-hidden','true');
    const menu=document.createElement('div');
    menu.className='sort-menu';
    const button=document.createElement('button');
    button.type='button';
    button.className='sort-trigger';
    button.setAttribute('aria-haspopup','listbox');
    button.setAttribute('aria-expanded','false');
    button.setAttribute('aria-labelledby','library-sort-label');
    const label=document.createElement('span');
    label.className='sort-trigger-label';
    button.append(label);
    button.insertAdjacentHTML('beforeend','<span class="sort-chevron" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg></span>');
    const list=document.createElement('ul');
    list.className='sort-list';
    list.setAttribute('role','listbox');
    list.hidden=true;
    const options=[...select.options].map(option=>{
      const item=document.createElement('li');
      item.className='sort-option';
      item.setAttribute('role','option');
      item.dataset.value=option.value;
      item.tabIndex=-1;
      item.textContent=option.textContent;
      list.append(item);
      return item;
    });
    menu.append(button,list);
    select.before(menu);
    const sync=()=>{
      const current=select.options[select.selectedIndex];
      label.textContent=current?current.textContent:'';
      options.forEach(item=>{
        const on=item.dataset.value===select.value;
        item.classList.toggle('is-selected',on);
        item.setAttribute('aria-selected',String(on));
      });
    };
    const open=on=>{
      list.hidden=!on;
      button.setAttribute('aria-expanded',String(on));
      if(on){
        const chosen=options.find(item=>item.classList.contains('is-selected'))||options[0];
        if(chosen)chosen.focus();
      }
    };
    const choose=value=>{
      if(select.value!==value){
        select.value=value;
        select.dispatchEvent(new Event('change',{bubbles:true}));
      }
      sync();
      open(false);
      button.focus();
    };
    button.addEventListener('click',()=>open(list.hidden));
    button.addEventListener('keydown',event=>{
      if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();open(true);}
    });
    list.addEventListener('click',event=>{
      const item=event.target.closest('.sort-option');
      if(item)choose(item.dataset.value);
    });
    list.addEventListener('keydown',event=>{
      const index=options.indexOf(document.activeElement);
      if(event.key==='ArrowDown'){event.preventDefault();options[Math.min(options.length-1,index+1)].focus();}
      else if(event.key==='ArrowUp'){event.preventDefault();options[Math.max(0,index-1)].focus();}
      else if(event.key==='Home'){event.preventDefault();options[0].focus();}
      else if(event.key==='End'){event.preventDefault();options[options.length-1].focus();}
      else if(event.key==='Enter'||event.key===' '){event.preventDefault();if(index>=0)choose(options[index].dataset.value);}
      else if(event.key==='Escape'||event.key==='Tab'){open(false);button.focus();}
    });
    document.addEventListener('click',event=>{if(!menu.contains(event.target))open(false);});
    sync();
  })();
  // The brand is an in-page home control; avoid navigating/reloading the player document.
  const brandLink=document.querySelector('.brand');
  if(brandLink)brandLink.addEventListener('click',event=>{
    event.preventDefault();
    window.scrollTo({top:0,behavior:'smooth'});
  });
  $('load-more').addEventListener('click',()=>fetchPage());
  const sentinel=$('load-more-sentinel');
  if('IntersectionObserver' in window){const observer=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting)&&hasMore&&!loadingPage)fetchPage();},{rootMargin:'700px 0px'});observer.observe(sentinel);}
  function scheduleVirtualRender(){
    if(virtualFrame)return;
    virtualFrame=requestAnimationFrame(()=>{
      virtualFrame=0;
      renderVirtualWindow();
    });
  }
  window.addEventListener('scroll',scheduleVirtualRender,{passive:true});
  window.addEventListener('resize',()=>{
    const m=scrollMetrics();
    virtualBaseTop=list.getBoundingClientRect().top-m.origin+m.pos;
    renderVirtualWindow(true);
  },{passive:true});
  // While searching, the results list scrolls: render its rows and load more near its end.
  const libraryScroller=document.getElementById('library');
  libraryScroller.addEventListener('scroll',()=>{
    if(!searchPinned())return;
    scheduleVirtualRender();
    if(hasMore&&!loadingPage&&libraryScroller.scrollTop+libraryScroller.clientHeight>libraryScroller.scrollHeight-700)fetchPage();
  },{passive:true});
  $('toggle').addEventListener('click',togglePlayback);$('expanded-toggle').addEventListener('click',togglePlayback);
  $('next').addEventListener('click',next);$('expanded-next').addEventListener('click',next);
  $('prev').addEventListener('click',previous);$('expanded-prev').addEventListener('click',previous);
  $('expanded-shuffle').addEventListener('click',cyclePlaybackMode);$('random-play').addEventListener('click',playRandom);
  $('expanded-seek').addEventListener('input',e=>{e.target.style.setProperty('--pct',(e.target.value/10)+'%');seekTo(e.target.value);});
  audio.volume=.8;
  setupMediaSession();
  audio.addEventListener('timeupdate',()=>{updateMediaSessionPosition();const id=queue[current]?.id;if(!audio.paused&&audio.readyState>=3&&!audio.seeking&&!isBuffering){playbackRecovery.lastStablePosition=Math.max(0,audio.currentTime||0);accumulateListening(id,audio.currentTime*1000,true);clearTimeout(playbackRecovery.watchdog);playbackRecovery.watchdog=null;}updateTimeline();});audio.addEventListener('seeking',()=>{listenTracker.lastPositionMs=audio.currentTime*1000;});audio.addEventListener('seeked',()=>{listenTracker.lastPositionMs=audio.currentTime*1000;});audio.addEventListener('loadedmetadata',updateTimeline);audio.addEventListener('progress',updateTimeline);audio.addEventListener('waiting',()=>{isBuffering=true;sync();updateTimeline();armPlaybackWatchdog();});audio.addEventListener('stalled',()=>{isBuffering=true;sync();updateTimeline();armPlaybackWatchdog();});audio.addEventListener('loadstart',()=>{if(queue[current]){isBuffering=true;sync();}});audio.addEventListener('playing',()=>{isBuffering=false;playbackRecovery.lastStablePosition=Math.max(0,audio.currentTime||0);clearTimeout(playbackRecovery.watchdog);playbackRecovery.watchdog=null;sync();updateTimeline();});audio.addEventListener('canplay',()=>{clearTimeout(playbackRecovery.watchdog);playbackRecovery.watchdog=null;});audio.addEventListener('error',()=>{if(!nativeMode&&queue[current])recoverInterruptedPlayback('media error');});
  audio.addEventListener('play',()=>{const id=queue[current]?.id;if(id!=null&&listenTracker.trackId!==String(id))resetListenTracker(id,audio.currentTime*1000);sync();});audio.addEventListener('pause',sync);audio.addEventListener('ended',()=>{
    if(nativeMode)return;
    if(Number.isFinite(audio.duration)&&audio.duration>0&&audio.currentTime<audio.duration-2.5){recoverInterruptedPlayback('stream ended before duration');return;}
    resetPlaybackRecovery(queue[current]?.id);
    if(sleepTimer.endOfTrack){sleepTimer.endOfTrack=false;renderSleep();return;}
    if(playbackMode==='loop-one'){
      audio.currentTime=0;
      audio.play().catch(()=>{});
      return;
    }
    next();
  });
  $('collapse-player').addEventListener('click',()=>minimizePlayer(null));
  $('mini-now').addEventListener('click',()=>setExpanded(true));
  openSharedSongFromLink();
  $('mini-now').addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();setExpanded(true);}});
  const mini=$('mini-player');
  let miniGesture=null;
  // Pointer events cover mouse/pen. Touch Events are used separately because
  // iOS Safari and embedded WebViews can cancel pointer streams inconsistently.
  mini.addEventListener('pointerdown',e=>{
    if(e.pointerType==='touch'||!e.isPrimary||e.button!==0||e.target.closest('button,input,a,select,textarea'))return;
    miniGesture={id:e.pointerId,x:e.clientX,y:e.clientY};
  });
  mini.addEventListener('pointermove',e=>{
    if(e.pointerType==='touch'||!miniGesture||miniGesture.id!==e.pointerId)return;
    const dx=e.clientX-miniGesture.x,dy=e.clientY-miniGesture.y;
    if(dy < -24&&Math.abs(dy)>Math.abs(dx)*0.8){miniGesture=null;setExpanded(true);}
  });
  const clearMiniGesture=()=>{miniGesture=null;};
  mini.addEventListener('pointerup',clearMiniGesture);
  mini.addEventListener('pointercancel',clearMiniGesture);
  mini.addEventListener('lostpointercapture',clearMiniGesture);
  mini.addEventListener('click',e=>{if(!e.target.closest('button,input,label'))setExpanded(true);});

  const expanded=$('expanded-player');
  measureMorph();
  setMorph(0);
  let expandedGesture=null;
  expanded.addEventListener('pointerdown',e=>{
    if(e.pointerType==='touch'||!e.isPrimary||e.button!==0||e.target.closest('button,input,a,select,textarea,.track-favorite'))return;
    expandedGesture={id:e.pointerId,x:e.clientX,y:e.clientY};
  });
  expanded.addEventListener('pointermove',e=>{
    if(e.pointerType==='touch'||!expandedGesture||expandedGesture.id!==e.pointerId)return;
    const dx=e.clientX-expandedGesture.x,dy=e.clientY-expandedGesture.y;
    if(dy>28&&Math.abs(dy)>Math.abs(dx)*0.8){expandedGesture=null;setExpanded(false);}
  });
  const clearExpandedGesture=()=>{expandedGesture=null;};
  expanded.addEventListener('pointerup',clearExpandedGesture);
  expanded.addEventListener('pointercancel',clearExpandedGesture);
  expanded.addEventListener('lostpointercapture',clearExpandedGesture);
  // Centralized touch gesture tracking. Capture at document level so the
  // gesture survives nested artwork/text elements and WebView event retargeting.
  let activePlayerTouch=null;
  document.addEventListener('touchstart',event=>{
    if(event.touches.length!==1){activePlayerTouch=null;return;}
    const target=event.target;
    if(target.closest('button,input,a,select,textarea,label,.track-favorite')){activePlayerTouch=null;return;}
    const miniTarget=target.closest('#mini-player');
    const expandedTarget=target.closest('#expanded-player');
    const isOpen=expanded.classList.contains('open');
    const surface=isOpen?(expandedTarget?'expanded':null):(miniTarget?'mini':null);
    if(!surface){activePlayerTouch=null;return;}
    // a list that is scrolled down keeps its own scrolling
    for(let el=target;surface==='expanded'&&el&&el!==expandedTarget;el=el.parentElement){
      if(el.scrollTop>0){activePlayerTouch=null;return;}
    }
    const touch=event.touches[0];
    activePlayerTouch={surface,id:touch.identifier,x:touch.clientX,y:touch.clientY,t:performance.now(),triggered:false,dragging:false,dy:0,p:0};
  },{capture:true,passive:true});
  // The mini bar is dragged up: --p follows the finger from the bar to full screen.
  const miniDragStart=()=>{
    playerTarget=1; // provisional: a release short of the threshold sets it back to 0
    cancelAnimationFrame(morphFrame);
    measureMorph();
    openedState(true);
    expanded.classList.add('morphing');
    setMorph(0);
  };
  const miniDragMove=p=>setMorph(p);
  const miniDragEnd=(p,flick)=>{
    const commit=p>=0.45||flick;
    playerTarget=commit?1:0;
    if(commit)tweenMorph(1,300);
    else tweenMorph(0,300,finishClose);
  };
  document.addEventListener('touchmove',event=>{
    const gesture=activePlayerTouch;
    if(!gesture)return;
    const touch=Array.from(event.changedTouches).find(item=>item.identifier===gesture.id);
    if(!touch)return;
    const dx=touch.clientX-gesture.x,dy=touch.clientY-gesture.y;
    const vertical=Math.abs(dy)>Math.abs(dx)*0.8;
    if(gesture.surface==='mini'){
      if(!gesture.dragging){
        if(!(vertical&&dy<-8))return;
        gesture.dragging=true;
        miniDragStart();
      }
      event.preventDefault();
      gesture.dy=dy;
      gesture.p=Math.min(1,Math.max(0,-dy)/(window.innerHeight*0.6));
      miniDragMove(gesture.p);
      return;
    }
    // the open sheet dragged down: --p follows the finger back toward the bar
    if(!gesture.dragging){
      if(!(vertical&&dy>8))return;
      gesture.dragging=true;
      cancelAnimationFrame(morphFrame);
    }
    event.preventDefault();
    gesture.dy=dy;
    gesture.p=1-Math.min(1,Math.max(0,dy)/(window.innerHeight*0.6));
    setMorph(gesture.p);
  },{capture:true,passive:false});
  const endPlayerTouch=cancelled=>{
    const gesture=activePlayerTouch;
    activePlayerTouch=null;
    if(!gesture||!gesture.dragging)return;
    const elapsed=Math.max(1,performance.now()-gesture.t);
    const flick=!cancelled&&Math.abs(gesture.dy)>40&&Math.abs(gesture.dy)/elapsed>0.5;
    if(gesture.surface==='mini'){
      miniDragEnd(cancelled?0:gesture.p,flick&&gesture.dy<0);
      return;
    }
    // sheet: past the middle (or flicked down) closes into the bar, otherwise it returns to full screen
    const down=!cancelled&&(gesture.p<=0.65||(flick&&gesture.dy>0));
    if(down){playerTarget=0;tweenMorph(0,300,finishClose);}
    else{playerTarget=1;tweenMorph(1,250);}
  };
  document.addEventListener('touchend',()=>endPlayerTouch(false),{capture:true,passive:true});
  document.addEventListener('touchcancel',()=>endPlayerTouch(true),{capture:true,passive:true});
  const saved=localStorage.getItem('rivune-theme');if(saved==='light')document.documentElement.dataset.theme='light';
  const themeSwitch=$('theme');
  function syncThemeSwitch(){const light=document.documentElement.dataset.theme==='light';themeSwitch.setAttribute('aria-checked',light?'false':'true');}
  syncThemeSwitch();
  themeSwitch.addEventListener('click',()=>{const v=document.documentElement.dataset.theme==='light'?'dark':'light';document.documentElement.dataset.theme=v;try{localStorage.setItem('rivune-theme',v);}catch(__){}syncThemeSwitch();});
  renderAccount();renderAbout();measureDock();
  placeNavPill(true);
  window.addEventListener('load',()=>placeNavPill(true));
  load();updateTimeline();
})();