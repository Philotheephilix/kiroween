import { Track } from '../components/diagrams/Track.tsx';
import { repoFile } from '../site.ts';

/** When it checks: the agent guard's hooks and shims, MCP and the CI gate, along an agent's session (README "Agent guard"). */
export function Guard() {
  return (
    <section
      className="band scene"
      id="guard"
      aria-labelledby="guard-title"
      data-scene=""
      data-scene-level="0.55"
      data-scene-tone="0"
      data-play="false"
    >
      <h2 id="guard-title" data-field="focus">
        When it checks
      </h2>
      <p className="lede" data-field="focus">
        Wherever code is about to run. The agent guard hooks into Kiro and Claude Code; shims catch what a command line hides.{' '}
        <a href={`${repoFile('README.md')}#agent-guard`}>How the guard works</a>
      </p>
      <Track portrait={false} className="figure figure-wide" view="80 330 1760 492" />
      <Track portrait className="figure figure-tall" view="0 22 600 766" />
    </section>
  );
}
