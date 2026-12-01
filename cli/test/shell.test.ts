import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { classifyCommand, commandKind, mentionsNode, readCommand, readsOnly, rewriteInstalls } from '../src/shell.js';
import type { CommandKind } from '../src/shell.js';

/** .kiro/specs/agent-guard, Requirement 2: which command lines run project code, which install, which do neither. */

const CWD = path.resolve('/work/app');
const HOME = path.resolve('/home/dev');

function kind(command: string): CommandKind {
  return commandKind(classifyCommand(command, CWD, HOME));
}

const TABLE: [string, CommandKind][] = [
  // runs project code
  ['npm test', 'runs-code'],
  ['npm t', 'runs-code'],
  ['npm tst', 'runs-code'],
  ['npm run build', 'runs-code'],
  ['npm run-script lint -- --fix', 'runs-code'],
  ['npm start', 'runs-code'],
  ['npm restart', 'runs-code'],
  ['npm stop', 'runs-code'],
  ['npm exec vitest', 'runs-code'],
  ['npm x -- eslint .', 'runs-code'],
  ['npm rebuild', 'runs-code'],
  ['npm rb esbuild', 'runs-code'],
  ['npm publish --dry-run', 'runs-code'],
  ['npm pack', 'runs-code'],
  ['npm version patch', 'runs-code'],
  ['npm init vite@latest', 'runs-code'],
  ['npm --prefix /abs/x/cli test -- a.test.ts 2>&1', 'runs-code'],
  ['npm --silent --loglevel error test', 'runs-code'],
  ['npm frobnicate', 'runs-code'],
  ['npx vitest run', 'runs-code'],
  ['npx --yes autopsy-cli@0.1.0 scan', 'runs-code'],
  ['npx -c "npm test"', 'runs-code'],
  ['node index.js', 'runs-code'],
  ['node -e "require(\'fs\')"', 'runs-code'],
  ['node --test', 'runs-code'],
  ['node', 'runs-code'],
  ['NODE_ENV=test FOO="a b" npm test', 'runs-code'],
  ['env CI=1 npm test', 'runs-code'],
  ['cd cli && npm test', 'runs-code'],
  ['cd cli; npm run typecheck', 'runs-code'],
  ['tsx src/cli.ts', 'runs-code'],
  ['ts-node script.ts', 'runs-code'],
  ['vitest run', 'runs-code'],
  ['jest --watch', 'runs-code'],
  ['mocha', 'runs-code'],
  ['next dev', 'runs-code'],
  ['vite build', 'runs-code'],
  ['webpack --mode production', 'runs-code'],
  ['./node_modules/.bin/eslint .', 'runs-code'],
  ['node_modules/.bin/tsc -p .', 'runs-code'],
  ['/abs/proj/node_modules/.bin/vitest', 'runs-code'],
  ['pnpm run build', 'runs-code'],
  ['pnpm exec vitest', 'runs-code'],
  ['pnpm dlx create-vite', 'runs-code'],
  ['pnpm test', 'runs-code'],
  ['yarn run build', 'runs-code'],
  ['yarn exec jest', 'runs-code'],
  ['yarn dlx foo', 'runs-code'],
  ['yarn test', 'runs-code'],
  ['bun run dev', 'runs-code'],
  ['bunx vitest', 'runs-code'],
  ['git status && npm test', 'runs-code'],
  ['npm test | tee out.log', 'runs-code'],
  ['ls; npm test', 'runs-code'],
  ['false || npm test', 'runs-code'],
  ['echo $(npm test)', 'runs-code'],
  ['echo `node -v; node x.js`', 'runs-code'],
  ['bash -c "npm test"', 'runs-code'],
  ["sh -lc 'cd cli && npm test'", 'runs-code'],
  ['eval "npm test"', 'runs-code'],
  ['time npm test', 'runs-code'],
  ['sudo -u ci npm test', 'runs-code'],
  ['timeout 60 npm test', 'runs-code'],
  ['xargs -n1 node < files.txt', 'runs-code'],
  ['find . -name "*.js" -exec node {} \\;', 'runs-code'],
  ['if npm test; then echo ok; fi', 'runs-code'],
  ['(cd cli && npm test)', 'runs-code'],
  ['corepack npm test', 'runs-code'],
  ['nvm exec 22 npm test', 'runs-code'],
  ['docker run --rm -v "$PWD":/app node:22 npm test', 'runs-code'],
  ['$NPM test', 'runs-code'],
  ['npm test "unterminated', 'runs-code'],
  ['npm.cmd test', 'runs-code'],
  ['"C:\\Program Files\\nodejs\\npm.cmd" run build', 'runs-code'],
  ['npm ci && npm test', 'runs-code'],
  ['npm install-test', 'runs-code'],
  ['npm cit', 'runs-code'],
  ['FOO=1\nnpm test', 'runs-code'],
  // installs
  ['npm install', 'installs'],
  ['npm i', 'installs'],
  ['npm ci', 'installs'],
  ['npm i -D x', 'installs'],
  ['npm install lodash', 'installs'],
  ['npm add left-pad@1.3.0', 'installs'],
  ['npm update', 'installs'],
  ['npm up react', 'installs'],
  ['npm upgrade', 'installs'],
  ['npm uninstall lodash', 'installs'],
  ['npm audit fix', 'installs'],
  ['npm ci --ignore-scripts', 'installs'],
  ['npm --prefix cli ci', 'installs'],
  ['yarn', 'installs'],
  ['yarn install --frozen-lockfile', 'installs'],
  ['yarn add react', 'installs'],
  ['pnpm install', 'installs'],
  ['pnpm i', 'installs'],
  ['pnpm add -D vitest', 'installs'],
  ['bun install', 'installs'],
  ['bun add zod', 'installs'],
  ['npm install && git add package.json package-lock.json', 'installs'],
  // everything else
  ['ls', 'other'],
  ['ls -la node_modules', 'other'],
  ['git status', 'other'],
  ['git commit -m "npm test"', 'other'],
  ['echo npm test', 'other'],
  ['echo "run npm install later"', 'other'],
  ['cat package.json', 'other'],
  ['grep -r "node" src', 'other'],
  ['rg npm', 'other'],
  ['npm -v', 'other'],
  ['npm --version', 'other'],
  ['node -v', 'other'],
  ['node --version', 'other'],
  ['npx --version', 'other'],
  ['npm view lodash version', 'other'],
  ['npm ls', 'other'],
  ['npm outdated', 'other'],
  ['npm audit', 'other'],
  ['npm config get registry', 'other'],
  ['npm init -y', 'other'],
  ['npm run', 'other'],
  ['npm help install', 'other'],
  ['npm install -g autopsy-cli', 'other'],
  ['npm i --global typescript', 'other'],
  ['which node', 'other'],
  ['command -v npm', 'other'],
  ['pnpm list', 'other'],
  ['yarn why react', 'other'],
  ['yarn --version', 'other'],
  ['mkdir -p build && cp a b', 'other'],
  ['# npm test', 'other'],
  ['ls # then npm test', 'other'],
  ['make test', 'other'],
  ['python3 -m pytest', 'other'],
  ['cargo test', 'other'],
  ['', 'other'],
  ['   ', 'other'],
  ['echo hi > npm', 'other'],
];

