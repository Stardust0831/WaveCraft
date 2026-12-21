import { useState, type RefObject } from 'react';
import * as THREE from 'three';
import { FileCode } from 'lucide-react';
import type { Atom3D, DualIsosurfaceResult } from '../../types/quantum';
import { triggerBlobDownload } from '../../utils/figureExport';
import type { InteractiveScene } from '../../utils/interactiveHtmlExport';
import type { CustomColorScaleConfig } from './canvasHelpers';

interface Props {
  title: string;
  atoms: Atom3D[];
  atomMeshes: RefObject<THREE.Mesh[]>;
  cylinders: RefObject<{ mesh: THREE.Mesh }[]>;
  camera: THREE.PerspectiveCamera;
  target: THREE.Vector3;
  center: THREE.Vector3;
  background: string;
  iso?: DualIsosurfaceResult | null;
  positive: string;
  negative: string;
  opacity: number;
  visible: boolean;
  wireframe: boolean;
  palette?: CustomColorScaleConfig;
  onDone: () => void;
}

function captureScene(props: Props): InteractiveScene {
  const { title, atoms, atomMeshes, cylinders, camera, target, center, iso, palette } = props;
  const instance = (mesh: THREE.Mesh) => {
    const material = mesh.material as THREE.MeshStandardMaterial;
    return {
      position: mesh.position.clone().add(center).toArray(),
      radius: mesh.scale.x,
      color: material.color.getHex(),
      opacity: material.opacity,
    };
  };
  const esp = iso?.color_scale === 'bwr';
  const stops = esp ? ['#1a1aff', '#ffffff', '#ff1a1a']
    : palette ? [palette.low, palette.mid, palette.high] : ['#0000ff', '#00ff00', '#ff0000'];
  return {
    title,
    background: new THREE.Color(props.background).getHex(),
    atoms: atomMeshes.current.map((mesh, i) => ({ ...instance(mesh), symbol: atoms[i].symbol })),
    bonds: cylinders.current.map(({ mesh }) => ({
      ...instance(mesh), length: mesh.scale.y, rotation: mesh.quaternion.toArray(),
    })),
    camera: {
      target: target.clone().add(center).toArray(),
      rotation: camera.quaternion.clone().invert().toArray(),
      distance: camera.position.distanceTo(target),
      fov: camera.getEffectiveFOV(),
    },
    surface: iso ? {
      layers: [
        { mesh: iso.positive, color: new THREE.Color(props.positive).getHex() },
        ...(iso.negative ? [{ mesh: iso.negative, color: new THREE.Color(props.negative).getHex() }] : []),
      ],
      isovalue: iso.isovalue,
      opacity: props.opacity,
      visible: props.visible,
      wireframe: props.wireframe,
      legend: iso.color_range ? { range: iso.color_range, stops, esp } : undefined,
    } : undefined,
  };
}

export function InteractiveHtmlButton(props: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function download() {
    setBusy(true);
    setError('');
    try {
      const scene = captureScene(props);
      const { exportInteractiveHtml } = await import('../../utils/interactiveHtmlExport');
      const html = await exportInteractiveHtml(scene);
      triggerBlobDownload(new Blob([html], { type: 'text/html;charset=utf-8' }), 'wavecraft_3d.html');
      props.onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'HTML 导出失败');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        type="button"
        disabled={busy}
        onClick={download}
        className="flex items-center justify-center gap-1.5 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-emerald-500/40 text-emerald-200 text-[11px] font-semibold cursor-pointer disabled:opacity-60"
      >
        <FileCode className="w-3.5 h-3.5" />
        {busy ? '正在导出…' : '交互式 3D HTML'}
      </button>
      {error && <span role="alert" className="text-rose-300">{error}</span>}
    </>
  );
}
