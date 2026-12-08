/*
 * RIVUNE themed scroll indicator for platforms where CSS cannot style the scrollbar:
 *  - iPhone/iPad (Safari, Firefox, Chrome there all use WebKit overlay scrollbars)
 *  - the Android app's WebView (native scrollbar, ignores page CSS)
 * Desktop browsers and Android Chrome keep the CSS scrollbar from tokens.css.
 * The indicator is decorative (pointer-events:none) and follows the active theme.
 */
(function(){
  'use strict';
  var ua=navigator.userAgent||'';
  var isIOS=/iP(hone|ad|od)/.test(ua)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
  var isAppWebView=!!window.RivuneNative;
  if(!isIOS&&!isAppWebView)return;

  var style=document.createElement('style');
  // Hide the platform's own indicator so only the themed one is visible.
  document.documentElement.classList.add('rv-custom-scroll');
  style.textContent=
    'html.rv-custom-scroll,html.rv-custom-scroll body{scrollbar-width:none;-ms-overflow-style:none}'+
    'html.rv-custom-scroll::-webkit-scrollbar,html.rv-custom-scroll body::-webkit-scrollbar{display:none;width:0;height:0;background:transparent}'+
    '.rv-scroll{position:fixed;top:env(safe-area-inset-top,0px);right:2px;bottom:var(--rv-scroll-bottom,0px);width:6px;z-index:2147483000;pointer-events:none;opacity:0;transition:opacity .25s ease}'+
    '.rv-scroll.visible{opacity:1}'+
    '.rv-scroll-thumb{position:absolute;top:0;right:0;width:6px;border-radius:999px;background:var(--accent2,#7955dc);box-shadow:0 0 0 1px var(--bg,#10101a);will-change:transform}';
  document.head.appendChild(style);

  var track=document.createElement('div');
  track.className='rv-scroll';
  track.setAttribute('aria-hidden','true');
  var thumb=document.createElement('div');
  thumb.className='rv-scroll-thumb';
  track.appendChild(thumb);

  var hideTimer=0, frame=0;
  function metrics(){
    var root=document.documentElement;
    var view=window.innerHeight||root.clientHeight;
    var total=Math.max(root.scrollHeight,document.body?document.body.scrollHeight:0);
    var y=window.pageYOffset||root.scrollTop||0;
    return {view:view,total:total,y:y};
  }
  function update(){
    frame=0;
    var player=document.getElementById('mini-player');
    var inset=0;
    if(player){
      var rect=player.getBoundingClientRect();
      var viewHeight=window.innerHeight||document.documentElement.clientHeight;
      if(rect.height>0&&rect.top<viewHeight)inset=Math.round(viewHeight-rect.top);
    }
    track.style.setProperty('--rv-scroll-bottom',inset+'px');
    var m=metrics();
    var scrollable=m.total-m.view;
    if(scrollable<=2){track.classList.remove('visible');return;}
    var trackHeight=track.clientHeight||m.view;
    var thumbHeight=Math.max(36,Math.round(trackHeight*m.view/m.total));
    var ratio=Math.min(1,Math.max(0,m.y/scrollable)); // clamp iOS rubber-banding
    thumb.style.height=thumbHeight+'px';
    thumb.style.transform='translateY('+Math.round((trackHeight-thumbHeight)*ratio)+'px)';
  }
  function schedule(){if(!frame)frame=requestAnimationFrame(update);}
  function onScroll(){
    schedule();
    track.classList.add('visible');
    clearTimeout(hideTimer);
    hideTimer=setTimeout(function(){track.classList.remove('visible');},900);
  }
  function start(){
    document.body.appendChild(track);
    window.addEventListener('scroll',onScroll,{passive:true});
    window.addEventListener('resize',schedule,{passive:true});
    if('ResizeObserver' in window)new ResizeObserver(schedule).observe(document.documentElement);
    schedule();
  }
  if(document.body)start();else document.addEventListener('DOMContentLoaded',start);
})();
