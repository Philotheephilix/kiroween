'use client';

/**
 * The pipeline with its four organs as buttons: hovering, focusing or tapping
 * one lights it and shows its one-line job and a finding it can raise
 * (content.ts CREW, checked against the CLI's catalogue at build time).
 */
import { useState } from 'react';
import { CREW } from '../content.ts';
import type { Organ } from '../content.ts';
import { Pipeline } from './diagrams/Pipeline.tsx';

export function CrewPipeline() {
  const [organ, setOrgan] = useState<Organ>('byte-diff');
  const spec = CREW.find((c) => c.organ === organ) ?? CREW[0]!;
  return (
    <>
      <Pipeline portrait={false} flush={false} selected={organ} onSelect={setOrgan} className="figure figure-wide" view="50 396 1800 418" />
      <Pipeline portrait flush={false} selected={organ} onSelect={setOrgan} className="figure figure-tall" view="0 10 600 868" />
      <div className="organ-card" id="crew" aria-live="polite">
        <p className="organ-card-name">
          <code>{spec.organ}</code>
        </p>
        <p className="organ-card-text">{spec.text}</p>
        <p className="organ-card-code">
          <span className="sr-only">Example finding: </span>
          <code>{spec.example.code}</code>
        </p>
      </div>
    </>
  );
}
