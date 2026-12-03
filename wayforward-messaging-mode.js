// Fail closed for unknown modes; the diagnostic hello_world endpoint stays test-only.
export const messagingMode=()=>String(process.env.WHATSAPP_MODE||'').trim().toLowerCase();
export const isTest=()=>messagingMode()==='test';
export const isProduction=()=>messagingMode()==='production';
export const messagingEnabled=()=>isTest()||isProduction();
export function recipientAllowed(mobile){
 if(!/^\d{8,15}$/.test(String(mobile)))return false;
 return isProduction()||(isTest()&&String(process.env.WHATSAPP_TEST_RECIPIENTS||'').split(',').map(v=>v.replace(/\D/g,'')).includes(String(mobile)));
}
export const recipientError=()=>isTest()?'Recipient must be verified in WHATSAPP_TEST_RECIPIENTS.':'Messaging mode or recipient is invalid.';
export function windowOpen(last,now=Date.now()){
 const t=last?new Date(last).getTime():NaN,age=now-t;
 return Number.isFinite(t)&&age>=0&&age<23*3600000;
}
// Business-initiated messaging requires recorded consent.
export async function productionConsent(pool,mobile){
 if(!isProduction())return isTest();
 const [[row]]=await pool.execute('SELECT opted_in FROM wf_template_consent WHERE mobile=?',[mobile]);
 return Number(row?.opted_in)===1;
}

// A customer-initiated service reply may use an open service window without a separate
// consent record. An explicit negative/withdrawn consent record always blocks it.
export async function serviceReplyAllowed(pool,mobile,last,now=Date.now()){
 if(!recipientAllowed(mobile)||!windowOpen(last,now))return false;
 if(isTest())return true;
 if(!isProduction())return false;
 const [[row]]=await pool.execute('SELECT opted_in FROM wf_template_consent WHERE mobile=?',[mobile]);
 return row==null||Number(row.opted_in)===1;
}
