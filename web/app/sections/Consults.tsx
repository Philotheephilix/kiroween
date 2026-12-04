import { CONSULTS } from '../content.ts';
import { ConsultIcon } from '../components/icons.tsx';
import { repoFile } from '../site.ts';

/** The seal, advisories and SARIF: opt-in, after the crew has voted. */
export function Consults() {
  return (
    <section className="band scene" id="post-mortem" aria-labelledby="post-mortem-title" data-scene="" data-scene-level="0.4" data-scene-tone="0" data-scene-fps="30">
      <h2 id="post-mortem-title">After the autopsy</h2>
      <p className="lede">
        Three opt-in additions. The seal and the advisories vote like an organ, and never acquit what the crew could not verify.{' '}
        <a href={`${repoFile('README.md')}#seal-sarif-and-advisories`}>Details</a> are in the README.
      </p>
      <ul className="consults">
        {CONSULTS.map(({ kind, title, command, text, example }) => (
          <li key={kind} className="organ consult">
            <span className="organ-tile">
              <ConsultIcon kind={kind} />
            </span>
            <h3>{title}</h3>
            <p className="consult-command">
              <code>{command}</code>
            </p>
            <p>{text}</p>
            <p className="organ-example">
              {example ? (
                <>
                  <span className="sr-only">Example finding: </span>
                  <code>{example.code}</code>
                </>
              ) : (
                <>
                  <span className="sr-only">Uploads with: </span>
                  <code className="consult-upload">upload-sarif</code>
                </>
              )}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
