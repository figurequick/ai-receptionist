(function(){
'use strict';
// Ad/analytics IDs. Leave blank until the account exists; nothing loads while blank.
var CFG={metaPixel:'1443347537882599',ga4:'G-JBK7G517VY',ads:'AW-18579177264',adsConversion:'AW-18579177264/r7a7COiXq9AdELD-nptF',msUet:'',redditPixel:''};
window.dataLayer=window.dataLayer||[];
function track(ev,p){if(window.TT_NO_TRACK)return;
  p=Object.assign({price_variant:window.TT_PV||(function(){try{return localStorage.getItem('tt_pv')}catch(e){}})()||'a'},p);window.dataLayer.push(Object.assign({event:ev},p||{}));
  if(window.fbq){var std={generate_lead:'Lead',reservation_paid:'Purchase',lead_email_captured:'Contact'}[ev]||(ev==='cta_click'&&p.cta==='reserve-49'?'InitiateCheckout':(ev==='cta_click'&&(p.cta==='demo-line'||p.cta==='call-founder')?'Contact':(ev==='cta_click'&&p.cta==='book-call'?'Schedule':0)));if(std)fbq('track',std,p,{eventID:(ev==='generate_lead'&&window.TT_LEAD_EID)?window.TT_LEAD_EID:ev+'-'+Date.now()+'-'+Math.random().toString(36).slice(2,8)});}
  if(window.gtag)gtag('event',ev,p||{});
  if(window.uetq&&ev==='generate_lead')window.uetq.push('event','submit_lead_form',{});
  if(window.rdt&&ev==='generate_lead')rdt('track','Lead');}
window.ttTrack=track;

function loadTags(){
  if(CFG.metaPixel){!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init',CFG.metaPixel);fbq('track','PageView');}
  if(CFG.ga4||CFG.ads){var g=document.createElement('script');g.async=1;g.src='https://www.googletagmanager.com/gtag/js?id='+(CFG.ga4||CFG.ads);document.head.appendChild(g);window.gtag=function(){dataLayer.push(arguments)};gtag('js',new Date());if(CFG.ga4)gtag('config',CFG.ga4);if(CFG.ads)gtag('config',CFG.ads);}
  if(CFG.msUet){(function(w,d,t,r,u){var f,n,i;w[u]=w[u]||[],f=function(){var o={ti:CFG.msUet,enableAutoSpaTracking:true};o.q=w[u],w[u]=new UET(o),w[u].push("pageLoad")},n=d.createElement(t),n.src=r,n.async=1,n.onload=n.onreadystatechange=function(){var s=this.readyState;s&&s!=="loaded"&&s!=="complete"||(f(),n.onload=n.onreadystatechange=null)},i=d.getElementsByTagName(t)[0],i.parentNode.insertBefore(n,i)})(window,document,"script","//bat.bing.com/bat.js","uetq");}
  if(CFG.redditPixel){!function(w,d){if(!w.rdt){var p=w.rdt=function(){p.sendEvent?p.sendEvent.apply(p,arguments):p.callQueue.push(arguments)};p.callQueue=[];var t=d.createElement("script");t.src="https://www.redditstatic.com/ads/pixel.js",t.async=!0;var s=d.getElementsByTagName("script")[0];s.parentNode.insertBefore(t,s)}}(window,document);rdt('init',CFG.redditPixel);rdt('track','PageVisit');}
}
var anyTag=CFG.metaPixel||CFG.ga4||CFG.ads||CFG.msUet||CFG.redditPixel;
var c=null;try{c=localStorage.getItem('tt_consent')}catch(e){}
window.TT_NO_TRACK=c==='no';
if(anyTag&&c!=='no'){
  loadTags();
  if(c!=='yes'){var b=document.createElement('div');b.setAttribute('role','region');b.setAttribute('aria-label','Cookie choices');
    b.id='consent';
    b.style.cssText='position:fixed;left:8px;right:8px;bottom:calc(8px + env(safe-area-inset-bottom));z-index:80;max-width:560px;margin:0 auto;box-sizing:border-box;background:#0b1b2b;color:#dbe5ee;padding:6px 8px 6px 12px;border-radius:12px;box-shadow:0 10px 40px rgba(0,0,0,.35);font-size:13px;line-height:1.3;display:flex;gap:8px;align-items:center;flex-wrap:nowrap';
    b.innerHTML='<span style="flex:1 1 auto;min-width:0">We use cookies for ads. <a href="/privacy.html" style="color:#ffb68a">Privacy</a></span><button type="button" class="btn btn-g btn-sm" data-c="no" style="flex:none;min-height:40px;padding:0 14px;font-size:14px;white-space:nowrap">Decline</button><button type="button" class="btn btn-p btn-sm" data-c="yes" style="flex:none;min-height:40px;padding:0 14px;font-size:14px;white-space:nowrap">OK</button>';
    b.addEventListener('click',function(e){var v=e.target.getAttribute('data-c');if(!v)return;try{localStorage.setItem('tt_consent',v)}catch(x){}b.remove();
      if(v==='no'){window.TT_NO_TRACK=true;if(window.fbq)window.fbq('consent','revoke');if(CFG.ga4)window['ga-disable-'+CFG.ga4]=true;if(CFG.ads)window['ga-disable-'+CFG.ads]=true;if(window.uetq)window.uetq.push('consent','update',{ad_storage:'denied'});}
      else window.TT_NO_TRACK=false;
      dispatchEvent(new Event('scroll'));});
    document.body.appendChild(b);}}

var y=document.getElementById('yr');if(y)y.textContent=new Date().getFullYear();
// Click tracking (Dec 21, 2026): distinct GA4 events per action, legacy cta_click kept.
// Primary Ads conversion (form submit) untouched; click events are GA4-only until
// secondary conversion labels exist in Google Ads (import these GA4 events there).
document.addEventListener('click',function(e){
  var a=e.target.closest?e.target.closest('a,[data-cta]'):null;if(!a)return;
  var page=document.body.getAttribute('data-page')||location.pathname;
  var cta=a.getAttribute('data-cta')||'',href=a.getAttribute('href')||'';
  if(cta)track('cta_click',{cta:cta,page:page});
  if(href.indexOf('tel:+13185158267')===0)track('demo_call_click',{cta:cta||'demo-line',phone_number:'+13185158267',page:page});
  else if(href.indexOf('tel:+18443351865')===0)track('sales_call_click',{cta:cta||'call-founder',phone_number:'+18443351865',page:page});
  else if(href.indexOf('zohobookings.com')>-1){if(!cta)track('cta_click',{cta:'book-call',page:page});track('book_call_click',{cta:cta||'book-call',link_url:href,page:page});}
  else if(href==='#start'||href==='/#start')track('signup_cta_click',{cta:cta||'footer-contact',page:page});
});
var m=document.getElementById('mcta'),st=document.getElementById('start');
if(m&&st){var upd=function(){var r=st.getBoundingClientRect(),inForm=r.top<innerHeight&&r.bottom>0;m.classList.toggle('show',scrollY>600&&!inForm&&!document.getElementById('consent'))};
  addEventListener('scroll',upd,{passive:true});addEventListener('resize',upd);}


// ---- Live demo + trade picker ----
var DJ=document.getElementById('demos'),D=DJ?JSON.parse(DJ.textContent):null,demo=document.getElementById('demo');
function money(n){return '$'+Math.round(n).toLocaleString('en-US')}
function calc(d,vals){var q=1,rate=null,mult=1,post=1,base=0,addq=0,add=0;
  d.inputs.forEach(function(i){var v=vals[i.k];
    if(i.role==='qty')q=v;else if(i.role==='rate')rate=(rate===null?1:rate)*v;else if(i.role==='mult')mult*=v;else if(i.role==='post')post*=v;
    else if(i.role==='base')base+=v;else if(i.role==='addq')addq+=v;else if(i.role==='add')add+=v;});
  var p=Math.max(d.min||0,(base+q*(rate===null?0:rate))*mult+q*addq+add)*post,st=p>=2000?100:5;
  return {lo:Math.round(p*.92/st)*st,hi:Math.round(p*1.08/st)*st,q:q};}
var demoTouched=false;
function readDemo(){var key=demo.getAttribute('data-trade'),d=D.demos[key],vals={};
  d.inputs.forEach(function(i){var el=demo.querySelector('[data-k="'+i.k+'"]');
    if(i.options)vals[i.k]=i.options[+el.value][1];
    else{var n=parseFloat(el.value);if(isNaN(n))n=i.value;vals[i.k]=Math.min(i.max,Math.max(i.min,n));}});
  var r=calc(d,vals),range=money(r.lo)+' – '+money(r.hi);
  document.getElementById('demo-out').innerHTML=range+(d.per?'<small>'+d.per+'</small>':'');
  return {d:d,r:r,range:range};}
function esc(t){return String(t).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
function renderDemo(key){var d=D.demos[key];demo.setAttribute('data-trade',key);
  var h='<h3 id="demo-t">'+esc(d.title)+'</h3><p class="sub" id="demo-sub">How it looks for "'+esc(d.company)+'"</p><div class="dgrid">';
  d.inputs.forEach(function(i){h+='<label>'+esc(i.label);
    if(i.options){h+='<select data-k="'+i.k+'">'+i.options.map(function(o,n){return '<option value="'+n+'"'+(o.length>2?' selected':'')+'>'+esc(o[0])+'</option>'}).join('')+'</select>';}
    else h+='<input data-k="'+i.k+'" type="number" inputmode="numeric" value="'+i.value+'" min="'+i.min+'" max="'+i.max+'" step="'+i.step+'">';
    h+='</label>';});
  h+='</div><div class="mres"><div><small>'+esc(d.result)+'</small><strong id="demo-out" aria-live="polite"></strong></div><button type="button" class="tag" id="demo-cta">'+esc(d.cta)+'</button></div><div class="mlead" id="demo-lead" hidden role="status"></div><p class="demo-note">Sample prices for this demo. Yours are built on your real prices and rules.</p>';
  document.getElementById('demo-body').innerHTML=h;readDemo();}
if(demo&&D){
  demo.addEventListener('input',function(e){if(e.target.matches('[data-k]')){readDemo();if(!demoTouched){demoTouched=true;track('demo_use',{trade:demo.getAttribute('data-trade')})}}});
  demo.addEventListener('change',function(e){if(e.target.matches('[data-k]'))readDemo()});
  demo.addEventListener('click',function(e){if(e.target.id!=='demo-cta')return;var x=readDemo(),l=document.getElementById('demo-lead');
    l.innerHTML='<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg><span>Owner gets a text: "'+esc(x.d.lead.replace('{range}',x.range).replace('{qty}',Number(x.r.q).toLocaleString('en-US')))+'"</span>';
    l.hidden=false;track('demo_cta',{trade:demo.getAttribute('data-trade')});});
  readDemo();
  var more=document.getElementById('more-trades'),btns=document.querySelectorAll('.picker button[data-trade]');
  function pick(k,src){var m=D.meta[k];if(!m)return;
    btns.forEach(function(x){x.setAttribute('aria-pressed',x.getAttribute('data-trade')===k?'true':'false')});
    if(more){if(src!=='more')more.value='';more.classList.toggle('on',src==='more')}
    renderDemo(k);document.getElementById('eyebrow').textContent=m.eyebrow;
    var t=document.getElementById('trade');if(t&&!t.dataset.touched)t.value=m.form_trade;
    var pr=document.getElementById('problem');if(pr)pr.placeholder=m.placeholder;
    track('trade_pick',{trade:k});}
  btns.forEach(function(b){b.addEventListener('click',function(){pick(b.getAttribute('data-trade'),'btn')})});
  if(more)more.addEventListener('change',function(){if(more.value)pick(more.value,'more')});
}

// ---- Phone demo (repositioned homepage) ----
var pdThread=document.getElementById('thread');
if(pdThread){
  var PD=[
    {who:'out',t:'Thanks for calling Acadiana Plumbing & HVAC. You\u2019ve reached our virtual assistant, and this call is recorded. How can we help you today?'},
    {who:'in',t:'My AC went out. It\u2019s blowing hot air.'},
    {who:'out',t:'Got it, your AC is blowing hot air. Let me get a few details so the team can help. What\u2019s your name?'},
    {who:'in',t:'Mike Daigle.'},
    {who:'out',t:'Thanks, Mike. What\u2019s the address where you need the AC looked at?'},
    {who:'in',t:'412 Oak Street.'},
    {who:'out',t:'So that\u2019s 412 Oak Street. How urgent is this? Do you need someone out today?'},
    {who:'in',t:'Today, please.'},
    {who:'out',t:'Understood. What time works best for the team to call you back?'},
    {who:'in',t:'As soon as possible.'},
    {who:'out',t:'Thanks, Mike. Someone from Acadiana Plumbing & HVAC will call you back as soon as possible.'},
    {who:'booked',t:'Lead on the board \u00b7 Owner alerted \u00b7 Callback: ASAP'}
  ];
  var pdTimers=[],pdStarted=false,pdDone=false;
  function pdClear(){pdTimers.forEach(clearTimeout);pdTimers=[];pdThread.querySelectorAll('.bub,.typing').forEach(function(x){x.remove()});}
  function pdAfter(ms,fn){pdTimers.push(setTimeout(fn,ms));}
  function pdPlay(){
    if(pdStarted)return;pdStarted=true;pdClear();
    var missed=document.getElementById('pd-missed'),status=document.getElementById('pd-status');
    missed.classList.remove('show');
    var at=300;
    pdAfter(at,function(){missed.classList.add('show')});
    at+=1100;
    PD.forEach(function(m){
      if(m.who==='out'){
        var ty=document.createElement('div');ty.className='typing';ty.innerHTML='<i></i><i></i><i></i>';
        pdAfter(at,function(){pdThread.appendChild(ty);ty.classList.add('show');pdThread.parentNode.scrollTop=1e6});
        at+=900+Math.min(m.t.length*14,1400);
        (function(ty,m){pdAfter(at,function(){ty.remove();var b=document.createElement('div');b.className='bub out';b.textContent=m.t;pdThread.appendChild(b);requestAnimationFrame(function(){b.classList.add('show')});pdThread.parentNode.scrollTop=1e6})})(ty,m);
        at+=450;
      }else{
        (function(m){pdAfter(at,function(){var b=document.createElement('div');b.className='bub '+(m.who==='booked'?'booked':'in');b.textContent=m.t;pdThread.appendChild(b);requestAnimationFrame(function(){b.classList.add('show')});pdThread.parentNode.scrollTop=1e6})})(m);
        at+=m.who==='booked'?600:1500;
      }
    });
    pdAfter(at,function(){status.textContent='About a minute. No voicemail. No lost job.';pdDone=true;track('demo_finish')});
  }
  function pdRestart(){pdStarted=false;pdDone=false;document.getElementById('pd-status').textContent='Watch a real call';pdPlay();track('demo_replay')}
  document.getElementById('pd-replay').addEventListener('click',pdRestart);
  var ww=document.getElementById('watch-work');
  if(ww){ww.addEventListener('click',function(){
    var ph=document.getElementById('phonedemo');
    if(ph)ph.scrollIntoView({behavior:'smooth',block:'center'});
    pdRestart();
    ph.classList.remove('pd-flash');void ph.offsetWidth;ph.classList.add('pd-flash');
  });}
  if('IntersectionObserver' in window){
    new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting)pdPlay()})},{threshold:.35}).observe(pdThread);
  }else pdPlay();
}

