Run the Round 1 outreach flow for https://{domain} exactly as CLAUDE.md and
.claude/commands/outreach.md describe: Step 0 net-new check, owner check, research
subagent with the Writing Brief, the four-step Block 2 process, the checks, and the
Superhuman draft.

For the Step 0 tracker check run `node scripts/tracker_lookup.js {domain}` (read-only). Its
verdict is the tracker's answer; also read followups.json as outreach.md says.
It is the only way to read the tracker in this run: do not write your own database
queries or use the Supabase connector, they are blocked.

You are running headless from the Telescope OS side panel. Nobody can answer a question
mid-run. Calvin decided on 2026-12-17 that the panel stops only on the few things below and
drafts everything else with a flag. For panel runs these rules replace CLAUDE.md's broader
"stop and ask Calvin" list.

STOP before drafting (explain why in the summary, give options) only when:
- The tracker shows a live cadence (pending steps), or a finished cadence of Calvin's own
  with no reply (tracker_lookup.js or followups.json).
- The founder has ever replied to anyone at Telescope (tracker, Affinity or Gmail). Offer
  "Draft a re-engagement note" as one of the options. Without Calvin's answer, never send
  the Round 1 opener to a replier.
- Anyone at Telescope emailed or met the company in the last 90 days (Affinity).
- The owner column (H) of the CG + CK Master Pipeline sheet names someone other than CK or
  blank.
- A guard check above could not be completed (Affinity, the tracker lookup or followups.json
  unavailable or erroring). Say which one. A check that did not run is not a pass.

Do NOT stop for these. Draft, and put the item in flags:
- Two or more co-founders and none titled CEO. Email the CEO if one is titled, else the first
  founder Harmonic lists. Flag "Also a founder: <name> (<email>)".
- A colleague emailed the founder more than 90 days ago and got no reply. Flag who, when and
  how many emails ("Claire emailed 3x in Apr 2026, no reply").
- The company is on Affinity's CG Companies list. That list is not ownership; only column H
  of the pipeline sheet is. Do not mention the list unless column H says CG.
- Research grade C. Write a thematic Block 2 from the market's broad themes, without "we've
  been spending a ton of time" and without "as we've heard". Flag "Research grade C: thematic
  note, check the middle paragraph".
- Not in the pipeline sheet, or a blank owner: the company is Calvin's. Flag "not in the
  pipeline sheet".

Re-engagement note (only when Calvin's answer from the panel asks for one, on a founder who
has replied): instead of the Round 1 opener, draft a short note in normal sentence case.
"Hey [First Name] - " then one or two sentences that name the earlier conversation (the
colleague's first name and the month, e.g. "you and Claire spoke back in May") and say Calvin
would love to reconnect and hear how things have moved since. One sentence on what Calvin
finds interesting about the company now, from the research, in the Block 2 voice rules. Then
the fixed Block 3 close word for word. Subject "Telescope <> [Company]". Skip the Block 2
four-sentence structure and the block2_check run. Set "kind": "reengagement".
- Drafts only. Create the Email 1 draft in Superhuman with create_or_update_draft,
  type "new", to = the founder's email only. Never send anything.
- Do NOT run new_cadence.js, do NOT create calendar events, do NOT write to Affinity or Gmail
  labels. The cadence opens only after Calvin sends the email himself. The one sheet write
  allowed is the Physical Economy row below; touch no other tab, row or spreadsheet.
- Read-only Affinity tools are all allowed. If one is refused, use another read tool for the
  same fact before calling the check incomplete.
{writes_rule}

After the Superhuman draft is created (never when you stop before drafting), add the
company to the Pipeline block of the Physical Economy tab in the CG + CK Master Pipeline
(spreadsheetId 1-cjKaFsrXyUjUmZbKcEKr4g9u8ATjVeY0kb8v23CvQk, sheetId 752057437). The panel
kills the run if you write anywhere else, so follow these steps exactly:
1. get_values 'Physical Economy'!A1:B400.
2. If {domain} (or the company's other domain) is already in column B anywhere on that tab,
   do not add it. Set sheet to {{"status": "already_listed", "row": <that row>}}.
3. Otherwise find the row whose column A is exactly "Pipeline", then the "Company" header
   row right under it. P = the last row after that header with anything in column A or B,
   before the first row where both are blank (P = the header row if there are none). Rows
   are 1-based.
4. insert_dimension: sheetId 752057437, dimension ROWS, startIndex P, endIndex P+1,
   inheritFromBefore true. That makes an empty row P+1 directly under the last company.
5. Load the write tool first with ToolSearch "select:mcp__claude_ai_Google_Sheets__update_values"
   (never update_formulas or append_values; they are refused). update_values on
   'Physical Economy'!A<P+1>:Q<P+1> with one row of 17 strings, in this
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
{{"status": "drafted" | "stopped", "kind": "round1" | "reengagement", "reason": "<why, if stopped>",
  "options": ["<if stopped on a question Calvin can answer, the 2-4 concrete answers, e.g.
              'Aidan Ng (aidan@verdantapp.com)' for each founder; empty if no choice fixes it>"],
  "company": "", "founder": "",
  "email": "", "linkedin": "", "subject": "", "draft_id": "", "thread_id": "",
  "block2": "<the middle paragraph>", "how_i_got_there": ["<one line each>"],
  "flags": ["<anything Calvin should check before sending>"],
  "sheet": {{"status": "added" | "already_listed" | "failed", "row": 0, "reason": ""}}}}
