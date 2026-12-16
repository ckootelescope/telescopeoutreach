-- Side panel write switches and the "would write" log (plan section 7).
--
-- Every panel action ships with writes OFF. While off, the action records the
-- exact write it would have made in panel_would_write and the panel shows
-- "would write". Calvin turns writes on one action at a time after testing on
-- one real company:
--
--   update panel_write_switch set writes_on = true where action = 'add_cg';
--
-- The native-host jobs (Start outreach) keep their own would_write.jsonl on
-- Calvin's machine; this table covers the actions the web app performs.

create table if not exists panel_write_switch (
  action     text primary key,           -- add_cg | cancel_sequence
  writes_on  boolean not null default false,
  changed_at timestamptz not null default now()
);

insert into panel_write_switch (action) values ('add_cg'), ('cancel_sequence')
on conflict (action) do nothing;

create table if not exists panel_would_write (
  id         bigserial primary key,
  action     text not null,
  domain     text,
  payload    jsonb not null,
  live       boolean not null,           -- true if the write was actually performed
  result     jsonb,
  created_at timestamptz not null default now()
);

create index if not exists panel_would_write_recent on panel_would_write (created_at desc);
