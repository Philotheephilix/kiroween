import { homedir } from 'node:os';
import path from 'node:path';

/**
 * Reads a shell command line the way `autopsy guard` needs to
 * (.kiro/specs/agent-guard, Requirement 2): which parts of it run project
 * code (npm test, npx, node, a node_modules/.bin tool), which install
 * packages (npm install, npm ci), and in which directory each one runs.
 *
 * It is a conservative reader, not a shell: it splits on `&&`, `||`, `;`,
 * `|`, `&` and newlines, honours quotes and backslashes, drops redirections,
 * looks inside `$(…)`, backticks, `sh -c '…'` and `eval`, and follows `cd`
 * and `npm --prefix`. Heredoc bodies (`<<EOF` … `EOF`) are data: they are
 * skipped, never classified and never rewritten, except that the `$(…)` and
 * backticks of an unquoted one are read (the shell runs them) and a body fed
 * to a shell (`sh <<EOF`, `cat <<EOF | sh`) is read as a script. Anything it
 * cannot read that still mentions npm, npx, node or another package manager
 * counts as running project code. It never executes anything and never throws.
 */

export type StepKind = 'runs-code' | 'installs';
/** How the command line is quoted: a POSIX shell (execute_bash, Bash) or PowerShell (execute_pwsh: backslashes are literal, the backtick escapes). */
export type Flavor = 'posix' | 'powershell';
export type Manager = 'npm' | 'yarn' | 'pnpm' | 'bun' | 'node';

export interface Step {
  kind: StepKind;
  /** Who runs it: a package manager, or node / a project tool ('node'). */
  manager: Manager;
  /** Absolute directory the step runs in (or, for `node <file>`, the file's directory). */
  dir: string;
  /** The step as written (one segment of the command), for messages. */
  text: string;
  /** npm installs only: `--ignore-scripts` is already on the segment. */
  ignoresScripts?: boolean;
  /**
   * npm installs only: offset in the original command right after the npm
   * subcommand, where ` --ignore-scripts` can be inserted. Undefined when the
   * segment came from inside a quoted string (`sh -c '…'`, `$(…)`), which
   * cannot be rewritten in place.
   */
  insertAt?: number;
  /** npm install-test / it / install-ci-test / cit: installs, then runs the test script. */
  thenRuns?: boolean;
}

/** Package managers and node: a command line that names none of these (or a known runner) is never anything but 'other'. */
export const MANAGERS = ['npm', 'npx', 'node', 'nodejs', 'pnpm', 'pnpx', 'yarn', 'yarnpkg', 'bun', 'bunx', 'corepack'] as const;

/**
 * Tools that load code from the project's node_modules when they run (test
 * runners, bundlers, linters, dev servers): as the first word of a command,
 * they run project code. Not exhaustive: anything run from node_modules/.bin
 * by path is caught too.
 */
export const RUNNERS: ReadonlySet<string> = new Set([
  'tsx', 'ts-node', 'ts-node-esm', 'vitest', 'jest', 'mocha', 'ava', 'tap', 'c8', 'nyc',
  'next', 'nuxt', 'nuxi', 'vite', 'webpack', 'webpack-cli', 'webpack-dev-server', 'rollup', 'rolldown', 'esbuild', 'parcel', 'tsup', 'turbo', 'nx', 'lerna',
  'tsc', 'eslint', 'prettier', 'babel', 'swc', 'biome', 'stylelint', 'nodemon', 'concurrently', 'npm-run-all', 'run-s', 'run-p', 'cross-env', 'dotenv',
  'playwright', 'cypress', 'karma', 'astro', 'remix', 'svelte-kit', 'gatsby', 'react-scripts', 'expo', 'storybook', 'ng', 'vue-cli-service', 'electron',
  'prisma', 'drizzle-kit', 'knex', 'typeorm', 'hardhat', 'wrangler', 'serverless', 'sls', 'cdk', 'docusaurus', 'vuepress', 'vitepress',
]);

/** Commands whose arguments are data, never executed: `echo npm test` and `git commit -m "npm test"` run nothing. */
const HARMLESS: ReadonlySet<string> = new Set([
  'echo', 'printf', 'git', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'cat', 'bat', 'ls', 'll', 'dir', 'head', 'tail', 'less', 'more', 'wc', 'sort', 'uniq',
  'sed', 'awk', 'cut', 'tr', 'diff', 'cmp', 'cp', 'mv', 'rm', 'mkdir', 'rmdir', 'touch', 'chmod', 'chown', 'ln', 'pwd', 'which', 'where', 'type', 'whereis',
  'file', 'stat', 'du', 'df', 'tar', 'zip', 'unzip', 'gzip', 'gunzip', 'curl', 'wget', 'jq', 'yq', 'tree', 'basename', 'dirname', 'realpath', 'readlink',
  'tee', 'xxd', 'hexdump', 'od', 'strings', 'base64', 'sha256sum', 'sha512sum', 'sha1sum', 'shasum', 'md5sum', 'date', 'sleep', 'whoami', 'id', 'uname',
  'hostname', 'ps', 'kill', 'pkill', 'man', 'history', 'export', 'unset', 'set', 'alias', 'true', 'false', 'test', '[', '[[', 'read', 'wait', 'jobs', 'clear',
  'code', 'open', 'gh', 'get-content', 'get-childitem', 'select-string', 'write-output', 'write-host', 'set-location', 'test-path', 'remove-item', 'copy-item',
]);

/** Shell words that only introduce the command after them. */
const KEYWORDS: ReadonlySet<string> = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', '{', '}', '!', 'time', 'esac', ';;']);

/** Commands that run the rest of their arguments as a command, with the option words they take a value for. */
const WRAPPERS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['env', new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string'])],
  ['command', new Set<string>()],
  ['exec', new Set(['-a'])],
  ['nohup', new Set<string>()],
  ['nice', new Set(['-n', '--adjustment'])],
  ['ionice', new Set(['-c', '-n', '-p'])],
  ['sudo', new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-r', '-t', '-U', '--user', '--group'])],
  ['doas', new Set(['-u', '-C'])],
  ['timeout', new Set(['-k', '-s', '--kill-after', '--signal'])],
  ['stdbuf', new Set(['-i', '-o', '-e'])],
  ['xargs', new Set(['-I', '-i', '-n', '-L', '-l', '-P', '-d', '-E', '-e', '-s', '-a', '--max-args', '--max-procs', '--delimiter', '--arg-file'])],
  ['caffeinate', new Set<string>()],
  ['unbuffer', new Set<string>()],
  ['dotenvx', new Set<string>()],
  ['corepack', new Set<string>()],
]);

