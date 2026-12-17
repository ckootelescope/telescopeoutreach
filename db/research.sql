-- =============================================================================
-- research: Grokbot's expert-transcript research database.
--
-- Isolation. Everything lives in its own schema. Nothing here references a table
-- in public or market, and nothing in public or market references this schema:
-- research.company is NOT public.company (that one is the outreach tracker and
-- its guards read it). The two meet only in read-only views, by domain.
--
-- The one door in. Grokbot never gets a database login, the dashboard or the
-- service key. It holds an ingest key; the app's /api/research endpoints pass it
-- to public.research_submit / public.research_lookup (EXECUTE for service_role
-- only), which check the key's hash in research.ingest_key and do the rest here.
--
-- Write path. submit() stores the raw payload in research.inbox first, then
-- processes it inside a subtransaction. Success writes every row or none; a
-- failure leaves the inbox row 'rejected' with the reason and touches nothing
-- else. Every canonical row has a natural key with a unique index and every
-- write is an upsert on it, so resubmitting is always safe. Nothing deletes:
-- rows are archived. A trigger writes every change to research.audit_log.
--
-- Idempotent: safe to re-run this file.
-- =============================================================================

create schema if not exists research;
revoke all on schema research from public, anon, authenticated;

-- ------------------------------------------------------------------ helpers

create or replace function research.norm_text(t text) returns text
language sql immutable as $$
  select nullif(trim(regexp_replace(lower(coalesce(t, '')), '[^a-z0-9]+', ' ', 'g')), '')
$$;

create or replace function research.norm_domain(t text) returns text
language sql immutable as $$
  select nullif(regexp_replace(regexp_replace(regexp_replace(lower(trim(coalesce(t, ''))),
           '^[a-z]+://', ''), '^www\.', ''), '[/?#:].*$', ''), '')
$$;

-- linkedin.com/in/jane-doe-123 regardless of scheme, www, query or trailing slash.
create or replace function research.norm_linkedin(t text) returns text
language sql immutable as $$
  select nullif(regexp_replace(regexp_replace(regexp_replace(lower(trim(coalesce(t, ''))),
           '^[a-z]+://([a-z]{2,3}\.)?(www\.)?', ''), '[?#].*$', ''), '/+$', ''), '')
$$;

-- Company names without the legal suffix: "Acme Robotics, Inc." -> "acme robotics".
create or replace function research.name_key(t text) returns text
language sql immutable as $$
  select research.norm_text(regexp_replace(coalesce(t, ''),
           '[,.]?\s+(inc|llc|ltd|limited|corp|corporation|co|gmbh|plc|technologies|hq)\.?\s*$', '', 'i'))
$$;

create or replace function research.touch() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;

-- ------------------------------------------------------------------ tables

