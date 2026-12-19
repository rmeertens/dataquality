import { useMemo, useState } from "preact/hooks";
import * as THREE from "three";
import type { Analysis } from "../analysis/scan";
import { pickBaseFrame } from "../analysis/tf";
import { Scene3D, textSprite } from "./Scene3D";

function Tree({ a, frame, t, users, depth }: { a: Analysis; frame: string; t: number; users: Map<string, string[]>; depth: number }) {
  const m = new THREE.Matrix4();
  const has = a.tf.local(frame, t, m);
  const p = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  m.decompose(p, q, s);
  const e = new THREE.Euler().setFromQuaternion(q, "ZYX");
  const deg = (r: number) => ((r * 180) / Math.PI).toFixed(1);
  const identity = has && p.length() < 1e-9 && Math.abs(q.w) > 1 - 1e-9;
  return (
    <>
      <tr>
        <td style={{ paddingLeft: `${8 + depth * 18}px` }}>
          {depth > 0 ? "└ " : ""}
          <b>{frame}</b>
        </td>
        <td>{has ? (a.tf.isConstant(frame) ? "static" : "moving") : "root"}</td>
        <td>{has ? `${p.x.toFixed(3)}, ${p.y.toFixed(3)}, ${p.z.toFixed(3)}` : ""}</td>
        <td>{has ? `${deg(e.x)}, ${deg(e.y)}, ${deg(e.z)}` : ""}</td>
        <td class={identity ? "bad" : ""}>{identity ? "identity: placeholder?" : ""}</td>
        <td>{users.get(frame)?.join(", ")}</td>
      </tr>
      {depth < 30 && a.tf.childrenOf(frame).map((c) => <Tree a={a} frame={c} t={t} users={users} depth={depth + 1} />)}
    </>
  );
}

export function Frames({ a, t }: { a: Analysis; t: number }) {
  const frames = useMemo(() => a.tf.frames(), [a]);
  const base = useMemo(() => pickBaseFrame(a.tf), [a]);
  const [origin, setOrigin] = useState(base ?? "");
  const [axis, setAxis] = useState(0.5);
  const users = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const topic of a.topics) if (topic.frameId) m.set(topic.frameId, [...(m.get(topic.frameId) ?? []), topic.topic]);
    return m;
  }, [a]);
  const orphans = [...users.keys()].filter((f) => !frames.includes(f));

  const build = (group: THREE.Group) => {
    const positions = new Map<string, THREE.Vector3>();
    for (const f of frames) {
      const m = a.tf.lookup(origin, f, t);
      if (!m) continue;
      const pos = new THREE.Vector3().setFromMatrixPosition(m);
      // Only frames attached to the robot: skip far-away world frames.
      if (pos.length() > 50) continue;
      positions.set(f, pos);
      const axes = new THREE.AxesHelper(axis);
      axes.applyMatrix4(m);
      group.add(axes);
      const label = textSprite(f, users.has(f) ? "#ffd866" : "#e6edf3");
      label.position.copy(pos);
      group.add(label);
    }
    const pts: THREE.Vector3[] = [];
    for (const [f, pos] of positions) {
      const parent = a.tf.parentOf(f);
      const pp = parent && positions.get(parent);
      if (pp) pts.push(pos, pp);
    }
    if (pts.length) group.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0x6e7681 })));
  };

  if (frames.length === 0)
    return (
      <div class="pad">
        <p class="hint">This recording has no transforms (/tf, /tf_static or foxglove.FrameTransform), so there is no way to tell where the sensors are mounted.</p>
        {users.size > 0 && <p class="hint">Frames named by sensor messages: {[...users.keys()].join(", ")}</p>}
      </div>
    );
  return (
    <div class="pad">
      <p class="hint">
        Every coordinate frame, drawn where the transform tree says it is: x red, y green, z blue. For a vehicle following ISO 8855, x points forward, y left and z up; a camera's optical frame has z (blue) pointing out of the lens and y
        (green) down. Is each sensor where it is on the real robot, and is the left one on the left? Frames in yellow have sensor data.
      </p>
      <div class="controls">
        <label>
          Relative to{" "}
          <select value={origin} onChange={(e) => setOrigin((e.target as HTMLSelectElement).value)}>
            {frames.map((f) => (
              <option value={f}>{f}</option>
            ))}
          </select>
        </label>
        <label>
          Axis length <input type="range" min="0.05" max="2" step="0.05" value={axis} onInput={(e) => setAxis(Number((e.target as HTMLInputElement).value))} /> <span class="val">{axis.toFixed(2)} m</span>
        </label>
      </div>
      <Scene3D build={build} deps={[a, origin, axis, Math.round(t * 5)]} extent={6} height={480} />
      {orphans.length > 0 && <p class="error">Used by sensor data but not in the transform tree: {orphans.join(", ")}</p>}
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Frame</th>
              <th>Type</th>
              <th>Translation in parent x, y, z (m)</th>
              <th>Roll, pitch, yaw (°)</th>
              <th />
              <th>Topics</th>
            </tr>
          </thead>
          <tbody>
            {a.tf.roots().map((r) => (
              <Tree a={a} frame={r} t={t} users={users} depth={0} />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
