# Wayforward CRM v0.16.10 — WhatsApp attachment transfer

Cumulative update based on the complete v0.16.9 deployment archives.

## Changes
- WhatsApp Chat: Attach file, selected filename and size, remove, optional caption, Send. One attachment per message, max 5 MiB (or lower WF_MEDIA_MAX_MB). Text replies retained. Switching conversations clears selected files; no automatic resend.
- Server: authenticated, origin-checked test-mode attachment route using existing direct-client / assigned-staff scope and verified recipient allowlist. Existing conservative 23-hour reply window retained. Meta Cloud API upload to /media followed by /messages with media ID. Supported document/image/video/audio formats; audio captions rejected. Size/base64/extension and basic file-signature checks. No malware scanning.
- Persist accepted outbound messages, file bytes, SHA-256, media ID and audit using existing whatsapp_messages, wf_media4d, wf_media_audit4d and wf_reply_audit tables. Existing incoming webhook capture and 15-second download worker retained. If Meta accepts but local persistence fails, attempt to register a pending media record for download recovery, warn not to resend; failure of both persistence attempts needs administrator investigation. A network error after upload can leave outcome uncertain; verify WhatsApp before retrying.
- Chat and Documents: sent/received labels, direction and category filters, private download, PDF/image preview and supported MP4/MP3/Ogg browser playback, status and file size, admin retry for failed downloads. Existing document classification, job linking and history preserved. Sent files cannot satisfy incoming-document checklists. Main CRM document inbox includes both directions. Existing attachment access restrictions remain (unclassified files are administrator-managed; staff access remains job-scoped).
- No schema change, no SQL import. Preserve database, existing WhatsApp credentials and GoDaddy secrets. Existing inbound storage defaults 5 MiB per file, 100 MiB total (WF_MEDIA_MAX_MB/WF_MEDIA_TOTAL_MB); outbound capped at 5 MiB. Actual GoDaddy proxy limits and MySQL max_allowed_packet must accommodate requests/files. No ZIP/RAR/EXE, no CSV or Tally-specific formats in this release. Office files download rather than preview. Historical files without media IDs cannot be recovered automatically; expired Meta media requires client resend. Inbound runtime root cause not established from source alone.
- Existing test-mode-only restriction remains, with no change to approved-template or consent policies; normal free-form media sends only within existing reply window. No production enablement.

## Deployment
Back up current packages/database. Deploy complete GoDaddy backend, Main CRM GitHub and WhatsApp CRM GitHub packages. No SQL import. Hard refresh both frontends and verify v0.16.10. Keep recurring job automation paused.

## QA actually run
- Node syntax checks across all JavaScript files in each source tree (plus syntax recheck after final changes).
- qa-v1610-media.mjs: file validation and mocked Meta upload/send, database write/audit, inbound capture, quota, window, employee scope, B2B and allowlist rejection, Meta rejection.
- Existing qa-v161, qa-v165, qa-v166, qa-catalogue, qa-v168, qa-v169 mock regression suites passed.
- No live GoDaddy/MySQL, real Meta API, real device delivery, or browser UI execution verified in this session. Tests mock database and network responses; SQL syntax and actual permission/transaction behavior require live test.

## Live testing sequence
1. Use a verified test recipient, not a real client; have them send a fresh message. Send a small non-sensitive PDF from WhatsApp CRM and confirm arrival on the phone, outbound status, chat download and Documents listing.
2. Send a small PDF/JPEG back from phone; verify capture changes from Pending to Ready, view/download and direction filters. If failed, inspect Documents error detail, retry as administrator and inspect GoDaddy logs. Test audio/video separately.
3. Classify the received file and link to a test job/checklist. Confirm sent file cannot satisfy a received checklist. Verify audit history and authorized access in both CRMs.
4. Verify blocked formats, file size and expired reply window, employee permissions, previous text replies, jobs and billing records. Do not retry a send with uncertain outcome until recipient delivery is checked.

C78 and C84–C89 remain pending as before. No unrelated job cycle corrections included.
