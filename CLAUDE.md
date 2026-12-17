# Telescope Outreach System

## Where The Tracker Lives

**"The tracker" means the Supabase Postgres database and the Vercel app built on it.**
When Calvin says **"update"**, **"refresh"**, or **"the tracker"**, that is what he means,
in every session, with no exceptions. He never means the Google Sheets analytics tracker.
Sheets are read as source data only. The one exception is the side panel's Start outreach,
which adds each drafted company as a row in the Pipeline block of the Physical Economy tab
(see "Side panel rules").

The app is **Telescope OS**: Dashboard, Week, Hard to Crack, Investors, Outreach.

**The Dashboard tab is a command center with exactly three sections**: call prep, the
Break-In queue, and HTC escalations, in that order. They are written by the three scheduled
tasks in "What Runs Where" into `os_daily_feed` (one row per kind per day, `db/os11.sql`);
the page renders `v_os_feed_latest`. Calvin's Touched / Skip / Posted marks live in
`os_feed_action` so a re-run never wipes them. Those tasks no longer post to Slack.
Do not add other sections to the Dashboard; week and meeting views live on the Week tab.

- Connection string: `SUPABASE_DB_URL` in `.env`. Check it with `node scripts/db.js`.
- Schema: `db/schema.sql`. Tables are `company`, `company_domain`, `contact`, `sequence`,
  `step`, `email_event`, `prior_check`. Reporting views are `dash_*`, `an_*`, and `v_*`
  (defined in `db/views.sql`, `db/dashboard.sql`, `db/analytics.sql`).
- Console: Next.js app in `web/`, deployed on Vercel with root directory `web`. It reads
  through views and writes through server actions in `web/app/actions.ts`; `api/week/chat`
  is an LLM planner with a deliberately bounded tool surface. It is not read-only.
  Its queries live in the database as views, so the app stays a rendering layer.
- Dates are stored at 07:00Z, which is midnight Pacific. Measure "today" in Pacific.

`followups.json` is **not** the tracker. It is a secondary mirror that the scheduled
routine reads from the remote copy. The scripts below write Supabase and `followups.json`
together so the two cannot drift. Always push `followups.json` after a script changes it.

### Never hand-write SQL for routine work

Use the repo's scripts. Every one is report-only by default and takes `--apply`. Run the
report first, read it, then apply.

| Task | Command |
|---|---|
| Connectivity + table list | `node scripts/db.js` |
| Mark steps sent (reconciled from Gmail) | `node scripts/mark_sent.js [--apply]` |
| Record replies, stop cadences for repliers | `node scripts/sync_replies.js [--apply]` |
| Open a Round 1 cadence whose opener already went out | `node scripts/new_cadence.js <file.json> [--apply]` |
| Kill every live cadence for a company | `node scripts/cancel_sequence.js <domain> "<reason>" [--apply]` |
| Sweep observed mail into `email_event` | `node scripts/mail_sweep.js` |

`mark_sent.js` decides "sent" from the mailbox, not from whether a draft was created, so a
step Calvin sent by hand still reconciles. `sync_replies.js` correctly ignores
out-of-office auto-replies; do not treat an OOO bounce as a reply.

## Route First

There is one cold-email sequence, Round 1. **Round 2 (restart) was removed on 2026-12-15.**
Always check `followups.json` and the tracker for the domain first, then route:

| State of the company | What to do |
|---|---|
| No prior outreach anywhere | Round 1, `/outreach <url>` |
| Cadence live right now (`pending` entries) | Report the next send date, stop |
| Prior cadence finished with no reply | Stop and tell Calvin. There is no automated restart. Ongoing touchpoints for these companies are handled outside this repo. |
| Founder ever replied | Stop. Never re-cold-email a responder. |

The worst failure in this system is sending a first-contact opener to a founder who has already
had a full cadence. If Calvin's phrasing and the data disagree, **say so and ask.**

## Owner Gate

Before any Round 1 draft, check the **Owner** column (H) in the CG + CK Master Pipeline sheet.
The gate only stops companies **someone else owns**: `CG` companies belong to Chris and get no
direct note from Calvin unless he says otherwise for that company, and any other owner is skipped.
`CK`, a blank owner, or a company **not in the sheet at all** is Calvin's to draft (2026-12-16:
a company does not need to be in the sheet to get outreach). Note "not in the pipeline sheet" in
the output so Calvin can add it. Full table in `.claude/commands/outreach.md`.