describe('classifyCommand', () => {
  it.each(TABLE)('%j is %s', (command, expected) => {
    expect(kind(command)).toBe(expected);
  });

  it('finds the directory a step runs in: cd, npm --prefix, tool_input cwd, node <file>, node_modules/.bin paths', () => {
    expect(classifyCommand('npm test', CWD, HOME)[0]?.dir).toBe(CWD);
    expect(classifyCommand('cd cli && npm test', CWD, HOME)[0]?.dir).toBe(path.join(CWD, 'cli'));
    expect(classifyCommand('cd /other/proj; npm test', CWD, HOME)[0]?.dir).toBe(path.resolve('/other/proj'));
    expect(classifyCommand('cd ~/proj && npm test', CWD, HOME)[0]?.dir).toBe(path.join(HOME, 'proj'));
    expect(classifyCommand('npm --prefix /abs/x/cli test -- a.test.ts 2>&1', CWD, HOME)[0]?.dir).toBe(path.resolve('/abs/x/cli'));
    expect(classifyCommand('npm test --prefix=cli', CWD, HOME)[0]?.dir).toBe(path.join(CWD, 'cli'));
    expect(classifyCommand('node scripts/build.js', CWD, HOME)[0]?.dir).toBe(path.join(CWD, 'scripts'));
    expect(classifyCommand('node /srv/tool/run.js', CWD, HOME)[0]?.dir).toBe(path.resolve('/srv/tool'));
    expect(classifyCommand('/srv/site/node_modules/.bin/next build', CWD, HOME)[0]?.dir).toBe(path.resolve('/srv/site'));
    expect(classifyCommand('pushd web && npm test && popd && npm test', CWD, HOME).map((s) => s.dir)).toEqual([path.join(CWD, 'web'), CWD]);
    expect(classifyCommand('(cd a && npm test) && cd b && npm test', CWD, HOME).map((s) => s.dir)).toContain(path.join(CWD, 'a', 'b'));
  });

  it('marks npm installs that already skip scripts, and installs that then run the tests', () => {
    expect(classifyCommand('npm ci --ignore-scripts', CWD, HOME)[0]?.ignoresScripts).toBe(true);
    expect(classifyCommand('npm ci --ignore-scripts=true', CWD, HOME)[0]?.ignoresScripts).toBe(true);
    expect(classifyCommand('npm ci --ignore-scripts --ignore-scripts=false', CWD, HOME)[0]?.ignoresScripts).toBe(false);
    expect(classifyCommand('npm ci', CWD, HOME)[0]?.ignoresScripts).toBe(false);
    expect(classifyCommand('npm install-test', CWD, HOME)[0]?.thenRuns).toBe(true);
    expect(classifyCommand('yarn install', CWD, HOME)[0]).toMatchObject({ kind: 'installs', manager: 'yarn' });
  });

  it('never throws, whatever it is given', () => {
    for (const weird of ['$(', '`', '"', "'", '\\', '$((((', 'a && && b', '|||', ';;;', '>(npm test', '<<<', '2>&', 'npm $(echo $(echo $(echo $(echo $(echo $(echo $(echo $(echo $(echo $(npm test))))))))))']) {
      expect(() => classifyCommand(weird, CWD, HOME)).not.toThrow();
    }
    expect(kind('npm $(echo $(echo $(echo $(echo $(echo $(echo $(echo $(echo $(echo $(npm test))))))))))')).toBe('runs-code');
  });
});