const SHELLS: ReadonlySet<string> = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'ash']);
const POWERSHELLS: ReadonlySet<string> = new Set(['pwsh', 'powershell']);

// ───────────────────────────── lexing ─────────────────────────────

interface Word {
  /** The word with quotes and escapes removed. */
  text: string;
  /** Raw span in the source string. */
  start: number;
  end: number;
  /** Holds an expansion ($VAR, $(…), `…`): its value is not known. */
  dynamic: boolean;
}

interface Segment {
  words: Word[];
  /** The segment's raw text. */
  raw: string;
}

/** A heredoc body: the lines after the command line that opened it, up to (not including) its terminator line. */
interface Body {
  /** Raw span of the body in the source. */
  start: number;
  end: number;
  /** The delimiter was quoted (`<<'EOF'`, `<<"EOF"`, `<<\\EOF`): the shell expands nothing in the body. */
  quoted: boolean;
}

interface Lexed {
  segments: Segment[];
  /** Command text found inside $(…), `…`, <(…), >(…) and ((…)). */
  nested: string[];
  /** Heredoc bodies, in order: data, never lexed as commands. */
  bodies: Body[];
  /** False when a quote or a substitution was never closed. */
  complete: boolean;
}

const MAX_DEPTH = 8;

/** A heredoc operator (`<<WORD`, `<<-WORD`, `<<'WORD'`, `<<"WORD"`, `<<\\WORD`) whose body is still to come. */
interface Heredoc {
  /** The delimiter, quotes removed: the body ends at a line exactly equal to it. */
  word: string;
  /** `<<-`: leading tabs are stripped from each body line before it is compared. */
  strip: boolean;
  quoted: boolean;
}

/** Characters that end an unquoted shell word. */
const WORD_END = ' \t\r\n;&|<>()';

/**
 * The heredoc operator at `at` (`<<` that is not `<<<`) and its delimiter
 * word, or undefined when there is no readable delimiter (then the caller
 * reads `<<` as a plain redirection, as it always did).
 */
function readHeredoc(src: string, at: number): { doc: Heredoc; next: number } | undefined {
  const n = src.length;
  let j = at + 2;
  const strip = src[j] === '-';
  if (strip) j++;
  while (src[j] === ' ' || src[j] === '\t') j++;
  let word = '';
  let quoted = false;
  let any = false;
  while (j < n && !WORD_END.includes(src[j] as string)) {
    const c = src[j] as string;
    any = true;
    if (c === "'") {
      const close = src.indexOf("'", j + 1);
      if (close < 0) return undefined;
      word += src.slice(j + 1, close);
      quoted = true;
      j = close + 1;
    } else if (c === '"') {
      let k = j + 1;
      while (k < n && src[k] !== '"') {
        if (src[k] === '\\' && k + 1 < n && '"\\$`'.includes(src[k + 1] as string)) k++;
        word += src[k];
        k++;
      }
      if (k >= n) return undefined;
      quoted = true;
      j = k + 1;
    } else if (c === '\\') {
      if (j + 1 >= n) return undefined;
      if (src[j + 1] !== '\n') word += src[j + 1];
      quoted = true;
      j += 2;
    } else {
      word += c;
      j++;
    }
  }
  // `<<''` is a real (empty) delimiter; `<<` followed by nothing is not a heredoc.
  if (!any) return undefined;
  return { doc: { word, strip, quoted }, next: j };
}

/**
 * The bodies of the pending heredocs, read line by line from `from` (just
 * after the newline that ends their command line), each up to its terminator
 * line. An unterminated heredoc takes the rest of the text as its body.
 */
function readBodies(src: string, from: number, pending: readonly Heredoc[], bodies: Body[]): number {
  const n = src.length;
  let pos = from;
  for (const doc of pending) {
    const start = pos;
    let end = n;
    while (pos < n) {
      const eol = src.indexOf('\n', pos);
      const lineEnd = eol < 0 ? n : eol;
      const line = src.slice(pos, lineEnd);
      if ((doc.strip ? line.replace(/^\t+/, '') : line) === doc.word) {
        end = pos;
        pos = eol < 0 ? n : eol + 1;
        break;
      }
      pos = eol < 0 ? n : eol + 1;
    }
    bodies.push({ start, end: pos >= n && end === n ? n : end, quoted: doc.quoted });
    if (pos >= n) break;
  }
  return pos;
}

/**
 * The text up to the parenthesis that closes one opened just before `from`,
 * quote-aware and (unless `heredocs` is false, as in arithmetic) skipping
 * heredoc bodies, so a `)` or a quote in a body does not end it.
 */
function readParen(src: string, from: number, heredocs = true): { inner: string; next: number; closed: boolean } {
  let depth = 1;
  let quote: string | undefined;
  let pending: Heredoc[] = [];
  for (let i = from; i < src.length; i++) {
    const c = src[i];
    if (quote !== undefined) {
      if (c === '\\' && quote === '"') i++;
      else if (c === quote) quote = undefined;
      continue;
    }
    if (c === '\\') i++;
    else if (c === "'" || c === '"') quote = c;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return { inner: src.slice(from, i), next: i + 1, closed: true };
    else if (c === '<' && src[i + 1] === '<') {
      if (src[i + 2] === '<') {
        i += 2;
        continue;
      }
      const op = heredocs ? readHeredoc(src, i) : undefined;
      if (op === undefined) i++;
      else {
        pending.push(op.doc);
        i = op.next - 1;
      }
    } else if (c === '\n' && pending.length > 0) {
      i = readBodies(src, i + 1, pending, []) - 1;
      pending = [];
    }
  }
  return { inner: src.slice(from), next: src.length, closed: false };
}

