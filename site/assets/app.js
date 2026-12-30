(function(){
'use strict';
// Ad/analytics IDs. Leave blank until the account exists; nothing loads while blank.
var CFG={metaPixel:'1443347537882599',ga4:'G-JBK7G517VY',msUet:'',redditPixel:''};
window.dataLayer=window.dataLayer||[];
function track(ev,p){p=Object.assign({price_variant:window.TT_PV||(function(){try{return localStorage.getItem('tt_pv')}catch(e){}})()||'a'},p);window.dataLayer.push(Object.assign({event:ev},p||{}));
  if(window.fbq){var std={generate_lead:'Lead',reservation_paid:'Purchase',lead_email_captured:'Contact'}[ev]||(ev==='cta_click'&&p.cta==='reserve-49'?'InitiateCheckout':0);if(std)fbq('track',std,p,{eventID:(ev==='generate_lead'&&window.TT_LEAD_EID)?window.TT_LEAD_EID:ev+'-'+Date.now()+'-'+Math.random().toString(36).slice(2,8)});else fbq('trackCustom',ev,p);}
  if(window.gtag)gtag('event',ev,p||{});
  if(window.uetq&&ev==='generate_lead')window.uetq.push('event','submit_lead_form',{});
  if(window.rdt&&ev==='generate_lead')rdt('track','Lead');}
window.ttTrack=track;
if(!document.querySelector('script[src="/assets/analytics.js"]')){var _as=document.createElement('script');_as.src='/assets/analytics.js';_as.defer=true;document.head.appendChild(_as);}

function loadTags(){
  if(CFG.metaPixel){!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init',CFG.metaPixel);fbq('track','PageView');}
  if(CFG.ga4){var g=document.createElement('script');g.async=1;g.src='https://www.googletagmanager.com/gtag/js?id='+CFG.ga4;document.head.appendChild(g);window.gtag=function(){dataLayer.push(arguments)};gtag('js',new Date());gtag('config',CFG.ga4);}
  if(CFG.msUet){(function(w,d,t,r,u){var f,n,i;w[u]=w[u]||[],f=function(){var o={ti:CFG.msUet,enableAutoSpaTracking:true};o.q=w[u],w[u]=new UET(o),w[u].push("pageLoad")},n=d.createElement(t),n.src=r,n.async=1,n.onload=n.onreadystatechange=function(){var s=this.readyState;s&&s!=="loaded"&&s!=="complete"||(f(),n.onload=n.onreadystatechange=null)},i=d.getElementsByTagName(t)[0],i.parentNode.insertBefore(n,i)})(window,document,"script","//bat.bing.com/bat.js","uetq");}
  if(CFG.redditPixel){!function(w,d){if(!w.rdt){var p=w.rdt=function(){p.sendEvent?p.sendEvent.apply(p,arguments):p.callQueue.push(arguments)};p.callQueue=[];var t=d.createElement("script");t.src="https://www.redditstatic.com/ads/pixel.js",t.async=!0;var s=d.getElementsByTagName("script")[0];s.parentNode.insertBefore(t,s)}}(window,document);rdt('init',CFG.redditPixel);rdt('track','PageVisit');}
}
var anyTag=CFG.metaPixel||CFG.ga4||CFG.msUet||CFG.redditPixel;
if(anyTag){var c=null;try{c=localStorage.getItem('tt_consent')}catch(e){}
  if(c==='yes')loadTags();
  else if(c!=='no'){var b=document.createElement('div');b.setAttribute('role','region');b.setAttribute('aria-label','Cookie choices');
    b.id='consent';
    var stickyCta=document.getElementById('mobile-cta')||document.getElementById('mcta');
    var lift=(stickyCta&&innerWidth<768)?84:12;
    b.style.cssText='position:fixed;left:12px;right:12px;bottom:'+lift+'px;z-index:80;max-width:640px;margin:0 auto;background:#0b1b2b;color:#dbe5ee;padding:9px 12px;border-radius:12px;box-shadow:0 8px 30px rgba(0,0,0,.32);font-size:13.5px;display:flex;gap:8px;align-items:center;flex-wrap:nowrap';
    b.innerHTML='<span style="flex:1 1 auto;min-width:0">Cookies measure our ads. <a href="/privacy.html" style="color:#ffb68a;text-decoration:underline">Privacy</a></span><button type="button" class="btn btn-g btn-sm" data-c="no" style="min-height:40px;padding:8px 14px">Decline</button><button type="button" class="btn btn-p btn-sm" data-c="yes" style="min-height:40px;padding:8px 14px">Accept</button>';
    b.addEventListener('click',function(e){var v=e.target.getAttribute('data-c');if(!v)return;try{localStorage.setItem('tt_consent',v)}catch(x){}b.remove();if(v==='yes')loadTags();track('consent_choice',{choice:v});dispatchEvent(new Event('scroll'));});
    document.body.appendChild(b);}}

var y=document.getElementById('yr');if(y)y.textContent=new Date().getFullYear();
document.querySelectorAll('[data-cta]').forEach(function(a){a.addEventListener('click',function(){track('cta_click',{cta:a.getAttribute('data-cta')})})});
var m=document.getElementById('mcta'),st=document.getElementById('start');
if(m&&st){var upd=function(){var r=st.getBoundingClientRect(),inForm=r.top<innerHeight&&r.bottom>0;m.classList.toggle('show',scrollY>600&&!inForm&&!document.getElementById('consent'))};
  addEventListener('scroll',upd,{passive:true});addEventListener('resize',upd);}


// ---- Live founding spots (trade pages) ----
(function(){var els=document.querySelectorAll('[data-founding-spots]');if(!els.length)return;
var local=/^(127\.0\.0\.1|localhost)$/.test(location.hostname)&&location.port!=='8888'&&!window.__TT_ENABLE_OFFER_FETCH;
if(local)return;
fetch('/.netlify/functions/account?offer=1').then(function(r){if(!r.ok)throw new Error('offer');return r.json()}).then(function(d){
var o=d&&(d.offer||d);if(!o||typeof o.founding_remaining!=='number')return;
var msg=o.founding_remaining>0?(o.founding_remaining+' of 10 founding spots left'):'Founding spots filled — standard plan available';
els.forEach(function(el){el.textContent=msg});
document.querySelectorAll('[data-spots-fill]').forEach(function(el){el.style.width=((10-Math.max(0,Math.min(10,o.founding_remaining)))*10)+'%'});
document.querySelectorAll('[data-spots-bar]').forEach(function(el){el.setAttribute('aria-valuenow',String(10-Math.max(0,Math.min(10,o.founding_remaining))))});
}).catch(function(){});})();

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
  h+='</div><div class="mres"><div><small>'+esc(d.result)+'</small><strong id="demo-out" aria-live="polite"></strong></div><button type="button" class="tag" id="demo-cta">'+esc(d.cta)+'</button></div><div class="mlead" id="demo-lead" hidden role="status"></div><p class="demo-note">Sample prices for this demo. Illustration only.</p>';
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
    {who:'out',t:'Hi! This is Acadiana Plumbing & HVAC — sorry we missed your call. What can we help you with?'},
    {who:'in',t:'AC just died and it is 95 degrees in the house, can someone come today?'},
    {who:'out',t:'Sorry to hear that — we will get you taken care of fast. Is it blowing warm air, or not running at all?'},
    {who:'in',t:'not running at all, the unit is about 12 years old'},
    {who:'out',t:'Got it. Text a photo of the model sticker if you can. We have a tech open today at 3 PM or 5:30 — which works better?'},
    {who:'in',t:'5:30 works'},
    {who:'lead',t:'Preferred time captured: 5:30 PM · Owner notified with the call details'}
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
        (function(m){pdAfter(at,function(){var b=document.createElement('div');b.className='bub '+(m.who==='lead'?'booked':'in');b.textContent=m.t;pdThread.appendChild(b);requestAnimationFrame(function(){b.classList.add('show')});pdThread.parentNode.scrollTop=1e6})})(m);
        at+=m.who==='lead'?600:1500;
      }
    });
    pdAfter(at,function(){status.textContent='74 seconds. No apps. No missed job.';pdDone=true;track('demo_finish')});
  }
  function pdRestart(){pdStarted=false;pdDone=false;document.getElementById('pd-status').textContent='Watch a real sequence';pdPlay();track('demo_replay')}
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
    var ratio=monthly/297;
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
['utm_source','utm_medium','utm_campaign','utm_content','utm_term'].forEach(function(k){if(q.get(k))attr[k]=q.get(k).slice(0,120)});
var cid=q.get('fbclid')||q.get('msclkid')||q.get('gclid')||q.get('rdt_cid');if(cid)attr.click_id=cid.slice(0,200);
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
var tradeSel=document.getElementById('trade');tradeSel.addEventListener('change',function(){tradeSel.dataset.touched='1'});