## What You Do

When Calvin says "outreach to [URL]" or "reach out to [company]", YOU handle everything end-to-end. Calvin provides ONLY a company URL. You do the rest. DO NOT ask Calvin to provide contact details, email bodies, JSON, thread IDs, or any other data. You find and generate ALL of that yourself.

## MCP Servers

- **Harmonic** — company data, founder info, funding, headcount
- **Apollo.io** — founder email enrichment (apollo_people_match with first_name, last_name, domain)
- **Affinity** — CRM, check for prior Telescope interactions
- **Superhuman Mail** — create email drafts (create_or_update_draft, type "new", body as HTML)
- **Gmail** — search sent threads for thread IDs after Calvin sends
- **Google Calendar** — create LinkedIn connection reminders

## Step-by-Step Execution

### Step 1: Research (RUNS IN A SUBAGENT)

**This step MUST run in a separate subagent (Agent tool).** The subagent does all MCP lookups and returns ONLY a structured Writing Brief. Founder career history, resume data, prior companies, and website marketing copy never enter the main writing context.

The research subagent performs:
a) **Web search** the company AND **fetch their website** to understand what they actually do
b) **Harmonic get_companies** with website domain (field_groups: name_id_description_headcount_website, funding, founders_ceo, highlights, location, contact)
c) **Affinity search_companies** with company name, with_interaction_dates: true
   - Within 90 days → return affinity_block: true with details so main context can ask Calvin
   - Prior history (>90 days) → check WHO was contacted at the person level
d) **Apollo apollo_people_match** for founder email + LinkedIn if Harmonic doesn't have them
e) Multiple founders → default to CEO. Ambiguous → return all names so main context can ask Calvin.
f) **Granola sweep on the market** (see "Market Pattern Insights"). Query Expert Calls and
   Company Calls by market, not company name. Return 2-3 patterns, already generalized: the
   third party stripped, no numbers, no attribution. Return an empty array if the market is not
   covered rather than reaching for a weak match.

Founder LinkedIn post content is not fetchable. Do not spend calls on it. Company blogs,
changelogs, engineering posts, docs and podcast pages are all fetchable and are the best public
source; read the blog if one exists.

**CRITICAL: Always verify what the company actually does by reading their website. Do NOT rely on Harmonic descriptions alone.**

#### Writing Brief (the ONLY output the subagent returns)

```
company_name: [name]
domain: [domain]
what_they_do: [2-3 sentences in plain language. What the company does AND what problem/workflow they're replacing. Enough context to develop a thesis-level insight about where the company could go. NO marketing copy, NO jargon.]
founder_first_name: [first name]
founder_last_name: [last name]
founder_email: [email]
founder_linkedin: [URL]
real_calvin_connections: [ONLY: shared school (CMC, Claremont, Harvard-Westlake), shared industry (Calvin's Sunstone tech-services background), someone Calvin actually knows. If none, leave blank.]
portfolio_tie_in: [relevant Telescope portfolio company or team member connection, if any. If none, leave blank.]
affinity_status: [no prior interaction / prior interaction >90 days with details / BLOCKED within 90 days]
affinity_spoken: [yes/no — has someone on the Telescope team actually HAD A CONVERSATION with this company (meeting/call), not just sent an outbound email]
funding_stage: [last known round + amount, if public. If unknown, leave blank.]
harmonic_funding_stage: [the exact Harmonic fundingStage value, e.g. SEED, PRE_SEED, SERIES_A, VENTURE_UNKNOWN. Drives the Block 1 fund descriptor.]
trigger: [specific recent event like partnership, funding announcement, expansion. If none, leave blank.]
headcount: [approximate, if known]
market: [the market to sweep Granola on, e.g. "industrial distribution", "application security"]
market_patterns:
  - pattern: [how companies in this market get bought, adopted or expanded. Generalized.]
    failure_mode: [what makes adoption stall in this market. Research input only, never copy.]
  - [2-3 total. Empty if the market is not covered in Calvin's calls.]
founder_thesis: [the founder's own explanation of why this problem exists and why existing tools
                miss it, from their blog, launch post, podcast or docs. Paraphrased in plain words,
                never quoted. Blank if none found.]
incumbent_design: [what the incumbent tools in this workflow were originally built for, and the
                  assumption that no longer holds. Blank if unclear.]
customer_workflow: [ONE specific buyer and ONE job, start to finish. What they do today, which
                   people and tools do it, where the company comes in, what changes after they buy.]
alternatives: [what the credible alternatives actually do for that same job: the software the buyer
              already has, building it in-house or with Claude, doing it by hand, specialist tools.
              Name them and say what each already handles, from their docs or product pages. Then
              the situation where this company earns its place, or "unverified".]
buyer_gain: [what the buyer gains beyond time saved: work they skip today, business they turn
            down, money they lose, or a decision they make with incomplete information.]
expansion_path: [what doing the first job gives the company that makes the next job easier
                (workflow position, trust, reusable setup, records of what worked, data that was
                spread across tools), or the market change that makes it more necessary. Blank if
                there's no evidence.]
heard_source: [whether Calvin's Granola calls or Affinity notes actually back the pain point
              (market + yes/no). Decides whether Block 2 can say "as we've heard".]
research_grade: [A = a usable market pattern plus a primary source read. B = one of the two.
                 C = neither, only Harmonic deltas. Do NOT draft on a C; surface it to Calvin.
                 Any grade needs `alternatives` checked.]
```

