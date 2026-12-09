(function(){
'use strict';
// Ad/analytics IDs. Leave blank until the account exists; nothing loads while blank.
var CFG={metaPixel:'',ga4:'',msUet:'',redditPixel:''};
window.dataLayer=window.dataLayer||[];
function track(ev,p){window.dataLayer.push(Object.assign({event:ev},p||{}));
  if(window.fbq)fbq('track',ev==='generate_lead'?'Lead':ev==='form_start'?'InitiateCheckout':'ViewContent',p||{});
  if(window.gtag)gtag('event',ev,p||{});
  if(window.uetq&&ev==='generate_lead')window.uetq.push('event','submit_lead_form',{});
  if(window.rdt&&ev==='generate_lead')rdt('track','Lead');}
window.ttTrack=track;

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
    b.style.cssText='position:fixed;left:16px;right:16px;bottom:16px;z-index:80;max-width:560px;margin:0 auto;background:#0b1b2b;color:#dbe5ee;padding:16px 18px;border-radius:14px;box-shadow:0 10px 40px rgba(0,0,0,.35);font-size:14.5px;display:flex;gap:12px;align-items:center;flex-wrap:wrap';
    b.innerHTML='<span style="flex:1 1 260px">We use cookies to measure our ads. <a href="/privacy.html" style="color:#ffb68a">Privacy</a></span><button type="button" class="btn btn-g btn-sm" data-c="no">Decline</button><button type="button" class="btn btn-p btn-sm" data-c="yes">Accept</button>';
    b.addEventListener('click',function(e){var v=e.target.getAttribute('data-c');if(!v)return;try{localStorage.setItem('tt_consent',v)}catch(x){}b.remove();if(v==='yes')loadTags();});
    document.body.appendChild(b);}}

var y=document.getElementById('yr');if(y)y.textContent=new Date().getFullYear();
document.querySelectorAll('[data-cta]').forEach(function(a){a.addEventListener('click',function(){track('cta_click',{cta:a.getAttribute('data-cta')})})});
var m=document.getElementById('mcta'),st=document.getElementById('start');
if(m&&st&&'IntersectionObserver' in window){var past=false,inForm=false;
  addEventListener('scroll',function(){past=scrollY>600;m.classList.toggle('show',past&&!inForm)},{passive:true});
  new IntersectionObserver(function(e){inForm=e[0].isIntersecting;m.classList.toggle('show',past&&!inForm)}).observe(st);}

var f=document.getElementById('lead');if(!f)return;
var q=new URLSearchParams(location.search),attr={};
try{attr=JSON.parse(sessionStorage.getItem('tt_attr')||'{}')}catch(e){}
['utm_source','utm_medium','utm_campaign','utm_content','utm_term'].forEach(function(k){if(q.get(k))attr[k]=q.get(k).slice(0,120)});
var cid=q.get('fbclid')||q.get('msclkid')||q.get('gclid')||q.get('rdt_cid');if(cid)attr.click_id=cid.slice(0,200);
if(!attr.source_referrer)attr.source_referrer=document.referrer.slice(0,300)||'(direct)';if(!attr.landing_page)attr.landing_page=location.href.slice(0,300);
try{sessionStorage.setItem('tt_attr',JSON.stringify(attr))}catch(e){}
Object.keys(attr).forEach(function(k){if(f.elements[k])f.elements[k].value=attr[k]});

var steps=[].slice.call(f.querySelectorAll('fieldset[data-step]')),cur=0,started=false;
var next=document.getElementById('next'),back=document.getElementById('back'),sub=document.getElementById('submit'),pl=document.getElementById('progl'),bars=f.querySelectorAll('.prog i');
f.addEventListener('input',function(){if(!started){started=true;track('form_start')}},{once:false});
function err(el,on){var id=(el.getAttribute('aria-describedby')||'').split(' ').filter(function(x){return /-e$/.test(x)})[0];
  if(!id){var g=el.closest('[role=radiogroup]');if(g)id=(g.getAttribute('aria-describedby')||'')}
  var e=id&&document.getElementById(id);if(e)e.classList.toggle('show',on);if(el.type!=='radio')el.setAttribute('aria-invalid',on?'true':'false');}
