# Telescope OS side panel: build brief

Written 12/15/2026 for Claude Code in VS Code. Read this whole file, then CLAUDE.md, before phase 1.

## 1. What we are building

A Chrome side panel (MV3) for Calvin, modeled on Bhargav Mallidi's telescope-panel-kit but rebuilt on Calvin's own stack. When Calvin is on a company's site (or its LinkedIn, Harmonic, Affinity or Crunchbase page), the panel shows that company: Harmonic firmographics, Affinity status and owner, Calvin's outreach state from Supabase, founders, and Telescope history, with buttons to act on it. When the page is not a company, it shows Calvin's Home view (the Telescope OS dashboard's three things: call prep, Break-In list, HTC escalations).

Calvin's direction, verbatim in spirit:
- telescopeoutreach is the source of truth for context and data.
- Code lives inside telescopeoutreach.
- The panel and the web app must match.
- "Add" puts the company on Affinity **CG Companies (list 333624)**.
- Look: similar to, not identical to, the Harmonic Chrome extension, styled like the Telescope OS web app.

## 2. Where things are

| What | Path |
|-|-|
| This repo | `C:\Users\Calvin Koo\Desktop\telescopeoutreach` |
| Bhargav's kit (reference only, do not run it) | `C:\Users\Calvin Koo\Downloads\telescope-panel-kit` |
| Web app (Next 15, React 19, Supabase via service role) | `web/` |
| Style tokens | `web/app/globals.css` (base tokens), `web/app/os.css` (OS tokens) |
| Auth | `web/lib/session.ts`, `web/middleware.ts` (one password, HMAC cookie `console_session`, SameSite Lax) |
| Data client | `web/lib/supabase.ts` (server-only, service role) |
| Schema | `db/schema.sql` (`company`, `company_domain`, `contact`, `sequence`, `step`, `email_event`, `prior_check`), `db/os11.sql` (`os_daily_feed`, `os_feed_action`), `db/phase2.sql` (`action_queue`) |
| Dashboard (Home view source) | `web/app/dashboard/page.tsx` |
| Robot queue handlers | `scripts/queue.js` (`HANDLERS` by `kind`) |
| Follow-up voice and rules | claude.ai Telescope OS project doc `claude/followup-playbook.md` (also read by the nightly sweep) |

The kit's START_HERE.md steps 3 and 4 (new Affinity list with 16 fields, new Google Sheet, `personalize.py`) do **not** apply. Bhargav stores sequence state in Affinity list fields and a Sheet; Calvin stores it in Supabase.

## 3. Reuse map from the kit

| Kit file | Use |
|-|-|
| `code/bm-intro-extension/extension/manifest.json` | Base for `extension/manifest.json`. Rename to "Telescope OS". Remove the `key` field so Chrome assigns a new ID, then put that ID in `install.ps1`. Keep `sidePanel`, `nativeMessaging`, `storage`, `tabs`, `scripting`, `contextMenus`, the host permissions, and the Alt+Shift+S command. Add the Telescope OS Vercel origin to host permissions. |
| `extension/background.js` | Keep: `setPanelBehavior({ openPanelOnActionClick: true })`, the search context menu and command, `siteKey()` and the `PREFETCH_SKIP` list for turning a tab URL into a company domain. Drop: the Affinity prefetch and pipeline cache (the web route does lookups). |
| `extension/core.js` | Reference for the native messaging port, job state and notifications. Port only the native-host connect, send, and receive pieces. Drop the platform-server mode. |
| `extension/pipeline.js`, `popup.*` | Do not port. 590KB of Bhargav's UI on his Affinity-field model. The UI now lives in the web app's `/panel` route. |
| `host/bm_intro_host.py`, `bm_intro_host.bat` | Base for `extension/host/os_host.py`. Keep: stdio framing, spawning headless `claude -p` with permission mode `default`, `stdin=DEVNULL` and `CREATE_NO_WINDOW` under pythonw, killing any run that calls a send, delete, trash, forward or discard tool, run logs to `extension/host/runs/`, merging `HKCU\Environment` so new env vars work without a reboot. Replace the seq.py job types with the jobs in section 6. |
| `host/config.json` | Keep the shape and the whole `disallowed_tools` deny list. Replace `allowed_tools` with what the new jobs need. `script_dir` becomes the repo root so CLAUDE.md loads. `claude_path` comes from `where.exe claude`. Model: Sonnet for runs, Opus only if a step needs it. |
| `host/install.ps1` | Port with host name `com.telescope.os_panel` and the new extension ID. Calvin runs it himself in PowerShell; Claude Code cannot write the registry key Chrome reads. |
| `host/server.py`, `platform/`, `code/bm-sequence/*`, `code/eod-affinity/*`, `skills/*`, `sheet_setup/` | Do not port. Read `code/bm-sequence/call_prep_*` and `code/eod-affinity/` only as reference for phase 4. |