`trigger` and `headcount` are context for Calvin, **not** material for the email. Never lead
Block 2 with either.

**The subagent MUST NOT return:** founder's career history, prior companies, prior exits, education (unless shared school with Calvin), LinkedIn summary, job titles at previous companies, quotes from press, website copy, jargon-heavy technical product descriptions. (A plain-English account of how the product does the job, and what competitors already do, is required for `customer_workflow` and `alternatives`.)

### Step 2: Draft Email

The email has three blocks. Lead with the CTA and who Telescope is in the first 3-4 lines. Then the insight. Then the close.

#### Block 1: Opener + CTA + Telescope Intro (SEMI-FIXED)

Written in normal sentence case, as shown in the template below. The all-lowercase rule (2026-10-17) was retired on 2026-11-11.

Personalized greeting, CTA to chat, and Telescope intro all upfront in the first paragraph.

> Hey [First Name] - I love what you're building at [Company] and wanted to see if you're free to chat next week? We're a Series A fund led by Mickey Arabelovic (former Sequoia partner) focused on B2B software and AI. We're on our third fund ($275M) and lead $5-30M rounds in a handful of founders each year.

**Fund descriptor depends on stage (added 2026-10-08).** Check `funding.fundingStage` in Harmonic
`get_companies` for the company's domain every time.

| Harmonic `fundingStage` | Second sentence opens with |
|---|---|
| `SEED` | "We're a Series A fund led by Mickey Arabelovic..." (unchanged) |
| Anything else (`PRE_SEED`, `SERIES_A`, `SERIES_B`, later, `VENTURE_UNKNOWN`, blank) | "We're an early growth VC (seed to Series B) led by Mickey Arabelovic..." |

Only that phrase changes. The rest of the sentence ("(former Sequoia partner) focused on B2B
software and AI. We're on our third fund ($275M) and lead $5-30M rounds...") stays as written.
Put the Harmonic stage in the research brief as `harmonic_funding_stage` so this is never guessed.

The greeting can be personalized. If someone on the team has SPOKEN to the company, reference that prior conversation. The Telescope intro is always included. The CTA ("free to chat next week?") should always be in the first sentence or two.

#### Block 2: Insight (VARIABLE, the creative part)

This is the only variable block. Blocks 1 and 3 are fixed; all content goes here.

**Structure (fixed, since December 2026).** Four sentences, sometimes five:

> We've been spending a ton of time across [market] and came across [Company] as part of that
> work. I think you guys are addressing a very real pain point as we've heard [one concrete pain].
> Ultimately, I see the bigger vision here being [what becomes possible for the customer]. I think
> we'd be a great fit given your stage and our focus in the space.

The whole email is in normal sentence case. No closing question. The structure does not change.
The content does: the paragraph should show Calvin has thought about why a customer would actually
buy the product and why the company's starting point leads somewhere bigger.

Variations Calvin uses: "We've spent a lot of time across [market]..."; "I had a chance to read
some of your blogs and think you guys are addressing a very real pain point" (only if you actually
read them); "I think the bet you guys are making is that..." when the company is a bet on how a
market will change (Monid); an optional sentence on what changes for the buyer before the vision
(IndustrialMind); "What I find interesting about [Company] is that..." in place of the vision
opener. The fit line is always verbatim. Usually 75 to 125 words.

