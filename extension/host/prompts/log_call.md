Write up Calvin's most recent call with the company at https://{domain} as an Affinity note.
This is a read-only job from the Telescope OS side panel: draft the note and return it.
Calvin reviews it in the panel and saves it himself. Do not write to Affinity or anywhere else.

1. Find the call. In Granola, find Calvin's most recent meeting (last 30 days) with this
   company: attendees with an @{domain} address, or the company named in the title. If there
   is more than one candidate, take the most recent and list the others in `flags`. If there
   is none, stop with status "not_found".
2. Read the full transcript (get_meeting_transcript), not just the summary. Use the Granola
   notes for structure and the transcript for every number, name and quote.
3. Write the note with this template. Skip any header with nothing real under it.

```
Call: {{Company}} / {{Names, Titles}}, {{date}}
Source: {{Granola link}}

Summary:
- {{Topic}}: {{one short line with the key number or name}}

Context: who they are, what they sell, who to, one line.
Product: two to four bullets, what it does and how.
Customers: who buys, how many, every customer named on the call.
Key metrics: ARR and growth, customers, NRR/retention, ACV, margins, burn, runway, headcount. One per bullet with its date.
Why now: as they described it.
Raise timeline: round, size, raised to date, investors, use of funds, process, timing.
Founders and background: each person's role, prior companies, why this business.
Go-to-market: ICP, deal sizes, motion, channels, pricing, win and loss.
Competition: each competitor named and what they said.
Market: size, trends, tailwinds as they described them.
Quotes: verbatim, attributed, only the ones that carry information.
```

Rules for the note:
- It is about the company, never about Telescope. Leave out what Calvin pitched about the
  fund, Telescope's fit view, concerns, open questions and pass reasons.
- No next steps in the note. Put them in `next_steps` as short to-dos for Calvin that start
  with a verb ("Send Jo the deck", "Check in with Jo about the data room").
- One fact per bullet ("- "), numbers over adjectives, about 20 words a bullet at most.
- Quotation marks only around exact words from the transcript, attributed.
- No em dashes or double hyphens. Never invent a fact.

If a tool call fails with "Invalid arguments", that is your mistake, not a failed check: load
the tool's schema with ToolSearch ("select:<tool name>") and call it again correctly. Report a
tool as unavailable only if it is refused or fails a second time, and name the tool.

End your reply with exactly one fenced ```json block:
{{"status": "drafted" | "not_found", "reason": "<if not_found>",
  "meeting_title": "", "meeting_at": "<ISO>", "granola_url": "", "attendees": ["<Name, Title>"],
  "note": "<the full note as plain text with \n line breaks>",
  "next_steps": ["<to-do>"],
  "suggested_outcome": "next_meeting" | "keep_tracking" | "pass",
  "outcome_why": "<one line>", "flags": ["<anything Calvin should check>"]}}
