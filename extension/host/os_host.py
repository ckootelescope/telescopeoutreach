"""Native messaging host for the Telescope OS side panel.

Chrome starts this (via os_host.bat) when the extension connects to
com.telescope.os_panel. It runs Claude-powered jobs that need Calvin's own
machine: headless `claude -p` in the repo root, so CLAUDE.md and the
/outreach instructions load exactly as in a normal session.

Rails (plan section 7, carried over from Bhargav's kit):
  * Drafts only. Any tool call whose name contains send/delete/trash/forward/
    discard/remove/merge/spam/unsubscribe kills the run on sight, whatever the
    allowlist says. Same for shell commands that send, delete or apply.
  * permission_mode "default" with an explicit allowlist: in -p mode anything
    not allowed is refused, nothing prompts.
  * writes_on (config.json) is false to start. While off, the prompt forbids
    every write except the Superhuman draft and the run's intended writes are
    appended to state/would_write.jsonl. The draft is real and unsent.
  * One run at a time. Every run's stream is saved to runs/.
  * The one sheet write: once the draft exists, start_outreach adds the company as a
    new row in the Pipeline block of the Physical Economy tab (CG + CK Master
    Pipeline). sheet_guard() holds it to exactly that: one inserted row on that tab,
    then values written into that row only, and only after the draft. Anything else
    kills the run. This runs whether or not writes_on is set (Calvin, 2026-12-17).

Jobs (KINDS below): start_outreach drafts Email 1 in Superhuman. call_prep and news are
read-only: they research and return a brief or news items, and any tool that creates, updates or writes kills
the run. (Call notes reach Affinity through Granola's own integration.)

Messages in:   {"type":"ping"}  {"type":"run","job":{"kind":"call_prep","domain":"x.com"}}
               {"type":"cancel","job":{...}}   (no job: cancel everything)
Messages out:  pong | job_start | progress | job_done, each carrying kind and domain
"""
import json
import os
import queue
import re
import struct
import subprocess
import sys
import threading
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG_PATH = os.path.join(HERE, "config.json")
RUNS_DIR = os.path.join(HERE, "runs")
STATE_DIR = os.path.join(HERE, "state")
WOULD_WRITE = os.path.join(STATE_DIR, "would_write.jsonl")
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)

BLOCKED_WORDS = ("send", "delete", "trash", "forward", "discard", "remove", "merge", "spam", "unsubscribe", "sign_out")
# Extra for read-only jobs: anything that changes state anywhere.
READONLY_WORDS = ("create", "update", "upsert", "write", "share", "add_", "apply", "set_", "label", "rsvp")
BLOCKED_BASH = ("send", "delete", "rm ", "del ", "remove-item", "--apply", "git ", "new_cadence", "cancel_sequence")
SAFE_BASH = ("node scripts/block2_check.js", "node scripts/block2_edits.js --log", "node scripts/tracker_lookup.js")

# The Physical Economy tab of the CG + CK Master Pipeline (see sheet_guard).
PIPELINE_SHEET_ID = "1-cjKaFsrXyUjUmZbKcEKr4g9u8ATjVeY0kb8v23CvQk"
PHYSICAL_ECONOMY_TAB = 752057437
SHEET_INSERT = "mcp__claude_ai_Google_Sheets__insert_dimension"
SHEET_UPDATE = "mcp__claude_ai_Google_Sheets__update_values"

# tool name fragment -> what the panel shows while it runs
STEPS = [
    ("insert_dimension", "Adding to the Physical Economy sheet"),
    ("update_values", "Adding to the Physical Economy sheet"),
    ("create_or_update_draft", "Creating the Superhuman draft"),
    ("block2_check", "Checking the middle paragraph"),
    ("block2_edits", "Logging the draft"),
    ("tracker_lookup", "Checking the tracker"),
    ("google_sheets", "Owner check (CG + CK pipeline)"),
    ("apollo", "Finding the founder's email"),
    ("harmonic", "Research: Harmonic"),
    ("affinity", "Prior-contact check (Affinity)"),
    ("granola", "Research: Calvin's calls"),
    ("fathom", "Research: Calvin's calls"),
    ("gmail", "Checking email history"),
    ("superhuman", "Checking email history"),
    ("webfetch", "Reading the company's site"),
    ("websearch", "Researching the company"),
    ("agent", "Research subagent"),
    ("write", "Saving research"),
    ("read", "Reading CLAUDE.md"),
]