/**
 * The command text of each `$(…)` and backtick in an unquoted heredoc body:
 * the shell expands those before the command reads the body, so they run.
 * Quotes are literal in a body; a backslash escapes `$`, the backtick and itself.
 */
function bodySubstitutions(text: string): { inner: string[]; closed: boolean } {
  const inner: string[] = [];
  let closed = true;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') {
      i++;
      continue;
    }
    const read = c === '$' && text[i + 1] === '(' ? readParen(text, i + 2, text[i + 2] !== '(') : c === '`' ? readBacktick(text, i + 1) : undefined;
    if (read === undefined) continue;
    inner.push(read.inner);
    if (!read.closed) closed = false;
    i = read.next - 1;
  }
  return { inner, closed };
}

function readBacktick(src: string, from: number): { inner: string; next: number; closed: boolean } {
  for (let i = from; i < src.length; i++) {
    if (src[i] === '\\') i++;
    else if (src[i] === '`') return { inner: src.slice(from, i), next: i + 1, closed: true };
  }
  return { inner: src.slice(from), next: src.length, closed: false };
}

function lex(src: string, flavor: Flavor): Lexed {
  const pwsh = flavor === 'powershell';
  const segments: Segment[] = [];
  const nested: string[] = [];
  const bodies: Body[] = [];
  /** Heredocs opened on the current line: their bodies start after its newline. */
  let pending: Heredoc[] = [];
  let complete = true;
  let words: Word[] = [];
  let segStart = 0;
  let cur: (Omit<Word, 'end'> & { quoted: boolean }) | undefined;
  /** The next word is a redirection target: dropped. */
  let target = false;
  const n = src.length;
  let i = 0;

  const begin = (): NonNullable<typeof cur> => {
    cur ??= { text: '', start: i, dynamic: false, quoted: false };
    return cur;
  };
  const endWord = (at: number): void => {
    if (cur === undefined) return;
    if (target) target = false;
    else words.push({ text: cur.text, start: cur.start, end: at, dynamic: cur.dynamic });
    cur = undefined;
  };
  const endSegment = (at: number): void => {
    endWord(at);
    target = false;
    if (words.length > 0) segments.push({ words, raw: src.slice(segStart, at).trim() });
    words = [];
  };
  const substitute = (read: { inner: string; next: number; closed: boolean }, marker: string): void => {
    const w = begin();
    nested.push(read.inner);
    if (!read.closed) complete = false;
    w.dynamic = true;
    w.text += marker;
    i = read.next;
  };

  while (i < n) {
    const c = src[i] as string;
    const next = src[i + 1];
    if (c === '(' && next === '(' && cur === undefined) {
      // `((…))`: arithmetic, where `<<` is a shift, not a heredoc. Its text is still read as
      // commands (bash falls back to nested subshells when it is not arithmetic).
      endSegment(i);
      const read = readParen(src, i + 1, false);
      nested.push(read.inner);
      if (!read.closed) complete = false;
      i = read.next;
      segStart = i;
      continue;
    }
    if (c === '\n' || c === ';' || c === '(' || c === ')') {
      endSegment(i);
      i++;
      if (c === '\n' && pending.length > 0) {
        // The bodies of the heredocs this line opened: data, skipped up to their terminators.
        i = readBodies(src, i, pending, bodies);
        pending = [];
      }
      segStart = i;
      continue;
    }
    if (c === '&') {
      if (next === '>') {
        // &> and &>> redirect both streams.
        endWord(i);
        i += src[i + 2] === '>' ? 3 : 2;
        target = true;
        continue;
      }
      endSegment(i);
      i += next === '&' ? 2 : 1;
      segStart = i;
      continue;
    }
    if (c === '|') {
      endSegment(i);
      i += next === '|' || next === '&' ? 2 : 1;
      segStart = i;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v') {
      endWord(i);
      i++;
      continue;
    }
    if (c === '#' && cur === undefined) {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (c === '>' || c === '<') {
      if (next === '(') {
        // Process substitution: a command, standing in for a file name.
        substitute(readParen(src, i + 2, !pwsh), '<(…)');
        continue;
      }
      // A file descriptor number right before the operator (2>…) belongs to it.
      if (cur !== undefined && !cur.quoted && !cur.dynamic && /^\d+$/.test(cur.text)) cur = undefined;
      else endWord(i);
      if (!pwsh && c === '<' && next === '<' && src[i + 2] !== '<') {
        // A heredoc: its delimiter is not a word of the command, its body comes after this line.
        const op = readHeredoc(src, i);
        if (op !== undefined) {
          pending.push(op.doc);
          i = op.next;
          continue;
        }
      }
      // A here-string (<<<) is an argument on this line, not a body: its word is dropped like any redirection target.
      let j = i + 1;
      if (src[j] === c) j++;
      if (c === '<' && src[j] === '<') j++;
      if (src[j] === '&') {
        j++;
        if (/[0-9-]/.test(src[j] ?? '')) {
          while (j < n && /[0-9-]/.test(src[j] as string)) j++;
          i = j;
          continue;
        }
      } else if (src[j] === '|') j++;
      i = j;
      target = true;
      continue;
    }
    if (c === "'") {
      const w = begin();
      w.quoted = true;
      const close = src.indexOf("'", i + 1);
      if (close < 0) {
        complete = false;
        w.text += src.slice(i + 1);
        i = n;
      } else {
        w.text += src.slice(i + 1, close);
        i = close + 1;
      }
      continue;
    }
    if (c === '"') {
      const w = begin();
      w.quoted = true;
      i++;
      let closed = false;
      while (i < n) {
        const d = src[i] as string;
        if (d === '"') {
          closed = true;
          i++;
          break;
        }
        if (!pwsh && d === '\\' && i + 1 < n && '"\\$`\n'.includes(src[i + 1] as string)) {
          if (src[i + 1] !== '\n') w.text += src[i + 1];
          i += 2;
          continue;
        }
        if (pwsh && d === '`' && i + 1 < n) {
          if (src[i + 1] !== '\n') w.text += src[i + 1];
          i += 2;
          continue;
        }
        if (d === '$' && src[i + 1] === '(') {
          substitute(readParen(src, i + 2, !pwsh && src[i + 2] !== '('), '$(…)');
          continue;
        }
        if (!pwsh && d === '`') {
          substitute(readBacktick(src, i + 1), '`…`');
          continue;
        }
        if (d === '$') w.dynamic = true;
        w.text += d;
        i++;
      }
      if (!closed) complete = false;
      continue;
    }
    if ((c === '\\' && !pwsh) || (c === '`' && pwsh)) {
      const w = begin();
      if (i + 1 < n && src[i + 1] !== '\n') w.text += src[i + 1];
      i += 2;
      continue;
    }
    if (c === '$' && next === '(') {
      substitute(readParen(src, i + 2, !pwsh && src[i + 2] !== '('), '$(…)');
      continue;
    }
    if (c === '`') {
      substitute(readBacktick(src, i + 1), '`…`');
      continue;
    }
    const w = begin();
    if (c === '$') w.dynamic = true;
    w.text += c;
    i++;
  }
  endSegment(n);
  return { segments, nested, bodies, complete };
}

/** The text with the heredoc bodies cut out. */
function withoutBodies(text: string, bodies: readonly Body[]): string {
  let out = '';
  let at = 0;
  for (const body of bodies) {
    out += text.slice(at, body.start);
    at = body.end;
  }
  return out + text.slice(at);
}

// ───────────────────────────── classification ─────────────────────────────

/** `npm.cmd`, `C:\…\node.exe`, `/usr/bin/npm` → npm. */
function commandName(word: string): string {
  const base = word.split(/[\\/]/).pop() ?? word;
  return base.toLowerCase().replace(/\.(?:cmd|exe|bat|ps1)$/, '');
}

const TRIGGER = new RegExp(`(?:^|[^a-z0-9_-])(?:${MANAGERS.join('|')})(?:$|[^a-z0-9_-])|node_modules`, 'i');

/** The text mentions npm, npx, node, another package manager, or node_modules. */
export function mentionsNode(text: string): boolean {
  return TRIGGER.test(text);
}

function expandHome(dir: string, home: string): string {
  if (dir === '~') return home;
  if (dir.startsWith('~/') || dir.startsWith('~\\')) return path.join(home, dir.slice(2));
  return dir;
}

/** The directory a path to node_modules/.bin/x (or any file in node_modules) belongs to. */
function modulesOwner(word: string, cwd: string): string | undefined {
  const normal = word.replace(/\\/g, '/');
  const at = normal.lastIndexOf('node_modules/');
  if (at < 0) return undefined;
  const before = normal.slice(0, at);
  return path.resolve(cwd, before === '' ? '.' : before);
}

interface Context {
  cwd: string;
  flavor: Flavor;
  home: string;
  /** The segment's words can be rewritten in the original command (top level). */
  topLevel: boolean;
  depth: number;
  steps: Step[];
  stack: string[];
  /** Every directory the command works in: where it starts, each `cd` and `--prefix` target (shared by nested contexts). */
  dirs: Set<string>;
  /** A command at this level runs a shell that reads its script from stdin (`sh`, `bash -s`, `cat … | sh`): heredoc bodies here are scripts. */
  feedsShell: boolean;
}

/** Option words that take a value, per tool, before the subcommand. */
const NPM_VALUE_OPTIONS = new Set(['--prefix', '-C', '--loglevel', '--workspace', '-w', '--registry', '--cache', '--userconfig', '--globalconfig', '--tag', '--omit', '--include', '--before', '--otp', '--scope', '--location', '--install-strategy', '--node-options', '--script-shell', '--call', '-c', '--package', '-p']);

const NPM_INSTALLS = new Set([
  'install', 'i', 'in', 'ins', 'inst', 'insta', 'instal', 'isnt', 'isnta', 'isntal', 'isntall', 'add',
  'ci', 'clean-install', 'ic', 'install-clean', 'isntall-clean',
  'update', 'up', 'upgrade', 'udpate',
  'uninstall', 'unlink', 'remove', 'rm', 'r', 'un',
  'dedupe', 'ddp', 'prune',
]);
const NPM_INSTALL_THEN_TEST = new Set(['install-test', 'it', 'install-ci-test', 'cit']);
const NPM_SAFE = new Set([
  'view', 'v', 'info', 'show', 'ls', 'list', 'll', 'la', 'outdated', 'audit', 'config', 'c', 'get', 'set', 'help', 'help-search', 'search', 'find', 's', 'se',
  'whoami', 'ping', 'doctor', 'cache', 'bin', 'root', 'prefix', 'fund', 'docs', 'home', 'repo', 'bugs', 'issues', 'explain', 'why', 'query', 'login',
  'logout', 'adduser', 'add-user', 'owner', 'author', 'team', 'access', 'token', 'star', 'unstar', 'stars', 'profile', 'org', 'completion', 'sbom',
  'diff', 'hook', 'pkg', 'shrinkwrap', 'dist-tag', 'dist-tags', 'deprecate', 'unpublish', 'trust',
]);

function hasFlag(words: readonly string[], ...flags: string[]): boolean {
  return words.some((w) => flags.includes(w) || flags.some((f) => f.startsWith('--') && w.startsWith(`${f}=`)));
}

/** `--ignore-scripts` (or `=true`) and no later `--ignore-scripts=false` / `--no-ignore-scripts`. */
function ignoresScripts(words: readonly string[]): boolean {
  let on = false;
  for (const w of words) {
    if (w === '--ignore-scripts' || w === '--ignore-scripts=true') on = true;
    else if (w === '--ignore-scripts=false' || w === '--no-ignore-scripts') on = false;
  }
  return on;
}

function optionValue(words: readonly string[], names: readonly string[]): string | undefined {
  let found: string | undefined;
  for (let i = 0; i < words.length; i++) {
    const w = words[i] as string;
    for (const name of names) {
      if (w === name && i + 1 < words.length) found = words[i + 1];
      else if (name.startsWith('--') && w.startsWith(`${name}=`)) found = w.slice(name.length + 1);
    }
  }
  return found;
}

function push(ctx: Context, step: Step): void {
  ctx.steps.push(step);
  ctx.dirs.add(step.dir);
}

function moveTo(ctx: Context, dir: string): void {
  ctx.cwd = dir;
  ctx.dirs.add(dir);
}

function npmStep(ctx: Context, words: readonly Word[], raw: string): void {
  const texts = words.map((w) => w.text);
  const prefix = optionValue(texts, ['--prefix', '-C']);
  const dir = prefix !== undefined ? path.resolve(ctx.cwd, expandHome(prefix, ctx.home)) : ctx.cwd;
  ctx.dirs.add(dir);
  let sub: Word | undefined;
  let at = 0;
  for (let i = 1; i < words.length; i++) {
    const w = words[i] as Word;
    if (w.text === '--') break;
    if (w.text.startsWith('-')) {
      if (!w.text.includes('=') && NPM_VALUE_OPTIONS.has(w.text)) i++;
      continue;
    }
    sub = w;
    at = i;
    break;
  }
  if (sub === undefined) {
    // `npm`, `npm -v`, `npm --help`: nothing runs.
    return;
  }
  const name = sub.text.toLowerCase();
  const after = texts.slice(at + 1);
  const global = hasFlag(texts, '-g', '--global') || optionValue(texts, ['--location']) === 'global';
  if (sub.dynamic) {
    push(ctx, { kind: 'runs-code', manager: 'npm', dir, text: raw });
    return;
  }
  if (NPM_INSTALLS.has(name) || NPM_INSTALL_THEN_TEST.has(name) || (name === 'audit' && after.some((w) => w === 'fix'))) {
    // A global install changes no project; Autopsy verifies project trees only.
    if (global) return;
    const anchor = name === 'audit' ? words.slice(at + 1).find((w) => w.text === 'fix') : sub;
    const step: Step = { kind: 'installs', manager: 'npm', dir, text: raw, ignoresScripts: ignoresScripts(texts) };
    if (ctx.topLevel && anchor !== undefined) step.insertAt = anchor.end;
    if (NPM_INSTALL_THEN_TEST.has(name)) step.thenRuns = true;
    push(ctx, step);
    return;
  }
  if (name === 'run' || name === 'run-script' || name === 'rum' || name === 'urn') {
    // `npm run` alone only lists the scripts.
    if (after.every((w) => w.startsWith('-'))) return;
  }
  if (name === 'init' || name === 'innit') {
    // `npm init` / `npm init -y` writes a package.json; `npm init <initializer>` runs npm exec create-<initializer>.
    if (after.every((w) => w.startsWith('-'))) return;
  }
  if (name === 'version' || name === 'verison') {
    // `npm version` alone prints versions; with a bump it runs the version scripts.
    if (after.every((w) => w.startsWith('-'))) return;
  }
  if (NPM_SAFE.has(name)) return;
  // run/test/start/stop/restart/exec/rebuild/publish/pack/link/explore/create, and any
  // subcommand this reader does not know: npm may run a script.
  push(ctx, { kind: 'runs-code', manager: 'npm', dir, text: raw });
}

const YARN_INSTALLS = new Set(['install', 'add', 'upgrade', 'up', 'remove', 'import', 'upgrade-interactive']);
const YARN_SAFE = new Set(['info', 'why', 'list', 'config', 'help', 'audit', 'outdated', 'licenses', 'cache', 'owner', 'login', 'logout', 'bin', 'dir', 'npm', 'constraints', 'explain', 'search']);
const PNPM_INSTALLS = new Set(['install', 'i', 'add', 'update', 'up', 'upgrade', 'remove', 'rm', 'un', 'uninstall', 'link', 'ln', 'unlink', 'import', 'prune', 'fetch', 'dedupe']);
const PNPM_SAFE = new Set(['list', 'ls', 'll', 'la', 'why', 'outdated', 'audit', 'config', 'c', 'get', 'set', 'store', 'root', 'bin', 'help', 'view', 'info', 'licenses', 'server', 'env', 'doctor', 'setup', 'whoami', 'login', 'logout', 'search']);
const BUN_INSTALLS = new Set(['install', 'i', 'add', 'a', 'remove', 'rm', 'update', 'link', 'unlink', 'pm', 'patch']);
const BUN_SAFE = new Set(['upgrade', 'help', 'completions', 'info', 'outdated', 'audit', 'why']);

function managerStep(ctx: Context, manager: 'yarn' | 'pnpm' | 'bun', words: readonly Word[], raw: string): void {
  const texts = words.map((w) => w.text);
  const dirOption = optionValue(texts, manager === 'yarn' ? ['--cwd'] : manager === 'pnpm' ? ['-C', '--dir', '--prefix'] : ['--cwd']);
  const dir = dirOption !== undefined ? path.resolve(ctx.cwd, expandHome(dirOption, ctx.home)) : ctx.cwd;
  ctx.dirs.add(dir);
  const valued = new Set(['--cwd', '-C', '--dir', '--prefix', '--filter', '-F', '--workspace', '--registry', '--cache-folder', '--modules-folder', '--loglevel', '--reporter']);
  let sub: string | undefined;
  for (let i = 1; i < texts.length; i++) {
    const w = texts[i] as string;
    if (w.startsWith('-')) {
      if (!w.includes('=') && valued.has(w)) i++;
      continue;
    }
    sub = w.toLowerCase();
    break;
  }
  if (sub === undefined) {
    if (texts.slice(1).some((w) => ['-v', '--version', '-h', '--help'].includes(w))) return;
    // Bare `yarn` (and `yarn --frozen-lockfile`) installs; bare `pnpm` / `bun` print help.
    if (manager === 'yarn') push(ctx, { kind: 'installs', manager, dir, text: raw });
    return;
  }
  const installs = manager === 'yarn' ? YARN_INSTALLS : manager === 'pnpm' ? PNPM_INSTALLS : BUN_INSTALLS;
  const safe = manager === 'yarn' ? YARN_SAFE : manager === 'pnpm' ? PNPM_SAFE : BUN_SAFE;
  if (installs.has(sub)) {
    if (hasFlag(texts, '-g', '--global')) return;
    push(ctx, { kind: 'installs', manager, dir, text: raw });
    return;
  }
  if (manager === 'pnpm' && (sub === 'install-test' || sub === 'it')) {
    push(ctx, { kind: 'installs', manager, dir, text: raw, thenRuns: true });
    return;
  }
  if (safe.has(sub)) return;
  push(ctx, { kind: 'runs-code', manager, dir, text: raw });
}

const NODE_VALUE_OPTIONS = new Set(['-e', '--eval', '-p', '--print', '-r', '--require', '--import', '--loader', '--experimental-loader', '-C', '--conditions', '--inspect-port', '--env-file', '--title', '--input-type', '--stack-size']);

function nodeStep(ctx: Context, words: readonly Word[], raw: string): void {
  const texts = words.map((w) => w.text);
  const rest = texts.slice(1);
  if (rest.length > 0 && rest.every((w) => ['-v', '--version', '-h', '--help', '--v8-options'].includes(w))) return;
  let dir = ctx.cwd;
  for (let i = 1; i < texts.length; i++) {
    const w = texts[i] as string;
    if (w === '--') {
      const file = texts[i + 1];
      if (file !== undefined) dir = path.dirname(path.resolve(ctx.cwd, expandHome(file, ctx.home)));
      break;
    }
    if (w.startsWith('-')) {
      if (!w.includes('=') && NODE_VALUE_OPTIONS.has(w)) i++;
      if (['-e', '--eval', '-p', '--print'].includes(w)) break;
      continue;
    }
    if (!words[i]?.dynamic) dir = path.dirname(path.resolve(ctx.cwd, expandHome(w, ctx.home)));
    break;
  }
  push(ctx, { kind: 'runs-code', manager: 'node', dir, text: raw });
}

/** Words after the wrapper and its options: the command it runs. */
function unwrap(name: string, words: readonly Word[], ctx: Context): Word[] | undefined {
  const valued = WRAPPERS.get(name) ?? new Set<string>();
  let i = 1;
  if (name === 'corepack') {
    // `corepack npm …` runs that manager; `corepack enable` and the like run nothing.
    const next = words[1]?.text.toLowerCase();
    return next !== undefined && (MANAGERS as readonly string[]).includes(next) ? words.slice(1) : undefined;
  }
  if (name === 'command' && words.slice(1).some((w) => w.text === '-v' || w.text === '-V')) return undefined;
  for (; i < words.length; i++) {
    const w = words[i] as Word;
    if (w.text === '--') {
      i++;
      break;
    }
    if (name === 'env' && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w.text)) continue;
    if (!w.text.startsWith('-') || w.text === '-') break;
    if (name === 'env' && (w.text === '-C' || w.text === '--chdir') && words[i + 1] !== undefined) {
      moveTo(ctx, path.resolve(ctx.cwd, expandHome((words[i + 1] as Word).text, ctx.home)));
    } else if (name === 'env' && w.text.startsWith('--chdir=')) {
      moveTo(ctx, path.resolve(ctx.cwd, expandHome(w.text.slice('--chdir='.length), ctx.home)));
    }
    if (!w.text.includes('=') && valued.has(w.text)) i++;
  }
  // timeout DURATION command…
  if (name === 'timeout' && i < words.length) i++;
  return words.slice(i);
}