##### How to get to the paragraph (do this before writing a word)

Use **one real customer example** and keep it the whole way through.

1. **Follow one customer workflow.** Pick a specific buyer and one job, start to finish. What do
   they do today, which people and tools do it, where does the startup come in, what is different
   after they buy?
2. **Give the existing solution its best shot.** Why can't the buyer use the software they already
   have, build it with Claude, keep doing it by hand, or buy a specialist tool? Check what the
   credible alternatives actually do. If an incumbent handles the simple case, find the situation
   where the startup earns its place (SolidWorks already updates a drawing when a dimension
   changes, so Adam earns its place on a whole change that touches several parts; cameras can
   already check for four bolts on a stable line, so Bucket earns its place on a line running lots
   of variants). If the advantage is still an assumption, write it as Calvin's read or a bet.
3. **Find what the customer gains beyond time saved.** What work are they skipping, what business
   are they turning down, where are they losing money, which decision are they making with
   incomplete information? Tie it to the company's approach. "Teams can try designs they would've
   skipped" beats "engineers can iterate faster."
4. **Build the vision from the first thing customers buy.** What does doing that first job give the
   company that makes the next job easier: a place in the workflow, trust, reusable setup, records
   of what worked, information that was spread across tools? Explain the link in plain English.
   Sometimes the stronger thesis is that customers can now do something they used to skip, or that
   a market change makes the product more necessary. Use whichever fits.

If steps 2 to 4 can't be answered from evidence, research more or tell Calvin what's missing.

##### Voice rules

- One customer, one job, one moment. Not a list of tasks.
- **"As we've heard" only with a real source** (Granola calls, Affinity notes, or Calvin). Otherwise
  "my read is" or "what stood out to me is".