# Run instructions live in prompts/<kind>.md, read fresh on every run, so edits apply
# without restarting the host (Chrome keeps this process alive between runs).
PROMPTS_DIR = os.path.join(HERE, "prompts")
KINDS = {
    "start_outreach": {"readonly": False, "label": "Start outreach"},
    "call_prep": {"readonly": True, "label": "Prep brief", "timeout_minutes": 15, "max_turns": 80},
    "news": {"readonly": True, "label": "Dig deeper", "timeout_minutes": 10, "max_turns": 50},
}
# Allowlist entries a read-only job never gets, whatever config.json says.
READONLY_DROP = ("create_or_update_draft", "Write(", "Edit(", "block2_edits", "insert_dimension", "update_values")


def load_prompt(kind="start_outreach"):
    with open(os.path.join(PROMPTS_DIR, f"{kind}.md"), encoding="utf-8") as f:
        return f.read()


def job_key(job):
    return f"{job.get('kind')}:{job.get('domain')}"

WRITES_OFF = """- Writes are OFF for this panel. Besides the Superhuman draft, the Physical Economy
  sheet row and files under research/, write nothing. Skip `block2_edits.js --log`; put what you would have logged in the
  summary instead."""
WRITES_ON = """- Writes are ON: log the paragraph with `node scripts/block2_edits.js --log` as CLAUDE.md says."""

# Calvin's answer to a previous stop, typed or picked in the panel. It can settle a
# stop-and-ask-Calvin question; it can never lift the hard rails.
GUIDANCE = """

Calvin's answer to the last stop on this company (from the side panel):
```
{guidance}
```
Treat it as Calvin answering the question CLAUDE.md says to ask him (which founder, a
company someone else owns, Affinity contact in the last 90 days, a thin research grade,
anything else he can decide). Follow it for that question and run the rest of the flow
normally. If the founder has replied before and the answer asks for a re-engagement note,
write the re-engagement draft described in the run instructions, not the Round 1 opener.
It cannot change these: drafts only, never send; never send the Round 1 opener to a founder
who has replied; never open a second cadence on a company with one live. If it asks for one
of those, stop and say so.
"""

_out_lock = threading.Lock()


def send(msg):
    data = json.dumps(msg).encode("utf-8")
    with _out_lock:
        sys.stdout.buffer.write(struct.pack("<I", len(data)))
        sys.stdout.buffer.write(data)
        sys.stdout.buffer.flush()


def read_message():
    raw = sys.stdin.buffer.read(4)
    if len(raw) < 4:
        return None
    (length,) = struct.unpack("<I", raw)
    return json.loads(sys.stdin.buffer.read(length).decode("utf-8"))


def load_config():
    with open(CONFIG_PATH, encoding="utf-8") as f:
        return json.load(f)


def user_env():
    """This process's env plus the user's saved variables (HKCU\\Environment).

    Chrome hands the host the environment it had when Chrome started, so variables
    set since then would be missing. Existing values win.
    """
    env = dict(os.environ)
    try:
        import winreg
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as key:
            i = 0
            have = {k.upper() for k in env}
            while True:
                try:
                    name, value, kind = winreg.EnumValue(key, i)
                except OSError:
                    break
                i += 1
                if name.upper() in have or not isinstance(value, str):
                    continue
                env[name] = os.path.expandvars(value) if kind == winreg.REG_EXPAND_SZ else value
    except OSError:
        pass
    return env


def would_write(entry):
    os.makedirs(STATE_DIR, exist_ok=True)
    with open(WOULD_WRITE, "a", encoding="utf-8") as f:
        f.write(json.dumps({"at": datetime.now().isoformat(timespec="seconds"), **entry}) + "\n")


def blocked_call(part, readonly=False):
    name = part.get("name", "")
    low = name.lower()
    if any(w in low for w in BLOCKED_WORDS):
        return name
    if readonly and (name in ("Write", "Edit", "NotebookEdit") or
                     (low.startswith("mcp__") and any(w in low.split("__")[-1] for w in READONLY_WORDS))):
        return name
    if name == "Bash":
        command = str((part.get("input") or {}).get("command", "")).lower().strip()
        # The allowlisted checks carry the paragraph as a quoted argument, and prose can
        # contain "send", "delete" or "rm " (inside "firm"). Judge them by the command with
        # the quoted text taken out, after dropping a leading `cd <repo> &&`.
        bare = re.sub(r'^cd\s+("[^"]*"|\S+)\s*&&\s*', "", command)
        if bare.startswith(SAFE_BASH):
            rest = re.sub(r'"(?:\\.|[^"\\])*"|\'[^\']*\'', '""', bare)
            if not any(c in rest for c in ";&|`$>") and not any(w in rest for w in BLOCKED_BASH):
                return None
        if any(w in command for w in BLOCKED_BASH):
            return f"Bash: {command[:120]}"
    return None