function classifyText(text: string, ctx: Context): void {
  if (ctx.depth > MAX_DEPTH) {
    if (mentionsNode(text)) push(ctx, { kind: 'runs-code', manager: 'node', dir: ctx.cwd, text: text.trim() });
    return;
  }
  const lexed = lex(text, ctx.flavor);
  ctx.feedsShell = false;
  for (const segment of lexed.segments) classifySegment(segment, ctx);
  for (const inner of lexed.nested) classifyNested(inner, ctx);
  let complete = lexed.complete;
  /** What the shell may run: the command lines, and the unquoted bodies (expanded) or every body fed to a shell. */
  let code = withoutBodies(text, lexed.bodies);
  for (const body of lexed.bodies) {
    const data = text.slice(body.start, body.end);
    if (ctx.feedsShell) {
      // `sh <<EOF`, `cat <<EOF | bash`, `ssh host bash <<EOF`: the body is a shell script. Read it like `sh -c` (never rewritten in place).
      classifyNested(data, ctx, 'posix');
      code += `\n${data}`;
    } else if (!body.quoted) {
      // Data, but the shell runs its $(…) and backticks before the command reads it.
      const subs = bodySubstitutions(data);
      for (const inner of subs.inner) classifyNested(inner, ctx);
      if (!subs.closed) {
        complete = false;
        code += `\n${data}`;
      }
    }
  }
  if (!complete && mentionsNode(code) && !ctx.steps.some((s) => s.kind === 'runs-code')) {
    // An unterminated quote or substitution: the shell would not run it as read, so treat any mention as running code.
    push(ctx, { kind: 'runs-code', manager: 'node', dir: ctx.cwd, text: text.trim() });
  }
}