- The vision is one sentence that names an outcome for the customer ("find a design that runs
  cooler or uses less material", "roll out to hundreds of sites without building new safety
  tests"). Never "the default way...", "the X every Y runs on", "the standard every...", "the AI
  copilot every...". Calvin rejected every draft that ended that way.
- Fact-check every market claim. Never say an industry "lacks" something without checking the
  incumbents (Layer 9: gaiia, Sonar and Splynx already run much of an ISP's business).
- An analogy is fine if it explains what changes (Adam kept Cursor). Use a real portfolio
  connection, conversation, or something the founder wrote when it makes the note more specific.
- Plain English, words Calvin would say on a call. Nothing corny. No dashes, colons, semicolons,
  metrics, funding, or homepage phrases.
- When Calvin gives his own draft for a targeted revision, keep what he's happy with and return
  the full revised paragraph.

##### Calvin's feedback, and what to do

| He says | Do this |
|:-|:-|
| "Too rudimentary", "what's the ROI?" | Revisit the customer's economics and what changes in practice. |
| "That just describes what they do" | Say what becomes possible if the product works and adoption spreads. |
| "That's not the vision" | Revisit the thesis, especially why the first product leads to the next. |
| "That doesn't sound like me" | Keep the argument, cut abstractions, shorten the sentence. |
| "Why can't they just use X?" | That's step 2. Check what X does and where the company earns its place. |

##### Annotated examples

- **Navier.** Original: engineers skip checks because setup eats days. Pushback: "the business
  will still be able to function normally... too rudimentary." Sent: setup takes so long that teams
  commit to the first design that passes, with better options untested, so the vision is finding a
  design that runs cooler or uses less material. *Changed: the pain became the decision the old
  process forces, and the payoff became a better part, not saved time.*
- **Bucket.** Original vision: "inspection that's set up straight from the CAD file on every line."
  Pushback: "why can't the factory just tell its existing camera software to look for four bolts?"
  and "still just describes what bucket does today." Sent: the pain is re-setting camera checks for
  every new part on a high-mix line, and the vision is launching a part across several factories to
  the same standard from the first run, "because the checks travel with the design." *Changed: gave
  the incumbent its best shot, found where Bucket earns its place, made the vision an outcome.*
- **Bernard.** Original vision: "the AI front office every home service business runs on."
  Pushback: "why does that wedge allow them to expand later on." Sent: answering calls is the reason
  to bring Bernard in, and once shops trust it to book the job it's in the path of parts, dispatch
  and getting paid. *Changed: explains the order of adoption instead of naming the end state.*
- **Monid.** Pushback: "why can't i just connect claude to exa and apollo directly?" and "it's
  essentially a bet on what the future will look like." Sent: "I think the bet you guys are making
  is that as agents take on more work end to end, they'll have to figure out which tools they need
  along the way." *Changed: sentence 2 became the bet itself.*
- **Layer 9.** Pushback: "is there not an operating system for ISPs?" There is (gaiia, Sonar,
  Splynx). The sent email still said the industry lacks one, so don't copy that. Defensible
  version: "ISPs run their day through Layer 9 because it gives them one place to see what's
  happening across the tools they already use and act on it."

All 16 December examples with Calvin's full feedback are in `references/block2-examples-dec2026.md`.
For more voice references, read Calvin's sent first-touch emails in Gmail under Company Outreach,
Pending Response and Responded, and their replies. Gmail is read-only for this.

##### Output and checks

Run `node scripts/block2_check.js --site research/<slug>-site.txt "<paragraph>"`. Any FAIL line
means rewrite. Also run the swap test (still true with a competitor's name? too generic) and fail
closed on research grade C. Show Calvin the paragraph with short notes so he can push back on the
argument, not just the wording:

```
[paragraph]

How I got there
- Buyer and job:
- Why not [best alternative]:
- What they gain:
- Why the first job leads to more:
- "As we've heard" source:
- My read, not verified:
```

Log it with `node scripts/block2_edits.js --log <slug> <file.json>`. The Oct 17 talk track, the
3-variant process and `winners.js` are retired for Email 1.

#### Block 3: Close (FIXED, updated 2026-08-17)

> I'd love to chat to see where Telescope can be helpful even if you're not raising now. LMK if you're free in the next couple of weeks or if another time works better. Here's my Calendly link if helpful!

The word **Calendly** is hyperlinked to `https://calendly.com/calvin-telescopepartners/30min`. In HTML:

```html
<div>I'd love to chat to see where Telescope can be helpful even if you're not raising now. LMK if you're free in the next couple of weeks or if another time works better. Here's my <a href="https://calendly.com/calvin-telescopepartners/30min">Calendly</a> link if helpful!</div>
```

Do not reword this block. The older close ("I'd love to chat even if you aren't raising immediately
and see how we can help out. LMK your thoughts!") is retired. It may still reference timing
("know you just raised, but would be good to see if there could be a fit ahead of the next round")
as an added sentence, but the close itself stays as written.

#### Rules

- Blank line between each block
- NO sign-off (Superhuman signature handles it)
- NO em dashes (-- or —). Use commas or periods.
- NO jargon or website language
- NO AI-sounding phrases ("the fact that...", "is especially compelling", "gives you a strong foundation", "says a lot about the team")
- NO quoted facts or metrics as the hook. No "you grew from 7 to 11 people", no "2.3M price
  recommendations", no "congrats on the $4M". Specificity of that kind is what makes an email
  read as machine-written. The specificity should be in the *pattern* and in *what the company
  does*, never in numbers scraped off a page.
- Subject line: "Telescope <> [Company] Intro" (or reference a trigger like "congrats on the raise | Telescope intro")

### Market Pattern Insights

Where the middle-block content comes from. **This applies to one slot:** Round 1 Email 1, Block 2, as
research input written to the Block 2 rules above. Emails 2 and 3 are fixed templates.

#### Sourcing: sweep Granola, matched on market

Calvin's own calls are the best source and are better than web research, because they contain
customer behavior and GTM learnings that are not published anywhere. Two folders matter:
**Expert Calls** and **Company Calls**.

```
mcp__claude_ai_Granola__list_meeting_folders          -- folder IDs
mcp__claude_ai_Granola__query_granola_meetings        -- natural-language sweep
```

Query on the **market, not the company name.** The target has almost certainly never been
discussed; the value is in what adjacent calls taught us. Ask for how companies in that market
land deployments, what makes adoption stick or stall, how accounts expand, and what buyers do
before they commit. `mcp__claude_ai_Fathom__search_meetings` and Affinity
`get_notes_for_entity` → `get_transcript_fragments` are secondary sources for the same thing.

#### Confidentiality: this is the part to get right

These are private calls, often with companies that compete with the target. **Generalize to a
pattern and strip the source at write time, not at draft time.**

- NEVER name or characterize another company from the notes.
- NEVER carry over another company's numbers: ACV, pricing, headcount, conversion rates,
  customer names.
- NEVER attribute ("a founder told us", "an expert we spoke with said"). State it as Calvin's
  own market view, which it truthfully is.
- The claim "we've been spending a lot of time in [market]" must be **true**. It is, when the
  sweep returned real calls in that market. It is not, when the sweep came back empty.

#### Coverage is uneven, and that is fine

Deep today: manufacturing, industrial distribution, procurement, application security,
enterprise workflow automation and AI agents. Thin or absent: aviation, govtech, wealth
management, insurance, travel and tours.

When the sweep returns nothing usable for a market, say so and fall back to the theme-based
insight. Grade the dossier and **refuse to draft on a C**; surface it to Calvin instead of
shipping something thin. Inventing a pattern, or claiming time in a market Calvin has not spent
time in, is worse than a plain thematic email.

### Step 3: Send to Superhuman Drafts

Use Superhuman MCP create_or_update_draft:
- type: "new"
- to: [founder's email]
- subject: subject line
- body: email as HTML (div tags, br for line breaks)

**CRITICAL: Every Superhuman draft MUST have `to` set to ONLY the founder's email. Never include calvin@telescopepartners.com in the `to` field.**

Tell Calvin: "Draft created for [Founder] at [Company]. Review in Superhuman and send when ready. LinkedIn: [URL]"

### Step 4: After Calvin Says He Sent It

Do NOT hand-write the cadence. `scripts/new_cadence.js` creates company, contact, sequence,
all four steps, the `prior_check` row, and the outbound `email_event` in one transaction,
and writes `followups.json` too.

a) Find the sent thread. Gmail: `search_threads("from:me in:sent newer_than:2d to:{founder_email}")`
   for the thread ID and message ID. Superhuman uses the same thread ID on these threads.
b) Write an input file (e.g. `_new.json`) as an array of objects:

```json
[{
  "company": "Acme",
  "domain": "acme.com",
  "alt_domain": "getacme.com",
  "founder": "Jane Doe",
  "email": "jane@acme.com",
  "linkedin": "https://www.linkedin.com/in/janedoe",
  "sent_on": "2026-08-17",
  "sent_at": "2026-08-17T18:17:44Z",
  "thread_id": "1a010f19835b58b6",
  "message_id": "1a010f19835b58b6",
  "prior_check": "no prior Telescope interaction on record",
  "opener_html": "<div>the Email 1 that actually went out</div>"
}]
```

   `alt_domain` and `subject_override` are optional. Subject defaults to
   `Telescope <> [Company] Intro`. Emails 2 and 3 are generated from the fixed templates.
   Store the real opener in `opener_html` so "what did we actually
   say" never requires a mailbox dig.
c) `node scripts/new_cadence.js _new.json` to report, read it, then `--apply`.
   Dates come out as Day 0/+2/+7 automatically. The script refuses a company that
   already has a live sequence, and a database trigger refuses to open a sequence against
   anyone who has ever written back.
d) Git add, commit, and push `followups.json` — the scheduler reads the remote copy.
e) Create LinkedIn calendar reminder (Step 5)
f) Tell Calvin: "Cadence opened. Email 2 on [date], Email 3 on [date]."

