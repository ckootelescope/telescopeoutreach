-- =============================================================================
-- research ingest: the only write path into the research schema (db/research.sql).
--
--   public.research_submit(key, payload)  -> research.submit   (writes)
--   public.research_lookup(key, request)  -> research.lookup   (reads, research only)
--
-- Both are EXECUTE for service_role only, so they are reachable solely through the
-- app's /api/research routes, which pass Grokbot's ingest key through. The key is
-- checked here, against its sha256 in research.ingest_key, so even the app cannot
-- write research rows without a valid, unrevoked key.
--
-- Payload contract: docs/grokbot/README.md. Idempotent: safe to re-run this file.
-- =============================================================================

-- ------------------------------------------------------------------ keys, themes

create or replace function research.check_key(p_key text) returns research.ingest_key
language plpgsql security definer set search_path = research, public, extensions as $$
declare k research.ingest_key;
begin
  select * into k from research.ingest_key
   where key_hash = encode(extensions.digest(coalesce(p_key, ''), 'sha256'), 'hex') and revoked_at is null;
  if k.id is null then raise exception 'invalid or revoked ingest key' using errcode = '28000'; end if;
  update research.ingest_key set last_used_at = now() where id = k.id;
  return k;
end $$;

-- For Calvin (postgres) only: returns the plaintext key once; only its hash is kept.
create or replace function research.issue_key(p_label text) returns text
language plpgsql security definer set search_path = research, public, extensions as $$
declare k text := 'rk_' || encode(extensions.gen_random_bytes(24), 'hex');
begin
  insert into research.ingest_key (label, key_hash) values (p_label, encode(extensions.digest(k, 'sha256'), 'hex'));
  return k;
end $$;

create or replace function research.theme_id(p_slug text) returns bigint
language plpgsql stable set search_path = research, public as $$
declare t bigint;
begin
  if p_slug is null or p_slug = '' then return null; end if;
  select id into t from research.theme where slug = lower(trim(p_slug)) and active;
  if t is null then
    raise exception 'unknown theme "%". Use one of: %', p_slug,
      (select string_agg(slug, ', ' order by slug) from research.theme where active);
  end if;
  return t;
end $$;

create or replace function research.txt(j jsonb, k text, maxlen int default null) returns text
language plpgsql immutable as $$
declare v text := nullif(trim(j->>k), '');
begin
  if v is not null and maxlen is not null and length(v) > maxlen then
    raise exception '"%" is % characters; the limit is %', k, length(v), maxlen;
  end if;
  return v;
end $$;

create or replace function research.dt(j jsonb, k text) returns date
language plpgsql immutable as $$
begin
  return nullif(trim(j->>k), '')::date;
exception when others then
  raise exception '"%" must be a date like 2026-12-17, got "%"', k, j->>k;
end $$;

-- ------------------------------------------------------------------ entities

create or replace function research.upsert_expert(e jsonb, p_platform text) returns bigint
language plpgsql set search_path = research, public as $$
declare
  lk  text := research.norm_linkedin(e->>'linkedin_url');
  pid text := research.txt(e, 'platform_expert_id', 200);
  nk  text := research.norm_text(e->>'full_name');
  ck  text := research.norm_text(coalesce(e->>'current_company', e->>'company'));
  x   bigint;