function classifyNested(text: string, ctx: Context, flavor: Flavor = ctx.flavor): void {
  const inner: Context = { ...ctx, flavor, topLevel: false, depth: ctx.depth + 1, stack: [...ctx.stack], feedsShell: false };
  classifyText(text, inner);
}

function classifySegment(segment: Segment, ctx: Context): void {
  let words = segment.words;
  const raw = segment.raw;
  for (let guard = 0; guard < 32 && words.length > 0; guard++) {
    const first = words[0] as Word;
    // An assignment is never the command, even one whose value is an expansion (`PATH=…:$PATH npm test`); a substitution in it was read on its own.
    if ((!first.dynamic && KEYWORDS.has(first.text)) || /^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(first.text)) {
      words = words.slice(1);
      continue;
    }
    const name = commandName(first.text);
    if (!first.dynamic && WRAPPERS.has(name)) {
      const inner = unwrap(name, words, ctx);
      if (inner === undefined) return;
      words = inner;
      continue;
    }
    break;
  }
  const first = words[0];
  if (first === undefined) return;
  if (first.dynamic) {
    // `$NPM test`, `"$(which npm)" test`: the command is not known.
    if (mentionsNode(raw)) push(ctx, { kind: 'runs-code', manager: 'node', dir: ctx.cwd, text: raw });
    return;
  }
  const name = commandName(first.text);
  const texts = words.map((w) => w.text);

  if (name === 'cd' || name === 'pushd' || name === 'chdir' || name === 'set-location' || name === 'sl') {
    const target = words.slice(1).find((w) => !w.text.startsWith('-') || w.text === '-');
    if (name === 'pushd') ctx.stack.push(ctx.cwd);
    if (target === undefined) moveTo(ctx, ctx.home);
    else if (!target.dynamic && target.text !== '-') moveTo(ctx, path.resolve(ctx.cwd, expandHome(target.text, ctx.home)));
    return;
  }
  if (name === 'popd') {
    moveTo(ctx, ctx.stack.pop() ?? ctx.cwd);
    return;
  }
  if (name === 'npm') return npmStep(ctx, words, raw);
  if (name === 'npx' || name === 'pnpx' || name === 'bunx') {
    if (texts.length === 2 && ['-v', '--version', '-h', '--help'].includes(texts[1] as string)) return;
    const call = optionValue(texts, ['-c', '--call']);
    if (call !== undefined) classifyNested(call, ctx);
    push(ctx, { kind: 'runs-code', manager: name === 'npx' ? 'npm' : name === 'pnpx' ? 'pnpm' : 'bun', dir: ctx.cwd, text: raw });
    return;
  }
  if (name === 'node' || name === 'nodejs') return nodeStep(ctx, words, raw);
  if (name === 'yarn' || name === 'yarnpkg') return managerStep(ctx, 'yarn', words, raw);
  if (name === 'pnpm') return managerStep(ctx, 'pnpm', words, raw);
  if (name === 'bun') return managerStep(ctx, 'bun', words, raw);
  const owner = first.text.includes('node_modules') ? modulesOwner(first.text, ctx.cwd) : undefined;
  if (owner !== undefined) {
    push(ctx, { kind: 'runs-code', manager: 'node', dir: owner, text: raw });
    return;
  }
  if (RUNNERS.has(name)) {
    push(ctx, { kind: 'runs-code', manager: 'node', dir: ctx.cwd, text: raw });
    return;
  }
  if (SHELLS.has(name)) {
    // sh -c '…' / bash -lc '…': the string is a command line.
    const at = words.findIndex((w, i) => i > 0 && /^-[a-z]*c[a-z]*$/i.test(w.text) && !w.text.startsWith('--'));
    const script = at > 0 ? words[at + 1] : undefined;
    if (script !== undefined) {
      classifyNested(script.text, ctx, 'posix');
      // `sh -c "$(cat <<'EOF' … EOF)"`: the script is not known; any mention of npm or node in it may run.
      if (script.dynamic && mentionsNode(raw)) push(ctx, { kind: 'runs-code', manager: 'node', dir: ctx.cwd, text: raw });
      return;
    }
    // No -c: the shell reads its script from a file or from stdin, which a heredoc or a pipe may feed.
    ctx.feedsShell = true;
    if (mentionsNode(raw)) push(ctx, { kind: 'runs-code', manager: 'node', dir: ctx.cwd, text: raw });
    return;
  }
  if (POWERSHELLS.has(name) || name === 'cmd') {
    const at = words.findIndex((w, i) => i > 0 && /^(?:-c|-command|\/c|\/k)$/i.test(w.text));
    if (at > 0) classifyNested(texts.slice(at + 1).join(' '), ctx, POWERSHELLS.has(name) ? 'powershell' : 'posix');
    else if (mentionsNode(raw)) push(ctx, { kind: 'runs-code', manager: 'node', dir: ctx.cwd, text: raw });
    return;
  }
  if (name === 'eval' || name === 'invoke-expression' || name === 'iex') {
    classifyNested(texts.slice(1).join(' '), ctx);
    // `eval "$(…)"`: the text it runs is not known; any mention of npm or node in it may run.
    if (words.slice(1).some((w) => w.dynamic) && mentionsNode(raw)) push(ctx, { kind: 'runs-code', manager: 'node', dir: ctx.cwd, text: raw });
    return;
  }
  if (name === 'find') {
    // find … -exec cmd {} ; runs cmd.
    const at = texts.findIndex((w) => /^-(?:exec|execdir|ok|okdir)$/.test(w));
    if (at >= 0) {
      const end = texts.findIndex((w, i) => i > at && (w === ';' || w === '+' || w === '\\;'));
      const inner = words.slice(at + 1, end < 0 ? undefined : end);
      if (inner.length > 0) classifySegment({ words: inner, raw: inner.map((w) => w.text).join(' ') }, { ...ctx, topLevel: false });
    }
    return;
  }
  if (HARMLESS.has(name)) return;
  // `ssh host bash`, `docker exec -i app sh`: a shell somewhere in the arguments may read a heredoc as its script.
  if (texts.slice(1).some((w) => SHELLS.has(commandName(w)))) ctx.feedsShell = true;
  // Anything else that names npm, npx, node or another manager (`nvm exec 20 npm test`, `docker run … npm test`): assume it runs project code.
  if (texts.slice(1).some((w) => (MANAGERS as readonly string[]).includes(commandName(w)) || w.includes('node_modules/.bin') || w.includes('node_modules\\.bin'))) {
    push(ctx, { kind: 'runs-code', manager: 'node', dir: ctx.cwd, text: raw });
  }
}

