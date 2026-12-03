var WF_API_ORIGIN = String(window.WAYFORWARD_API_ORIGIN || '').replace(/\/$/, '');
// Phase 3F. Supplements the existing CRM without replacing Phase 2E/3 UI logic.
(() => {
 'use strict';
 const $=id=>document.getElementById(id);
 const endpoint=WF_API_ORIGIN+'/api/wayforward/phase3/';
 const wf={mobile:'',profile:null,observer:null,sent:new Set(),active:false,loadToken:0,readBusy:false,readQueue:new Set(),readTimer:null,readers:new Map(),readerRequest:0};
 const isAdmin=()=>document.getElementById('app')?.classList.contains('wf3-admin');
 const fmt=date=>{if(!date)return '—';const d=new Date(date);return Number.isNaN(d.valueOf())?String(date).slice(0,10):d.toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short'});};
 async function call(route,method='GET',body){
   const r=await fetch(endpoint+route,{method,credentials:'include',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined,cache:'no-store'});
   const d=await r.json().catch(()=>({}));if(!r.ok||!d.ok)throw new Error(d.message||`Request failed (${r.status})`);return d;
 }
 function text(parent,tag,value,cls){const x=document.createElement(tag);x.textContent=String(value??'');if(cls)x.className=cls;parent.append(x);return x;}
 function button(parent,label,fn,cls='secondary'){const b=document.createElement('button');b.type='button';b.className=cls;b.textContent=label;b.addEventListener('click',fn);parent.append(b);return b;}
 function activeMobile(){return wf.mobile;}
 function clearForm(){ $('wf3fClientType').value='INDIVIDUAL';$('wf3fEmail').value='';$('wf3fAddress').value=''; }
 function drawProfile(data){
   const summary=$('wf3fSummary'),history=$('wf3fHistory');summary.replaceChildren();history.replaceChildren();
   const cases=data.cases||[],tasks=data.tasks||[],events=data.events||[],jobHistory=data.jobHistory||[];
   text(summary,'strong',data.client?.client_name||'Unnamed client');
   text(summary,'div','+'+data.client.mobile+' · '+(data.details.client_type||'INDIVIDUAL'),'tiny');
   const priorOpen=wf.summaryOpen||false;const more=text(summary,'details','','wf4-profile-details');more.open=priorOpen;more.ontoggle=()=>{wf.summaryOpen=more.open;};text(more,'summary','Client information');const master=data.master;if(master){text(more,'p','Client code: '+(master.client_code||'Not recorded'),'tiny');if(isAdmin())text(more,'p','PAN: '+(master.pan||'Not recorded'),'tiny');}text(more,'p','Email: '+(data.details.email||'Not recorded'),'tiny');text(more,'p','Address: '+(data.details.address||'Not recorded'),'tiny');text(more,'p','Client since: '+(data.client.created_at?fmt(data.client.created_at):'Not recorded'),'tiny');if(isAdmin()){const balance=window.WF4BillingSummary?.(data.client.mobile);text(more,'p','Outstanding fees: '+(balance??'Not available'),'tiny');}
   $('clientName').value=data.client?.client_name||'';$('mobile').value=data.client.mobile;
   $('wf3fClientType').value=data.details.client_type||'INDIVIDUAL';
   $('wf3fEmail').value=data.details.email||'';$('wf3fAddress').value=data.details.address||'';
   const shared=$('wfSharedProfile'), permanent=$('wfPermanentDetails');
   shared.hidden=!master||!isAdmin();shared.onclick=()=>window.open('https://prasath09.github.io/wayforward-main-crm/?client='+encodeURIComponent(master.id),'_blank','noopener');
   $('clientForm').dataset.masterId=master?.id||'';
   permanent.replaceChildren();
   if(master){for(const [label,value] of [['Client code',master.client_code],['Client name',master.client_name],['Client type',data.details.client_type],['Primary mobile',master.primary_mobile],['Email',data.details.email],['Address',data.details.address],...(isAdmin()?[['PAN',master.pan],['GSTIN',master.gstin],['TAN',master.tan],['Remarks',master.remarks]]:[])]){const line=text(permanent,'p','');text(line,'strong',label+': ');text(line,'span',value||'Not recorded');}}
   else text(permanent,'p','No permanent Client Master linked. Use Client Master to register or link this enquiry.');
   $('saveClient').hidden=!master||!isAdmin();$('saveClient').textContent='Edit in Client Master';
   const timeline=[];
   jobHistory.forEach(e=>timeline.push({date:e.created_at,what:'Job '+e.action.toLowerCase()+': '+e.title+(e.note?' — '+e.note:''),who:e.actor_name||'Admin',status:e.stage}));
   cases.forEach(c=>timeline.push({date:c.created_at,what:'Job created: '+c.title,who:c.assigned_to||'—',status:c.stage}));
   tasks.forEach(t=>{timeline.push({date:t.created_at,what:'Task created: '+t.task_text,who:t.employee_name||t.assigned_to||'—',status:t.current_status||t.status});if(t.completed_at)timeline.push({date:t.completed_at,what:'Task completed: '+t.task_text,who:t.employee_name||t.assigned_to||'—',status:'COMPLETED'});});
   events.forEach(e=>timeline.push({date:e.created_at,what:'Task #'+e.task_id+' · '+e.action+(e.comment?' — '+e.comment:''),who:e.actor_name||'Admin',status:e.to_status}));
   timeline.sort((a,b)=>new Date(b.date)-new Date(a.date));
   if(!timeline.length)text(history,'p','No job or task history yet.','muted');
   for(const e of timeline.slice(0,140)){
     const row=text(history,'div','','wf3f-event');text(row,'div',e.what);text(row,'small',fmt(e.date)+' · '+e.who+' · '+String(e.status||'').replaceAll('_',' '),'tiny');
   }
 }
 async function loadProfile(mobile){$('wfPermanentDetails').textContent='Loading permanent Client Master…';$('wf3fHistory').textContent=mobile?'Loading selected client job activity…':'Select a client to view job activity.';$('saveClient').hidden=true;$('wfSharedProfile').hidden=true;if(!mobile){$('wfPermanentDetails').textContent='Select a client.';wf.profile=null;$('clientForm').dataset.masterId='';$('wfSharedProfile').hidden=true;$('clientName').readOnly=false;$('wf3fEmail').readOnly=false;$('wf3fAddress').readOnly=false;$('wf3fClientType').disabled=false;clearForm();$('wf3fSummary').textContent='Create a client profile or select a customer.';$('wf3fHistory').textContent='Select a client to view job activity.';return;}
   const token=++wf.loadToken;try{const data=await call('client-history/'+encodeURIComponent(mobile));if(token!==wf.loadToken||wf.mobile!==mobile)return;wf.profile=data;
     // Do not replace fields while an employee is actively typing.
     drawProfile(data);
   }catch(e){if(token===wf.loadToken){$('wf3fSummary').textContent=e.message;$('wfPermanentDetails').textContent='Unable to load Client Master: '+e.message;$('wf3fHistory').textContent='Unable to load job activity: '+e.message;}}
 }
 function paintReaders(){const nodes=document.querySelectorAll('#thread [data-wf-readers]');for(const node of nodes){const entries=wf.readers.get(node.dataset.wfReaders)||[];
   node.textContent=entries.length?'Read by: '+entries.map(r=>r.staff_name+' ('+fmt(r.first_viewed_at)+')').join(' · '):'Read by: —';
 }}
 async function getReaders(mobile){if(!mobile)return;const token=++wf.readerRequest;try{const d=await call('message-readers/'+encodeURIComponent(mobile));if(wf.mobile!==mobile||token!==wf.readerRequest)return;
   wf.readers=new Map();for(const r of d.rows||[]){const key=String(r.message_id),list=wf.readers.get(key)||[];list.push(r);wf.readers.set(key,list);}paintReaders();
 }catch(e){console.warn('Could not load message read history',e.message);}}
 function queueRead(id){if(wf.sent.has(String(id))||!wf.active||document.hidden)return;wf.sent.add(String(id));wf.readQueue.add(Number(id));if(!wf.readTimer)wf.readTimer=setTimeout(flushReads,350);}
 async function flushReads(){wf.readTimer=null;if(wf.readBusy||!wf.readQueue.size||!wf.mobile)return;wf.readBusy=true;
   const mobile=wf.mobile,ids=[...wf.readQueue].slice(0,60);ids.forEach(id=>wf.readQueue.delete(id));
   try{await call('message-view','POST',{mobile,messageIds:ids});document.dispatchEvent(new CustomEvent('wf3f:reads-saved',{detail:{mobile}}));if(mobile===wf.mobile)await getReaders(mobile);}catch(e){console.warn('Message-view audit failed',e.message);if(mobile===wf.mobile){ids.forEach(id=>wf.sent.delete(String(id)));setTimeout(()=>{if(wf.mobile===mobile)observeVisible();},2000);}}finally{wf.readBusy=false;if(wf.readQueue.size&&!wf.readTimer)wf.readTimer=setTimeout(flushReads,700);}
 }
 function observeVisible(){wf.observer?.disconnect();if(!wf.active||document.hidden)return;
   const container=$('thread');if(!container)return;
   const observedMobile=wf.mobile;
   wf.observer=new IntersectionObserver(entries=>{
     if(wf.mobile!==observedMobile||document.hidden)return;
     for(const e of entries)if(e.isIntersecting&&e.intersectionRatio>=.5&&wf.active&&e.target.isConnected&&e.target.closest('#thread')){
       queueRead(e.target.dataset.wfMessageId);wf.observer?.unobserve(e.target);
     }
   },{root:container,threshold:[.5]});
   container.querySelectorAll('[data-wf-message-id]').forEach(node=>wf.observer.observe(node));
 }
 function setClient(mobile){const changed=wf.mobile!==mobile;wf.mobile=mobile;wf.active=$('chatView').classList.contains('active');if(changed){wf.summaryOpen=false;wf.sent.clear();wf.readQueue.clear();wf.readers.clear();wf.observer?.disconnect();wf.loadToken++;}
   getReaders(mobile);loadProfile(mobile);observeVisible();}
 // Relocate the existing client master form. Keep the legacy inputs hidden for the Phase 2 JS compatibility.
 $('wf3fClientFormHome').append($('clientBox'));const saved=document.createElement('details');saved.className='wf4-saved';const savedTitle=document.createElement('summary');savedTitle.textContent='Saved Text Messages';saved.append(savedTitle,$('templateBox'));$('replyForm').before(saved);document.addEventListener('wf3:updated',()=>{if(wf.mobile&&($('profileView').classList.contains('active')||$('casesView').classList.contains('active'))&&!document.activeElement?.closest('#clientForm'))loadProfile(wf.mobile);});
 $('wf3fNewJob').onclick=()=>{if(!wf.mobile){alert('Select or save a client first.');return;}if(!isAdmin())return;
   if(typeof clearCase==='function')clearCase();if(typeof goRight==='function')goRight('caseBox');$('caseTitle').focus();};
 document.addEventListener('wf3f:client',e=>setClient(e.detail.mobile||''));
 document.addEventListener('wf3f:view',e=>{wf.active=e.detail.name==='chat';if(['profile','cases'].includes(e.detail.name))loadProfile(wf.mobile);observeVisible();});
 document.addEventListener('wf3f:readers-refresh',e=>{if(wf.mobile===e.detail.mobile)void getReaders(e.detail.mobile);});
 document.addEventListener('wf3f:thread',e=>{if(wf.mobile!==e.detail.mobile){wf.mobile=e.detail.mobile;wf.sent.clear();wf.readers.clear();}
   paintReaders();observeVisible();getReaders(e.detail.mobile);});
 document.addEventListener('wf3:reset',()=>{wf.sent.clear();wf.readQueue.clear();wf.readers.clear();wf.observer?.disconnect();wf.loadToken++;});
 document.addEventListener('wf3:role',()=>{wf.sent.clear();wf.readQueue.clear();observeVisible();});
 document.addEventListener('visibilitychange',()=>{if(document.hidden)wf.observer?.disconnect();else{observeVisible();if(wf.mobile&&$('profileView').classList.contains('active'))loadProfile(wf.mobile);}});
 // When the app starts with an existing session, other scripts dispatch events on selection.
})();
