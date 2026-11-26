import { Terminal } from '../components/Terminal.tsx';
import type { DemoLine } from '../replay.ts';
import { repoFile } from '../site.ts';

export function Demo({ lines }: { lines: DemoLine[] }) {
  return (
    <section className="band" id="demo-section" aria-labelledby="demo-title">
      <h2 id="demo-title">Watch it catch a tamper</h2>
      <p className="lede">
        A real run of <a href={repoFile('cli/scripts/demo.sh')}>cli/scripts/demo.sh</a>, replayed. The clean install is ALIVE. One line
        appended to <code>is-odd</code> makes it a MONSTER, and the scan exits 1.
      </p>
      <Terminal id="demo" lines={lines} title="~/depguard-demo" label="Recorded terminal session: a clean scan, a tamper, and a second scan" />
    </section>
  );
}
