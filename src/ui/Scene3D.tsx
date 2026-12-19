import { useEffect, useRef } from "preact/hooks";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

export const SENSOR_COLORS = ["#5aa9ff", "#ffb454", "#7ee787", "#ff7b72", "#d2a8ff", "#f2cc60", "#56d4dd", "#ff9bce"];

interface Props {
  /** Rebuilds the content group whenever `deps` change. */
  build: (group: THREE.Group) => void;
  deps: unknown[];
  /** Initial camera distance in metres. */
  extent?: number;
  height?: number;
}

export function textSprite(text: string, color = "#e6edf3", scale = 1): THREE.Sprite {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  const font = "28px ui-monospace, monospace";
  ctx.font = font;
  canvas.width = Math.ceil(ctx.measureText(text).width) + 12;
  canvas.height = 40;
  ctx.font = font;
  ctx.fillStyle = "rgba(13,17,23,0.7)";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = color;
  ctx.textBaseline = "middle";
  ctx.fillText(text, 6, 21);
  const tex = new THREE.CanvasTexture(canvas);
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, sizeAttenuation: false }));
  sprite.scale.set((canvas.width / 40) * 0.035 * scale, 0.035 * scale, 1);
  sprite.center.set(0, 0);
  sprite.renderOrder = 10;
  return sprite;
}

function dispose(group: THREE.Group) {
  group.traverse((o: any) => {
    o.geometry?.dispose?.();
    if (o.material) {
      o.material.map?.dispose?.();
      o.material.dispose?.();
    }
  });
  group.clear();
}

export function Scene3D({ build, deps, extent = 40, height = 560 }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const state = useRef<{ group: THREE.Group; render: () => void } | undefined>(undefined);

  useEffect(() => {
    const el = host.current!;
    THREE.Object3D.DEFAULT_UP.set(0, 0, 1);
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.setClearColor(0x0d1117);
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(55, 1, 0.05, 5000);
    camera.up.set(0, 0, 1);
    camera.position.set(-extent * 0.7, -extent * 0.5, extent * 0.6);
    const controls = new OrbitControls(camera, renderer.domElement);
    const grid = new THREE.GridHelper(200, 40, 0x3a4352, 0x1c222c);
    grid.rotation.x = Math.PI / 2;
    scene.add(grid);
    const group = new THREE.Group();
    scene.add(group);
    let queued = false;
    const render = () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        renderer.render(scene, camera);
      });
    };
    controls.addEventListener("change", render);
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth;
      renderer.setSize(w, height);
      camera.aspect = w / height;
      camera.updateProjectionMatrix();
      render();
    });
    ro.observe(el);
    state.current = { group, render };
    return () => {
      ro.disconnect();
      controls.dispose();
      dispose(group);
      renderer.dispose();
      el.removeChild(renderer.domElement);
    };
  }, []);

  useEffect(() => {
    const s = state.current;
    if (!s) return;
    dispose(s.group);
    build(s.group);
    s.render();
  }, deps);

  return <div class="scene" ref={host} style={{ height: `${height}px` }} />;
}

export function pointsObject(xyz: Float32Array, color: string | Float32Array, size: number): THREE.Points {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(xyz, 3));
  const perVertex = typeof color !== "string";
  if (perVertex) geo.setAttribute("color", new THREE.BufferAttribute(color, 3));
  const mat = new THREE.PointsMaterial({ size, sizeAttenuation: false, vertexColors: perVertex, color: perVertex ? 0xffffff : new THREE.Color(color) });
  return new THREE.Points(geo, mat);
}