### Step 5: LinkedIn Integration

Create Google Calendar event:
- Title: "LinkedIn Connect: [Founder] — [Company]"
- Date: same day or next day after Email 1
- Time: 9:00 AM PT
- Description: LinkedIn URL + suggested connection note

Suggested note: "Hey [Name] — just sent you a note about [Company]. Would love to connect here too."

Full cadence: Day 0 Email 1 + LinkedIn, Day 2 Email 2, Day 7 Email 3. There is no Email 4 in Round 1 (removed 2026-12-15).

## Follow-up Emails

Follow-ups are reply-threaded. No sign-off on any (Superhuman handles it).

### Email 2 (+2 days) — FIXED TEMPLATE

> Hey [First Name] - wanted to follow up to see if you're free to connect in the next couple of weeks? Would love to see where Telescope can help out with what you're building.

### Email 3 (+7 days) — FIXED TEMPLATE

> Hey [First Name] - following up - how have you been thinking about your next raise? I really like what you're building at [Company] and would love to develop a relationship ahead of any future fundraise. We like getting to know founders and developing the relationship to make sure it's a good fit for both parties. However, LMK if I'm off the mark here - would love to get your thoughts regardless.

## What Runs Where

This is the complete list. If something is not here, it is not scheduled.

| Runner | Where | When | Does |
|---|---|---|---|
| The robot | GitHub Actions, `.github/workflows/outreach.yml` → `scripts/shift.js` → `scripts/tick.js` | Every 15 min, weekdays 6am-8pm PT | Ear (reconcile company sends and replies), `action_queue`, daily health pulse at 7:30. Every tick writes `job_run` rows |