/**
 * The steps of a command line that run project code or install packages, in
 * order. Everything else (ls, git, cat, grep, …) yields no step. Never throws.
 */
export function classifyCommand(command: string, cwd: string, home: string = homedir(), flavor: Flavor = 'posix'): Step[] {
  return readCommand(command, cwd, home, flavor).steps;
}

export interface CommandReading {
  /** The steps that run project code or install, in order (classifyCommand). */
  steps: Step[];
  /** Every directory the command works in, absolute: the start, each `cd`/`pushd`/`env -C` target, each `--prefix`/`--cwd`/`-C` directory, each step's directory. */
  dirs: string[];
}

/** classifyCommand, plus the directories the command works in (what `autopsy guard --event post` watches). Never throws. */
export function readCommand(command: string, cwd: string, home: string = homedir(), flavor: Flavor = 'posix'): CommandReading {
  const start = path.resolve(cwd);
  const ctx: Context = { cwd: start, flavor, home, topLevel: true, depth: 0, steps: [], stack: [], dirs: new Set([start]), feedsShell: false };
  try {
    classifyText(command, ctx);
  } catch {
    // A reader bug must not turn into a silent pass.
    if (mentionsNode(command)) return { steps: [{ kind: 'runs-code', manager: 'node', dir: start, text: command.trim() }], dirs: [...ctx.dirs] };
  }
  return { steps: ctx.steps, dirs: [...ctx.dirs] };
}

