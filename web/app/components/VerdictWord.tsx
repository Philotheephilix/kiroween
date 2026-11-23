/** ALIVE / MONSTER / UNKNOWN set in their verdict colours, as the CLI prints them. */
import { Glyph } from './glyphs.tsx';

export type VerdictName = 'ALIVE' | 'MONSTER' | 'UNKNOWN';
const MARK: Record<VerdictName, string> = { ALIVE: '✓', MONSTER: '☠', UNKNOWN: '?' };

export function VerdictWord({ verdict, mark = false }: { verdict: VerdictName; mark?: boolean }) {
  return (
    <strong className={`verdict verdict-${verdict.toLowerCase()}`}>
      {mark ? (
        <>
          <Glyph char={MARK[verdict]} />{' '}
        </>
      ) : null}
      {verdict}
    </strong>
  );
}
