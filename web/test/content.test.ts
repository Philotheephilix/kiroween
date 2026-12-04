/**
 * The page's words against the repository they describe: commands that are
 * safe to paste, the README's Action snippet verbatim, the CLI's exit codes
 * and finding catalogue, and what .kiro/ and kiro-power/ really hold.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ACTION_STEPS,
  ACTION_WORKFLOW,
  CONSULTS,
  CREW,
  KIRO,
  LIMITS,
  MCP_CONFIG,
  STEPS,
  VERDICTS,
  checkAgainstCatalogue,
  cliCommands,
  dataUrl,
  heroCommand,
} from '../app/content.ts';
import type { CatalogueEntry } from '../app/release.ts';

const web = fileURLToPath(new URL('..', import.meta.url));
const repo = join(web, '..');
const read = (path: string) => readFileSync(join(repo, path), 'utf8');

/** Every source file the page is built from. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.(tsx?|css)$/.test(entry.name) ? [path] : [];
  });
}

describe('commands on the page', () => {
  const version = '0.1.0';

  it('install the package by its npm name, pinned, and scan with the autopsy binary', () => {
    assert.equal(heroCommand(version), 'npm i -g autopsy-cli@0.1.0 && autopsy scan');
    assert.match(cliCommands(version), /^npm i -g autopsy-cli@0\.1\.0$/m);
    assert.match(cliCommands(version), /^autopsy scan /m);
  });

  it('never run npx inside the scanned project: only from ~, with an absolute path', () => {
    const npxLines = cliCommands(version)
      .split('\n')
      .filter((line) => /\bnpx\b/.test(line));
    assert.ok(npxLines.length > 0);
    for (const line of npxLines) assert.match(line, /^cd ~ && npx --yes autopsy-cli@0\.1\.0 scan \/\S+/);
  });

  it('never show npx autopsy or npx depguard (unrelated packages on npm; autopsy-cli is fine), nor claims about tools it does not use', () => {
    for (const file of sources(join(web, 'app'))) {
      const text = readFileSync(file, 'utf8');
      assert.doesNotMatch(text, /npx\s+(--yes\s+)?autopsy(?!-cli)/, file);
      assert.doesNotMatch(text, /npx\s+(--yes\s+)?depguard/, file);
      assert.doesNotMatch(text, /\b(pacote|ssri)\b/i, file);
      assert.doesNotMatch(text, /re-?pack(s|ed|ing)? (the|every|each)/i, file);
    }
  });
});

describe('before the package is on npm', () => {
  it('every install guide says how to install from a clone, and the MCP tab warns too', () => {
    // release.json is written by the build only: a fresh clone has none, which means "not on the registry yet".
    const releasePath = join(repo, 'web/app/release.json');
    const release = existsSync(releasePath) ? (JSON.parse(readFileSync(releasePath, 'utf8')) as { onRegistry?: boolean | null }) : { onRegistry: null };
    if (release.onRegistry === true) return;
    for (const file of ['README.md', 'cli/README.md']) assert.match(read(file), /from a clone(?: instead)?: `git clone https:\/\/github\.com\/Philotheephilix\/kiroween && cd kiroween\/cli && npm ci && npm i -g/);
    assert.match(read('kiro-power/skills/autopsy/SKILL.md'), /installed from a clone of the repository/);
    assert.match(read('web/app/sections/Install.tsx'), /function McpPanel[\s\S]*?<Unpublished release=\{release\} \/>/);
  });

  it('the build counts the package as published only when the registry serves this very tarball', () => {
    const script = read('web/scripts/pack-cli.mjs');
    assert.match(script, /registry\.npmjs\.org\/\$\{encodeURIComponent\(name\)\}\/\$\{encodeURIComponent\(version\)\}/);
    assert.match(script, /published\?\.dist\?\.integrity === integrity/);
  });
});

describe('snippets', () => {
  it('the Action steps are the README snippet, verbatim', () => {
    const readme = read('README.md');
    const block = /## CI: GitHub Action\s+```yaml\n([\s\S]*?)\n```/.exec(readme)?.[1];
    assert.equal(ACTION_STEPS, block);
    assert.match(ACTION_STEPS, /npm ci --ignore-scripts[\s\S]*Philotheephilix\/kiroween@v0\.1\.0/);
  });

  it('the downloadable workflow wraps those exact steps under jobs.autopsy.steps, read-only', () => {
    assert.match(ACTION_WORKFLOW, /^permissions:\n {2}contents: read$/m);
    const steps = ACTION_WORKFLOW.split('    steps:\n')[1] ?? '';
    assert.equal(
      steps
        .trimEnd()
        .split('\n')
        .map((line) => line.slice(6))
        .join('\n'),
      ACTION_STEPS,
    );
  });

  it('the MCP config runs the global autopsy binary', () => {
    const config = JSON.parse(MCP_CONFIG);
    const server = config.mcpServers['autopsy'];
    assert.equal(server.command, 'autopsy');
    assert.deepEqual(server.args, ['mcp']);
  });

  it('download as data: URLs that decode back to the snippet', () => {
    const url = dataUrl(MCP_CONFIG, 'application/json');
    assert.ok(url.startsWith('data:application/json;charset=utf-8,'));
    assert.equal(decodeURIComponent(url.slice(url.indexOf(',') + 1)), `${MCP_CONFIG}\n`);
  });
});

describe('facts', () => {
  it('the verdict strip uses the CLI exit codes', () => {
    const types = read('cli/src/types.ts');
    const exit = /export const EXIT = \{([^}]*)\}/.exec(types)?.[1] ?? '';
    const code = (name: string) => Number(new RegExp(`${name}: (\\d+)`).exec(exit)?.[1]);
    const byLabel = Object.fromEntries(VERDICTS.map((v) => [v.label, v.exit]));
    assert.deepEqual(byLabel, {
      ALIVE: code('ALIVE'),
      '? UNVERIFIED': code('ALIVE'),
      MONSTER: code('MONSTER'),
      error: code('ERROR'),
      UNKNOWN: code('UNKNOWN_STRICT'),
    });
  });

  it('the crew is the four organs, in order', () => {
    assert.deepEqual(
      CREW.map((c) => c.organ),
      ['byte-diff', 'script-sniffer', 'provenance', 'graph-drift'],
    );
    for (const organ of CREW) assert.ok(existsSync(join(repo, 'cli/src/crew', `${organ.organ}.ts`)), organ.organ);
  });

  it('every example finding is in the CLI catalogue, under its organ and severity', () => {
    const catalogue = read('cli/src/catalogue.ts');
    for (const { organ, example } of CREW) {
      const entry = new RegExp(`${example.code}: \\{[^}]*?organ: '([^']+)'[^}]*?severity: '([^']+)'`).exec(catalogue);
      assert.ok(entry, `${example.code} is not in cli/src/catalogue.ts`);
      assert.equal(entry[1], organ);
      assert.equal(entry[2], example.severity);
    }
  });

  it('the consultants are the seal, advisories and SARIF, and their codes are in the catalogue', () => {
    assert.deepEqual(
      CONSULTS.map((c) => c.kind),
      ['seal', 'advisories', 'sarif'],
    );
    const catalogue = read('cli/src/catalogue.ts');
    for (const { kind, example } of CONSULTS) {
      if (!example) continue;
      const entry = new RegExp(`${example.code}: \\{[^}]*?organ: '([^']+)'[^}]*?severity: '([^']+)'`).exec(catalogue);
      assert.ok(entry, `${example.code} is not in cli/src/catalogue.ts`);
      assert.equal(entry[1], kind);
      assert.equal(entry[2], example.severity);
    }
    const cli = read('cli/src/cli.ts');
    for (const flag of ['--sarif', '--advisories', 'autopsy seal']) assert.ok(cli.includes(flag), flag);
  });

  it('checkAgainstCatalogue fails the build on a missing code or a wrong organ or severity', () => {
    const good: CatalogueEntry[] = [
      ...CREW.map(({ organ, example }) => ({ code: example.code, organ, severity: example.severity, meaning: '', remedy: '' })),
      ...CONSULTS.flatMap(({ kind, example }) => (example ? [{ code: example.code, organ: kind, severity: example.severity, meaning: '', remedy: '' }] : [])),
    ];
    assert.doesNotThrow(() => checkAgainstCatalogue(good));
    assert.doesNotThrow(() => checkAgainstCatalogue([]));
    assert.throws(() => checkAgainstCatalogue(good.slice(1)), /does not define/);
    assert.throws(() => checkAgainstCatalogue(good.map((e, i) => (i === 0 ? { ...e, organ: 'provenance' } : e))), /catalogue says provenance/);
    assert.throws(() => checkAgainstCatalogue(good.map((e, i) => (i === 0 ? { ...e, severity: 'warn' } : e))), /catalogue says warn/);
  });

  it('the page stays short: five steps, at most seven limits', () => {
    assert.equal(STEPS.length, 5);
    assert.ok(LIMITS.length >= 5 && LIMITS.length <= 7);
  });
});

describe('the /.kiro tiles match the repository', () => {
  const tile = (path: string) => {
    const found = KIRO.find((t) => t.path === path);
    assert.ok(found, path);
    return found;
  };
  const names = (dir: string, ext: string) =>
    readdirSync(join(repo, dir))
      .filter((f) => f.endsWith(ext))
      .map((f) => f.slice(0, -ext.length))
      .sort();

  it('every tile links to something that exists', () => {
    for (const t of KIRO) assert.ok(existsSync(join(repo, t.href)), t.href);
  });

  it('specs and steering list exactly what is there', () => {
    assert.deepEqual([...tile('.kiro/specs/').items].sort(), readdirSync(join(repo, '.kiro/specs')).sort());
    assert.deepEqual([...tile('.kiro/steering/').items].sort(), names('.kiro/steering', '.md'));
  });

  it('hooks name each hook file', () => {
    const files = names('.kiro/hooks', '.json');
    const items = tile('.kiro/hooks/').items.map((item) => item.toLowerCase().replaceAll(' ', '-'));
    assert.deepEqual(items.sort(), files);
  });

  it('agents are the coroner and one maintainer per organ', () => {
    assert.deepEqual(names('.kiro/agents', '.json'), ['byte-diff', 'chief-examiner', 'coroner', 'graph-drift', 'provenance', 'script-sniffer']);
    assert.deepEqual(tile('.kiro/agents/').items, ['coroner', 'chief-examiner', '4 organ maintainers']);
  });

  it('the Kiro power holds an MCP server and the autopsy skill', () => {
    assert.ok(existsSync(join(repo, 'kiro-power/mcp.json')));
    assert.ok(existsSync(join(repo, 'kiro-power/skills/autopsy/SKILL.md')));
  });
});
