import { Checkpoint } from '../../components/diagrams/Checkpoint.tsx';

export function Solution({ portrait }: { portrait: boolean }) {
  return (
    <div className="pitch-frame p4">
      <h2 className="pitch-h" data-field="focus">
        Never trust other code.
      </h2>
      <Checkpoint portrait={portrait} />
    </div>
  );
}