create table if not exists research.theme (
  id          bigint generated always as identity primary key,
  slug        text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name        text not null,
  description text,
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists research.ingest_key (
  id           bigint generated always as identity primary key,
  label        text not null unique,
  key_hash     text not null unique,          -- sha256 hex of the key; the key itself is never stored
  created_at   timestamptz not null default now(),
  revoked_at   timestamptz,
  last_used_at timestamptz
);

create table if not exists research.expert (
  id                 bigint generated always as identity primary key,
  full_name          text,
  title              text,
  current_company    text,
  background         text check (length(background) <= 1500),
  linkedin_url       text,
  linkedin_key       text unique,              -- research.norm_linkedin(linkedin_url)
  platform           text check (platform in ('alphasense', 'alphasights', 'other')),
  platform_expert_id text,
  name_key           text,
  first_seen         date not null default current_date,
  last_seen          date not null default current_date,
  archived_at        timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create unique index if not exists expert_platform_id_uq on research.expert (platform, platform_expert_id)
  where platform_expert_id is not null;

create table if not exists research.source_doc (
  id                bigint generated always as identity primary key,
  platform          text not null check (platform in ('alphasense', 'alphasights', 'other')),
  external_id       text not null check (length(external_id) between 1 and 200),
  url               text not null check (url ~ '^https://'),
  title             text not null check (length(title) between 3 and 400),
  published_on      date check (published_on between '2000-01-01' and current_date + 1),
  call_date         date check (call_date between '2000-01-01' and current_date + 1),
  expert_id         bigint references research.expert(id),
  expert_title      text,                       -- as the transcript describes them
  expert_company    text,
  expert_background text check (length(expert_background) <= 1500),
  summary           text check (length(summary) <= 2000),  -- Grokbot's own words, never transcript text
  reviewed_at       timestamptz not null default now(),
  archived_at       timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (platform, external_id)
);

create table if not exists research.source_theme (
  source_doc_id bigint not null references research.source_doc(id),
  theme_id      bigint not null references research.theme(id),
  primary key (source_doc_id, theme_id)
);

create table if not exists research.company (
  id          bigint generated always as identity primary key,
  name        text not null check (length(name) between 1 and 200),
  name_key    text not null,
  domain      text unique check (domain is null or domain ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$'),
  description text check (length(description) <= 1000),
  status      text not null default 'candidate' check (status in ('candidate', 'watch', 'not_relevant', 'merged')),
  needs_review boolean not null default false,  -- no domain, or looks like an existing company
  merged_into bigint references research.company(id),
  first_seen  date not null default current_date,
  last_seen   date not null default current_date,
  archived_at timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
-- Without a domain, the name is the key (one undecided "Acme" at a time).
create unique index if not exists company_name_no_domain_uq on research.company (name_key)
  where domain is null and merged_into is null;
create index if not exists company_name_trgm on research.company using gin (name_key gin_trgm_ops);

create table if not exists research.company_alias (
  company_id bigint not null references research.company(id),
  alias_key  text not null unique,
  primary key (company_id, alias_key)
);

-- Possible duplicates for Calvin to merge or dismiss. Nothing merges automatically.
create table if not exists research.company_dup_candidate (
  company_id  bigint not null references research.company(id),
  other_id    bigint not null references research.company(id),
  score       real not null,
  resolved_at timestamptz,
  resolution  text check (resolution in ('merged', 'distinct')),
  created_at  timestamptz not null default now(),
  primary key (company_id, other_id),
  check (company_id <> other_id)
);

create table if not exists research.company_theme (
  company_id bigint not null references research.company(id),
  theme_id   bigint not null references research.theme(id),
  primary key (company_id, theme_id)
);

create table if not exists research.evidence (
  id            bigint generated always as identity primary key,
  source_doc_id bigint not null references research.source_doc(id),
  company_id    bigint references research.company(id),
  theme_id      bigint references research.theme(id),
  kind          text not null check (kind in ('customer_feedback', 'adoption_signal', 'competitive_position',
                  'business_outcome', 'pain_point', 'workflow_gap', 'technology_trend', 'investment_signal', 'other')),
  company_role  text check (company_role in ('vendor', 'customer', 'competitor', 'incumbent', 'partner', 'other')),
  claim         text not null check (length(claim) between 15 and 600),  -- paraphrase, one fact
  sentiment     text check (sentiment in ('positive', 'mixed', 'negative', 'neutral')),
  quality       text not null check (quality in ('A', 'B', 'C')),
  speaker_role  text check (speaker_role in ('customer', 'former_employee', 'competitor', 'partner', 'industry_expert', 'other')),
  outcome       text check (length(outcome) <= 400),  -- reported business result, if any
  location      text check (length(location) <= 120), -- where in the transcript, e.g. "Q4" or "~minute 22"
  fingerprint   text not null unique,
  archived_at   timestamptz,
  created_at    timestamptz not null default now(),
  check (company_id is not null or theme_id is not null)
);
create index if not exists evidence_company on research.evidence (company_id);
create index if not exists evidence_source on research.evidence (source_doc_id);

create table if not exists research.insight (
  id            bigint generated always as identity primary key,
  theme_id      bigint not null references research.theme(id),
  kind          text not null check (kind in ('pain_point', 'underserved_workflow', 'adoption_trend', 'hypothesis')),
  statement     text not null check (length(statement) between 15 and 500),
  statement_key text not null,
  status        text not null default 'hypothesis' check (status in ('hypothesis', 'supported', 'retired')),
  first_seen    date not null default current_date,
  last_seen     date not null default current_date,
  archived_at   timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (theme_id, statement_key)
);

create table if not exists research.insight_evidence (
  insight_id  bigint not null references research.insight(id),
  evidence_id bigint not null references research.evidence(id),
  primary key (insight_id, evidence_id)
);

create table if not exists research.expert_link (
  id            bigint generated always as identity primary key,
  expert_id     bigint not null references research.expert(id),
  company_id    bigint references research.company(id),
  theme_id      bigint references research.theme(id),
  relevance     text check (length(relevance) <= 500),
  source_doc_id bigint references research.source_doc(id),
  created_at    timestamptz not null default now(),
  unique nulls not distinct (expert_id, company_id, theme_id),
  check (company_id is not null or theme_id is not null)
);

create table if not exists research.search_run (
  id             bigint generated always as identity primary key,
  run_key        text not null unique check (length(run_key) between 6 and 120),
  platform       text not null check (platform in ('alphasense', 'alphasights', 'other')),
  theme_id       bigint references research.theme(id),
  query          text check (length(query) <= 500),
  started_at     timestamptz not null default now(),
  finished_at    timestamptz,
  status         text not null default 'running' check (status in ('running', 'done', 'partial', 'failed')),
  results_seen   int,
  notes          text check (length(notes) <= 2000),
  key_id         bigint references research.ingest_key(id),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create table if not exists research.run_item (
  id            bigint generated always as identity primary key,
  search_run_id bigint not null references research.search_run(id),
  platform      text not null check (platform in ('alphasense', 'alphasights', 'other')),
  external_id   text not null,
  title         text,
  url           text,
  outcome       text not null check (outcome in ('reviewed', 'skipped_seen', 'skipped_irrelevant', 'failed', 'outstanding')),
  notes         text check (length(notes) <= 500),
  source_doc_id bigint references research.source_doc(id),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (search_run_id, platform, external_id)
);

create table if not exists research.inbox (
  id              bigint generated always as identity primary key,
  key_id          bigint references research.ingest_key(id),
  idempotency_key text not null unique,
  kind            text not null,
  payload         jsonb not null,
  status          text not null default 'pending' check (status in ('pending', 'accepted', 'rejected')),
  error           text,
  result          jsonb,
  received_at     timestamptz not null default now(),
  processed_at    timestamptz
);
create index if not exists inbox_status on research.inbox (status, received_at desc);

create table if not exists research.audit_log (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  actor      text,
  table_name text not null,
  row_pk     text,
  op         text not null,
  before     jsonb,
  after      jsonb
);
create index if not exists audit_log_table_at on research.audit_log (table_name, at desc);

-- ------------------------------------------------------------------ triggers

create or replace function research.audit() returns trigger language plpgsql as $$
declare j jsonb := to_jsonb(coalesce(new, old));
begin
  insert into research.audit_log (actor, table_name, row_pk, op, before, after)
  values (coalesce(current_setting('research.actor', true), current_user), tg_table_name,
          coalesce(j->>'id', j::text), tg_op,
          case when tg_op <> 'INSERT' then to_jsonb(old) end,
          case when tg_op <> 'DELETE' then to_jsonb(new) end);
  return coalesce(new, old);
end $$;

do $$
declare t text;
begin
  foreach t in array array['theme', 'expert', 'source_doc', 'source_theme', 'company', 'company_alias',
    'company_theme', 'evidence', 'insight', 'insight_evidence', 'expert_link', 'search_run', 'run_item',
    'company_dup_candidate', 'ingest_key']
  loop
    execute format('drop trigger if exists %I_audit on research.%I', t, t);
    execute format('create trigger %I_audit after insert or update or delete on research.%I
                    for each row execute function research.audit()', t, t);
  end loop;
  foreach t in array array['theme', 'expert', 'source_doc', 'company', 'insight', 'search_run', 'run_item']
  loop
    execute format('drop trigger if exists %I_touch on research.%I', t, t);
    execute format('create trigger %I_touch before update on research.%I
                    for each row execute function research.touch()', t, t);
  end loop;
end $$;

-- Nothing in research is ever hard-deleted through the app; archive instead.
create or replace function research.no_delete() returns trigger language plpgsql as $$
begin
  if coalesce(current_setting('research.allow_delete', true), '') <> 'yes' then
    raise exception 'research.%: rows are archived, not deleted', tg_table_name;
  end if;
  return old;
end $$;
do $$
declare t text;
begin
  foreach t in array array['source_doc', 'company', 'evidence', 'insight', 'expert', 'search_run', 'audit_log']
  loop
    execute format('drop trigger if exists %I_no_delete on research.%I', t, t);
    execute format('create trigger %I_no_delete before delete on research.%I
                    for each row execute function research.no_delete()', t, t);
  end loop;
end $$;

-- Row level security on, with no policies: only the definer functions below (and
-- Calvin's own postgres login) can touch these tables.
do $$
declare r record;
begin
  for r in select tablename from pg_tables where schemaname = 'research' loop
    execute format('alter table research.%I enable row level security', r.tablename);
  end loop;
end $$;
