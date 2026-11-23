import type { ReactNode } from 'react';
import { Plate } from '../components/Plate.tsx';
import { VerdictWord } from '../components/VerdictWord.tsx';

/** The honest limits, as .kiro/steering/product.md and README.md state them. */
const LIMITS: { lead: string; text: ReactNode }[] = [
  {
    lead: 'Malice as published.',
    text: (
      <>
        A typosquat or a package from a hijacked maintainer matches its own hash and comes back <VerdictWord verdict="ALIVE" />.
        Dependency Guard catches tampering after publication, not upstream evil.
      </>
    ),
  },
  {
    lead: 'Code that runs first.',
    text: (
      <>
        A scan triggered by <code>postinstall</code> is a convenience: a malicious package can run before it. CI is the trustworthy
        gate.
      </>
    ),
  },
  {
    lead: 'npm only.',
    text: (
      <>
        Lockfiles v2 and v3 (<code>package-lock.json</code>, <code>npm-shrinkwrap.json</code>). Yarn and pnpm layouts are out of scope.
      </>
    ),
  },
  {
    lead: 'Part of the provenance chain.',
    text: (
      <>
        It verifies the registry signature, the SLSA subject digest and the DSSE signature, but not the Fulcio certificate chain or
        Rekor inclusion. <code>npm audit signatures</code> does.
      </>
    ),
  },
  {
    lead: 'Registries that need a login.',
    text: (
      <>
        Bodies from authenticated registries cannot be fetched and are <VerdictWord verdict="UNKNOWN" />.
      </>
    ),
  },
  {
    lead: 'Files grown by native builds.',
    text: (
      <>
        Install scripts may legitimately add files. They are recorded as <code>FILE_GROWN</code> (info): never condemned, and listed
        only with <code>--verbose</code>.
      </>
    ),
  },
];

export function Limits() {
  return (
    <Plate
      id="limits"
      numeral={null}
      kicker="Honest limits"
      title="What It Does Not Catch"
      lede={<p>A security tool that overstates itself is a liability. These are the edges of the method.</p>}
    >
      <ul className="limits">
        {LIMITS.map((limit) => (
          <li key={limit.lead}>
            <p>
              <strong className="limit-lead">{limit.lead}</strong> {limit.text}
            </p>
          </li>
        ))}
      </ul>
    </Plate>
  );
}
