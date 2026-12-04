import { Pipeline } from '../../components/diagrams/Pipeline.tsx';

export function How({ portrait }: { portrait: boolean }) {
  return (
    <div className="pitch-frame p5">
      <h2 className="pitch-h" data-field="focus">
        Every package, rebuilt and examined.
      </h2>
      <Pipeline portrait={portrait} />
    </div>
  );
}