**Market outreach (expert diligence) was removed on 2026-09-25 at Calvin's request.** The
`mo_*` scripts, `/marketoutreach` and `market-outreach/SPEC.md` are gone; git history has
them. The `market.*` schema and its data (contacts, steps, sends, replies) are still in
Supabase, and the batch files are still in `market-outreach/<slug>/`. Nothing sends market
email any more. Do not rebuild it here unless Calvin asks.
| Daily Follow-up Processor | claude.ai cloud routine | 8am PT daily | Drafts due company follow-ups in Superhuman. Reads `followups.json` from the remote |
| Weekly team email | claude.ai cloud routine | Sundays 8am PT | Drafts Calvin's weekly update |
| Briefs | `/briefs` in a session | On demand | Pre-call briefs, written via `scripts/brief_write.js` |
| Daily Call Prep | claude.ai scheduled task | 6:41am PT weekdays | Today's external calls with context and focus items. Writes `os_daily_feed` kind `call_prep` |
| Daily Break-In List | claude.ai scheduled task | 6:52am PT weekdays | 5 priority + 5 non-priority CK Break-In companies to touch. Writes `os_daily_feed` kind `break_in` |
| HTC Escalation | claude.ai scheduled task | 8:52am PT Tue/Thu | Top 5 tapped-out companies with route and paste-ready ask. Writes `os_daily_feed` kind `htc` |
| Side panel | Chrome extension (`extension/`) iframing `/panel`; native helper `extension/host/os_host.py` on Calvin's PC | On demand | Company view (Harmonic, Affinity, tracker, team history). Start outreach and Prep brief run headless `claude -p` locally, drafts only. Add to CG and Cancel are server actions gated by `panel_write_switch` |

**Side panel rules.** The helper's instructions are `extension/host/prompts/<kind>.md`, read fresh
each run. A stopped run can be answered in the panel ("guidance"); an answer settles an ask-Calvin
question but never lifts drafts-only, never-re-email-a-responder or one-live-cadence. Write
switches live in `panel_write_switch` (would-writes in `panel_would_write`); turn one on only when
Calvin says so. Cancel queues `cancel_sequence` in `action_queue` for the robot.
Once Start outreach has created the draft, it inserts one row under the last company in
the Pipeline block of the Physical Economy tab (CG + CK Master Pipeline) and fills A:Q from
the research. It skips companies already on that tab. `sheet_guard()` in `os_host.py` kills
the run on any other Sheets write. This runs whether or not `writes_on` is set (2026-12-17).
Panel runs stop only on: a live or finished own cadence, a founder who replied, team contact
in the last 90 days, a non-CK owner in column H, or a guard check that could not run.
Two co-founders, a colleague's no-reply emails over 90 days old, Affinity's CG Companies
list and research grade C are drafted with a flag instead. Calvin's panel answer can turn a
replied-founder stop into a re-engagement draft, never a Round 1 opener (2026-12-17). Full
rules in `extension/host/prompts/start_outreach.md`; interactive `/outreach` is unchanged.

**There are no Windows scheduled tasks.** `TelescopeFollowupScheduler` and
`TelescopeMarketOutreachDaily` were retired on 2026-09-24. Their full mailbox sweeps
exhausted the Gmail per-user rate limit that the robot shares. Do not recreate them, and do
not run full sweeps (`mo_sync.js`, `sync_replies.js`) by hand while the robot is running
unless the ear is broken.

**The robot does not rely on GitHub's cron for timing.** GitHub delivers scheduled runs
1-2.5h late or drops them. One run holds a ~5h40m shift, ticks on the wall clock, and
dispatches its own successor; the hourly cron only restarts a dead chain. Do not "fix" late
runs by adding more cron lines. To check it is alive: `select * from job_run order by id desc
limit 5` should show a tick within the last 15 minutes during the window.

Gmail's rate limit is per user and shared by everything using these OAuth credentials. When
`job_run` shows `throttled`, look for another caller before touching code.

## Follow-up Processing

