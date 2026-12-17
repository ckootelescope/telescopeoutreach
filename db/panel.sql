-- Telescope OS side panel (web/app/panel). One row per known domain, so the
-- panel can look a company up by whatever site the browser tab is on
-- (decimal.app and getdecimal.ai both resolve to the same company).
--
-- Columns cover everything the panel's Outreach summary shows: the latest
-- sequence and its steps, whether the company ever wrote back, the last mail
-- in each direction, and the latest prior-contact check. The page only renders.

create or replace view v_panel_company as
with domains as (
  select lower(domain) as domain, company_id from company_domain
  union
  select lower(primary_domain), id from company
),
latest_seq as (
  select distinct on (q.company_id) q.*
    from sequence q
   order by q.company_id, q.round desc, q.id desc
),
mail as (
  select company_id,
         max(sent_at) filter (where direction = 'in')  as last_in,
         max(sent_at) filter (where direction = 'out') as last_out,
         count(*)     filter (where direction = 'in')  as inbound_count
    from email_event
   group by company_id
),
last_reply as (
  select distinct on (company_id) company_id, sent_at, sender_email, subject, snippet
    from email_event
   where direction = 'in'
   order by company_id, sent_at desc
),
latest_check as (
  select distinct on (company_id) company_id, verdict, source, detail, checked_on
    from prior_check
   order by company_id, checked_on desc, id desc
)
select d.domain,
       c.id                as company_id,
       c.name              as company,
       c.primary_domain,
       c.status            as company_status,
       (select count(*) from sequence q2 where q2.company_id = c.id) as sequences,
       q.id                as sequence_id,
       q.round,
       q.kind,
       q.subject,
       q.status            as sequence_status,
       q.started_on,
       q.ended_on,
       ct.name             as founder,
       ct.email            as founder_email,
       ct.linkedin         as founder_linkedin,
       coalesce((
         select jsonb_agg(jsonb_build_object(
                  'step_no', s.step_no, 'due_date', s.due_date, 'status', s.status,
                  'sent_at', s.sent_at, 'drafted_at', s.drafted_at,
                  'thread_id', s.thread_id, 'draft_id', s.draft_id,
                  'body', case when s.status = 'sent' then left(s.body_html, 6000) end)
                order by s.step_no)
           from step s where s.sequence_id = q.id), '[]'::jsonb) as steps,
       coalesce(m.inbound_count, 0) > 0 as replied,
       m.last_in,
       m.last_out,
       pc.verdict          as prior_verdict,
       pc.source           as prior_source,
       pc.detail           as prior_detail,
       pc.checked_on       as prior_checked_on,
       lr.sent_at          as last_reply_at,
       lr.sender_email     as last_reply_from,
       lr.subject          as last_reply_subject,
       lr.snippet          as last_reply_snippet
  from domains d
  join company c          on c.id = d.company_id
  left join latest_seq q  on q.company_id = c.id
  left join contact ct    on ct.id = q.contact_id
  left join mail m        on m.company_id = c.id
  left join latest_check pc on pc.company_id = c.id
  left join last_reply lr   on lr.company_id = c.id;
