'use client';
import { useState } from 'react';
import type { Evidence, LaneResult, Scenario } from '@/lib/evidence';
import { checkDerived, checkGuard, checkLogs, checkRecord, summarise, type CheckLine, type VerifyReport } from '@/lib/verify';
import { Icon } from './Icon';

const GROUPS: Array<[CheckLine['group'], string]> = [
  ['record', 'From the execution record'],
  ['guard', 'From the guard’s own on-chain records'],
  ['derived', 'Re-derived with your browser’s own SHA-256'],
  ['logs', 'Program logs'],
];

/** "Check my work": recompute everything this result claims, here, with no server call. */
export function VerifyPanel({ evidence, scenario, result }: { evidence: Evidence; scenario: Scenario; result: LaneResult }) {
  const [state, setState] = useState<'idle' | 'running' | 'done'>('idle');
  const [report, setReport] = useState<VerifyReport | null>(null);

  const run = async () => {
    setState('running');
    const sync = [...checkRecord(evidence, scenario, result), ...checkGuard(scenario, result)];
    const derived = await checkDerived(scenario, result);
    const logs = await checkLogs(result);
    setReport(summarise([...sync, ...derived, ...logs]));
    setState('done');
  };

  return (
    <section className="verify" aria-labelledby={`verify-h-${scenario.id}-${result.lane}`}>
      <div className="verify__head">
        <h3 id={`verify-h-${scenario.id}-${result.lane}`}>Check my work</h3>
        <p className="muted">Recomputes this result in your browser: the numbers, the guard’s receipt bytes and their hash, the combined cost from the chain’s own records, and the program logs. No server is asked to agree.</p>
        <button type="button" className="btn btn--ghost" onClick={() => void run()} disabled={state === 'running'}>
          <Icon name="shield" /> {state === 'running' ? 'Checking…' : state === 'done' ? 'Check again' : 'Check my work'}
        </button>
      </div>
      <div role="status" aria-live="polite" className="verify__out">
        {report ? (
          <>
            <p className={`verify__sum verify__sum--${report.fail > 0 ? 'bad' : 'good'}`}>
              {report.fail > 0
                ? `${report.fail} check${report.fail > 1 ? 's' : ''} failed. ${report.pass} passed.`
                : `${report.pass} of ${report.pass + report.fail + report.na} checks passed${report.na > 0 ? `; ${report.na} not applicable` : ''}.`}
            </p>
            {GROUPS.map(([g, title]) => {
              const ls = report.lines.filter((l) => l.group === g);
              if (ls.length === 0) return null;
              return (
                <div key={g} className="verify__group">
                  <h4>{title}</h4>
                  <ul className="list-plain">
                    {ls.map((l) => (
                      <li key={l.id} className={`vline vline--${l.state}`}>
                        <span className="vline__mark" aria-hidden="true">
                          <Icon name={l.state === 'pass' ? 'check' : l.state === 'fail' ? 'cross' : 'dash'} />
                        </span>
                        <span>
                          <span className="sr-only">{l.state === 'pass' ? 'Passed: ' : l.state === 'fail' ? 'Failed: ' : 'Not applicable: '}</span>
                          <strong>{l.label}</strong>
                          <span className="vline__detail">{l.detail}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </>
        ) : null}
      </div>
    </section>
  );
}
