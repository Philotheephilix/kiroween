# web/: the landing site and downloads

A static Next.js site (App Router, `output: 'export'`, plain CSS, self-hosted fonts). It makes no third-party requests at runtime.

```sh
npm ci
npm run dev       # predev packs ../cli first
npm run build     # prebuild packs ../cli; the site lands in out/
npm test          # node:test: SGR parsing, replay timeline, the recording itself, the page's facts (app/content.ts)
npm run typecheck
```

Set `PAGES_BASE_PATH=/kiroween` to build for GitHub Pages (`.github/workflows/pages.yml` does this).

## What the build generates (git-ignored)

`scripts/pack-cli.mjs` runs before `dev` and `build`. It runs `npm pack` in `../cli` (whose `prepack` builds `dist/`) and writes:

- `public/downloads/dependency-guard-<version>.tgz` and a byte-identical `dependency-guard-latest.tgz`
- `app/release.json`: version, file names, size, the sha512 SRI, build time, and whether the npm registry already serves the package name
- `app/catalogue.json`: the finding catalogue, read from the built CLI. The example finding code on each crew card (`app/content.ts`) is checked against it (organ and severity), and the build fails on a mismatch.

With `CI` set, any failure fails the build. Locally, a failure writes `{"placeholder":true}` and the page renders without the tarball card.

## The recorded run (committed)

`app/demo-run.json` is a real run of `../cli/scripts/demo.sh`, captured with colours by `npm run record-demo`. Lines the script prints as `$ …` become commands; the rest is output, SGR codes included. The only edit is the throwaway `mktemp` directory, shown as `~/depguard-demo`. The script refuses to write a recording unless the clean scan was ALIVE and the tampered one a MONSTER. Re-record it whenever the CLI's report format changes.
