import crypto from 'node:crypto';
import {passwordHash} from './wayforward-phase3.js';

// Explicit, startup-only provisioning; never resets or elevates an existing account.
export async function provisionAdmin(pool, env=process.env, logger=console) {
  if (env.WF_SETUP_ADMIN_ENABLED !== 'true') return 'disabled';
  const password=env.WF_SETUP_ADMIN_PASSWORD;
  if (typeof password !== 'string' || password.length<8 || password.length>256) {
    logger.warn('[Admin setup] Missing or invalid setup password; no changes made.');
    return 'invalid';
  }
  const user='admin';
  const [rows]=await pool.execute('SELECT username,role,active FROM wf_staff WHERE username=? LIMIT 1',[user]);
  if(rows.length){
    logger.info('[Admin setup] Username already exists; unchanged. Verify existing login.');
    return 'exists';
  }
  const salt=crypto.randomBytes(24).toString('hex');
  const hash=passwordHash(password,salt);
  try {
    await pool.execute('INSERT INTO wf_staff(username,display_name,role,password_salt,password_hash,active,token_version) VALUES (?,?,?,?,?,1,1)',[user,'Admin','ADMIN',salt,hash]);
  } catch(e) {
    if(e.code==='ER_DUP_ENTRY') {logger.info('[Admin setup] Username already exists; unchanged.');return 'exists';}
    throw e;
  }
  logger.info('[Admin setup] Named Administrator account created. Remove temporary setup secrets after testing.');
  return 'created';
}
