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
- Do NOT run new_cadence.js, do NOT create calendar events, do NOT write to Affinity, Gmail
  labels or Google Sheets. The cadence opens only after Calvin sends the email himself.
{writes_rule}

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
  "flags": ["<anything Calvin should check before sending>"]}}
