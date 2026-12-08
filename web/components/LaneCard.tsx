import Link from 'next/link';
import type { Evidence, LaneResult, Scenario } from '@/lib/evidence';
import { laneName, outcomeWord, verdictInfo } from '@/lib/evidence-view';
import { fmtSol } from '@/lib/format';
import { generateSwatch } from '@/lib/swatch';
import { swatchInputFor } from '@/lib/verify';
import { Icon, type IconName } from './Icon';
import { SwatchSvg } from './Swatch';

const GLYPH: Record<string, IconName> = { commit: 'check', reject: 'stop', leak: 'warn', change: 'alert', wrong: 'ban', na: 'dash' };

export function VerdictBadge({ verdict }: { verdict: LaneResult['verdict'] }) {
  const v = verdictInfo(verdict);
  return (
    <span className={`verdict verdict--${v.tone}`}>
      <Icon name={GLYPH[v.glyph] ?? 'info'} /> {v.label}
    </span>
  );
}

/** One lane's recorded result for one scenario: swatch, what the user is left with, verdict. */
export function LaneCard({ evidence, scenario, result, href, heading = 'h4' }: { evidence: Evidence; scenario: Scenario; result: LaneResult; href?: string; heading?: 'h3' | 'h4' }) {
  const sw = generateSwatch(swatchInputFor(scenario, result, scenario.conditions.sell_atoms));
  const v = verdictInfo(result.verdict);
  const H = heading;
  const dE = result.delta.exposure_atoms;
  return (
    <article className={`lane lane--${v.tone}`} data-lane={result.lane} data-verdict={result.verdict}>
      <header className="lane__head">
        <span className="lane__id" aria-hidden="true">{result.lane}</span>
        <H className="lane__name">{laneName(evidence, result.lane)}</H>
      </header>
      <div className="lane__body">
        <SwatchSvg swatch={sw} verdictLabel={v.label} size={72} />
        <div className="lane__text">
          <p className="lane__headline">{result.headline}</p>
          <p className="lane__meta">
            <VerdictBadge verdict={result.verdict} />
            <span className="faint">{outcomeWord(result)}</span>
          </p>
          <p className="lane__delta num">{dE === 0n ? 'Net exposure unchanged' : `Net exposure changed by ${fmtSol(dE, { sign: true })} SOL`}</p>
        </div>
      </div>
      {href ? (
        <p className="lane__link">
          <Link href={href}>Open receipt <Icon name="arrow-right" /></Link>
        </p>
      ) : null}
    </article>
  );
}