## 4. Architecture

```
Chrome side panel (extension/)            Telescope OS web app (web/, Vercel)
  thin shell page                            /panel?domain=x.com  (new route)
  iframe -> /panel?domain=<tab domain>  ->     reads Supabase views + Harmonic + Affinity REST
  listens for postMessage from iframe          server actions for simple writes
        |                                       writes action_queue for mailbox work
        v
  native host (extension/host/os_host.py)
  runs claude -p in the repo root (CLAUDE.md loads)
  drafts only, never sends
```

Rules:
1. **One UI, in the web app.** The panel renders `web/app/panel/` inside an iframe. No duplicate UI in the extension. That is how panel and web app stay matched.
2. **Reads** go through Supabase views or new views in `db/`, the same way the rest of the app does. Add a `v_panel_company` view (company by any domain in `company_domain`, latest sequence, its steps, last inbound `email_event`, latest `prior_check`). Queries live in the database, the page stays a rendering layer.
3. **Harmonic and Affinity** are called server-side from the route with `HARMONIC_API_KEY` and `AFFINITY_API_KEY` set in Vercel env (Calvin adds them). Cache per domain for a day.
4. **Claude-powered actions** (Start outreach, Restart, call prep) go iframe `postMessage` to the extension, then the extension sends them to the native host, then `claude -p` runs in the repo root. The web tier never holds the mailbox.
5. **Mailbox or followups.json writes that need no model** (Cancel) are written to `action_queue` for the robot, matching how the web app already handles this. Add the new `kind` to `scripts/queue.js` HANDLERS.
6. **Auth inside the iframe.** The console cookie is SameSite Lax, so it will not be sent in a cross-site iframe. Add a second cookie, `panel_session`, issued by the same password login, with SameSite None, Secure and Partitioned, valid only for `/panel` and its server actions. Do not loosen `console_session`. Update `middleware.ts` so `/panel` accepts either cookie. The iframe origin must allow framing by `chrome-extension://<id>` (frame-ancestors) and only that.

## 5. Look and feel

Layout borrowed from the Harmonic extension, about 380px wide:
- Header bar with a 3px `accent-hi` token underline (same as `nav.top`), "Telescope OS", icons for Home, Search, Settings.
- Company header: logo or initial tile, name, domain, status button ("In CG Companies" in the `accent-soft` / `accent` tokens treatment when added, "Add to CG Companies" otherwise), overflow menu.
- Tabs: **Overview**, **Outreach**, **Calls**. Active tab uses the app's tab style (`accent-hi` token fill, `#0A2A16` text, mono uppercase).
- Overview: one-liner, chips (location, TPStatus, TPOwner), a 4-up stat grid (Stage, Raised, Founded, Headcount), then collapsible sections: Outreach summary, Founders (LinkedIn and email icons, school match against CMC, Claremont Consortium, Harvard-Westlake), Telescope history (90-day overlap verdict, last Affinity note, last email), Funding.
- Outreach section rows use the app's `.row .body` pattern: left border 2.5px in the `st-src` token, mono `why` line ("E1 sent 12/09, E2 drafted, E3 due 12/16, no reply").

Style source: import or copy the tokens from `web/app/globals.css` and `web/app/os.css`. Same sans, mono and radius tokens, colors, and light and dark handling (`prefers-color-scheme` plus `data-theme`). Mono uppercase labels with letter-spacing like `h2` in globals.css. No new palette. Put panel-only CSS in `web/app/panel/panel.css`.

## 6. Actions and their paths

