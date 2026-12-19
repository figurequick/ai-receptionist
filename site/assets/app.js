(function(){
'use strict';
// Ad/analytics IDs. Leave blank until the account exists; nothing loads while blank.
var CFG={metaPixel:'1443347537882599',ga4:'G-JBK7G517VY',msUet:'',redditPixel:''};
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
  if(CFG.ga4){var g=document.createElement('script');g.async=1;g.src='https://www.googletagmanager.com/gtag/js?id='+CFG.ga4;document.head.appendChild(g);window.gtag=function(){dataLayer.push(arguments)};gtag('js',new Date());gtag('config',CFG.ga4);}
  if(CFG.msUet){(function(w,d,t,r,u){var f,n,i;w[u]=w[u]||[],f=function(){var o={ti:CFG.msUet,enableAutoSpaTracking:true};o.q=w[u],w[u]=new UET(o),w[u].push("pageLoad")},n=d.createElement(t),n.src=r,n.async=1,n.onload=n.onreadystatechange=function(){var s=this.readyState;s&&s!=="loaded"&&s!=="complete"||(f(),n.onload=n.onreadystatechange=null)},i=d.getElementsByTagName(t)[0],i.parentNode.insertBefore(n,i)})(window,document,"script","//bat.bing.com/bat.js","uetq");}
  if(CFG.redditPixel){!function(w,d){if(!w.rdt){var p=w.rdt=function(){p.sendEvent?p.sendEvent.apply(p,arguments):p.callQueue.push(arguments)};p.callQueue=[];var t=d.createElement("script");t.src="https://www.redditstatic.com/ads/pixel.js",t.async=!0;var s=d.getElementsByTagName("script")[0];s.parentNode.insertBefore(t,s)}}(window,document);rdt('init',CFG.redditPixel);rdt('track','PageVisit');}
}
var anyTag=CFG.metaPixel||CFG.ga4||CFG.msUet||CFG.redditPixel;
var c=null;try{c=localStorage.getItem('tt_consent')}catch(e){}
window.TT_NO_TRACK=c==='no';
if(anyTag&&c!=='no'){
  loadTags();
  if(c!=='yes'){var b=document.createElement('div');b.setAttribute('role','region');b.setAttribute('aria-label','Cookie choices');
    b.id='consent';
    b.style.cssText='position:fixed;left:12px;right:12px;bottom:12px;z-index:80;max-width:560px;margin:0 auto;background:#0b1b2b;color:#dbe5ee;padding:10px 14px;border-radius:12px;box-shadow:0 10px 40px rgba(0,0,0,.35);font-size:13.5px;display:flex;gap:10px;align-items:center;flex-wrap:wrap';
    b.innerHTML='<span style="flex:1 1 260px">We use cookies to measure our ads. <a href="/privacy.html" style="color:#ffb68a">Privacy</a></span><button type="button" class="btn btn-g btn-sm" data-c="no">Decline</button><button type="button" class="btn btn-p btn-sm" data-c="yes">OK</button>';
    b.addEventListener('click',function(e){var v=e.target.getAttribute('data-c');if(!v)return;try{localStorage.setItem('tt_consent',v)}catch(x){}b.remove();
      if(v==='no'){window.TT_NO_TRACK=true;if(window.fbq)window.fbq('consent','revoke');if(CFG.ga4)window['ga-disable-'+CFG.ga4]=true;if(window.uetq)window.uetq.push('consent','update',{ad_storage:'denied'});}
      else window.TT_NO_TRACK=false;
      dispatchEvent(new Event('scroll'));});
    document.body.appendChild(b);}}

var y=document.getElementById('yr');if(y)y.textContent=new Date().getFullYear();
var CTA_EVENTS={'hero-calculator':'hero_calculator_click','demo-line':'demo_call_click','founding-spot':'founding_spot_click','call-founder':'founder_call_click'};
document.querySelectorAll('[data-cta]').forEach(function(a){a.addEventListener('click',function(){var c=a.getAttribute('data-cta');track('cta_click',{cta:c});if(CTA_EVENTS[c])track(CTA_EVENTS[c],{cta:c})})});
var m=document.getElementById('mcta');
if(m){var upd=function(){var inForm=false;document.querySelectorAll('.lead-form').forEach(function(el){var r=el.getBoundingClientRect();if(r.top<innerHeight&&r.bottom>0)inForm=true});m.classList.toggle('show',scrollY>600&&!inForm&&!document.getElementById('consent'))};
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
  var roiNote=document.getElementById('roi-note'),roiAnnual=document.getElementById('roi-annual'),roiCmp=document.getElementById('roi-compare-num');
  function roiCalc(){
    var v=Math.max(0,parseFloat(roiV.value)||0),m=Math.max(0,parseFloat(roiM.value)||0),c=Math.min(100,Math.max(0,parseFloat(roiC.value)||0))/100;
    var monthly=v*m*4.33*c;
    roiO.textContent='$'+Math.round(monthly).toLocaleString('en-US')+' per month';
    if(roiAnnual)roiAnnual.textContent="That's approximately $"+Math.round(monthly*12).toLocaleString('en-US')+' per year.';
    if(roiNote)roiNote.textContent='At your average job value, recovering just one additional job could help cover the cost of your AI receptionist.';
    if(roiCmp){
      if(v>=197)roiCmp.textContent='One recovered job at $'+Math.round(v).toLocaleString('en-US')+' covers the $197/month founding rate'+(v>197?' with $'+Math.round(v-197).toLocaleString('en-US')+' to spare.':'.');
      else if(v>0)roiCmp.textContent='At $'+Math.round(v).toLocaleString('en-US')+' a job, recovering '+Math.ceil(197/v)+' additional jobs covers the $197/month founding rate.';
      else roiCmp.textContent='';
    }
    document.querySelectorAll('input[name="calc_job_value"]').forEach(function(el){el.value=Math.round(v)});
    document.querySelectorAll('input[name="calc_missed_calls"]').forEach(function(el){el.value=m});
    document.querySelectorAll('input[name="calc_close_rate"]').forEach(function(el){el.value=Math.round(c*100)});
    document.querySelectorAll('input[name="calc_monthly_loss"]').forEach(function(el){el.value=Math.round(monthly)});
    return monthly;
  }
  var roiTracked=false;
  [roiV,roiM,roiC].forEach(function(el){el.addEventListener('input',function(){var mo=roiCalc();if(!roiTracked&&mo>0){roiTracked=true;track('calculator_completed')}})});
  roiCalc();
}

// ---- Lead forms (assessment + callback) ----
var q=new URLSearchParams(location.search),attr={};
try{attr=JSON.parse(sessionStorage.getItem('tt_attr')||'{}')}catch(e){}
['utm_source','utm_medium','utm_campaign','utm_content','utm_term'].forEach(function(k){if(q.get(k))attr[k]=q.get(k).slice(0,120)});
var cid=q.get('fbclid')||q.get('msclkid')||q.get('gclid')||q.get('rdt_cid');if(cid)attr.click_id=cid.slice(0,200);
if(!attr.source_referrer)attr.source_referrer=document.referrer.slice(0,300)||'(direct)';if(!attr.landing_page)attr.landing_page=location.href.slice(0,300);
try{sessionStorage.setItem('tt_attr',JSON.stringify(attr))}catch(e){}
attr.page=document.body.getAttribute('data-page')||'';attr.headline_variant=window.TT_HV||'a';attr.price_variant=window.TT_PV||'a';
try{
window.TT_LEAD_EID='lead-'+Date.now()+'-'+Math.random().toString(36).slice(2,10);
var ck=function(n){var m=document.cookie.match(new RegExp('(?:^|; )'+n+'=([^;]+)'));return m?m[1]:''};
var fbc=ck('_fbc');
if(!fbc){var cl=q.get('fbclid');if(cl)fbc='fb.1.'+Date.now()+'.'+cl}
var capi={lead_event_id:window.TT_LEAD_EID,fbp:ck('_fbp'),fbc:fbc,ua:navigator.userAgent.slice(0,300)};
}catch(e){var capi={}}
track('headline_view',{variant:attr.headline_variant,page:attr.page});
function post(data){return fetch('/',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(data).toString()})}
document.querySelectorAll('.lead-form').forEach(function(f){
  var leadType=f.getAttribute('data-lead-type')||'callback';
  Object.keys(attr).forEach(function(k){if(f.elements[k])f.elements[k].value=attr[k]});
  Object.keys(capi).forEach(function(k){if(f.elements[k])f.elements[k].value=capi[k]});
  var sub=f.querySelector('button[type="submit"]'),formError=f.querySelector('.formerr'),
      success=f.querySelector('.form-success'),started=false,sending=false;
  if(!sub)return;
  var btnText=sub.textContent;
  f.addEventListener('input',function(){if(!started){started=true;track('form_start',{lead_type:leadType})}});
  function errEl(el){var ids=(el.getAttribute('aria-describedby')||'').split(' ');
    for(var i=0;i<ids.length;i++){if(/-e$/.test(ids[i]))return document.getElementById(ids[i])}return null}
  function err(el,on){var e=errEl(el);if(e)e.classList.toggle('show',on);el.setAttribute('aria-invalid',on?'true':'false');}
  function valid(el){var v=(el.value||'').trim();
    if(el.name==='phone'){
      var digits=v.replace(/\D/g,'');
      return !!v&&/^[+()\d\s.-]{7,30}$/.test(v)&&(digits.length===10||(digits.length===11&&digits.charAt(0)==='1'));
    }
    return !el.required||!!v;}
  function check(){var ok=true,first=null;
    f.querySelectorAll('input[required],select[required],textarea[required]').forEach(function(el){
      var good=valid(el);err(el,!good);if(!good&&ok){ok=false;first=el}
    });
    if(first)first.focus();return ok;}
  function live(e){var el=e.target;if(!el.required)return;
    if(el.getAttribute('aria-invalid')==='true'||e.type==='change')err(el,!valid(el))}
  f.addEventListener('change',live);f.addEventListener('input',live);
  f.addEventListener('submit',function(e){e.preventDefault();if(sending)return;
    try{if(sessionStorage.getItem('tt_submitted_'+leadType)){if(success)success.hidden=false;return;}}catch(x){}
    if(!check())return;
    sending=true;sub.disabled=true;sub.textContent='Sending\u2026';if(formError)formError.classList.remove('show');
    if(f.elements.submitted_at)f.elements.submitted_at.value=new Date().toISOString();
    var digits=f.elements.phone.value.replace(/\D/g,'').length;
    var sc=(digits>=10?50:0)+(f.elements.business_name&&f.elements.business_name.value.trim()?50:0);
    if(f.elements.lead_score)f.elements.lead_score.value=sc;
    post(new FormData(f)).then(function(r){if(!r.ok)throw new Error(r.status);
      track('generate_lead',{lead_score:sc,lead_type:leadType,currency:'USD'});
      track(leadType==='assessment'?'assessment_submit':'callback_submit',{lead_type:leadType});
      try{sessionStorage.setItem('tt_submitted_'+leadType,'1');
          sessionStorage.setItem('tt_lead',JSON.stringify({first:f.elements.name.value.split(' ')[0]}))}catch(x){}
      sub.textContent=btnText;
      if(success){success.hidden=false;success.scrollIntoView({behavior:'smooth',block:'center'});}
    }).catch(function(){sending=false;sub.disabled=false;sub.textContent=btnText;if(formError)formError.classList.add('show')});
  });
});
})();