/** Commands that only read (or write plain output), with any arguments: they never start a program. */
const READ_ONLY: ReadonlySet<string> = new Set(['ls', 'cat', 'head', 'tail', 'wc', 'grep', 'pwd', 'echo', 'printf', 'true', 'which', 'type', 'stat', 'file', 'du', 'df', 'date', 'tree', 'cd', 'pushd', 'popd']);
const GIT_READ_ONLY: ReadonlySet<string> = new Set(['status', 'diff', 'log', 'show', 'branch', 'rev-parse', 'ls-files']);
/** git options before the subcommand that change nothing it runs (`-c` and `--exec-path` can name programs). */
const GIT_SAFE_GLOBAL = /^(?:--no-pager|-P|--no-optional-locks|--git-dir=.*|--work-tree=.*|--bare)$/;

function segmentReadsOnly(words: readonly Word[]): boolean {
  const first = words[0];
  if (first === undefined) return true;
  // An assignment (`GIT_EXTERNAL_DIFF=… git diff`, `LD_PRELOAD=…`) or an unknown command word can start anything.
  if (first.dynamic || first.text.includes('=')) return false;
  const name = first.text;
  const args = words.slice(1).map((w) => w.text);
  if (READ_ONLY.has(name)) return true;
  if (name === 'rg') return !args.some((a) => a === '--pre' || a.startsWith('--pre='));
  if (name === 'find') return !args.some((a) => /^-(?:exec|execdir|ok|okdir|delete)$/.test(a));
  if (name === 'command') return args.length > 0 && args[0] !== undefined && /^-[vV]$/.test(args[0]);
  if (name === 'env') return args.every((a) => a === '-0' || a === '--null');
  if (name === 'sed') {
    // Only the printing form agents use to read files: `sed -n 10,40p f`. Other scripts can write (`w`) or run (`e`) things.
    if (!args.includes('-n') || args.some((a) => a.startsWith('-i') || a.startsWith('--in-place'))) return false;
    const scripts = args.filter((a, i) => !a.startsWith('-') && (i === 0 || args[i - 1] !== '-e'));
    const script = args.includes('-e') ? args[args.indexOf('-e') + 1] : scripts[0];
    return script !== undefined && /^(?:\d+|\$)(?:,(?:\d+|\$))?p$/.test(script);
  }
  if (name === 'git') {
    let i = 0;
    for (; i < args.length; i++) {
      const a = args[i] as string;
      if (a === '-C') i++;
      else if (!a.startsWith('-')) break;
      else if (!GIT_SAFE_GLOBAL.test(a)) return false;
    }
    const sub = args[i];
    if (sub === undefined || !GIT_READ_ONLY.has(sub)) return false;
    // External diff drivers, textconv filters and an editor are programs the repository's config names.
    return !args.slice(i + 1).some((a) => a === '--ext-diff' || a === '--textconv' || a === '--edit-description');
  }
  return false;
}

