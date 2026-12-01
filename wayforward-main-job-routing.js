// Permanent client identity; blank legacy mobile means internal-only, never a recipient.
const bad=(message,status=409)=>Object.assign(Error(message),{status});
export async function jobRoute(c,clientId,relationshipId=null,requestedMobile='',source=null){
 const [[client]]=await c.execute('SELECT id,client_name FROM wf_master_clients WHERE id=? FOR UPDATE',[clientId]);
 if(!client)throw bad('Client not found',404);
 const [partners]=await c.execute('SELECT p.id,p.direction,p.billing_party,p.communication,p.active,m.active partner_active FROM wf_main_partner_clients p JOIN wf_main_masters m ON m.id=p.partner_id WHERE p.client_id=? AND p.active=1 FOR UPDATE',[clientId]);
 if(relationshipId){const p=partners.find(x=>String(x.id)===String(relationshipId));if(!p||!p.partner_active)throw bad('Select an active relationship belonging to this client');if(source||requestedMobile)throw bad('B2B jobs are internal only; no WhatsApp source or recipient');return {client,mobile:'',relationship:p};}
 if(partners.length)throw bad('Select an explicit B2B relationship; direct routing blocked');
 const [links]=await c.execute('SELECT mobile FROM wf_master_contacts WHERE master_id=? ORDER BY id LIMIT 2 FOR UPDATE',[clientId]);
 const mobile=requestedMobile?String(requestedMobile):links.length===1?String(links[0].mobile):'';
 if(mobile&&!/^\d{8,15}$/.test(mobile))throw bad('Invalid linked mobile');
 if(requestedMobile){const [[link]]=await c.execute('SELECT master_id FROM wf_master_contacts WHERE mobile=? FOR UPDATE',[mobile]);if(!link||String(link.master_id)!==String(clientId))throw bad('Mobile does not belong to selected client');}
 if(source&&!mobile)throw bad('Source message requires a verified contact');
 return {client,mobile,relationship:null};
}
export async function saveJobRoute(c,caseId,clientId,route){const p=route.relationship;await c.execute('INSERT INTO wf_main_job_routes(case_id,client_id,relationship_id,direction,billing_party,communication,internal_only) VALUES(?,?,?,?,?,?,?)',[caseId,clientId,p?.id||null,p?.direction||null,p?.billing_party||'CLIENT',p?.communication||null,route.mobile?0:1]);}