begin
  if e is null or jsonb_typeof(e) <> 'object' then return null; end if;
  if lk is not null and lk !~ '^linkedin\.com/in/[^/]+$' then
    raise exception 'linkedin_url must be a profile like https://www.linkedin.com/in/name, got "%"', e->>'linkedin_url';
  end if;
  if lk is not null then select id into x from research.expert where linkedin_key = lk; end if;
  if x is null and pid is not null then
    select id into x from research.expert where platform = p_platform and platform_expert_id = pid;
  end if;
  if x is null and nk is not null and ck is not null then
    select id into x from research.expert
     where name_key = nk and research.norm_text(current_company) = ck order by id limit 1;
  end if;
  -- Anonymous experts ("Former VP Ops, Tier 1 auto supplier") with no name, profile or id
  -- are recorded on the transcript only, not as a person to contact.
  if x is null and lk is null and pid is null and nk is null then return null; end if;

  if x is null then
    insert into research.expert (full_name, title, current_company, background, linkedin_url, linkedin_key,
                                 platform, platform_expert_id, name_key)
    values (research.txt(e, 'full_name', 200), research.txt(e, 'title', 300),
            research.txt(e, coalesce(case when e ? 'current_company' then 'current_company' end, 'company'), 300),
            research.txt(e, 'background', 1500), research.txt(e, 'linkedin_url', 400), lk,
            case when pid is not null then p_platform end, pid, nk)
    returning id into x;
  else
    update research.expert set
      full_name       = coalesce(research.txt(e, 'full_name', 200), full_name),
      title           = coalesce(research.txt(e, 'title', 300), title),
      current_company = coalesce(research.txt(e, 'current_company', 300), research.txt(e, 'company', 300), current_company),
      background      = coalesce(research.txt(e, 'background', 1500), background),
      linkedin_url    = coalesce(linkedin_url, research.txt(e, 'linkedin_url', 400)),
      linkedin_key    = coalesce(linkedin_key, lk),
      platform_expert_id = coalesce(platform_expert_id, pid),
      platform        = coalesce(platform, case when pid is not null then p_platform end),
      name_key        = coalesce(name_key, nk),
      last_seen       = current_date
    where id = x;
  end if;
  return x;
end $$;

-- Returns the company id. A domain is the identity; without one, the name is, and the row
-- is flagged for review. Look-alikes become duplicate candidates, never automatic merges.
create or replace function research.upsert_company(c jsonb) returns bigint
language plpgsql set search_path = research, public as $$
declare
  nm text := research.txt(c, 'name', 200);
  nk text := research.name_key(c->>'name');
  d  text := research.norm_domain(c->>'domain');
  x  bigint;
  orphan bigint;
begin
  if nk is null then raise exception 'every company needs a name'; end if;
  if d is not null and d !~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$' then
    raise exception 'company "%": "%" is not a domain', nm, c->>'domain';
  end if;
  if d is not null then
    select id into x from research.company where domain = d;
    if x is null then
      -- An earlier no-domain row with the same name gets the domain instead of a twin.
      select id into orphan from research.company where domain is null and name_key = nk and merged_into is null;
      if orphan is not null then
        update research.company set domain = d, needs_review = false where id = orphan;
        x := orphan;
      end if;
    end if;
  else
    select id into x from research.company
     where merged_into is null and (name_key = nk or id in (select company_id from research.company_alias where alias_key = nk))
     order by (domain is not null) desc, id limit 1;
  end if;

  if x is null then
    insert into research.company (name, name_key, domain, description, needs_review)
    values (nm, nk, d, research.txt(c, 'description', 1000), d is null)
    returning id into x;
    insert into research.company_dup_candidate (company_id, other_id, score)
    select x, o.id, similarity(o.name_key, nk)
      from research.company o
     where o.id <> x and o.merged_into is null and o.name_key % nk and similarity(o.name_key, nk) >= 0.55
     order by similarity(o.name_key, nk) desc limit 5
    on conflict do nothing;
    if found then update research.company set needs_review = true where id = x; end if;
  else
    -- Follow a merge to the surviving row.
    select coalesce(merged_into, id) into x from research.company where id = x;
    update research.company set
      description = coalesce(description, research.txt(c, 'description', 1000)),
      last_seen   = current_date
    where id = x;
  end if;
  insert into research.company_alias (company_id, alias_key) values (x, nk) on conflict do nothing;
  return x;
end $$;

-- ------------------------------------------------------------------ transcript

create or replace function research.ingest_transcript(p jsonb, k research.ingest_key) returns jsonb
language plpgsql set search_path = research, public, extensions as $$
declare
  s        jsonb := p->'source';
  plat     text  := lower(research.txt(p->'source', 'platform'));
  ext      text;
  doc      bigint;
  exp_id   bigint;
  themes   bigint[] := '{}';
  refs     jsonb := '{}'::jsonb;   -- company ref -> id
  ev_ids   bigint[] := '{}';
  item     jsonb;
  i        int;
  cid      bigint;
  tid      bigint;
  eid      bigint;
  iid      bigint;
  n_new    int := 0;
  n_dupe   int := 0;
  n_ins    int := 0;
  n_exp    int := 0;
  review   text[] := '{}';
  run      bigint;
