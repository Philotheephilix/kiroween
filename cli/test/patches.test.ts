import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { applyPatch } from 'diff';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadPatches, splitPatchTarget } from '../src/patches.js';
import { makeTempDir, removeDir } from './helpers/tarballs.js';

const modify = `diff --git a/node_modules/is-odd/index.js b/node_modules/is-odd/index.js
index 1234567..89abcde 100644
--- a/node_modules/is-odd/index.js
+++ b/node_modules/is-odd/index.js
@@ -1,2 +1,3 @@
 'use strict';
+// patched by us
 module.exports = 1;
diff --git a/node_modules/is-odd/new.js b/node_modules/is-odd/new.js
new file mode 100644
index 0000000..e69de29
--- /dev/null
+++ b/node_modules/is-odd/new.js
@@ -0,0 +1 @@
+module.exports = 'new';
`;

const nested = `diff --git a/node_modules/a/node_modules/@s/b/lib/gone.js b/node_modules/a/node_modules/@s/b/lib/gone.js
deleted file mode 100644
index e69de29..0000000
--- a/node_modules/a/node_modules/@s/b/lib/gone.js
+++ /dev/null
@@ -1 +0,0 @@
-x
diff --git a/node_modules/@scope/pkg/empty.txt b/node_modules/@scope/pkg/empty.txt
new file mode 100644
index 0000000..e69de29
`;

describe('splitPatchTarget', () => {
  it('attributes a file to the innermost package', () => {
    expect(splitPatchTarget('node_modules/is-odd/index.js')).toEqual({ id: 'node_modules/is-odd', file: 'index.js' });
    expect(splitPatchTarget('node_modules/@s/b/lib/x.js')).toEqual({ id: 'node_modules/@s/b', file: 'lib/x.js' });
    expect(splitPatchTarget('node_modules/a/node_modules/@s/b/lib/x.js')).toEqual({ id: 'node_modules/a/node_modules/@s/b', file: 'lib/x.js' });
    expect(splitPatchTarget('node_modules/a/node_modules/b/c.js')).toEqual({ id: 'node_modules/a/node_modules/b', file: 'c.js' });
  });

  it('rejects targets outside node_modules packages', () => {
    expect(splitPatchTarget('src/index.js')).toBeUndefined();
    expect(splitPatchTarget('node_modules/a')).toBeUndefined();
    expect(splitPatchTarget('node_modules/a/../../etc/passwd')).toBeUndefined();
  });
});

describe('loadPatches', () => {
  let root: string;
  beforeEach(async () => {
    root = await makeTempDir();
  });
  afterEach(async () => {
    await removeDir(root);
  });

  it('returns an empty list without a patches folder', () => {
    const patches = loadPatches(root);
    expect(patches).toEqual([]);
    expect(patches.forPatient('node_modules/x')).toEqual([]);
  });

  it('parses patch-package files and maps each file diff to its package', async () => {
    await mkdir(path.join(root, 'patches'));
    await writeFile(path.join(root, 'patches', 'is-odd+3.0.1.patch'), modify);
    await writeFile(path.join(root, 'patches', 'a++@s+b+1.0.0.patch'), nested);
    await writeFile(path.join(root, 'patches', 'notes.txt'), 'not a patch');
    await writeFile(path.join(root, 'patches', 'garbage.patch'), 'this is not a diff at all');

    const patches = loadPatches(root);
    expect(patches.map((p) => [path.basename(p.patchFile), p.file, p.creates, p.deletes])).toEqual([
      ['a++@s+b+1.0.0.patch', 'lib/gone.js', false, true],
      ['a++@s+b+1.0.0.patch', 'empty.txt', true, false],
      ['is-odd+3.0.1.patch', 'index.js', false, false],
      ['is-odd+3.0.1.patch', 'new.js', true, false],
    ]);
    expect(patches[0]?.patchFile).toBe(path.join(root, 'patches', 'a++@s+b+1.0.0.patch'));

    const isOdd = patches.forPatient('node_modules/is-odd');
    expect(isOdd.map((p) => p.file)).toEqual(['index.js', 'new.js']);
    expect(patches.forPatient('node_modules/a/node_modules/@s/b').map((p) => p.file)).toEqual(['lib/gone.js']);
    expect(patches.forPatient('node_modules/@scope/pkg').map((p) => p.file)).toEqual(['empty.txt']);
    expect(patches.forPatient('node_modules/a')).toEqual([]);

    // The parsed patch applies with jsdiff, as the crew will use it.
    const [index, created] = isOdd;
    if (!index || !created) throw new Error('unreachable');
    expect(applyPatch("'use strict';\nmodule.exports = 1;\n", index.patch)).toBe("'use strict';\n// patched by us\nmodule.exports = 1;\n");
    expect(applyPatch('', created.patch)).toBe("module.exports = 'new';\n");
  });

  it('maps a rename to a deletion of the old file and a patch of the new one', async () => {
    await mkdir(path.join(root, 'patches'));
    await writeFile(
      path.join(root, 'patches', 'x+1.0.0.patch'),
      `diff --git a/node_modules/x/old.js b/node_modules/x/new.js
similarity index 100%
rename from node_modules/x/old.js
rename to node_modules/x/new.js
`,
    );
    const patches = loadPatches(root);
    expect(patches.forPatient('node_modules/x').map((p) => [p.file, p.creates, p.deletes])).toEqual([
      ['old.js', false, true],
      ['new.js', false, false],
    ]);
  });
});
