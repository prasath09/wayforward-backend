# Wayforward CRM v0.16.12 — Hostinger migration candidate

Source: supplied GoDaddy v0.16.12 STAGING ZIP. Not a production-certified release.

## Deployment contract
- Node.js 20 or newer (22 recommended), Express, MySQL, npm install then npm start.
- Entry point server.js; no build step. package.json is at archive root.
- Use one persistent Node process initially; background reminder workers and in-memory state must not be duplicated across instances.
- On managed Node hosting use its assigned PORT and environment settings. On a VPS use a private .env and a process supervisor, HTTPS reverse proxy, and restrict direct access to the Node port. Set BIND_HOST=127.0.0.1 if proxy is on the same VPS. Verify TRUST_PROXY_HOPS against actual topology.
- Set WAYFORWARD_FRONTEND_ORIGIN to the exact HTTPS frontend origin, MAIN_CRM_FRONTEND_ORIGIN if applicable. Inbox served at /api/wayforward/inbox now uses its own origin rather than the old GoDaddy URL.
- Configure DB_* values. Optional DB_SSL=true and DB_CA_B64 (base64 PEM CA) enable certificate-verified TLS; use the database provider's requirements.
- Keep all secrets private. Do not upload a populated .env to public repositories.

## Deferred until server purchase
Choose hosting plan supporting persistent Node processes, MySQL access and HTTPS. Back up the existing database and restore into a staging database before starting the app. No SQL dump or database records were included in the source archive. Do not start against production until staging validation. Existing application schema initialization is unchanged and may create/alter tables. Keep existing admin and WhatsApp credentials securely. Update separately hosted Main CRM frontend API configuration to the new HTTPS backend. Verify / and /health, login, client/job/document/billing workflows and reminders. Configure Meta webhook /api/whatsapp/webhook only after staging tests; avoid two active workers or duplicate webhook processing. Keep WhatsApp in test mode until approved. Preserve old server for rollback and reconcile data before cutover.

## Source limitations
The original archive references wayforward-dashboard.html and wayforward-dashboard-client.js but does not contain them. They have not been fabricated. Separate Main CRM frontend assets and database dump are not supplied. Existing backend modules and QA scripts retained. No live database, Meta, or Hostinger tests performed.