begin
  if s is null or jsonb_typeof(s) <> 'object' then raise exception '"source" is required'; end if;
  if plat is null or plat not in ('alphasense', 'alphasights', 'other') then
    raise exception 'source.platform must be alphasense, alphasights or other';
  end if;
  ext := research.txt(s, 'external_id', 200);
  if ext is null then raise exception 'source.external_id is required (the platform''s own id for this transcript)'; end if;
  if research.txt(s, 'url', 1000) is null or s->>'url' !~ '^https://' then raise exception 'source.url must be an https link'; end if;
  if coalesce(jsonb_array_length(p->'companies'), 0) > 25 then raise exception 'at most 25 companies per transcript'; end if;
  if coalesce(jsonb_array_length(p->'evidence'), 0) > 60 then raise exception 'at most 60 evidence items per transcript'; end if;
  if coalesce(jsonb_array_length(p->'insights'), 0) > 20 then raise exception 'at most 20 insights per transcript'; end if;
  if coalesce(jsonb_array_length(p->'experts'), 0) > 20 then raise exception 'at most 20 experts per transcript'; end if;
  if s ? 'text' or s ? 'transcript' or p ? 'transcript' then
    raise exception 'do not send transcript text; send findings in your own words';
  end if;

  -- themes on the transcript (at least one)
  for item in select * from jsonb_array_elements(coalesce(s->'themes', '[]'::jsonb)) loop
    themes := themes || research.theme_id(item #>> '{}');
  end loop;
  if cardinality(themes) = 0 then raise exception 'source.themes needs at least one theme slug'; end if;

  exp_id := research.upsert_expert(s->'expert', plat);

  insert into research.source_doc as d (platform, external_id, url, title, published_on, call_date, expert_id,
                                        expert_title, expert_company, expert_background, summary)
  values (plat, ext, s->>'url', research.txt(s, 'title', 400), research.dt(s, 'published_on'), research.dt(s, 'call_date'),
          exp_id, research.txt(s->'expert', 'title', 300),
          coalesce(research.txt(s->'expert', 'current_company', 300), research.txt(s->'expert', 'company', 300)),
          research.txt(s->'expert', 'background', 1500), research.txt(s, 'summary', 2000))
  on conflict (platform, external_id) do update set
    url = excluded.url, title = excluded.title,
    published_on = coalesce(excluded.published_on, d.published_on), call_date = coalesce(excluded.call_date, d.call_date),
    expert_id = coalesce(excluded.expert_id, d.expert_id), expert_title = coalesce(excluded.expert_title, d.expert_title),
    expert_company = coalesce(excluded.expert_company, d.expert_company),
    expert_background = coalesce(excluded.expert_background, d.expert_background),
    summary = coalesce(excluded.summary, d.summary), reviewed_at = now(), archived_at = null
  returning id into doc;

  insert into research.source_theme (source_doc_id, theme_id) select doc, unnest(themes) on conflict do nothing;

  -- companies, by the payload's own "ref"
  for item in select * from jsonb_array_elements(coalesce(p->'companies', '[]'::jsonb)) loop
    if research.txt(item, 'ref', 60) is null then raise exception 'every company needs a "ref" (e.g. "c1")'; end if;
    if refs ? (item->>'ref') then raise exception 'company ref "%" is used twice', item->>'ref'; end if;
    cid := research.upsert_company(item);
    refs := refs || jsonb_build_object(item->>'ref', cid);
    if item ? 'themes' then
      insert into research.company_theme select cid, research.theme_id(t) from jsonb_array_elements_text(item->'themes') t
      on conflict do nothing;
    else
      insert into research.company_theme select cid, unnest(themes) on conflict do nothing;
    end if;
    if (select needs_review from research.company where id = cid) then review := review || (item->>'name'); end if;
  end loop;

  -- evidence, in payload order (insights point at it by index)
  i := 0;
  for item in select * from jsonb_array_elements(coalesce(p->'evidence', '[]'::jsonb)) loop
    cid := null;
    if research.txt(item, 'company') is not null then
      if not refs ? (item->>'company') then raise exception 'evidence[%] names company "%", which is not in "companies"', i, item->>'company'; end if;
      cid := (refs->>(item->>'company'))::bigint;
    end if;
    tid := coalesce(research.theme_id(item->>'theme'), case when cid is null then themes[1] end);
    if research.txt(item, 'claim', 600) is null then raise exception 'evidence[%] needs a "claim"', i; end if;
    if research.txt(item, 'kind') is null then raise exception 'evidence[%] needs a "kind"', i; end if;
    if research.txt(item, 'quality') is null then raise exception 'evidence[%] needs a "quality" (A, B or C)', i; end if;
    insert into research.evidence (source_doc_id, company_id, theme_id, kind, company_role, claim, sentiment, quality,
                                   speaker_role, outcome, location, fingerprint)
    values (doc, cid, tid, item->>'kind', research.txt(item, 'company_role'), item->>'claim', research.txt(item, 'sentiment'),
            item->>'quality', research.txt(item, 'speaker_role'), research.txt(item, 'outcome', 400),
            research.txt(item, 'location', 120),
            md5(doc || ':' || coalesce(cid, 0) || ':' || coalesce(item->>'kind', '') || ':' || research.norm_text(item->>'claim')))
    on conflict (fingerprint) do nothing
    returning id into eid;
    if eid is null then
      select id into eid from research.evidence
       where fingerprint = md5(doc || ':' || coalesce(cid, 0) || ':' || coalesce(item->>'kind', '') || ':' || research.norm_text(item->>'claim'));
      n_dupe := n_dupe + 1;
    else
      n_new := n_new + 1;
    end if;
    ev_ids := ev_ids || eid;
    i := i + 1;
  end loop;

  -- insights, linked to evidence by index
  for item in select * from jsonb_array_elements(coalesce(p->'insights', '[]'::jsonb)) loop
    tid := research.theme_id(coalesce(item->>'theme', (select slug from research.theme where id = themes[1])));
    if research.txt(item, 'statement', 500) is null then raise exception 'every insight needs a "statement"'; end if;
    insert into research.insight as n (theme_id, kind, statement, statement_key)
    values (tid, item->>'kind', item->>'statement', research.norm_text(item->>'statement'))
    on conflict (theme_id, statement_key) do update set last_seen = current_date, archived_at = null
    returning id into iid;
    for i in select (x #>> '{}')::int from jsonb_array_elements(coalesce(item->'evidence', '[]'::jsonb)) x loop
      if i < 0 or i >= cardinality(ev_ids) then raise exception 'insight evidence index % is out of range (0 to %)', i, cardinality(ev_ids) - 1; end if;
      insert into research.insight_evidence values (iid, ev_ids[i + 1]) on conflict do nothing;
    end loop;
    -- Three independent transcripts behind a hypothesis make it "supported".
    update research.insight set status = 'supported'
     where id = iid and status = 'hypothesis'
       and (select count(distinct e.source_doc_id) from research.insight_evidence ie
              join research.evidence e on e.id = ie.evidence_id where ie.insight_id = iid) >= 3;
    n_ins := n_ins + 1;
  end loop;

  -- experts worth contacting, and the transcript's own expert
  for item in select * from jsonb_array_elements(coalesce(p->'experts', '[]'::jsonb)) loop
    eid := research.upsert_expert(item, plat);
    if eid is null then raise exception 'expert "%" needs a linkedin_url, a platform_expert_id or a full_name', coalesce(item->>'title', '?'); end if;
    n_exp := n_exp + 1;
    for cid in select (refs->>r)::bigint from jsonb_array_elements_text(coalesce(item->'companies', '[]'::jsonb)) r loop
      if cid is null then raise exception 'expert "%" names a company ref that is not in "companies"', item->>'full_name'; end if;
      insert into research.expert_link as l (expert_id, company_id, relevance, source_doc_id)
      values (eid, cid, research.txt(item, 'relevance', 500), doc)
      on conflict (expert_id, company_id, theme_id) do update set relevance = coalesce(excluded.relevance, l.relevance);
    end loop;
    for tid in select research.theme_id(t) from jsonb_array_elements_text(coalesce(item->'themes', to_jsonb(array[]::text[]))) t loop
      insert into research.expert_link as l (expert_id, theme_id, relevance, source_doc_id)
      values (eid, tid, research.txt(item, 'relevance', 500), doc)
      on conflict (expert_id, company_id, theme_id) do update set relevance = coalesce(excluded.relevance, l.relevance);
    end loop;
  end loop;
  if exp_id is not null then
    insert into research.expert_link (expert_id, theme_id, relevance, source_doc_id)
    select exp_id, unnest(themes), 'Expert on a reviewed transcript', doc on conflict do nothing;
  end if;

  -- record it against the search run, if one is named
  if research.txt(p, 'run_key') is not null then
    select id into run from research.search_run where run_key = p->>'run_key';
    if run is null then raise exception 'run_key "%" is unknown. Start the run first (type "run")', p->>'run_key'; end if;
    insert into research.run_item as r (search_run_id, platform, external_id, title, url, outcome, source_doc_id)
    values (run, plat, ext, s->>'title', s->>'url', 'reviewed', doc)
    on conflict (search_run_id, platform, external_id) do update set outcome = 'reviewed', source_doc_id = doc;
  end if;

  return jsonb_build_object('source_doc_id', doc, 'companies', refs, 'evidence_added', n_new,
    'evidence_already_known', n_dupe, 'insights', n_ins, 'experts', n_exp, 'companies_needing_review', to_jsonb(review));
end $$;

-- ------------------------------------------------------------------ search runs

create or replace function research.ingest_run(p jsonb, k research.ingest_key) returns jsonb
language plpgsql set search_path = research, public as $$
declare
  plat text := lower(research.txt(p, 'platform'));
  run  bigint;
  item jsonb;
  n    int := 0;
begin
  if research.txt(p, 'run_key', 120) is null or length(p->>'run_key') < 6 then
    raise exception 'run_key is required (6+ characters, e.g. "2026-12-17-alphasense-warehouse-automation")';
  end if;
  if plat is null or plat not in ('alphasense', 'alphasights', 'other') then
    raise exception 'platform must be alphasense, alphasights or other';
  end if;
  if coalesce(p->>'status', 'running') not in ('running', 'done', 'partial', 'failed') then
    raise exception 'status must be running, done, partial or failed';
  end if;
  if coalesce(jsonb_array_length(p->'items'), 0) > 200 then raise exception 'at most 200 items per run update'; end if;

  insert into research.search_run as r (run_key, platform, theme_id, query, started_at, finished_at, status,
                                        results_seen, notes, key_id)
  values (p->>'run_key', plat, research.theme_id(p->>'theme'), research.txt(p, 'query', 500),
          coalesce(nullif(p->>'started_at', '')::timestamptz, now()), nullif(p->>'finished_at', '')::timestamptz,
          coalesce(p->>'status', 'running'), nullif(p->>'results_seen', '')::int, research.txt(p, 'notes', 2000), k.id)
  on conflict (run_key) do update set
    theme_id = coalesce(excluded.theme_id, r.theme_id), query = coalesce(excluded.query, r.query),
    finished_at = coalesce(excluded.finished_at, r.finished_at,
                           case when excluded.status in ('done', 'partial', 'failed') then now() end),
    status = excluded.status, results_seen = coalesce(excluded.results_seen, r.results_seen),
    notes = coalesce(excluded.notes, r.notes)
  returning id into run;

  for item in select * from jsonb_array_elements(coalesce(p->'items', '[]'::jsonb)) loop
    if research.txt(item, 'external_id', 200) is null then raise exception 'every run item needs an external_id'; end if;
    insert into research.run_item as ri (search_run_id, platform, external_id, title, url, outcome, notes)
    values (run, plat, item->>'external_id', research.txt(item, 'title', 400), research.txt(item, 'url', 1000),
            item->>'outcome', research.txt(item, 'notes', 500))
    on conflict (search_run_id, platform, external_id) do update set
      -- a reviewed transcript stays reviewed
      outcome = case when ri.outcome = 'reviewed' then 'reviewed' else excluded.outcome end,
      title = coalesce(excluded.title, ri.title), url = coalesce(excluded.url, ri.url),
      notes = coalesce(excluded.notes, ri.notes);
    n := n + 1;
  end loop;
  return jsonb_build_object('search_run_id', run, 'items', n);
end $$;

-- ------------------------------------------------------------------ themes

-- Grokbot registers its own themes (it already has Calvin's eight). Upsert by slug; a
-- theme can be renamed or re-described but never removed through the door, and the
-- active list is capped so it cannot sprawl.
create or replace function research.ingest_theme(p jsonb, k research.ingest_key) returns jsonb
language plpgsql set search_path = research, public as $$
declare item jsonb; n int := 0;
begin
  if jsonb_typeof(p->'themes') <> 'array' or jsonb_array_length(p->'themes') = 0 then
    raise exception '"themes" must be a non-empty array of {slug, name, description}';
  end if;
  for item in select * from jsonb_array_elements(p->'themes') loop
    if research.txt(item, 'slug', 60) is null or research.txt(item, 'name', 120) is null then
      raise exception 'every theme needs a slug (lowercase-with-hyphens) and a name';
    end if;
    insert into research.theme as t (slug, name, description)
    values (lower(item->>'slug'), item->>'name', research.txt(item, 'description', 1000))
    on conflict (slug) do update set name = excluded.name,
      description = coalesce(excluded.description, t.description), active = true;
    n := n + 1;
  end loop;
  if (select count(*) from research.theme where active) > 12 then
    raise exception 'more than 12 active themes; ask Calvin before adding more';
  end if;
  return jsonb_build_object('themes', n,
    'active', (select jsonb_agg(slug order by slug) from research.theme where active));
end $$;

-- ------------------------------------------------------------------ the door

create or replace function research.submit(p_key text, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = research, public, extensions as $$
declare
  k     research.ingest_key := research.check_key(p_key);
  kind  text := p_payload->>'type';
  idem  text;
  ib    research.inbox;
  res   jsonb;
begin
  if jsonb_typeof(p_payload) <> 'object' then raise exception 'payload must be a JSON object'; end if;
  if kind is null or kind not in ('transcript', 'run', 'theme') then raise exception '"type" must be "transcript", "run" or "theme"'; end if;
  if octet_length(p_payload::text) > 200000 then raise exception 'payload is over 200 KB'; end if;
  idem := coalesce(nullif(p_payload->>'idempotency_key', ''),
                   encode(extensions.digest((p_payload - 'idempotency_key')::text, 'sha256'), 'hex'));

  select * into ib from research.inbox where idempotency_key = idem;
  if ib.id is not null and ib.status = 'accepted' then
    return jsonb_build_object('status', 'already_received', 'inbox_id', ib.id, 'result', ib.result);
  end if;
  if ib.id is null then
    insert into research.inbox (key_id, idempotency_key, kind, payload) values (k.id, idem, kind, p_payload) returning * into ib;
  else
    -- A previously rejected submission, sent again (presumably fixed): try once more.
    update research.inbox set payload = p_payload, status = 'pending', error = null, received_at = now() where id = ib.id;
  end if;

  perform set_config('research.actor', 'key:' || k.label, true);
  begin
    res := case kind when 'transcript' then research.ingest_transcript(p_payload, k)
                     when 'theme' then research.ingest_theme(p_payload, k)
                     else research.ingest_run(p_payload, k) end;
    update research.inbox set status = 'accepted', result = res, error = null, processed_at = now() where id = ib.id;
    return jsonb_build_object('status', 'accepted', 'inbox_id', ib.id, 'result', res);
  exception when others then
    -- Everything the payload wrote so far is rolled back; the inbox row keeps the reason.
    update research.inbox set status = 'rejected', error = sqlerrm, processed_at = now() where id = ib.id;
    return jsonb_build_object('status', 'rejected', 'inbox_id', ib.id, 'error', sqlerrm);
  end;
end $$;

-- Read-only answers Grokbot needs to plan a session. Never returns anything outside research.
create or replace function research.lookup(p_key text, p_req jsonb) returns jsonb
language plpgsql security definer set search_path = research, public, extensions as $$
declare
  k   research.ingest_key := research.check_key(p_key);
  out jsonb := '{}'::jsonb;
  plat text := lower(p_req->>'platform');
begin
  out := out || jsonb_build_object('themes', (
    select coalesce(jsonb_agg(jsonb_build_object('slug', slug, 'name', name, 'description', description) order by slug), '[]')
      from research.theme where active));

  if p_req ? 'seen' then
    out := out || jsonb_build_object('seen', (
      select coalesce(jsonb_agg(jsonb_build_object('external_id', d.external_id, 'reviewed_at', d.reviewed_at,
               'evidence', (select count(*) from research.evidence e where e.source_doc_id = d.id))), '[]')
        from research.source_doc d
       where d.platform = plat and d.external_id in (select jsonb_array_elements_text(p_req->'seen'))));
  end if;

  out := out || jsonb_build_object('outstanding', (
    select coalesce(jsonb_agg(x), '[]') from (
      select jsonb_build_object('platform', ri.platform, 'external_id', ri.external_id, 'title', ri.title, 'url', ri.url,
               'outcome', ri.outcome, 'notes', ri.notes, 'run_key', r.run_key, 'since', ri.created_at) x
        from research.run_item ri join research.search_run r on r.id = ri.search_run_id
       where ri.outcome in ('outstanding', 'failed')
         and not exists (select 1 from research.source_doc d where d.platform = ri.platform and d.external_id = ri.external_id)
       order by ri.created_at limit 50) q));

  out := out || jsonb_build_object('recent_runs', (
    select coalesce(jsonb_agg(x), '[]') from (
      select jsonb_build_object('run_key', r.run_key, 'platform', r.platform, 'theme', t.slug, 'query', r.query,
               'status', r.status, 'started_at', r.started_at, 'finished_at', r.finished_at,
               'reviewed', (select count(*) from research.run_item ri where ri.search_run_id = r.id and ri.outcome = 'reviewed')) x
        from research.search_run r left join research.theme t on t.id = r.theme_id
       order by r.started_at desc limit 15) q));

  out := out || jsonb_build_object('my_rejected', (
    select coalesce(jsonb_agg(x), '[]') from (
      select jsonb_build_object('inbox_id', id, 'kind', kind, 'error', error, 'at', processed_at,
               'external_id', payload #>> '{source,external_id}', 'run_key', payload->>'run_key') x
        from research.inbox where key_id = k.id and status = 'rejected'
       order by processed_at desc limit 10) q));

  -- Companies already known in a theme, so findings land on the same names.
  if p_req ? 'theme' then
    out := out || jsonb_build_object('known_companies', (
      select coalesce(jsonb_agg(x), '[]') from (
        select jsonb_build_object('name', c.name, 'domain', c.domain,
                 'evidence', (select count(*) from research.evidence e where e.company_id = c.id)) x
          from research.company c join research.company_theme ct on ct.company_id = c.id
         where ct.theme_id = research.theme_id(p_req->>'theme') and c.merged_into is null and c.archived_at is null
         order by c.last_seen desc limit 100) q));
  end if;
  return out;
end $$;

-- ------------------------------------------------------------------ exposure

-- Thin wrappers in public so the app reaches them through PostgREST without exposing the
-- research schema itself. service_role only: anon and logged-in API users cannot call them.
create or replace function public.research_submit(p_key text, p_payload jsonb) returns jsonb
language sql security definer set search_path = research, public as $$ select research.submit(p_key, p_payload) $$;
create or replace function public.research_lookup(p_key text, p_req jsonb) returns jsonb
language sql security definer set search_path = research, public as $$ select research.lookup(p_key, p_req) $$;

revoke all on all functions in schema research from public, anon, authenticated;
revoke all on function public.research_submit(text, jsonb) from public, anon, authenticated;
revoke all on function public.research_lookup(text, jsonb) from public, anon, authenticated;
grant execute on function public.research_submit(text, jsonb) to service_role;
grant execute on function public.research_lookup(text, jsonb) to service_role;
-- New functions in public are executable by everyone by default; keep research_* closed.
alter default privileges in schema research revoke execute on functions from public;

-- A database role for any future direct integration: the two door functions, nothing else.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'research_ingest') then
    create role research_ingest nologin;
  end if;
end $$;
grant usage on schema research to research_ingest;
grant execute on function research.submit(text, jsonb), research.lookup(text, jsonb) to research_ingest;
