/**
 * A numbered plate, as in an anatomical atlas: "Plate II", a title, a lede,
 * then the figure. Every main section of the page is one.
 */
import type { ReactNode } from 'react';

interface PlateProps {
  id: string;
  /** Roman numeral, or null for unnumbered sections (downloads, limits). */
  numeral: string | null;
  kicker?: string;
  title: ReactNode;
  lede: ReactNode;
  children: ReactNode;
}

export function Plate({ id, numeral, kicker, title, lede, children }: PlateProps) {
  return (
    <section id={id} className="plate" aria-labelledby={`${id}-title`}>
      <div className="seam" aria-hidden="true" />
      <header className="plate-head">
        <p className="plate-no">
          {numeral ? (
            <>
              <span className="plate-word">Plate</span> <span className="plate-numeral">{numeral}</span>
            </>
          ) : (
            <span className="plate-word">{kicker}</span>
          )}
        </p>
        <div className="plate-heading">
          <h2 id={`${id}-title`}>{title}</h2>
          <div className="plate-lede">{lede}</div>
        </div>
      </header>
      <div className="plate-body">{children}</div>
    </section>
  );
}
