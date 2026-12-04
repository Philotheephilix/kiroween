import { LureChain } from '../../components/diagrams/LureChain.tsx';

export function Lure({ step, portrait }: { step: number; portrait: boolean }) {
  return (
    <div className="pitch-frame p3" data-step={step}>
      <h2 className="pitch-h" data-field="focus">
        How they get in.
      </h2>
      <LureChain step={step} portrait={portrait} />
    </div>
  );
}
