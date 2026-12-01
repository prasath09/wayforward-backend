import {CRM_VERSION} from './wayforward-version.js';
import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { pool } from './db.js';
import { installWhatsApp, initializeWhatsAppSchema } from './whatsapp.js';
import { installWayforwardCRM } from './wayforward-crm.js';
import { provisionAdmin } from './wayforward-admin-setup.js';

const app = express();
app.disable('x-powered-by');
const proxyHops = Number(process.env.TRUST_PROXY_HOPS || '1');
if (!Number.isInteger(proxyHops) || proxyHops < 0) throw new Error('Invalid TRUST_PROXY_HOPS');
app.set('trust proxy', proxyHops); // Configure for the actual trusted reverse proxy topology.
const allowedOrigin = (process.env.WAYFORWARD_FRONTEND_ORIGIN || '').trim().replace(/\/$/, '');
if (!/^https:\/\/[^/]+$/.test(allowedOrigin)) {
  console.error('Configure WAYFORWARD_FRONTEND_ORIGIN as an exact HTTPS origin (no path)');
  process.exit(1);
}
const mainOrigin = (process.env.MAIN_CRM_FRONTEND_ORIGIN || "").trim();
if (mainOrigin && !/^https:\/\/[^/]+$/.test(mainOrigin)) { console.error("MAIN_CRM_FRONTEND_ORIGIN must be an exact HTTPS origin"); process.exit(1); }
const allowedOrigins = new Set([allowedOrigin, ...(mainOrigin ? [mainOrigin] : [])]);
app.use(cors({
  origin: (origin, callback) => callback(null, allowedOrigins.has(origin)),
  credentials: true,
  methods: ['GET','POST','OPTIONS'],
  allowedHeaders: ['Content-Type']
}));
// Raw-body WhatsApp signature check MUST be mounted before express.json().
installWhatsApp(app, pool);
app.use((req, res, next) => {
  if (req.path === '/api/whatsapp/webhook' && req.method === 'POST') return next();
  return express.json({limit: ['/api/wayforward/main/documents/save','/api/wayforward/phase3/4d/send'].includes(req.path) && req.method === 'POST' ? '8mb' : '2mb'})(req,res,next);
});
installWayforwardCRM(app,pool);
// Root endpoint for hosting preview and website health checks.
// This does not expose CRM data or change WhatsApp webhook routes.
app.get('/', (_req, res) => {
  res.status(200).type('text/plain').send('Wayforward CRM backend is running');
});
app.get('/health',async(_req,res)=>{
  try { await pool.query('SELECT 1');res.json({ok:true,service:'wayforward-crm',version:CRM_VERSION}); }
  catch { res.status(503).json({ok:false,service:'wayforward-crm',version:CRM_VERSION}); }
});
const port = Number(process.env.PORT || 3000);
try {
  await initializeWhatsAppSchema(pool);
  try { await provisionAdmin(pool); }
  catch (err) { console.error('[Admin setup] Provisioning failed; existing login remains available. Code:', err.code || 'UNKNOWN'); }
  app.listen(port, process.env.BIND_HOST || '0.0.0.0',()=>console.log(`Wayforward independent backend listening on ${port}`));
} catch (err) { console.error('Database startup failed:',err.message);process.exit(1); }