describe('classifyCommand under PowerShell (execute_pwsh)', () => {
  const pwsh = (command: string): CommandKind => commandKind(classifyCommand(command, CWD, HOME, 'powershell'));

  it('keeps backslashes in Windows paths and reads the backtick as an escape', () => {
    expect(pwsh('& "C:\\Program Files\\nodejs\\npm.cmd" test')).toBe('runs-code');
    expect(pwsh('npm ci; npm test')).toBe('runs-code');
    expect(pwsh('npm install `\n  lodash')).toBe('installs');
    expect(pwsh('Get-ChildItem node_modules | Select-String npm')).toBe('other');
    expect(classifyCommand('cd C:\\work\\app; npm test', CWD, HOME, 'powershell')[0]?.dir).toBe(path.resolve(CWD, 'C:\\work\\app'));
  });
});

describe('rewriteInstalls', () => {
  const rewrite = (command: string): string | undefined => rewriteInstalls(command, classifyCommand(command, CWD, HOME));

  it('adds --ignore-scripts right after the npm subcommand of every install that lacks it, leaving the rest byte for byte', () => {
    expect(rewrite('npm install lodash')).toBe('npm install --ignore-scripts lodash');
    expect(rewrite('npm i -D x')).toBe('npm i --ignore-scripts -D x');
    expect(rewrite('npm ci')).toBe('npm ci --ignore-scripts');
    expect(rewrite('npm --prefix "my app" ci 2>&1 | tail -5')).toBe('npm --prefix "my app" ci --ignore-scripts 2>&1 | tail -5');
    expect(rewrite('cd cli && npm ci && cd ../web && npm install')).toBe('cd cli && npm ci --ignore-scripts && cd ../web && npm install --ignore-scripts');
    expect(rewrite('npm ci --ignore-scripts && npm i x')).toBe('npm ci --ignore-scripts && npm i --ignore-scripts x');
    expect(rewrite('npm audit fix --force')).toBe('npm audit fix --ignore-scripts --force');
    expect(rewrite('FOO=1 npm install')).toBe('FOO=1 npm install --ignore-scripts');
  });

  it('leaves a command alone when every install already skips scripts', () => {
    expect(rewrite('npm ci --ignore-scripts')).toBe('npm ci --ignore-scripts');
  });

  it('refuses to rewrite an install inside a quoted string or a substitution', () => {
    expect(rewrite('bash -c "npm install"')).toBeUndefined();
    expect(rewrite('echo $(npm ci)')).toBeUndefined();
  });

  it('never touches yarn, pnpm or bun', () => {
    expect(rewrite('yarn add x && pnpm i')).toBe('yarn add x && pnpm i');
  });
});