function valid(el){var v=(el.value||'').trim();
  if(el.type==='radio')return !!f.querySelector('input[name="'+el.name+'"]:checked');
  if(el.type==='checkbox')return el.checked;
  if(el.name==='phone')return !v||/^[+()\d\s.-]{7,30}$/.test(v)&&v.replace(/\D/g,'').length>=7;
  if(el.required&&!v)return false;
  if(el.type==='email')return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
  if(el.minLength>0&&v.length<el.minLength)return false;return true;}
function check(i){var ok=true,first=null,seen={};
  steps[i].querySelectorAll('input,select,textarea').forEach(function(el){if(el.type==='hidden'||seen[el.name])return;seen[el.name]=1;
    if(!(el.required||el.name==='phone'))return;var g=valid(el);err(el,!g);if(!g&&ok){ok=false;first=el}});
  if(first)first.focus();return ok;}
function live(e){var el=e.target;if(el.getAttribute('aria-invalid')==='true'||el.type==='radio'||el.type==='checkbox'){if(e.type==='change'||valid(el))err(el,!valid(el))}}
f.addEventListener('change',live);f.addEventListener('input',live);
function show(i){steps.forEach(function(s,j){s.hidden=j!==i});cur=i;back.hidden=i===0;next.hidden=i===steps.length-1;sub.hidden=i!==steps.length-1;
  bars.forEach(function(b,j){b.classList.toggle('on',j<=i)});pl.textContent='Step '+(i+1)+' of '+steps.length;
  var l=steps[i].querySelector('legend');if(l){l.setAttribute('tabindex','-1');l.focus({preventScroll:true})}
  var r=f.getBoundingClientRect();if(r.top<0)f.scrollIntoView({behavior:'smooth',block:'start'});
  track('form_step',{step:i+1});}
next.addEventListener('click',function(){if(check(cur))show(cur+1)});
back.addEventListener('click',function(){show(cur-1)});
f.addEventListener('keydown',function(e){if(e.key==='Enter'&&e.target.tagName!=='TEXTAREA'&&cur<steps.length-1){e.preventDefault();next.click()}});
function score(){var s=0,v=function(n){var x=f.querySelector('[name="'+n+'"]:checked')||f.elements[n];return x?x.value:''};
  s+={'Start right away':40,'Probably start':25,'Need to see the plan':15,'Just exploring':0}[v('intent')]||0;
  s+={'10+':25,'5–10':18,'2–5':10,'Under 2':3}[v('hours_per_week')]||0;
  s+={'As soon as possible':20,'This month':15,'In 1–3 months':8,'No rush':0}[v('timeline')]||0;
  s+={'2–5':10,'6–20':15,'21–50':12,'50+':8,'Just me':6}[v('team_size')]||0;return s;}
var sending=false;
f.addEventListener('submit',function(e){e.preventDefault();if(sending)return;
  for(var i=0;i<steps.length;i++){if(!check(i)){show(i);check(i);return}}
  sending=true;sub.disabled=true;sub.textContent='Sending…';document.getElementById('formerr').classList.remove('show');
  f.elements.submitted_at.value=new Date().toISOString();var sc=score();f.elements.lead_score.value=sc;
  var site=f.elements.website;if(site.value&&!/^https?:\/\//i.test(site.value))site.value='https://'+site.value.trim();
  var body=new URLSearchParams(new FormData(f)).toString();
  fetch('/',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:body}).then(function(r){if(!r.ok)throw new Error(r.status);
    var it=(f.querySelector('[name=intent]:checked')||{}).value||'';
    track('generate_lead',{lead_score:sc,trade:f.elements.trade.value,intent:it,value:29,currency:'USD'});
    try{sessionStorage.setItem('tt_lead',JSON.stringify({first:f.elements.name.value.split(' ')[0],intent:it}))}catch(x){}
    setTimeout(function(){location.href='/thanks.html'},250);
  }).catch(function(){sending=false;sub.disabled=false;sub.textContent='Send me my free plan';document.getElementById('formerr').classList.add('show')});
});
})();
