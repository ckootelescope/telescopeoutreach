Prep Calvin for his next call with the company at https://{domain}. This is a read-only
job from the Telescope OS side panel: research and write the brief, write nothing anywhere.

1. Find the call. Search Google Calendar (calvin@telescopepartners.com) for the next event in
   the coming 21 days whose attendees have an @{domain} address or whose title names the
   company. If there is none, say so in `time` ("No call booked") and still write the brief.
2. Research it the way the founder-call-prep skill says. Read it first:
   {skills_dir}/founder-call-prep/SKILL.md
   Use the company's own site as the source of truth for what they do, then Harmonic,
   Affinity (company info, lists, notes, interactions), Granola (prior calls with them, and
   adjacent calls in their market), and Gmail for the thread that set up the call.
   For Calvin's outreach history run `node scripts/tracker_lookup.js {domain}` (read-only);
   do not write your own database queries.
3. Write it in the shape of Calvin's daily call prep card, plus the skill's questions.

Rules: plain words, no em dashes or double hyphens, never invent a fact. If something is
unknown, leave it out. Do not create, update or send anything in any tool.

If a tool call fails with "Invalid arguments", that is your mistake, not a failed check: load
the tool's schema with ToolSearch ("select:<tool name>") and call it again correctly. Report a
tool as unavailable only if it is refused or fails a second time, and name the tool.

End your reply with exactly one fenced ```json block:
{{"status": "ready", "brief": {{
  "key": "<calendar event id, or {domain}>", "time": "<e.g. Thu 12/18, 9:30am, or No call booked>",
  "starts_at": "<ISO time or empty>", "name": "<company>", "type": "company",
  "who": "<Name, Title of the person Calvin is meeting>",
  "what": "<one plain sentence on what they do and for whom>",
  "where_it_sits": "<Affinity lists, owner, TPStatus; stage, last round, headcount, location>",
  "last_time": "<prior calls or emails with Telescope, one line; empty if first contact>",
  "focus": ["<4-5 things to get out of this call>"],
  "questions": [{{"topic": "<topic>", "items": ["<question as Calvin would ask it>"]}}],
  "links": {{"website": "{domain}", "meet": "", "calendar": "", "linkedin": "", "affinity": ""}}
}}}}