describe('mentionsNode', () => {
  it('spots a package manager or node as a word, not inside another word', () => {
    expect(mentionsNode('npm test')).toBe(true);
    expect(mentionsNode('/usr/bin/node x')).toBe(true);
    expect(mentionsNode('NPX foo')).toBe(true);
    expect(mentionsNode('ls node_modules')).toBe(true);
    expect(mentionsNode('nodemon-ish')).toBe(false);
    expect(mentionsNode('git commit')).toBe(false);
  });
});

describe('readCommand: the directories a command works in (Requirement 9)', () => {
  it('lists the start, every cd / pushd / env -C target and every --prefix, --cwd and -C directory, once each', () => {
    expect(readCommand('ls', CWD, HOME).dirs).toEqual([CWD]);
    expect(readCommand('cd ../lib && ./setup.sh; cd ~ ; make', CWD, HOME).dirs).toEqual([CWD, path.resolve('/work/lib'), HOME]);
    expect(readCommand('npm --prefix ../api run x; yarn --cwd ../web build; pnpm -C ../ui i', CWD, HOME).dirs).toEqual([CWD, path.resolve('/work/api'), path.resolve('/work/web'), path.resolve('/work/ui')]);
    expect(readCommand('env -C /srv/x ./go', CWD, HOME).dirs).toEqual([CWD, path.resolve('/srv/x')]);
    expect(readCommand('pushd /a && popd', CWD, HOME).dirs).toEqual([CWD, path.resolve('/a')]);
    expect(readCommand('sh -c "cd /b && ./x"', CWD, HOME).dirs).toEqual([CWD, path.resolve('/b')]);
  });

  it('reads an assignment whose value is an expansion as an assignment, not as the command (the shim PATH prefix)', () => {
    expect(kind('PATH="/s:${PATH#/s:}" ls')).toBe('other');
    expect(kind('export PATH="/s:${PATH#/s:}"; npm test')).toBe('runs-code');
    expect(kind('FOO=$BAR npm test')).toBe('runs-code');
    expect(kind('X=$(npm test) ls')).toBe('runs-code');
    expect(kind('PATH=$HOME/node/bin:$PATH make')).toBe('other');
  });
});

