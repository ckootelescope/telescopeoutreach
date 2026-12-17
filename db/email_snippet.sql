-- Gmail's preview of a reply's body, so the panel can show what the founder said last.
-- Written by sync_replies.js (and backfilled once by scripts/backfill_snippets.js).
alter table email_event add column if not exists snippet text;
