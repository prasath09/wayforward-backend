import {createHash} from 'node:crypto';
export const coreFields=['client_name','client_type','primary_mobile','email','address','pan','gstin','tan','acquisition_source','remarks'];
export const coreVersion=r=>createHash('sha256').update(JSON.stringify(coreFields.map(k=>String(r[k]??'')))).digest('hex');
export const normalizePhone=v=>{const s=String(v??'').trim();if(!s)return '';if(!/^[+\d()\s-]+$/.test(s))return 'INVALID';return s.replace(/\D/g,'');};
export async function mirrors(c,id,actor){
 const [[r]]=await c.execute('SELECT * FROM wf_master_clients WHERE id=?',[id]);
 const [prior]=await c.execute('SELECT n.mobile,w.client_name,p.client_type,p.email,p.address FROM wf_master_contacts n LEFT JOIN wf_clients w ON w.mobile=n.mobile LEFT JOIN wf_client_profile_details p ON p.mobile=n.mobile WHERE n.master_id=?',[id]);
 await c.execute('INSERT INTO wf_main_client_audit(client_id,actor,action,details) VALUES(?,?,?,?)',[id,actor,'CORE_MIRRORS',JSON.stringify({prior})]);
 for(const p of prior){await c.execute('INSERT INTO wf_clients(mobile,client_name) VALUES(?,?) ON DUPLICATE KEY UPDATE client_name=VALUES(client_name)',[p.mobile,r.client_name]);await c.execute('INSERT INTO wf_client_profile_details(mobile,client_type,email,address,updated_by) VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE client_type=VALUES(client_type),email=VALUES(email),address=VALUES(address),updated_by=VALUES(updated_by)',[p.mobile,r.client_type,r.email,r.address,actor]);}
}

export async function identityLock(c){const [[row]]=await c.query("SELECT GET_LOCK('wf-client-identities-v161',8) locked");if(Number(row.locked)!==1)throw Object.assign(Error('Client register busy; retry'),{status:503});}
export async function identityUnlock(c){if(c)await c.query("SELECT RELEASE_LOCK('wf-client-identities-v161')").catch(()=>{});}
export async function registrationFree(c,id,kind,number){if(!number)return;const col={PAN:'pan',GSTIN:'gstin',TAN:'tan'}[kind];if(!col)return;
 const [[other]]=await c.execute(`SELECT id FROM wf_master_clients WHERE ${col}=? AND id<>? LIMIT 1`,[number,id||0]);const [[supplement]]=await c.execute('SELECT id FROM wf_main_client_registrations WHERE kind=? AND number=? AND active=1 AND client_id<>? LIMIT 1',[kind,number,id||0]);if(other||supplement)throw Object.assign(Error(kind+' already belongs to another client; review the existing record.'),{status:409});}
export async function primaryPhoneFree(c,id,mobile){if(!mobile)return;const [[other]]=await c.execute('SELECT id FROM wf_master_clients WHERE primary_mobile=? AND id<>? LIMIT 1',[mobile,id||0]);if(other)throw Object.assign(Error('Primary mobile is already recorded against another client.'),{status:409});}
export const consentVersion=r=>createHash('sha256').update(JSON.stringify(r?[String(r.opted_in),String(r.purpose||''),String(r.recorded_by||''),String(r.updated_at||'')]:[])).digest('hex');
