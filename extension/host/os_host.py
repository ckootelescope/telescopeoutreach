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

Messages in:   {"type":"ping"}  {"type":"run","job":{"kind":"start_outreach","domain":"x.com"}}  {"type":"cancel"}
Messages out:  pong | job_start | progress | job_done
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

BLOCKED_WORDS = ("send", "delete", "trash", "forward", "discard", "remove", "merge", "spam", "unsubscribe")
BLOCKED_BASH = ("send", "delete", "rm ", "del ", "remove-item", "--apply", "git ", "new_cadence", "cancel_sequence")
SAFE_BASH = ("node scripts/block2_check.js", "node scripts/block2_edits.js --log", "node scripts/tracker_lookup.js")

# tool name fragment -> what the panel shows while it runs
STEPS = [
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

PROMPT = """Run the Round 1 outreach flow for https://{domain} exactly as CLAUDE.md and
.claude/commands/outreach.md describe: Step 0 net-new check, owner check, research
subagent with the Writing Brief, the four-step Block 2 process, the checks, and the
Superhuman draft.

For the Step 0 tracker check run `node scripts/tracker_lookup.js {domain}` (read-only). Its
verdict is the tracker's answer; also read followups.json as outreach.md says.

You are running headless from the Telescope OS side panel. Nobody can answer a question
mid-run, so:
- Anything CLAUDE.md says to "stop and tell Calvin" or "ask Calvin" about (prior outreach,
  replied founder, live cadence, owned by someone else such as CG, Affinity contact within
  90 days, research grade C, ambiguous founder): STOP before drafting and explain why in the
  summary. A company that is not in the pipeline sheet, or has a blank owner, is Calvin's:
  draft it and add "not in the pipeline sheet" to flags.
- Drafts only. Create the Email 1 draft in Superhuman with create_or_update_draft,
  type "new", to = the founder's email only. Never send anything.
- Do NOT run new_cadence.js, do NOT create calendar events, do NOT write to Affinity, Gmail
  labels or Google Sheets. The cadence opens only after Calvin sends the email himself.
{writes_rule}

End your reply with exactly one fenced ```json block:
{{"status": "drafted" | "stopped", "reason": "<why, if stopped>", "company": "", "founder": "",
  "email": "", "linkedin": "", "subject": "", "draft_id": "", "thread_id": "",
  "block2": "<the middle paragraph>", "how_i_got_there": ["<one line each>"],
  "flags": ["<anything Calvin should check before sending>"]}}
"""

WRITES_OFF = """- Writes are OFF for this panel. Besides the Superhuman draft and files under research/,
  write nothing. Skip `block2_edits.js --log`; put what you would have logged in the
  summary instead."""
WRITES_ON = """- Writes are ON: log the paragraph with `node scripts/block2_edits.js --log` as CLAUDE.md says."""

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


def blocked_call(part):
    name = part.get("name", "")
    low = name.lower()
    if any(w in low for w in BLOCKED_WORDS):
        return name
    if name == "Bash":
        command = str((part.get("input") or {}).get("command", "")).lower().strip()
        # The two allowlisted checks carry the paragraph as an argument, and prose can
        # contain "send" or "delete". Judge them by the command, not the text.
        if command.startswith(SAFE_BASH) and not any(c in command for c in ";&|`$>"):
            return None
        if any(w in command for w in BLOCKED_BASH):
            return f"Bash: {command[:120]}"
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
        return {"running": self.current, "step": self.step, "queued": [j["domain"] for j in list(self.jobs.queue)]}

    def cancel(self):
        self.cancelled = True
        while not self.jobs.empty():
            self.jobs.get_nowait()
        kill_tree(self.proc)

    def timeout(self, proc):
        self.timed_out = True
        kill_tree(proc)

    def worker(self):
        while True:
            job = self.jobs.get()
            self.cancelled = self.timed_out = False
            self.current, self.step = job.get("domain"), "Starting"
            try:
                self.run_job(job)
            except Exception as exc:  # report and keep going
                send({"type": "job_done", "domain": job.get("domain"), "ok": False, "error": str(exc)})
            finally:
                self.current, self.step = None, None

    def run_job(self, job):
        cfg = load_config()
        domain = re.sub(r"[^a-z0-9.-]", "", str(job.get("domain", "")).lower())
        if job.get("kind") != "start_outreach" or not domain:
            send({"type": "job_done", "domain": domain, "ok": False, "error": "unknown job"})
            return
        os.makedirs(RUNS_DIR, exist_ok=True)
        log_path = os.path.join(RUNS_DIR, f"{datetime.now():%Y-%m-%d_%H%M%S}-{domain}.jsonl")
        writes_on = bool(cfg.get("writes_on"))
        prompt = PROMPT.format(domain=domain, writes_rule=WRITES_ON if writes_on else WRITES_OFF)

        cmd = [cfg["claude_path"], "-p", "--output-format", "stream-json", "--verbose",
               "--max-turns", str(cfg.get("max_turns", 150)),
               "--permission-mode", cfg.get("permission_mode", "default"),
               "--model", cfg["model"],
               "--allowedTools", *cfg["allowed_tools"],
               "--disallowedTools", *cfg["disallowed_tools"]]

        send({"type": "job_start", "domain": domain, "writes_on": writes_on})
        self.proc = subprocess.Popen(cmd, cwd=cfg["script_dir"], env=user_env(), stdin=subprocess.PIPE,
                                     stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                     encoding="utf-8", errors="replace", creationflags=NO_WINDOW)
        self.proc.stdin.write(prompt)
        self.proc.stdin.close()

        timer = threading.Timer(60 * cfg.get("timeout_minutes", 30), self.timeout, [self.proc])
        timer.start()
        final_text, blocked, result, draft = "", None, None, None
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
                            blocked = blocked_call(part)
                            if blocked:
                                kill_tree(self.proc)
                                break
                            if "create_or_update_draft" in part.get("name", ""):
                                draft = part.get("input") or draft
                            step = step_for(part)
                            if step and step != self.step:
                                self.step = step
                                send({"type": "progress", "domain": domain, "step": step})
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
        done = {"type": "job_done", "domain": domain, "log": log_path, "usage": usage, "writes_on": writes_on}

        if blocked:
            send({**done, "ok": False, "error": f"Stopped: the run tried to call {blocked}, which the panel never allows."})
            return
        if self.cancelled:
            send({**done, "ok": False, "error": "Cancelled"})
            return
        if self.timed_out:
            send({**done, "ok": False, "error": f"Timed out after {cfg.get('timeout_minutes', 30)} minutes."})
            return
        if not result or result.get("is_error"):
            send({**done, "ok": False, "error": (final_text[-400:] or "Claude stopped without finishing. See the run log.")})
            return

        if not writes_on and summary and summary.get("status") == "drafted":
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
            if runner.current == job.get("domain") or job.get("domain") in runner.snapshot()["queued"]:
                send({"type": "progress", "domain": job.get("domain"), "step": runner.step or "Queued"})
            else:
                runner.jobs.put(job)
                if runner.current:
                    send({"type": "progress", "domain": job.get("domain"), "step": f"Queued behind {runner.current}"})
        elif kind == "cancel":
            runner.cancel()


if __name__ == "__main__":
    main()
