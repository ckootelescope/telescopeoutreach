-- Side panel phase 4: Calls tab.
--
-- Log a call: the native host drafts an Affinity note from the latest Granola
-- call (read-only), Calvin edits it in the panel and picks an outcome, then the
-- web app's saveCallLog posts the note to Affinity and records the outcome here.
-- Like every panel write it is gated by panel_write_switch ('log_call', off by
-- default); while off, the intended write goes to panel_would_write only.

create table if not exists panel_call_log (
  id               bigserial primary key,
  domain           text not null,
  company_id       bigint references company(id),
  meeting_title    text,
  meeting_at       timestamptz,
  granola_url      text,
  outcome          text not null check (outcome in ('next_meeting', 'keep_tracking', 'pass')),
  note             text not null,
  next_steps       jsonb not null default '[]',
  affinity_org_id  bigint,
  affinity_note_id bigint,
  created_at       timestamptz not null default now()
);
create index if not exists panel_call_log_domain on panel_call_log (domain, created_at desc);

insert into panel_write_switch (action) values ('log_call') on conflict do nothing;

notify pgrst, 'reload schema';
