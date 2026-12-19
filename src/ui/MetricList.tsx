import { METRICS, TALK_URL } from "./metrics";

export function MetricList() {
  return (
    <div class="metrics">
      {METRICS.map((m) => (
        <div class="metric">
          <h3>{m.topic}</h3>
          <p class="talk">{m.talk ? `“${m.talk}”` : m.note}</p>
          <div class="metric-cols">
            <div>
              <h4>Checked automatically</h4>
              <ul>
                {m.automatic.map((x) => (
                  <li>{x}</li>
                ))}
              </ul>
            </div>
            {m.visual.length > 0 && (
              <div>
                <h4>Checked by eye</h4>
                <ul>
                  {m.visual.map((x) => (
                    <li>{x}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      ))}
      <p class="hint">
        Quotes are from{" "}
        <a href={TALK_URL} target="_blank" rel="noreferrer">
          Calibrate good times! The tools and methods to get top-notch robot data
        </a>{" "}
        (Sam Pfeiffer and Roland Meertens, FOSDEM 2026).
      </p>
    </div>
  );
}