// ---- ROI calculator ----
var roiV=document.getElementById('roi-val'),roiM=document.getElementById('roi-miss'),roiC=document.getElementById('roi-close'),roiO=document.getElementById('roi-lost');
if(roiV&&roiM&&roiC&&roiO){
  var roiNote=document.getElementById('roi-note');
  function roiCalc(){
    var v=Math.max(0,parseFloat(roiV.value)||0),m=Math.max(0,parseFloat(roiM.value)||0),c=Math.min(100,Math.max(1,parseFloat(roiC.value)||20))/100;
    var monthly=v*m*4.33*c;
    roiO.textContent='$'+Math.round(monthly).toLocaleString('en-US');
    var ratio=monthly/197;
    roiNote.textContent=ratio>=1?('That is about '+Math.round(ratio)+'x the cost of the system — every month.'):'Even one recovered job every few months covers the system many times over.';
  }
  var roiTracked=false;
  [roiV,roiM,roiC].forEach(function(el){el.addEventListener('input',function(){roiCalc();if(!roiTracked){roiTracked=true;track('roi_use')}})});
  roiCalc();
}

// ---- Lead form ----
var f=document.getElementById('lead');if(!f)return;
var q=new URLSearchParams(location.search),attr={};
try{attr=JSON.parse(sessionStorage.getItem('tt_attr')||'{}')}catch(e){}
['utm_source','utm_medium','utm_campaign','utm_content','utm_term','ad_variant','gclid','gbraid','wbraid'].forEach(function(k){if(q.get(k))attr[k]=q.get(k).slice(0,200)});
if(!attr.ad_variant&&q.get('mm'))attr.ad_variant=q.get('mm').slice(0,120);
var cidType=q.get('fbclid')?'fbclid':(q.get('gclid')?'gclid':(q.get('gbraid')?'gbraid':(q.get('wbraid')?'wbraid':(q.get('msclkid')?'msclkid':(q.get('rdt_cid')?'rdt_cid':'')))));
var cid=cidType?q.get(cidType):null;if(cid)attr.click_id=(cidType+':'+cid).slice(0,220);
if(attr.ad_variant&&!attr.mm)attr.mm=attr.ad_variant;
if(!attr.source_referrer)attr.source_referrer=document.referrer.slice(0,300)||'(direct)';if(!attr.landing_page)attr.landing_page=location.href.slice(0,300);
try{sessionStorage.setItem('tt_attr',JSON.stringify(attr))}catch(e){}
attr.page=document.body.getAttribute('data-page')||'';attr.headline_variant=window.TT_HV||'a';attr.price_variant=window.TT_PV||'a';
Object.keys(attr).forEach(function(k){if(f.elements[k])f.elements[k].value=attr[k]});
// Conversions API dedup: stable event id + click cookies flow to the server via hidden fields.
try{
window.TT_LEAD_EID='lead-'+Date.now()+'-'+Math.random().toString(36).slice(2,10);
var ck=function(n){var m=document.cookie.match(new RegExp('(?:^|; )'+n+'=([^;]+)'));return m?m[1]:''};
var fbc=ck('_fbc');
if(!fbc){var cl=q.get('fbclid');if(cl)fbc='fb.1.'+Date.now()+'.'+cl}
var capi={lead_event_id:window.TT_LEAD_EID,fbp:ck('_fbp'),fbc:fbc,ua:navigator.userAgent.slice(0,300)};
Object.keys(capi).forEach(function(k){if(f.elements[k])f.elements[k].value=capi[k]});
}catch(e){}
track('headline_view',{variant:attr.headline_variant,page:attr.page});
var tradeSel=f.querySelector('[name="trade"]'),sub=document.getElementById('submit'),formError=document.getElementById('formerr'),started=false,sending=false;
if(!sub)return;
if(tradeSel)tradeSel.addEventListener('change',function(){tradeSel.dataset.touched='1'});
var formStart=function(){if(!started){started=true;track('form_start',{page:attr.page})}};
f.addEventListener('focusin',formStart);f.addEventListener('input',formStart);
function errEl(el){var ids=(el.getAttribute('aria-describedby')||'').split(' ');
  for(var i=0;i<ids.length;i++){if(/-e$/.test(ids[i]))return document.getElementById(ids[i])}return null}