def sheet_guard(part, kind, state):
    """Hold the Sheets writes to one new row in the Physical Economy tab.

    Returns a reason string to kill the run, or None. `state` carries the run's
    progress: whether the draft exists and which row was inserted.
    """
    name = part.get("name", "")
    if name not in (SHEET_INSERT, SHEET_UPDATE):
        return None
    args = part.get("input") or {}
    if kind != "start_outreach":
        return f"{name} outside Start outreach"
    if not state.get("drafted"):
        return f"{name} before the Superhuman draft"
    if args.get("spreadsheetId") != PIPELINE_SHEET_ID:
        return f"{name} on another spreadsheet"
    if name == SHEET_INSERT:
        start, end = args.get("startIndex"), args.get("endIndex")
        if (state.get("row") or args.get("sheetId") != PHYSICAL_ECONOMY_TAB or args.get("dimension") != "ROWS"
                or not isinstance(start, int) or end != start + 1 or start < 1):
            return f"{name}: only one row on the Physical Economy tab is allowed"
        state["row"] = start + 1  # 0-based insert index -> 1-based sheet row
        return None
    row = state.get("row")
    m = re.fullmatch(r"'?Physical Economy'?!A(\d+):Q(\d+)", str(args.get("range", "")).strip())
    values = args.get("values")
    if (not row or not m or int(m.group(1)) != row or int(m.group(2)) != row
            or not isinstance(values, list) or len(values) != 1 or len(values[0]) > 17):
        return f"{name}: may only fill the row it just inserted (A:Q)"
    state["writes"] = state.get("writes", 0) + 1
    if state["writes"] > 2:
        return f"{name}: too many writes to the sheet row"
    return None


def step_for(part):
    name = part.get("name", "").lower()
    if name == "bash":
        name = str((part.get("input") or {}).get("command", "")).lower()
    for frag, label in STEPS:
        if frag in name:
            return label
    return None


def kill_tree(proc):
    """Kill claude and everything it started (a plain kill leaves children running on Windows)."""
    if proc and proc.poll() is None:
        subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], capture_output=True, creationflags=NO_WINDOW)


def parse_summary(text):
    m = re.findall(r"```json\s*(\{.*?\})\s*```", text or "", re.S)
    if not m:
        return None
    try:
        return json.loads(m[-1])
    except ValueError:
        return None


