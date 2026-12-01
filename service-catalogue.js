// Starter definitions only; no subscriptions, billing or scheduled jobs are created.
export const catalogue=[
 ['GST_REG','GST Registration','GST','ONE_TIME'],
 ['GSTR1_M','GSTR-1 Filing (Monthly)','GST','MONTHLY'],['GSTR1_Q','GSTR-1 Filing (Quarterly)','GST','QUARTERLY'],
 ['GSTR3B_M','GSTR-3B Filing (Monthly)','GST','MONTHLY'],['GSTR3B_Q','GSTR-3B Filing (Quarterly)','GST','QUARTERLY'],
 ['GSTR9','GSTR-9 Filing','GST','ANNUAL'],['GST_CANCEL','GST Cancellation','GST','ONE_TIME'],
 ['TDS_RETURN','TDS Return Filing','TDS','QUARTERLY'],['ITR','Income Tax Return Filing','IT','ANNUAL'],['IT_APPEAL','Income Tax Appeal','IT','EVENT'],
 ['BOOKKEEPING','Accounting & Bookkeeping','ACCOUNTS','MONTHLY'],['TAX_AUDIT','Tax Audit','AUDIT','ANNUAL'],['ROC_ANNUAL','ROC Annual Filing','ROC','ANNUAL'],
 ['MSME_REG','MSME Registration','MSME','ONE_TIME'],['FSSAI_REG','FSSAI Registration','FSSAI','ONE_TIME'],['FSSAI_RENEW','FSSAI Renewal','FSSAI','CUSTOM'],['INTERNAL_AUDIT','Internal Audit','AUDIT','CUSTOM']
];
const categories={GST:'GST',IT:'Income Tax',TDS:'TDS',ROC:'ROC / MCA',AUDIT:'Audit',ACCOUNTS:'Accounting',MSME:'MSME',FSSAI:'FSSAI'};
const conflict=message=>Object.assign(new Error(message),{status:409});
export async function seedCatalogue(conn,actor,validate){
 const created=[],existing=[];
 async function ensure(kind,code,name,config){
  const v=validate(kind,{code,name,config,active:true});
  const [rows]=await conn.execute('SELECT id,code,name,active,config FROM wf_main_masters WHERE kind=? AND code=? FOR UPDATE',[kind,code]);
  if(rows.length){if(kind!=='SERVICE'){const old=typeof rows[0].config==='string'?JSON.parse(rows[0].config):rows[0].config;if(!rows[0].active||Object.keys(config).some(k=>k!=='leadDays'&&k!=='stages'&&old[k]!==config[k]))throw conflict('Review existing '+kind+' '+code+' before loading catalogue.');}else existing.push({code,name:rows[0].name,active:!!rows[0].active});return;}
  if(kind==='SERVICE'){const [same]=await conn.execute('SELECT id,code,name,active FROM wf_main_masters WHERE kind=? AND name=? FOR UPDATE',[kind,name]);if(same.length){existing.push({code:same[0].code,name:same[0].name,active:!!same[0].active});return;}}
  const [r]=await conn.execute('INSERT INTO wf_main_masters(kind,code,name,config,active,updated_by) VALUES(?,?,?,?,?,?)',[kind,code,name,JSON.stringify(v.config),1,actor]);
  await conn.execute('INSERT INTO wf_main_master_audit(master_id,actor,action,before_data,after_data) VALUES(?,?,?,?,?)',[r.insertId,actor,'CREATE',null,JSON.stringify(v)]);
  if(kind==='SERVICE')created.push({code,name});
 }
 for(const [code,name] of Object.entries(categories)){await ensure('CATEGORY',code,name,{legacyCategory:name});await ensure('DEPARTMENT',code,name,{});}
 for(const cycle of new Set(catalogue.map(x=>x[3])))await ensure('CYCLE',cycle,cycle.replaceAll('_',' ').toLowerCase().replace(/^./,x=>x.toUpperCase()),{frequency:cycle,leadDays:0});
 await ensure('WORKFLOW','STANDARD','Standard service workflow',{stages:'Document collection\nPreparation\nReview\nSubmission\nClosure'});
 for(const [code,name,category,cycle] of catalogue)await ensure('SERVICE',code,name,{category,department:category,workflow:'STANDARD',cycle});
 return {created,existing};
}