1. **Manual:** Calvin runs `/process-followups`
2. **Scheduled:** see "What Runs Where". Drafting still needs a human, or a Claude session,
   because creating a Superhuman draft needs an MCP tool, which no cron can call.

Both work off Supabase. What is due comes from the `v_due` view, not from scanning
`followups.json`. See `.claude/commands/process-followups.md`.

The scheduled run and a manual run can collide. If a `git push` is rejected, do not force.
Fetch, diff your `followups.json` against `origin/main` semantically (compare entries by
slug + email number + send date), keep the superset, then commit and push.

### Reading state

```sql
select * from v_due;               -- steps due now
select * from dash_work_queue;     -- what needs a human
select * from v_awaiting_reply;    -- sent, no reply yet
select * from dash_broken_state;   -- sequences in an impossible state
select * from an_net_new_weekly;   -- the console's "Net new this week" tile
```

Weekly figures (`v_weekly`, `dash_weekly`, `an_net_new_weekly`) are **views computed from
the data**. A new week needs no manual rollover. If the current week looks empty or stale on
the console, the cause is that the week's sends and replies have not been recorded yet, so
run `mark_sent.js` and `sync_replies.js` rather than editing anything.

### followups.json entry format

The scripts maintain this; you should rarely write it by hand.

```json
{
  "slug": "company-slug",
  "company": "Company Name",
  "founder": "Founder Name",
  "email": "founder@company.com",
  "domain": "company.com",
  "threadId": "gmail-thread-id",
  "superhumanThreadId": "superhuman-thread-id",
  "messageId": "gmail-message-id",
  "subject": "Email Subject Line",
  "body": "<div>HTML email body</div>",
  "emailNumber": 2,
  "sendDate": "2026-07-15",
  "status": "pending"
}
```

ALWAYS push `followups.json` to remote immediately after a script changes it.

## Cancel Outreach

```
node scripts/cancel_sequence.js <domain> "<reason>" [--status=passed] [--apply]
```

This cancels the open steps in Supabase and the matching `followups.json` entries together,
so the scheduler cannot resurrect a sequence the database thinks is dead. Then push
`followups.json`.

## Guardrails

- 90-day Affinity overlap: STOP and ask Calvin
- Person-level verification for prior contacts
- Bounce/reply detection in follow-up processing

## Portfolio References

- Construction: Harrison Doyle (Head of Ops) is ex-Procore VP of Finance
- General: Mickey (our founder) was a Partner at Sequoia for 8 years
- Security: Chris worked with Axonius, JumpCloud
- Infrastructure: Chris worked with Datadog
- PLG: Chris worked with Calendly, Expensify, Otter AI
- Legal: Chris worked with Persuit, Logikcull
- Mfg/Supply Chain: Chris worked with Parabola, Paperless Parts, Project44
- Vertical SaaS: Chris worked with ShopGenie, PartsTech, Mangomint, VTS
- GTM/Enablement: Chris worked with Lessonly, Highspot, Voiceflow
- MSP: Chris worked with Rewst, Auvik
- E-commerce: Chris worked with Postscript, Chargeflow
- AI infra: Chris worked with DataRobot
- SMB: Chris worked with ZenBusiness
- Healthcare: Telescope includes Passage Health, Canid, Carefeed
- Insurance: Chris worked with iLife, family at State Farm
- Travel: Telescope includes Engine
- Fundraising: Telescope includes FundraiseUp, Givzey
- Compliance: Telescope includes MedTrainer

Say "we've worked with" or "I work closely with Chris Gaertner who invested in [X]". Never say "at OpenView."

## School Connections

- Calvin: Claremont McKenna (CMC), Claremont Consortium (Pomona, Harvey Mudd, Scripps, Pitzer), Harvard-Westlake
- If founder attended any → mention in the opener

## Telescope Team

- Mickey Arabelovic — Founder (ex-Sequoia, 8 years)
- Nicole Naidoo — Partner
- Chris Gaertner — Principal (NOT founder). Stanford, ex-OpenView VP.
- Harrison Doyle — Head of Ops (ex-Engine VP Finance, ex-Procore, CMC grad)
- Calvin Koo — Associate (CMC, Harvard-Westlake)
- Claire Owens — Associate
- Bhargav Mallidi — Associate
- James Winter — Head of Marketing
- Erin Cruz — Finance/Compliance
- Emily Spradlin — Office Coordinator