describe('heredocs: bodies are data, never commands', () => {
  const rewrite = (command: string): string | undefined => rewriteInstalls(command, classifyCommand(command, CWD, HOME));

  it('reads no command in the body of cat, tee or python heredocs, and the rewrite leaves them alone', () => {
    const writes = [
      "cat > /tmp/x.sh <<'EOF'\nnpm install foo\nEOF",
      'cat > /tmp/x.sh <<EOF\nnpm install foo\ncd /elsewhere && npm test\nEOF',
      'tee setup.sh <<"EOF" >/dev/null\nnpm ci\nnode build.js\nEOF',
      'cat <<\\EOF > notes.md\nnpx vitest\nEOF',
      "python3 - <<'EOF'\nimport subprocess\nsubprocess.run(['npm', 'install', 'x'])\nnode = 'node_modules/.bin/tsc'\nEOF",
      "cat <<EOF\nit's (not) closed: npm test ) $HOME\nEOF",
    ];
    for (const command of writes) {
      expect(kind(command)).toBe('other');
      expect(rewrite(command)).toBe(command);
      expect(readCommand(command, CWD, HOME).dirs).toEqual([CWD]);
    }
  });

  it('reads the command line before the body and the commands after the terminator', () => {
    expect(kind("cat > f <<'EOF' && npm test\nhello\nEOF")).toBe('runs-code');
    expect(kind("cat > f <<'EOF'\nls\nEOF\nnpm test")).toBe('runs-code');
    expect(rewrite("cat > f <<'EOF'\nnpm install x\nEOF\nnpm install y")).toBe("cat > f <<'EOF'\nnpm install x\nEOF\nnpm install --ignore-scripts y");
    expect(rewrite("npm ci && cat > f <<'EOF'\nnpm install x\nEOF")).toBe("npm ci --ignore-scripts && cat > f <<'EOF'\nnpm install x\nEOF");
    expect(classifyCommand("cat > f <<'EOF'\ncd /x\nEOF\ncd sub && npm test", CWD, HOME)[0]?.dir).toBe(path.join(CWD, 'sub'));
  });

  it('strips leading tabs before the terminator of <<-, and only for <<-', () => {
    expect(rewrite('cat <<-EOF\n\tnpm install a\n\tEOF\nnpm ci')).toBe('cat <<-EOF\n\tnpm install a\n\tEOF\nnpm ci --ignore-scripts');
    // Without the dash a tabbed EOF does not end the body: the rest is body too.
    expect(kind('cat <<EOF\n\tnpm install a\n\tEOF\nnpm ci')).toBe('other');
  });

  it('reads several heredocs on one line in order, each to its own terminator', () => {
    expect(kind("cat <<A <<'B'\nnpm test\nA\nnode x\nB\nls")).toBe('other');
    expect(kind("cat <<A && cat <<'B'\nnpm test\nA\nnode x\nB\nnpm test")).toBe('runs-code');
    expect(rewrite('diff <(cat <<A\nnpm ci\nA\n) - <<B\nnpm ci\nB\nnpm ci')).toBe('diff <(cat <<A\nnpm ci\nA\n) - <<B\nnpm ci\nB\nnpm ci --ignore-scripts');
  });

  it('takes the rest of the command as the body of an unterminated heredoc', () => {
    expect(kind("cat <<'EOF'\nnpm test\nnpm install x")).toBe('other');
    expect(kind("cat <<'EOF'")).toBe('other');
  });

  it('reads a body fed to a shell as a script: sh <<EOF, cat <<EOF | sh (never rewritten in place)', () => {
    // The body is the shell's stdin, i.e. its script: read like sh -c, so it is runs-code exactly when the script runs project code.
    expect(kind('cat <<EOF | sh\nnpm test\nEOF')).toBe('runs-code');
    expect(kind("bash -s <<'EOF'\ncd web\nnpx vitest\nEOF")).toBe('runs-code');
    expect(kind("sudo bash <<'EOF'\nnpm test\nEOF")).toBe('runs-code');
    expect(kind("ssh host bash <<'EOF'\nnpm test\nEOF")).toBe('runs-code');
    expect(kind('cat <<EOF | sh\nls -la\nEOF')).toBe('other');
    const install = "cat <<'EOF' | sh\nnpm install x\nEOF";
    expect(kind(install)).toBe('installs');
    expect(rewrite(install)).toBeUndefined();
  });

  it('knows that node <<EOF runs code (bare node reads its script from stdin)', () => {
    expect(kind("node <<'EOF'\nconsole.log(1)\nEOF")).toBe('runs-code');
    expect(kind("node - <<'EOF'\nrequire('x')\nEOF")).toBe('runs-code');
  });

  it('reads the $(…) and backticks of an unquoted body (the shell runs them), never those of a quoted one', () => {
    expect(kind('cat <<EOF\nRun `npm test` first\nEOF')).toBe('runs-code');
    expect(kind('cat <<EOF\nversion: $(node -v; npm test)\nEOF')).toBe('runs-code');
    expect(kind("cat <<'EOF'\nRun `npm test` first\nEOF")).toBe('other');
    expect(kind('cat <<"EOF"\nversion: $(npm test)\nEOF')).toBe('other');
    expect(kind('cat <<EOF\nescaped: \\$(npm test) \\`npm test\\`\nEOF')).toBe('other');
    expect(rewrite('cat <<EOF\n$(npm install x)\nEOF')).toBeUndefined();
    // An unbalanced backtick in an unquoted body: the shell cannot read it either; a mention counts as code.
    expect(kind('cat <<EOF\nuse `npm test\nEOF')).toBe('runs-code');
  });

  it('skips heredoc bodies inside $(…), so a quote or a parenthesis in one does not end the substitution', () => {
    const commit = 'git commit -m "$(cat <<\'EOF\'\nfix: don\'t npm install (in CI)\nnode_modules was stale\nEOF\n)" && git push';
    expect(kind(commit)).toBe('other');
    expect(kind('X="$(cat <<EOF\n)\nEOF\n)"; npm test')).toBe('runs-code');
    expect(kind('sh -c "$(cat <<\'EOF\'\nnpm test\nEOF\n)"')).toBe('runs-code');
  });

  it('reads a here-string (<<<) as an argument, not as a body', () => {
    expect(kind("cat <<< 'npm test'\nls")).toBe('other');
    expect(kind("grep x <<< 'a'\nnpm test")).toBe('runs-code');
    expect(kind("bash <<< 'npm test'")).toBe('runs-code');
  });

  it('reads << in arithmetic as a shift, not a heredoc', () => {
    expect(kind('(( x = 1 << 2 ))\nnpm test')).toBe('runs-code');
    expect(kind('echo $(( 1 << 4 ))\nnpm test')).toBe('runs-code');
    expect(kind('(( x = 1 << 2 ))\nls')).toBe('other');
  });

  it('still reads $(…) and backticks inside double quotes (they run), never inside single quotes', () => {
    expect(kind('echo "$(npm test)"')).toBe('runs-code');
    expect(kind('echo "`npm test`"')).toBe('runs-code');
    expect(kind('echo "\\$(npm test)"')).toBe('other');
    expect(kind("echo '$(npm test)'")).toBe('other');
    expect(kind("echo '`npm test`'")).toBe('other');
  });

  it('reads nothing as a heredoc under PowerShell', () => {
    expect(commandKind(classifyCommand('cat <<EOF\nnpm test\nEOF', CWD, HOME, 'powershell'))).toBe('runs-code');
  });
});