function textReadsOnly(text: string, depth: number): boolean {
  if (depth > MAX_DEPTH) return false;
  const lexed = lex(text, 'posix');
  if (!lexed.complete) return false;
  if (!lexed.segments.every((s) => segmentReadsOnly(s.words))) return false;
  if (!lexed.nested.every((inner) => textReadsOnly(inner, depth + 1))) return false;
  for (const body of lexed.bodies) {
    if (body.quoted) continue;
    const subs = bodySubstitutions(text.slice(body.start, body.end));
    if (!subs.closed || !subs.inner.every((inner) => textReadsOnly(inner, depth + 1))) return false;
  }
  return true;
}

/**
 * The (POSIX) command only reads: every command in it, and in its
 * substitutions, is on a short allow-list (ls, cat, grep, find without -exec,
 * git status/diff/log/…, sed -n Np, …), so it cannot start node by any route
 * and needs no shim prefix. Redirections that write files are fine; heredoc
 * bodies are data. Anything else, or anything it cannot read, is false. Never throws.
 */
export function readsOnly(command: string): boolean {
  try {
    return textReadsOnly(command, 0);
  } catch {
    return false;
  }
}

export type CommandKind = 'runs-code' | 'installs' | 'other';

/** The command's category: it runs project code if any step does; else it installs if any step does; else other. */
export function commandKind(steps: readonly Step[]): CommandKind {
  if (steps.some((s) => s.kind === 'runs-code' || s.thenRuns)) return 'runs-code';
  if (steps.some((s) => s.kind === 'installs')) return 'installs';
  return 'other';
}

/** npm install steps that would run install scripts. */
export function scriptedInstalls(steps: readonly Step[]): Step[] {
  return steps.filter((s) => s.kind === 'installs' && s.manager === 'npm' && s.ignoresScripts !== true);
}

/**
 * The command with ` --ignore-scripts` inserted after the subcommand of every
 * npm install step that lacks it, or undefined when one of them cannot be
 * rewritten in place (it sits inside a quoted string or a substitution).
 */
export function rewriteInstalls(command: string, steps: readonly Step[]): string | undefined {
  const targets = scriptedInstalls(steps);
  if (targets.some((s) => s.insertAt === undefined)) return undefined;
  const offsets = [...new Set(targets.map((s) => s.insertAt as number))].sort((a, b) => b - a);
  let out = command;
  for (const at of offsets) out = `${out.slice(0, at)} --ignore-scripts${out.slice(at)}`;
  return out;
}
