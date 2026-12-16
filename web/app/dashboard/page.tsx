import { Nav } from '../nav';
import {
  loadDashboard, longDate, callState, breakInOpen, htcOpen,
  CallPrepSection, BreakInSection, EscalateSection,
} from './sections';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

/**
 * The command center. Three things, in the order Calvin uses them in the
 * morning, and nothing else:
 *
 *   1. Call prep        Daily Call Prep task, 6:41am weekdays
 *   2. Break-In queue   Daily Break-In List task, 6:52am weekdays
 *   3. HTC escalations  HTC Escalation task, 8:52am Tue and Thu
 *
 * The sections live in ./sections so the side panel's Home view (/panel)
 * renders exactly the same thing.
 */
export default async function Dashboard() {
  const d = await loadDashboard();
  const calls = callState(d);
  const htc = htcOpen(d);

  return (
    <div className="wrap">
      <Nav current="/dashboard" />

      <div className="cc-head">
        <div className="cc-date">{longDate(d.today)}</div>
        <div className="cc-sum mono">
          <span><b>{calls.today ? calls.items.length : 0}</b> calls</span>
          <span><b>{breakInOpen(d)}</b> to break in</span>
          <span className={htc ? 'warn-txt' : ''}><b>{htc}</b> to escalate</span>
        </div>
      </div>

      <CallPrepSection d={d} />
      <BreakInSection d={d} />
      <EscalateSection d={d} />

      <footer>
        Written each morning by the Daily Call Prep, Daily Break-In List and HTC Escalation
        scheduled tasks into <span className="mono">os_daily_feed</span>.
      </footer>
    </div>
  );
}