var steps=[].slice.call(f.querySelectorAll('fieldset[data-step]')),cur=0,started=false;
var next=document.getElementById('next'),back=document.getElementById('back'),sub=document.getElementById('submit'),pl=document.getElementById('progl'),bars=f.querySelectorAll('.prog i');
f.addEventListener('input',function(){if(!started){started=true;track('form_start')}});
function errEl(el){var g=el.closest('[role=radiogroup]');var ids=((g||el).getAttribute('aria-describedby')||'').split(' ');
  for(var i=0;i<ids.length;i++){if(/-e$/.test(ids[i]))return document.getElementById(ids[i])}return null}
function err(el,on){var e=errEl(el);if(e)e.classList.toggle('show',on);if(el.type!=='radio')el.setAttribute('aria-invalid',on?'true':'false');}
function valid(el){var v=(el.value||'').trim();
  if(el.type==='radio')return !!f.querySelector('input[name="'+el.name+'"]:checked');
  if(el.name==='phone')return !v||/^[+()\d\s.-]{7,30}$/.test(v)&&v.replace(/\D/g,'').length>=7;
  if(el.required&&!v)return false;
  if(el.type==='email')return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
  if(el.minLength>0&&v.length<el.minLength)return false;return true;}
function check(i){var ok=true,first=null,seen={};
  steps[i].querySelectorAll('input,select,textarea').forEach(function(el){if(seen[el.name])return;seen[el.name]=1;
    if(!(el.required||el.name==='phone'))return;var g=valid(el);err(el,!g);if(!g&&ok){ok=false;first=el}});
  if(first)first.focus();return ok;}