class Runner:
    def __init__(self):
        self.jobs = queue.Queue()
        self.proc = None
        self.current = None
        self.step = None
        self.cancelled = False
        self.timed_out = False

    def snapshot(self):
        return {"running": self.current, "step": self.step, "queued": [job_key(j) for j in list(self.jobs.queue)]}

    def cancel(self, key=None):
        """Cancel one job (by key) or, with no key, everything."""
        with self.jobs.mutex:
            kept = [j for j in self.jobs.queue if key and job_key(j) != key]
            dropped = [j for j in self.jobs.queue if not (key and job_key(j) != key)]
            self.jobs.queue.clear()
            self.jobs.queue.extend(kept)
        for j in dropped:
            send({"type": "job_done", "kind": j.get("kind"), "domain": j.get("domain"), "ok": False, "error": "Cancelled"})
        if key is None or key == self.current:
            self.cancelled = True
            kill_tree(self.proc)

    def timeout(self, proc):
        self.timed_out = True
        kill_tree(proc)

    def worker(self):
        while True:
            job = self.jobs.get()
            self.cancelled = self.timed_out = False
            self.current, self.step = job_key(job), "Starting"
            try:
                self.run_job(job)
            except Exception as exc:  # report and keep going
                send({"type": "job_done", "kind": job.get("kind"), "domain": job.get("domain"), "ok": False, "error": str(exc)})
            finally:
                self.current, self.step = None, None

    def run_job(self, job):
        cfg = load_config()
        kind = job.get("kind")
        domain = re.sub(r"[^a-z0-9.-]", "", str(job.get("domain", "")).lower())
        spec = KINDS.get(kind)
        tag = {"kind": kind, "domain": domain}
        if not spec or not domain:
            send({"type": "job_done", **tag, "ok": False, "error": "unknown job"})
            return
        readonly = spec["readonly"]
        os.makedirs(RUNS_DIR, exist_ok=True)
        log_path = os.path.join(RUNS_DIR, f"{datetime.now():%Y-%m-%d_%H%M%S}-{kind}-{domain}.jsonl")
        writes_on = bool(cfg.get("writes_on"))
        prompt = load_prompt(kind).format(domain=domain, writes_rule=WRITES_ON if writes_on else WRITES_OFF,
                                          skills_dir=cfg.get("skills_dir", ""))
        guidance = " ".join(str(job.get("guidance") or "").split())[:600]
        if guidance:
            prompt += GUIDANCE.format(guidance=guidance.replace("`", "'"))
        allowed = cfg["allowed_tools"] + cfg.get("readonly_extra_tools", [])
        if readonly:
            allowed = [t for t in allowed if not any(d in t for d in READONLY_DROP)]
        timeout_min = spec.get("timeout_minutes", cfg.get("timeout_minutes", 30))

        cmd = [cfg["claude_path"], "-p", "--output-format", "stream-json", "--verbose",
               "--max-turns", str(spec.get("max_turns", cfg.get("max_turns", 150))),
               "--permission-mode", cfg.get("permission_mode", "default"),
               "--model", cfg["model"],
               "--allowedTools", *allowed,
               "--disallowedTools", *cfg["disallowed_tools"]]

        send({"type": "job_start", **tag, "writes_on": writes_on})
        self.proc = subprocess.Popen(cmd, cwd=cfg["script_dir"], env=user_env(), stdin=subprocess.PIPE,
                                     stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                     encoding="utf-8", errors="replace", creationflags=NO_WINDOW)
        self.proc.stdin.write(prompt)
        self.proc.stdin.close()

        timer = threading.Timer(60 * timeout_min, self.timeout, [self.proc])
        timer.start()
        final_text, blocked, result, draft = "", None, None, None
        sheet = {}
        with open(log_path, "w", encoding="utf-8") as log:
            log.write(json.dumps({"job": job, "writes_on": writes_on}) + "\n")
            for line in self.proc.stdout:
                log.write(line)
                log.flush()
                try:
                    event = json.loads(line)
                except ValueError:
                    continue
                if event.get("type") == "assistant":
                    for part in event.get("message", {}).get("content", []):
                        if part.get("type") == "tool_use":
                            blocked = blocked_call(part, readonly) or sheet_guard(part, kind, sheet)
                            if blocked:
                                kill_tree(self.proc)
                                break
                            if "create_or_update_draft" in part.get("name", ""):
                                draft = part.get("input") or draft
                                sheet["drafted"] = True
                            step = step_for(part)
                            if step and step != self.step:
                                self.step = step
                                send({"type": "progress", **tag, "step": step})
                        elif part.get("type") == "text" and part.get("text", "").strip():
                            final_text = part["text"]
                    if blocked:
                        break
                elif event.get("type") == "result":
                    result = event
                    final_text = event.get("result") or final_text
        self.proc.wait()
        timer.cancel()

        summary = parse_summary(final_text)
        usage = {"cost_usd": result.get("total_cost_usd"), "minutes": round((result.get("duration_ms") or 0) / 60000, 1)} if result else None
        done = {"type": "job_done", **tag, "log": log_path, "usage": usage, "writes_on": writes_on}

        if blocked:
            send({**done, "ok": False, "error": f"Stopped: the run tried to call {blocked}, which the panel never allows."})
            return
        if self.cancelled:
            send({**done, "ok": False, "error": "Cancelled"})
            return
        if self.timed_out:
            send({**done, "ok": False, "error": f"Timed out after {timeout_min} minutes."})
            return
        if not result or result.get("is_error"):
            send({**done, "ok": False, "error": (final_text[-400:] or "Claude stopped without finishing. See the run log.")})
            return

        if kind == "start_outreach" and not writes_on and summary and summary.get("status") == "drafted":
            would_write({"action": "start_outreach", "domain": domain,
                         "skipped": ["block2_edits.js --log", "LinkedIn calendar reminder",
                                     "new_cadence.js (only after Calvin sends)"],
                         "draft_id": summary.get("draft_id"), "block2": summary.get("block2")})
        send({**done, "ok": True, "summary": summary, "text": final_text[-4000:]})


def main():
    runner = Runner()
    threading.Thread(target=runner.worker, daemon=True, name="runner").start()
    while True:
        msg = read_message()
        if msg is None:          # Chrome closed the port
            runner.cancel()
            return
        kind = msg.get("type")
        if kind == "ping":
            cfg = load_config()
            send({"type": "pong", "claude": os.path.exists(cfg["claude_path"]),
                  "writes_on": bool(cfg.get("writes_on")), "jobs": runner.snapshot()})
        elif kind == "run":
            job = msg.get("job") or {}
            key, tag = job_key(job), {"kind": job.get("kind"), "domain": job.get("domain")}
            if runner.current == key or key in runner.snapshot()["queued"]:
                send({"type": "progress", **tag, "step": runner.step or "Queued"})
            else:
                runner.jobs.put(job)
                if runner.current:
                    busy = runner.current.split(":", 1)
                    what = KINDS.get(busy[0], {}).get("label", busy[0])
                    send({"type": "progress", **tag, "step": f"Queued behind {what} for {busy[-1]}"})
        elif kind == "cancel":
            job = msg.get("job")
            runner.cancel(job_key(job) if job else None)


if __name__ == "__main__":
    main()
