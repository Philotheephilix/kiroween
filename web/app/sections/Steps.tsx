import { STEPS } from '../content.ts';

export function Steps() {
  return (
    <section className="band" id="how" aria-labelledby="how-title">
      <h2 id="how-title">How it works</h2>
      <p className="lede">Your lockfile verified each download once. Dependency Guard checks what is on disk now.</p>
      <ol className="steps">
        {STEPS.map((step, i) => (
          <li key={step.title} className="step">
            <span className="step-num" aria-hidden="true">
              {i + 1}
            </span>
            <h3>{step.title}</h3>
            <p className="step-source">{step.source}</p>
            <p className="step-text">{step.text}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
