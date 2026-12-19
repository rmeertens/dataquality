import { useState } from "preact/hooks";
import type { Analysis } from "../analysis/scan";
import { CATEGORIES, continuityCheck, type Check, type Status } from "../analysis/checks";
import { fmt } from "../analysis/stats";

const LABEL: Record<Status, string> = { fail: "FAIL", warn: "WARN", pass: "PASS", info: "INFO" };

export function Badge({ status }: { status: Status }) {
  return <span class={`badge ${status}`}>{LABEL[status]}</span>;
}

interface Props {
  a: Analysis;
  runs: Analysis[];
  onSeek: (t: number) => void;
  onTab: (tab: string) => void;
  tabNames: Record<string, string>;
}

function CheckCard({ c, onSeek, onTab, tabNames }: { c: Check } & Omit<Props, "a" | "runs">) {
  const [open, setOpen] = useState(c.status === "fail" || c.status === "warn");
  const hasDetail = (c.rows?.length ?? 0) > 0 || (c.notes?.length ?? 0) > 0;
  return (
    <div class={`check ${c.status}`}>
      <div class="check-head" onClick={() => hasDetail && setOpen(!open)}>
        <Badge status={c.status} />
        <div class="check-text">
          <div class="check-title">{c.title}</div>
          <div class="check-summary">{c.summary}</div>
        </div>
        {c.tab && (
          <button
            class="link"
            onClick={(e) => {
              e.stopPropagation();
              onTab(c.tab!);
            }}
          >
            Check by eye: {tabNames[c.tab]} →
          </button>
        )}
        {hasDetail && <span class="chev">{open ? "▾" : "▸"}</span>}
      </div>
      {open && hasDetail && (
        <div class="check-body">
          {c.rows && c.rows.length > 0 && (
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th />
                    {c.columns?.map((h) => <th>{h}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {c.rows.map((r) => (
                    <tr
                      class={r.t != undefined ? "clickable" : ""}
                      title={r.t != undefined ? `Jump to ${fmt.t(r.t)}` : undefined}
                      onClick={() => {
                        if (r.t != undefined) {
                          onSeek(r.t);
                          if (c.tab) onTab(c.tab);
                        }
                      }}
                    >
                      <td>{r.status && <span class={`dot ${r.status}`} title={LABEL[r.status]} />}</td>
                      {r.cells.map((cell) => (
                        <td>{typeof cell === "number" ? cell.toLocaleString() : cell}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {c.notes?.map((n) => <p class="note">{n}</p>)}
        </div>
      )}
    </div>
  );
}

export function allChecks(a: Analysis, runs: Analysis[]): Check[] {
  const extra = continuityCheck(runs);
  return extra ? [...a.checks, extra] : a.checks;
}

export function Summary({ a, runs, onSeek, onTab, tabNames }: Props) {
  const [only, setOnly] = useState(false);
  const checks = allChecks(a, runs);
  const count = (s: Status) => checks.filter((c) => c.status === s).length;
  const download = () => {
    const report = {
      file: a.name,
      sizeBytes: a.size,
      start: new Date(a.t0Sec * 1000).toISOString(),
      durationSec: a.duration,
      topics: a.topics.map((t) => ({ topic: t.topic, schema: t.schemaName, messages: t.count, frameId: t.frameId })),
      checks: checks.map(({ id, category, title, status, summary, columns, rows, notes }) => ({
        id,
        category,
        title,
        status,
        summary,
        columns,
        rows: rows?.map((r) => ({ status: r.status, cells: r.cells })),
        notes,
      })),
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = a.name.replace(/\.mcap$/i, "") + ".quality.json";
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div class="summary">
      <div class="scoreboard">
        <div class="score fail">
          <b>{count("fail")}</b> failed
        </div>
        <div class="score warn">
          <b>{count("warn")}</b> warnings
        </div>
        <div class="score pass">
          <b>{count("pass")}</b> passed
        </div>
        <div class="score info">
          <b>{count("info")}</b> informational
        </div>
        <div class="spacer" />
        <label class="toggle">
          <input type="checkbox" checked={only} onChange={(e) => setOnly((e.target as HTMLInputElement).checked)} /> Problems only
        </label>
        <button onClick={download}>Download report (JSON)</button>
      </div>
      {CATEGORIES.map((cat) => {
        const list = checks.filter((c) => c.category === cat.id && (!only || c.status === "fail" || c.status === "warn"));
        if (list.length === 0) return null;
        return (
          <section>
            <h2>{cat.title}</h2>
            <p class="talk">{cat.talk ? `“${cat.talk}”` : cat.note}</p>
            {list.map((c) => (
              <CheckCard key={`${a.id}-${c.id}`} c={c} onSeek={onSeek} onTab={onTab} tabNames={tabNames} />
            ))}
          </section>
        );
      })}
    </div>
  );
}
