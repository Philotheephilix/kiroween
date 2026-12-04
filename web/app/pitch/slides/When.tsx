import { Track } from '../../components/diagrams/Track.tsx';

export function When({ portrait }: { portrait: boolean }) {
  return (
    <div className="pitch-frame p6">
      <h2 className="pitch-h" data-field="focus">
        Wherever code is about to run.
      </h2>
      <Track portrait={portrait} />
    </div>
  );
}