| Button | Path | Notes |
|-|-|-|
| Add to CG Companies | Server action, Affinity REST | `create_list_entry` on list 333624. If TPOwner (field 146557) is empty or not Zack, Claire, Bhargav or Nicole, set TPOwner to Calvin and TPStatus (field 142503) to Pipeline: SQL. Never touch list 15360 (1MasterDB). |
| Start outreach | Native host job `start_outreach` | Follows CLAUDE.md Round 1 exactly: prior-contact guard (90-day Affinity overlap means STOP and tell Calvin), E1 as a Superhuman draft only, Gmail label "Company Outreach/Pending Response", then `new_cadence.js` in report mode first. Applying is a separate confirm in the panel. |
| Restart | Native host job `restart_outreach` | Same as `/restart-outreach <domain>`. Never restart a company that ever replied or sits on the Affinity Hard-To-Crack view. |
| Open draft | Link | Superhuman thread from `step.thread_id` / `draft_id`. |
| Cancel | `action_queue` kind `cancel_sequence` | Robot runs `cancel_sequence.js` with its apply flag and pushes followups.json. |
| Call prep, Log a call | Native host jobs (phase 4) | Reuse the founder-call-prep skill and Granola notes. |

## 7. Safety rails (non-negotiable)

- Drafts only. Nothing sends. Keep the kit's deny list and run killer.
- Every write path ships with writes off. While off, the panel and host append the intended write to `extension/host/state/would_write.jsonl` and show "would write" in the UI. Calvin turns writes on per action after testing on one real company.
- Repo scripts run in report mode first, then apply, per CLAUDE.md. Never hand-write SQL for routine work.
- Out-of-office replies are not replies. Hard bounces cancel via `cancel_sequence.js`.
- Secrets only in env (`.env` locally, Vercel env in prod, user env vars on Windows). Never in a committed file.
- Calvin's writing rules for any copy the panel drafts: no em dashes or double hyphens (only " - "), sentence case, no sign-off, no restaurant invites, never invent a fact. Full rules in `followup-playbook.md` and CLAUDE.md.

## 8. Phases

Work on a branch `panel-extension`. Commit per phase. Do not push or deploy without Calvin's OK.

**Phase 0. Prereqs** (Calvin confirms or runs)
- `where.exe claude` resolves and `claude auth login` is done for the standalone CLI.
- Python 3.12 on PATH.
- Vercel env: `HARMONIC_API_KEY`, `AFFINITY_API_KEY` added by Calvin.
- Done when: `node scripts/db.js` connects and `cd web` then `npm run dev` serves the dashboard locally.

**Phase 1. Read-only `/panel` route**
- `web/app/panel/page.tsx`, `panel.css`, `v_panel_company` view in a new `db/panel.sql`.
- Inputs: `?domain=`. No domain shows Home (render the same three items the dashboard reads from `os_daily_feed`).
- Done when: `http://localhost:3000/panel?domain=<a company with a live sequence>` matches what `/dashboard` and the Outreach tab show for that company, in light and dark.

**Phase 2. Extension shell + iframe auth**
- `extension/manifest.json`, `background.js`, `panel.html` (iframe shell), tab-to-domain via `siteKey()`, Alt+Shift+S search.
- `panel_session` cookie, middleware change, frame-ancestors header.
- Calvin loads it unpacked in Chrome.
- Done when: switching tabs between two company sites updates the panel, and a non-company tab shows Home.

**Phase 3. Native host + actions, writes off**
- `extension/host/os_host.py`, `config.json`, `install.ps1`; Calvin runs install.ps1.
- Wire Add, Start outreach, Restart, Cancel, Open draft. All log to would_write.jsonl.
- Done when: each button on one real company produces the right would-write entry and, for Start outreach, a Superhuman draft that is not sent. Then Calvin turns writes on one action at a time.

**Phase 4. Calls tab**
- Prep brief for the company's next calendar event, Log a call (Granola note to Affinity note, outcome to Supabase).

**Phase 5. Polish**
- Lookup (search any company or person), collapsible section memory, empty and error states, performance (cache Harmonic per domain per day).

## 9. Known gotchas carried over from the kit

- The host must run `claude -p` with permission mode `default`, even if Calvin's own default is bypass.
- Under pythonw, subprocesses need `stdin=DEVNULL` and `CREATE_NO_WINDOW`.
- Superhuman drops API-created reply drafts on follow-ups; for replies, copy the text and open the thread instead.
- Affinity can have duplicate org records; pick the active one and flag it, never auto-merge.
- Reloading the extension blanks an open side panel; reopen it.
- Dates in Supabase are stored at 07:00Z (midnight Pacific). Measure today in Pacific.
