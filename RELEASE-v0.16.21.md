# CRM v0.16.21 — attachment recovery and screenshot composer
Based on supplied backend v0.16.20 and WhatsApp frontend v0.16.18. Main CRM v0.16.16 unchanged. No database reset or schema migration. Existing private MySQL LONGBLOB media storage and access policy retained.

## Deployment
1. Back up the database and current deployed backend/frontend Git commits. Keep production environment variables unchanged.
2. Extract backend archive into repository root, commit and redeploy Coolify. Verify /health returns version 0.16.21. Existing webhook stays configured.
3. Extract frontend archive into WhatsApp frontend repository root, commit and redeploy. Existing three public origin variables stay unchanged. Hard refresh browser (Ctrl+F5).
4. In a recent customer-initiated chat, test incoming PNG, outgoing pasted screenshot, PDF download, mobile-app echo and audio/video playback. Use an authorized test contact; verify actual recipient delivery. Check Documents for automatic capture.
5. In a selected client's Documents tab, Admin can retry failed/pending files; check chat error detail and backend [WF media download] logs. Avoid repeated bulk retries when Meta returns permanent errors. Historical media may no longer exist at Meta.

## Storage
Existing WF_MEDIA_MAX_MB (default 5) governs outgoing uploads; browser cap remains 5 MB. Optional WF_MEDIA_DOWNLOAD_MB supports incoming 1–20 MB, defaults to existing media cap. Existing WF_MEDIA_TOTAL_MB defaults to 100 MB; maximum supported by existing code is 1024 MB. If error says storage size limit, inspect quota and DB disk availability before raising it (e.g. 500 MB). Verify MySQL max_allowed_packet comfortably exceeds configured inbound media cap (e.g. 32 MB for 20 MB files); do not reset the database. MySQL persistence is required. Existing permissions and 23-hour internal safety window unchanged. No direct public media links.

## Changes
Metadata request binds phone ID, trims credentials, exposes numeric Meta error codes. Queue prioritizes lower attempts and due times, checks up to six records per tick; errors logged and surfaced in chat. Admin single retry now accepts pending as well as failed; selected-client bulk retry. Authenticated lazy inline image/audio/video previews with download fallback. Composer accepts up to ten selected/dropped/pasted files, preview/removal, sends each independently with optional first-file caption. No auto resend of ambiguous outcomes; verify recipient before retry. PDF uses existing View dialog and downloads. Browser codecs may limit playback.

## Verification and limits
All JS syntax checks passed; mock download, send, coexistence and full trace tests passed. The old media test expected missing consent to block an open service reply; updated to match unchanged baseline policy (explicit withdrawal still blocked). No live database/Meta credentials or browser integration test performed. This release does not guarantee recovery of expired or unsupported mobile echo media, does not migrate files to a separate filesystem, and does not add a global attachment admin dashboard. Production root cause cannot be confirmed from source alone. Rollback: redeploy prior commits; no destructive database changes were made.
