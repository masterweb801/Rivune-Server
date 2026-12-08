/*
 * RIVUNE pull-to-refresh with a wave animation. Android app only.
 *
 * The gesture and wave live in the page (so they follow the theme and never
 * touch the UI underneath); the refresh itself is a bridge round-trip:
 *   1. native half   - RivuneApp.requestNativeRefresh(): fresh session cookie,
 *                      playback state resync, connectivity check
 *   2. page logic    - fetch index.php (the PHP-rendered page) and compare asset
 *                      versions and the build marker with what is running
 *                      - CSS only changed -> stylesheets are hot-swapped in place
 *                      - JS / markup changed -> new files are pre-fetched, then
 *                        the app reloads behind a snapshot of the current UI
 *                        (RivuneApp.requestSoftReload); playback never stops
 *   3. data          - RivuneApp.refreshLibrary(): song list re-read in place
 * A failure at any step leaves the current UI and playback exactly as they were.
 */
(function(){
  'use strict';
  // Only the Android app injects RivuneNative; browsers and iOS never get this gesture.
  if(!window.RivuneNative)return;

  var THRESHOLD=84;      // pull distance (px, after resistance) that triggers a refresh
  var MAX_PULL=150;      // visual cap
  var HOLD=68;           // height kept while refreshing
  var MIN_SPIN_MS=900;   // so the animation is always visible, even on fast networks
  var reduceMotion=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var style=document.createElement('style');
  style.textContent=
    'html{overscroll-behavior-y:contain}'+
    '.ptr{position:fixed;left:0;right:0;height:0;overflow:hidden;z-index:2;pointer-events:none;opacity:0}'+
    '.ptr svg{position:absolute;left:0;top:0;width:100%;height:100%;display:block}'+
    '.ptr-icon{position:absolute;left:50%;top:50%;width:38px;height:38px;margin:-19px 0 0 -19px;border-radius:50%;'+
      'display:grid;place-items:center;background:var(--accent2,#7955dc);color:#fff;box-shadow:0 4px 14px rgba(0,0,0,.28)}'+
    '.ptr-icon svg{position:static;width:20px;height:20px}'+
    '.ptr.spinning .ptr-icon svg{animation:ptr-spin .8s linear infinite}'+
    '@keyframes ptr-spin{to{transform:rotate(360deg)}}'+
    '.ptr-toast{position:fixed;left:50%;top:calc(env(safe-area-inset-top,0px) + 92px);transform:translate(-50%,-8px);z-index:3;'+
      'padding:9px 16px;border-radius:999px;background:var(--surface,#1b1a2b);color:var(--text,#fff);border:1px solid var(--line,rgba(255,255,255,.14));'+
      'font-size:12px;opacity:0;pointer-events:none;transition:opacity .2s ease,transform .2s ease}'+
    '.ptr-toast.show{opacity:1;transform:translate(-50%,0)}';
  document.head.appendChild(style);

  var NS='http://www.w3.org/2000/svg';
  var root=document.createElement('div');
  root.className='ptr';
  root.setAttribute('aria-hidden','true');
  var svg=document.createElementNS(NS,'svg');
  svg.setAttribute('preserveAspectRatio','none');
  var defs=document.createElementNS(NS,'defs');
  var gradient=document.createElementNS(NS,'linearGradient');
  gradient.id='ptr-gradient';
  gradient.setAttribute('x1','0');gradient.setAttribute('y1','0');gradient.setAttribute('x2','0');gradient.setAttribute('y2','1');
  [['0','var(--accent2,#7955dc)','.10'],['1','var(--accent2,#7955dc)','.55']].forEach(function(stop){
    var s=document.createElementNS(NS,'stop');
    s.setAttribute('offset',stop[0]);
    s.setAttribute('style','stop-color:'+stop[1]+';stop-opacity:'+stop[2]);
    gradient.appendChild(s);
  });
  defs.appendChild(gradient);
  svg.appendChild(defs);
  var waveBack=document.createElementNS(NS,'path');
  var waveFront=document.createElementNS(NS,'path');
  waveBack.setAttribute('fill','var(--accent,#a78bfa)');waveBack.setAttribute('fill-opacity','.25');
  waveFront.setAttribute('fill','url(#ptr-gradient)');
  svg.appendChild(waveBack);svg.appendChild(waveFront);
  var icon=document.createElement('div');
  icon.className='ptr-icon';
  icon.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>';
  root.appendChild(svg);root.appendChild(icon);
  var toast=document.createElement('div');
  toast.className='ptr-toast';
  toast.setAttribute('role','status');

  var state='idle';        // idle | pulling | refreshing | closing
  var startX=0,startY=0,pull=0,height=0,phase=0,frame=0,lastTime=0,toastTimer=0;

  function attach(){
    if(!document.body)return;
    document.body.appendChild(root);
    document.body.appendChild(toast);
  }
  if(document.body)attach();else document.addEventListener('DOMContentLoaded',attach);

  function scrollTop(){return window.pageYOffset||document.documentElement.scrollTop||0;}
  function headerBottom(){
    var header=document.querySelector('.scroll-header');
    if(!header||document.body.classList.contains('nav-hidden'))return 0;
    return Math.max(0,Math.round(header.getBoundingClientRect().bottom));
  }
  function blocked(target){
    if(!window.RivuneApp||!window.RivuneApp.isNative())return true;
    if(document.body.classList.contains('player-expanded'))return true;
    var header=document.querySelector('.scroll-header');
    if(header&&header.classList.contains('search-open'))return true;
    if(target&&target.closest&&target.closest('input,select,textarea,#expanded-player,.player,[data-no-pull]'))return true;
    return false;
  }

  function wavePath(h,amplitude,offset,width){
    // Filled area from the top edge down to a wavy bottom edge at height h.
    var points=[];
    var steps=24;
    for(var i=0;i<=steps;i++){
      var x=width*i/steps;
      var y=h-amplitude+amplitude*Math.sin((i/steps)*Math.PI*2*1.5+offset);
      points.push((i?'L':'M')+x.toFixed(1)+','+Math.max(0,y).toFixed(1));
    }
    return points.join(' ')+' L'+width+',0 L0,0 Z';
  }
  function draw(){
    var width=root.clientWidth||window.innerWidth;
    var h=height;
    root.style.height=h+'px';
    svg.setAttribute('viewBox','0 0 '+width+' '+Math.max(1,h));
    var progress=Math.min(1,h/THRESHOLD);
    // The wave grows with the pull and its crest travels with the finger.
    var amplitude=Math.min(16,2+progress*13);
    waveBack.setAttribute('d',wavePath(h,amplitude*0.85,phase*0.8+1.7,width));
    waveFront.setAttribute('d',wavePath(h,amplitude,phase,width));
    var scale=Math.min(1,0.45+progress*0.55);
    icon.style.transform=state==='refreshing'||state==='closing'?'scale(1)':'scale('+scale.toFixed(3)+') rotate('+Math.round(progress*300)+'deg)';
    icon.style.opacity=String(Math.min(1,progress*1.4));
    root.style.opacity=h>0?'1':'0';
  }

  function tick(time){
    frame=0;
    if(state==='idle')return;
    var dt=lastTime?Math.min(48,time-lastTime):16;
    lastTime=time;
    if(!reduceMotion&&(state==='refreshing'||state==='closing'))phase+=dt*0.006; // flowing wave while loading
    draw();
    if(state!=='idle')frame=requestAnimationFrame(tick);
  }
  function loop(){if(!frame){lastTime=0;frame=requestAnimationFrame(tick);}}

  function animateHeight(to,duration,done){
    var from=height,begin=performance.now();
    function step(now){
      var t=Math.min(1,(now-begin)/duration);
      var eased=1-Math.pow(1-t,3);
      height=from+(to-from)*eased;
      if(t<1)requestAnimationFrame(step);else{height=to;if(done)done();}
    }
    requestAnimationFrame(step);
  }
  function showToast(message){
    toast.textContent=message;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer=setTimeout(function(){toast.classList.remove('show');},2600);
  }

  function sameList(a,b){
    if(a.length!==b.length)return false;
    var set=new Set(b);
    return a.every(function(item){return set.has(item);});
  }
  function localAssets(root,selector,attribute){
    return Array.prototype.slice.call(root.querySelectorAll(selector)).map(function(element){
      try{return new URL(element.getAttribute(attribute),location.href);}catch(error){return null;}
    }).filter(function(url){return url&&url.origin===location.origin;}).map(function(url){return url.href;});
  }
  // Compare the PHP-rendered page with what is running. Throws if the server is unreachable.
  function checkForUpdates(){
    return fetch('index.php',{cache:'no-store',credentials:'same-origin',headers:{Accept:'text/html'}}).then(function(response){
      if(!response.ok)throw new Error('Page check failed (HTTP '+response.status+')');
      return response.text();
    }).then(function(html){
      var next=new DOMParser().parseFromString(html,'text/html');
      var nextCss=localAssets(next,'link[rel="stylesheet"][href]','href');
      var nextJs=localAssets(next,'script[src]','src');
      var currentCss=localAssets(document,'link[rel="stylesheet"][href]','href');
      var currentJs=localAssets(document,'script[src]','src');
      var nextBuildMeta=next.querySelector('meta[name="rivune-build"]');
      var currentBuildMeta=document.querySelector('meta[name="rivune-build"]');
      var cssChanged=!sameList(nextCss,currentCss);
      var jsChanged=!sameList(nextJs,currentJs);
      var markupChanged=!!(nextBuildMeta&&currentBuildMeta&&nextBuildMeta.content!==currentBuildMeta.content)&&!cssChanged&&!jsChanged;
      return {
        nextCss:nextCss,nextJs:nextJs,currentCss:currentCss,currentJs:currentJs,
        cssChanged:cssChanged,
        needsReload:jsChanged||markupChanged
      };
    });
  }
  // Warm the HTTP cache so the reload does not depend on the network being stable.
  function prefetchAssets(urls){
    return Promise.all(urls.map(function(url){
      return fetch(url,{credentials:'same-origin'}).then(function(response){if(!response.ok)throw new Error('Asset fetch failed');return response.text();});
    }));
  }
  // Swap stylesheets in place: the new sheet loads next to the old one, which is removed afterwards.
  function swapStylesheets(plan){
    var oldByPath={};
    Array.prototype.slice.call(document.querySelectorAll('link[rel="stylesheet"][href]')).forEach(function(link){
      try{oldByPath[new URL(link.getAttribute('href'),location.href).pathname]=link;}catch(error){}
    });
    plan.nextCss.forEach(function(href){
      if(plan.currentCss.indexOf(href)>=0)return;
      var old=oldByPath[new URL(href).pathname];
      var fresh=document.createElement('link');
      fresh.rel='stylesheet';fresh.href=href;
      fresh.onload=function(){if(old&&old.parentNode)old.parentNode.removeChild(old);};
      fresh.onerror=function(){if(fresh.parentNode)fresh.parentNode.removeChild(fresh);};
      if(old&&old.parentNode)old.parentNode.insertBefore(fresh,old.nextSibling);else document.head.appendChild(fresh);
    });
  }

  // Runs the whole bridge refresh. Resolves {ok, message, reload}.
  function runRefresh(){
    var app=window.RivuneApp;
    if(!app)return Promise.resolve({ok:false,message:'Couldn\u2019t refresh.'});
    var offline={ok:false,message:'Couldn\u2019t refresh. Check your connection.'};
    return app.requestNativeRefresh().then(function(nativeResult){
      if(nativeResult&&nativeResult.connected===false)return offline;
      return checkForUpdates().then(function(plan){
        var reload=false,updated=false;
        var step=Promise.resolve();
        if(plan.needsReload){
          if(app.canSoftReload()){
            var changed=plan.nextCss.concat(plan.nextJs).filter(function(url){return plan.currentCss.concat(plan.currentJs).indexOf(url)<0;});
            step=prefetchAssets(changed).then(function(){reload=true;},function(){/* keep running; the update applies on the next launch */});
          }
        }else if(plan.cssChanged){
          swapStylesheets(plan);updated=true;
        }
        return step.then(function(){
          if(reload)return {ok:true,reload:true,message:''};
          return app.refreshLibrary().then(function(ok){
            return ok?{ok:true,message:updated?'App updated':'Library updated'}:{ok:false,message:'Couldn\u2019t refresh. Check your connection.'};
          });
        });
      },function(){return offline;});
    }).catch(function(){return offline;});
  }

  function finish(result){
    state='closing';
    root.classList.remove('spinning');
    if(result.message)showToast(result.message);
    animateHeight(0,reduceMotion?0:380,function(){
      state='idle';height=0;draw();root.style.opacity='0';
      // Reload only once the wave is gone, so the UI snapshot behind it is clean.
      if(result.reload&&window.RivuneApp)window.RivuneApp.requestSoftReload();
    });
  }
  function startRefresh(){
    state='refreshing';
    root.classList.add('spinning');
    root.style.top=headerBottom()+'px';
    animateHeight(HOLD,reduceMotion?0:220);
    loop();
    var began=Date.now();
    runRefresh().then(function(result){
      var wait=Math.max(0,MIN_SPIN_MS-(Date.now()-began));
      setTimeout(function(){finish(result);},wait);
    });
  }

  document.addEventListener('touchstart',function(event){
    if(state!=='idle'||event.touches.length!==1)return;
    if(scrollTop()>0||blocked(event.target))return;
    startX=event.touches[0].clientX;startY=event.touches[0].clientY;pull=0;
    state='armed';
  },{passive:true});

  document.addEventListener('touchmove',function(event){
    if(state!=='armed'&&state!=='pulling')return;
    var touch=event.touches[0];
    var dx=touch.clientX-startX,dy=touch.clientY-startY;
    if(state==='armed'){
      if(dy<=0&&Math.abs(dx)>6||scrollTop()>0||document.body.classList.contains('player-expanded')){state='idle';return;}
      if(Math.abs(dy)<8)return;
      if(dy<0||Math.abs(dx)>Math.abs(dy)){state='idle';return;}
      state='pulling';
      root.style.top=headerBottom()+'px';
      loop();
    }
    if(scrollTop()>0){state='idle';height=0;draw();return;}
    // Rubber-band resistance: the further you pull, the harder it gets.
    pull=Math.min(MAX_PULL,dy*0.55);
    height=Math.max(0,pull);
    phase=height*0.09;
    if(event.cancelable)event.preventDefault();
    draw();
  },{passive:false});

  function release(){
    if(state==='armed'){state='idle';return;}
    if(state!=='pulling')return;
    if(height>=THRESHOLD)startRefresh();
    else{
      state='closing';
      animateHeight(0,reduceMotion?0:260,function(){state='idle';height=0;draw();root.style.opacity='0';});
    }
  }
  document.addEventListener('touchend',release,{passive:true});
  document.addEventListener('touchcancel',release,{passive:true});
})();
