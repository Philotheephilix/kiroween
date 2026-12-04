import { CaseTags } from '../../components/diagrams/CaseTags.tsx';

export function Problem({ step, portrait }: { step: number; portrait: boolean }) {
  return (
    <div className="pitch-frame p2" data-step={step}>
      <h2 className="pitch-h" data-field="focus">
        The developer laptop is the attack surface.
      </h2>
      <CaseTags step={step} portrait={portrait} />
    </div>
  );
}
