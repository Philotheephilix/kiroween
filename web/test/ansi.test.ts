import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applySgr, parseAnsi, stripAnsi, styleClasses } from '../app/ansi.ts';

const ESC = '\u001b';

describe('parseAnsi', () => {
  it('returns plain text as one unstyled segment', () => {
    assert.deepEqual(parseAnsi('hello'), [{ text: 'hello', style: {} }]);
  });

  it('applies and resets colours the way the CLI emits them', () => {
    const line = `${ESC}[1m${ESC}[31m☠ MONSTER${ESC}[39m${ESC}[22m  ${ESC}[1mis-odd@3.0.1${ESC}[22m`;
    assert.deepEqual(parseAnsi(line), [
      { text: '☠ MONSTER', style: { bold: true, fg: 'red' } },
      { text: '  ', style: {} },
      { text: 'is-odd@3.0.1', style: { bold: true } },
    ]);
  });

  it('turns off both bold and dim with 22', () => {
    assert.deepEqual(applySgr({ bold: true, dim: true, fg: 'green' }, '22'), { fg: 'green' });
  });

  it('treats an empty parameter list as a reset', () => {
    assert.deepEqual(parseAnsi(`${ESC}[32mok${ESC}[m done`), [
      { text: 'ok', style: { fg: 'green' } },
      { text: ' done', style: {} },
    ]);
  });

  it('maps bright, 256-colour and truecolour foregrounds', () => {
    assert.equal(applySgr({}, '91').fg, 'bright-red');
    assert.equal(applySgr({}, '38;5;9').fg, 'bright-red');
    assert.equal(applySgr({}, '38;5;196').fg, '#ff0000');
    assert.equal(applySgr({}, '38;5;244').fg, '#808080');
    assert.equal(applySgr({}, '38;2;140;255;107').fg, '#8cff6b');
  });

  it('consumes background parameters without changing the foreground', () => {
    assert.deepEqual(applySgr({ fg: 'red' }, '48;5;21;1'), { fg: 'red', bold: true });
    assert.deepEqual(applySgr({ fg: 'red' }, '48;2;1;2;3;4'), { fg: 'red', underline: true });
  });

  it('drops cursor movement, erase and OSC sequences', () => {
    const text = `${ESC}[2A${ESC}[0Jbar ${ESC}]0;title${ESC}\\${ESC}[33mbaz${ESC}[39m`;
    assert.deepEqual(parseAnsi(text), [
      { text: 'bar ', style: {} },
      { text: 'baz', style: { fg: 'yellow' } },
    ]);
  });

  it('merges adjacent segments with the same style', () => {
    assert.deepEqual(parseAnsi(`${ESC}[31ma${ESC}[31mb${ESC}[39m`), [{ text: 'ab', style: { fg: 'red' } }]);
  });

  it('never loses visible text', () => {
    const samples = [`${ESC}[2m───${ESC}[22m`, `a${ESC}[1;31mb${ESC}[0mc`, `${ESC}[38;5;300mx`, `${ESC}`];
    for (const sample of samples) {
      assert.equal(
        parseAnsi(sample)
          .map((s) => s.text)
          .join(''),
        stripAnsi(sample),
      );
    }
  });
});

describe('styleClasses', () => {
  it('names colours and attributes, leaving hex colours to inline styles', () => {
    assert.equal(styleClasses({ fg: 'red', bold: true }), 'sgr-red sgr-bold');
    assert.equal(styleClasses({ fg: '#808080', dim: true }), 'sgr-dim');
    assert.equal(styleClasses({}), '');
  });
});
