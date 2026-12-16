---
description: Start a net-new (Round 1) outreach cadence for a company never contacted before. Trigger with "/outreach <url>" or "outreach to <url>".
---

# Outreach (Round 1, net new)

For companies with **no prior outreach history**. Calvin provides only a URL.

## Step 0: Verify this is actually net new (do this first, always)

Before any research, confirm the company has no history:

1. Read `followups.json`. Search `pending` for any entry whose `domain` or `company` matches.
2. If entries exist, **stop and report** rather than proceeding:
   - Any entry with `status: "replied"` → the founder already responded. Do not cold-email them.
     Tell Calvin and stop.
   - Any entry with `status: "pending"` → a cadence is live right now. Tell Calvin the next send
     date and stop.
   - Only `completed` / `cancelled` / `bounced` entries → this company already had a cadence.
     It is not net new. Tell Calvin and stop. There is no Round 2 (removed 2026-12-15).
3. If no entries exist, continue. The Affinity 90-day check in the research step still applies.

This guard exists because the Round 1 opener ("I love what you're building at [Company] and
wanted to see if you're free to chat next week?") reads as a first contact. Sending it to a
founder who has already received four emails is the worst failure mode in this system.

## Owner check (do this before research, always)

Calvin does not send Round 1 outreach to companies **someone else owns**. Ownership lives in the **Owner**
column (column H) of the Google Sheet **CG + CK Master Pipeline**
(`1-cjKaFsrXyUjUmZbKcEKr4g9u8ATjVeY0kb8v23CvQk`, tabs Break-In, Tracking, Revisit, Priority
Companies). Match on the Website column.

| Owner | Action |
|---|---|
| `CK` | Calvin's. Draft as normal. |
| `CG` | Chris Gaertner's. **Do not draft a direct note from Calvin** unless Calvin explicitly says to for that company. List it as skipped (owner CG). |
| Anyone else (`ZB`, etc.) | Not Calvin's. Skip and list it. |
| Blank, or not in the sheet at all | Calvin's. Draft as normal, and note "not in the pipeline sheet" so he can add it. Being in the sheet is not a requirement (2026-12-16). |

Watch for look-alikes: match on the exact website domain. A same-named row on a different domain
(e.g. "Ground Control" at gndctl.com vs groundcontroldev.com) is a different company. Mention it in
the notes, but it does not decide ownership.

## Block 2 (Email 1 insight paragraph)

**Rebuilt 2026-12-15 from Calvin's December sends.** The structure is fixed (came across them, one
concrete pain point, the bigger vision, the fit line). The work is in the content. Before drafting,
read the Block 2 section of `CLAUDE.md` in full, every time. The full set of 16 examples is
in `references/block2-examples-dec2026.md`. Do not draft Block 2 from memory of an earlier run.
Normal sentence case throughout.

1. Work the four steps in CLAUDE.md with one real customer example: follow one workflow, give the
   existing solution its best shot, find the gain beyond time saved, and build the vision from the
   first thing customers buy. The research brief's `customer_workflow`, `alternatives`,
   `buyer_gain` and `expansion_path` fields feed this. Fill gaps with your own research, not guesses.
2. Write one paragraph in the fixed structure. Add an alternate vision sentence only if the thesis
   could reasonably go two ways.
3. Save the homepage text to `research/<slug>-site.txt`, then run
   `node scripts/block2_check.js --site research/<slug>-site.txt "<paragraph>"`. Any FAIL line
   means rewrite.
4. Show Calvin the paragraph with the short "How I got there" notes (CLAUDE.md Output format).
5. Log it: `node scripts/block2_edits.js --log <slug> <file.json>`.
6. Build the Superhuman draft. If Calvin pushes back, use the feedback table in CLAUDE.md, and on a
   targeted revision keep what he's happy with.

## Steps 1-5

Follow the Round 1 flow in `CLAUDE.md` exactly as written: research subagent producing a Writing
Brief, three-block email, Superhuman draft, then follow-up scheduling on **Day 0/+2/+7** (no Email 4) with
subject `Telescope <> [Company] Intro`, plus the LinkedIn calendar reminder.