function live(e){var el=e.target;if(!(el.required||el.name==='phone'))return;if(el.getAttribute('aria-invalid')==='true'||el.type==='radio'){if(e.type==='change'||valid(el))err(el,!valid(el))}}
f.addEventListener('change',live);f.addEventListener('input',live);
function show(i){steps.forEach(function(s,j){s.hidden=j!==i});cur=i;back.hidden=i===0;next.hidden=i===steps.length-1;sub.hidden=i!==steps.length-1;
  bars.forEach(function(b,j){b.classList.toggle('on',j<=i)});pl.textContent='Step '+(i+1)+' of '+steps.length;
  var l=steps[i].querySelector('legend');if(l){l.setAttribute('tabindex','-1');l.focus({preventScroll:true})}
  var r=f.getBoundingClientRect();if(r.top<0)f.scrollIntoView({behavior:'smooth',block:'start'});
  track('form_step',{step:i+1});}
function post(data){return fetch('/',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(data).toString()})}
function savePartial(){var em=f.elements.email.value.trim().toLowerCase(),k='tt_start_'+em;try{if(sessionStorage.getItem(k))return;sessionStorage.setItem(k,'1')}catch(e){}
  var d={'form-name':'tool-start',email:em,trade:tradeSel.value};['page','headline_variant','price_variant','utm_source','utm_campaign','utm_content','click_id','landing_page'].forEach(function(n){d[n]=f.elements[n].value});
  post(d).catch(function(){});track('lead_email_captured',{trade:tradeSel.value});}
next.addEventListener('click',function(){if(!check(cur))return;if(cur===0)savePartial();show(cur+1)});
back.addEventListener('click',function(){show(cur-1)});
f.addEventListener('keydown',function(e){if(e.key==='Enter'&&e.target.tagName!=='TEXTAREA'&&cur<steps.length-1){e.preventDefault();next.click()}});
function val(n){var x=f.querySelector('[name="'+n+'"]:checked');return x?x.value:''}
function score(){var s=0;
  s+={'Start right away':45,'Probably start':30,'Need to see the plan':15,'Just exploring':0}[val('intent')]||0;
  s+={'10+':25,'5–10':18,'2–5':10,'Under 2':3}[val('hours_per_week')]||0;
  s+={'Paper / whiteboard':10,'Spreadsheets':10,"Software that doesn't fit":12,'Memory / texts':8}[val('current_method')]||0;
  if(f.elements.phone.value.trim())s+=10;if(f.elements.business.value.trim())s+=5;return Math.min(100,s);}
var sending=false;
f.addEventListener('submit',function(e){e.preventDefault();if(sending)return;
  for(var i=0;i<steps.length;i++){if(!check(i)){show(i);check(i);return}}
  sending=true;sub.disabled=true;sub.textContent='Sending…';document.getElementById('formerr').classList.remove('show');
  f.elements.submitted_at.value=new Date().toISOString();var sc=score();f.elements.lead_score.value=sc;
  post(new FormData(f)).then(function(r){if(!r.ok)throw new Error(r.status);
    var it=val('intent');
    track('generate_lead',{lead_score:sc,trade:tradeSel.value,intent:it,variant:attr.headline_variant,value:attr.price_variant==='b'?99:29,currency:'USD'});
    try{sessionStorage.setItem('tt_lead',JSON.stringify({first:f.elements.name.value.split(' ')[0],intent:it}))}catch(x){}
    setTimeout(function(){location.href='/thanks.html'},250);
  }).catch(function(){sending=false;sub.disabled=false;sub.textContent='Send me my free plan';document.getElementById('formerr').classList.add('show')});
});
})();