function err(el,on){var e=errEl(el);if(e)e.classList.toggle('show',on);el.setAttribute('aria-invalid',on?'true':'false');}
function valid(el){var v=(el.value||'').trim();
  if(el.name==='phone'){
    var digits=v.replace(/\D/g,'');
    return !!v&&/^[+()\d\s.-]{7,30}$/.test(v)&&(digits.length===10||(digits.length===11&&digits.charAt(0)==='1'));
  }
  return !el.required||!!v;}
function check(){var ok=true,first=null,fieldset=f.querySelector('fieldset[data-step="1"]');
  if(!fieldset)return false;
  fieldset.querySelectorAll('input[required],select[required],textarea[required]').forEach(function(el){
    var good=valid(el);err(el,!good);if(!good&&ok){ok=false;first=el}
  });
  if(first)first.focus();return ok;}
function live(e){var el=e.target;if(!el.required)return;
  if(el.getAttribute('aria-invalid')==='true'||e.type==='change')err(el,!valid(el))}
f.addEventListener('change',live);f.addEventListener('input',live);
function post(data){return fetch('/',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(data).toString()})}
function score(){var digits=f.elements.phone.value.replace(/\D/g,'').length;return (digits>=10?50:0)+(tradeSel&&tradeSel.value?50:0)}
f.addEventListener('submit',function(e){e.preventDefault();if(sending)return;
  if(!check())return;
  sending=true;sub.disabled=true;sub.textContent='Sending…';if(formError)formError.classList.remove('show');
  if(f.elements.submitted_at)f.elements.submitted_at.value=new Date().toISOString();
  var sc=score();if(f.elements.lead_score)f.elements.lead_score.value=sc;
  post(new FormData(f)).then(function(r){if(!r.ok)throw new Error(r.status);
    var leadProps={lead_score:sc,variant:attr.headline_variant,value:197,currency:'USD'};
    if(tradeSel&&tradeSel.value)leadProps.trade=tradeSel.value;
    track('generate_lead',leadProps);
    try{var convKey='tt_ads_conv_'+window.TT_LEAD_EID;
      if(!window.TT_NO_TRACK&&CFG.adsConversion&&window.gtag&&!sessionStorage.getItem(convKey)){
        sessionStorage.setItem(convKey,'1');
        gtag('event','conversion',{send_to:CFG.adsConversion,value:197,currency:'USD',transaction_id:window.TT_LEAD_EID});}}catch(x){}
    try{sessionStorage.setItem('tt_lead',JSON.stringify({first:f.elements.name.value.split(' ')[0]}))}catch(x){}
    setTimeout(function(){location.href='/thanks.html'},250);
  }).catch(function(){sending=false;sub.disabled=false;sub.textContent='Get set up';if(formError)formError.classList.add('show')});
});
})();
