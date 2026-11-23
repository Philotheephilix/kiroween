import { Plate } from '../components/Plate.tsx';
import { VerdictWord } from '../components/VerdictWord.tsx';

/**
 * Plate I. The specimens are real: is-odd@3.0.1 as the demo installs it
 * (lockfile entry, npm cache path, registry signature, tarball contents).
 */

const TRUE_BODY = [
  { file: 'LICENSE', bytes: 1091, sha512: '55dcbc7fff1ac1c4' },
  { file: 'README.md', bytes: 3495, sha512: '40fe18b2c1f24107' },
  { file: 'index.js', bytes: 543, sha512: '881f101d2f1886fc' },
  { file: 'package.json', bytes: 1381, sha512: '547bcd683e2f9f7b' },
];

function Thread() {
  // Three threads, one from each source, drawn into the true body below.
  return (
    <svg className="threads" viewBox="0 0 1200 132" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <g className="thread">
        <path d="M200 0C200 74 600 58 600 128" />
        <path d="M600 0V128" />
        <path d="M1000 0C1000 74 600 58 600 128" />
      </g>
      <g className="thread-knots">
        <path d="M193 6l14 12M207 6l-14 12M593 6l14 12M607 6l-14 12M993 6l14 12M1007 6l-14 12" />
      </g>
    </svg>
  );
}

export function DeadSources() {
  return (
    <Plate
      id="sources"
      numeral="I"
      title="The Dead Sources"
      lede={
        <p>
          Nothing in <code>node_modules</code> is taken as evidence. The true body is stitched together from three dead sources, and
          bytes count only once they verify against an integrity string.
        </p>
      }
    >
      <ol className="sources">
        <li className="source">
          <div className="card">
            <p className="fig">fig. a</p>
            <h3>The ledger</h3>
            <p>
              <code>package-lock.json</code> names the exact tarball each install path should hold, by its sha512 integrity.
            </p>
            <pre className="specimen">
              <code>
                <span className="tok-key">"node_modules/is-odd"</span>: {'{'}
                {'\n  '}
                <span className="tok-key">"version"</span>: <span className="tok-str">"3.0.1"</span>,{'\n  '}
                <span className="tok-key">"integrity"</span>: <span className="tok-str">"sha512-CQpnWP…aXgWMA=="</span>
                {'\n}'}
              </code>
            </pre>
          </div>
        </li>
        <li className="source">
          <div className="card">
            <p className="fig">fig. b</p>
            <h3>The remains</h3>
            <p>
              The tarball itself: from the npm cache, or else the registry. It is accepted only if it hashes to the ledger’s integrity;
              a cache entry that fails is reported, never used.
            </p>
            <pre className="specimen">
              <code>
                <span className="tok-comment"># npm cache</span>
                {'\n'}~/.npm/_cacache/content-v2/{'\n'}
                {'  '}sha512/09/0a/6758fac3c263…{'\n'}
                <span className="tok-comment"># or the registry</span>
                {'\n'}GET /is-odd/-/is-odd-3.0.1.tgz
              </code>
            </pre>
          </div>
        </li>
        <li className="source">
          <div className="card">
            <p className="fig">fig. c</p>
            <h3>The witnesses</h3>
            <p>
              The registry’s ECDSA signature, and SLSA provenance when the package has it, must vouch for that same integrity.
            </p>
            <pre className="specimen">
              <code>
                <span className="tok-key">keyid</span> SHA256:jl3bwswu80Pjjok…{'\n'}
                <span className="tok-key">signs</span> is-odd@3.0.1:sha512-CQpn…{'\n'}
                <span className="tok-key">sig</span>{'   '}MEUCIQCMOGfdVwpDV0N3…
              </code>
            </pre>
          </div>
        </li>
      </ol>

      <Thread />

      <div className="true-body">
        <div className="true-body-text">
          <p className="fig">fig. d</p>
          <h3>The true body</h3>
          <p>
            The verified tarball, read the way npm extracts it: every file’s sha512, the published <code>package.json</code>, the
            published install scripts. It is laid beside the installed body for the autopsy.
          </p>
        </div>
        <figure className="body-sheet">
          <table>
            <caption>is-odd@3.0.1, as published</caption>
            <thead>
              <tr>
                <th scope="col">file</th>
                <th scope="col">bytes</th>
                <th scope="col">sha512</th>
              </tr>
            </thead>
            <tbody>
              {TRUE_BODY.map((row) => (
                <tr key={row.file}>
                  <th scope="row">{row.file}</th>
                  <td>{row.bytes.toLocaleString('en-US')}</td>
                  <td>{row.sha512}…</td>
                </tr>
              ))}
            </tbody>
          </table>
          <figcaption>4 files · 6,510 bytes · verified against the ledger</figcaption>
        </figure>
      </div>

      <p className="plate-note">
        No verified source, no true body: the patient is <VerdictWord verdict="UNKNOWN" />, never a silent pass. With{' '}
        <code>--offline</code> only the npm cache is consulted and the witnesses are not called.
      </p>
    </Plate>
  );
}
