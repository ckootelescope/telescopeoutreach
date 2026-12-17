Run the Round 1 outreach flow for https://{domain} exactly as CLAUDE.md and
.claude/commands/outreach.md describe: Step 0 net-new check, owner check, research
subagent with the Writing Brief, the four-step Block 2 process, the checks, and the
Superhuman draft.

For the Step 0 tracker check run `node scripts/tracker_lookup.js {domain}` (read-only). Its
verdict is the tracker's answer; also read followups.json as outreach.md says.
It is the only way to read the tracker in this run: do not write your own database
queries or use the Supabase connector, they are blocked.

You are running headless from the Telescope OS side panel. Nobody can answer a question
mid-run, so:
- Anything CLAUDE.md says to "stop and tell Calvin" or "ask Calvin" about (prior outreach,
  replied founder, live cadence, owned by someone else such as CG, Affinity contact within
  90 days, research grade C, ambiguous founder): STOP before drafting and explain why in the
  summary. A company that is not in the pipeline sheet, or has a blank owner, is Calvin's:
  draft it and add "not in the pipeline sheet" to flags.
- If a guard check cannot be completed (Affinity, the tracker lookup or followups.json
  unavailable or erroring), STOP and say which. A check that did not run is not a pass.
- Drafts only. Create the Email 1 draft in Superhuman with create_or_update_draft,
  type "new", to = the founder's email only. Never send anything.
- Do NOT run new_cadence.js, do NOT create calendar events, do NOT write to Affinity or Gmail
  labels. The cadence opens only after Calvin sends the email himself. The one sheet write
  allowed is the Physical Economy row below; touch no other tab, row or spreadsheet.
{writes_rule}

After the Superhuman draft is created (never when you stop before drafting), add the
company to the Pipeline block of the Physical Economy tab in the CG + CK Master Pipeline
(spreadsheetId 1-cjKaFsrXyUjUmZbKcEKr4g9u8ATjVeY0kb8v23CvQk, sheetId 752057437). The panel
kills the run if you write anywhere else, so follow these steps exactly:
1. get_values 'Physical Economy'!A1:B400.
2. If {domain} (or the company's other domain) is already in column B anywhere on that tab,
   do not add it. Set sheet to {{"status": "already_listed", "row": <that row>}}.
3. Otherwise find the row whose column A is exactly "Pipeline", then the "Company" header
   row right under it. P = the last row after that header with a company in column A, before
   the first blank row (P = the header row if there are none). Rows are 1-based.
4. insert_dimension: sheetId 752057437, dimension ROWS, startIndex P, endIndex P+1,
   inheritFromBefore true. That makes an empty row P+1 directly under the last company.
5. update_values on 'Physical Economy'!A<P+1>:Q<P+1> with one row of 17 strings, in this
   column order (use "" for anything you do not know; never guess):
   Company, Website (bare domain), Last Touch (today, M/D/YYYY), Touch Method "Email",
   Stage / Round (e.g. Seed, from Harmonic), Affinity Link (the company's
   https://telescopepartners.affinity.co/companies/<id> if it is in Affinity), Status (the
   Affinity status if you saw one), TPOwner "Calvin", Segment (a few words for the slice of
   the market), Description (one plain sentence on what they do), HQ (City, ST), Funding
   Total (e.g. $6.5M), Last Round Date (YYYY-MM-DD), Key Investors (up to three, comma
   separated), Headcount, 1Y Headcount Growth (e.g. 22%), Notes ("Email 1 drafted M/D from the
   panel, not sent yet" plus "Not in Affinity." if it is not).
6. get_values that row and check it reads back right. Set sheet to
   {{"status": "added", "row": <P+1>}}. If any step fails, do not retry with a different row:
   set sheet to {{"status": "failed", "reason": "<what failed>"}} and still return the draft.

If a tool call fails with "Invalid arguments", that is your mistake, not a failed check: load
the tool's schema with ToolSearch ("select:<tool name>") and call it again correctly. Report a
tool as unavailable only if it is refused or fails a second time, and name the tool.

End your reply with exactly one fenced ```json block:
{{"status": "drafted" | "stopped", "reason": "<why, if stopped>",
  "options": ["<if stopped on a question Calvin can answer, the 2-4 concrete answers, e.g.
              'Aidan Ng (aidan@verdantapp.com)' for each founder; empty if no choice fixes it>"],
  "company": "", "founder": "",
  "email": "", "linkedin": "", "subject": "", "draft_id": "", "thread_id": "",
  "block2": "<the middle paragraph>", "how_i_got_there": ["<one line each>"],
  "flags": ["<anything Calvin should check before sending>"],
  "sheet": {{"status": "added" | "already_listed" | "failed", "row": 0, "reason": ""}}}}
