/** Slide 1: the name, drawn by the dot field itself, and the one line. */
export function Title() {
  return (
    <div className="p1">
      <div className="p1-block" data-field="focus">
        <h1 className="p1-word" data-field="word">
          Autopsy
        </h1>
        <p className="p1-line">Verify what’s installed, before it runs.</p>
      </div>
      <p className="p1-meta">Kiroween 2026, Frankenstein category</p>
    </div>
  );
}
