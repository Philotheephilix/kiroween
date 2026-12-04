import { MonsterFlash } from '../components/MonsterFlash.tsx';
import { Terminal } from '../components/Terminal.tsx';
import type { DemoLine } from '../replay.ts';
import { repoFile } from '../site.ts';

export function Demo({ lines }: { lines: DemoLine[] }) {
  return (
    <section
      className="band scene"
      id="demo-section"
      aria-labelledby="demo-title"
      data-scene=""
      data-scene-level="0.55"
      data-scene-tone="0"
      data-play="false"
    >
      <h2 id="demo-title" data-field="focus">
        Watch it catch a tamper
      </h2>
      <p className="lede" data-field="focus">
        A real run of <a href={repoFile('cli/scripts/demo.sh')}>cli/scripts/demo.sh</a>, replayed. The clean install is ALIVE. One line appended to{' '}
        <code>is-odd</code> makes it a MONSTER, and the scan exits 1.
      </p>
      <MonsterFlash>
        <Terminal id="demo" lines={lines} title="~/autopsy-demo" label="Recorded terminal session: a clean scan, a tamper, and a second scan" />
      </MonsterFlash>
    </section>
  );
}