describe('readsOnly: commands that need no shim prefix', () => {
  it('accepts commands made only of the read-only allow-list, with redirections and heredoc data', () => {
    for (const command of ['ls', 'ls -la src && cat a | wc -l', 'grep -rn x . > out.txt 2>&1', 'rg foo src', 'find . -type f -name "*.md"', 'git status', 'git -C sub --no-pager log -3', 'git diff --stat; git show HEAD', 'git branch -a', 'git rev-parse HEAD && git ls-files', 'sed -n 1,200p f', 'sed -n -e 5p f', 'env', 'command -v node', 'type npm', 'cd sub && ls', 'tree -L 2', 'echo "$(pwd)"', "cat > a.sh <<'EOF'\nnpm install\nmake\nEOF", '']) {
      expect(readsOnly(command)).toBe(true);
    }
  });

  it('refuses anything that may start a program, or that it cannot read', () => {
    for (const command of ['make', 'ls && make', 'npm test', 'node -v', './x.sh', 'bash x.sh', 'cat x | sh', 'find . -exec rm {} +', 'find . -execdir x \\;', 'find . -ok x \\;', 'find . -delete', 'rg --pre ./x foo', 'git commit -m x', 'git push', 'git checkout main', 'git -c core.pager=x log', 'git diff --ext-diff', 'git branch --edit-description', 'git', 'sed -i s/a/b/ f', 'sed -n "1e id" f', 'sed s/a/b/ f', 'awk "{print}" f', 'env node x', 'env -S "node x"', 'command node', 'FOO=1 ls', '$CMD', 'echo $(make)', 'echo `make`', 'cat <<EOF\n$(make)\nEOF', 'ls "unterminated', 'xargs ls', 'if true; then ls; fi', 'diff <(make) f']) {
      expect(readsOnly(command)).toBe(false);
    }
  });
});
