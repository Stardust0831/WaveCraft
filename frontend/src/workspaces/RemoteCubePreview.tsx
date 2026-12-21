import { useEffect, useRef, useState } from 'react';
import { Box, Layers, Loader2, RefreshCw, X } from 'lucide-react';
import { api } from '../api/client';
import type { CubeRequest, RemoteCubeMeta, SlicePlane } from '../api/remoteCube';
import { Heatmap2DCanvas } from '../components/Heatmap2DCanvas';
import { Molecule3DCanvas } from '../components/Molecule3DCanvas';
import type { RemoteFileInfo } from '../types/quantum';
import { baseName } from '../utils/remoteHelpers';
import { getErrorMessage } from '../utils/error';

export const isCube = (file: RemoteFileInfo) => !file.is_dir && /\.cube?$/i.test(file.name);

interface Props {
  request: CubeRequest;
  files: RemoteFileInfo[];
  onClose: () => void;
}

type Result = Awaited<ReturnType<typeof api.remoteCubeIsosurface | typeof api.remoteCubeSlice>>;
const bytes = (n: number) => n >= 1e6 ? `${(n / 1e6).toFixed(2)} MB` : `${(n / 1e3).toFixed(1)} KB`;
const choice = (active: boolean) => `flex items-center gap-1.5 px-3 py-1.5 rounded-lg cursor-pointer ${active
  ? 'bg-cyan-400/15 text-cyan-200' : 'hover:bg-slate-800 text-slate-400'}`;

export function RemoteCubePreview({ request, files, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [meta, setMeta] = useState<RemoteCubeMeta>();
  const [surface, setSurface] = useState(true);
  const [level, setLevel] = useState(0.001);
  const [negative, setNegative] = useState(true);
  const [color, setColor] = useState('');
  const [plane, setPlane] = useState<SlicePlane>('xy');
  const [index, setIndex] = useState<number>();
  const [data, setData] = useState<Result>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  useEffect(() => {
    let current = true;
    const timeout = window.setTimeout(async () => {
      setBusy(true);
      setError('');
      try {
        if (!meta) {
          const header = await api.remoteCubeMeta(request);
          if (current) setMeta(header);
          return;
        }
        const result = surface
          ? await api.remoteCubeIsosurface({
              ...request, isovalue: level, include_negative: negative, color_remote_path: color || undefined,
            })
          : await api.remoteCubeSlice({ ...request, plane, slice_index: index });
        if (current) setData(result);
      } catch (e) {
        if (current) setError(getErrorMessage(e));
      } finally {
        if (current) setBusy(false);
      }
    }, meta ? 320 : 0);
    return () => { current = false; window.clearTimeout(timeout); };
  }, [request, meta, surface, level, negative, color, plane, index, retry]);

  const depth = meta?.dimensions[{ xy: 2, xz: 1, yz: 0 }[plane]] ?? 1;
  const layer = index ?? Math.floor(depth / 2);
  const mesh = surface && data && 'positive' in data ? data : null;
  const slice = !surface && data && 'values' in data ? data : null;
  const stats = mesh || slice;
  return (
    <dialog ref={dialog} onCancel={onClose} aria-label="远程流式预览"
      className="m-auto w-[min(96vw,1100px)] max-h-[94vh] overflow-auto rounded-2xl border border-slate-700 bg-slate-950 text-slate-200 text-xs shadow-2xl backdrop:bg-black/70">
      <header className="flex flex-wrap items-center gap-3 p-4 border-b border-slate-800">
        <Box className="w-5 h-5 text-emerald-300 shrink-0" />
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold truncate text-sm">{baseName(request.remote_path)}</h2>
          {meta && <p className="font-mono text-slate-400">{meta.dimensions.join(' × ')} · {meta.atom_count} 原子</p>}
        </div>
        {stats && !error && <output className="max-sm:order-last max-sm:w-full text-emerald-200 bg-emerald-400/10 px-3 py-1.5 rounded-lg tabular-nums">
          原文件 {bytes(stats.raw_cube_bytes)} → 本次传输 {bytes(stats.wire_bytes)}
          {stats.compression_ratio > 1 && ` · ${stats.compression_ratio.toFixed(1)}×`}
        </output>}
        <button onClick={onClose} aria-label="关闭预览" className="p-1.5 hover:text-cyan-300 cursor-pointer"><X size={18} /></button>
      </header>
      {meta && <fieldset disabled={busy} className="flex flex-wrap items-center gap-3 px-4 py-3 disabled:opacity-60">
        <div className="flex bg-slate-900 rounded-lg">
          <button className={choice(surface)} aria-pressed={surface} onClick={() => setSurface(true)}><Box size={14} />等值面</button>
          <button className={choice(!surface)} aria-pressed={!surface} onClick={() => setSurface(false)}><Layers size={14} />切片</button>
        </div>
        {surface ? <>
          <label className="flex items-center gap-2 grow">
            等值
            <input type="range" min="-6" max="1" step="0.025" value={Math.log10(level)}
              aria-label="等值" aria-valuetext={String(level)}
              onChange={e => setLevel(Number((10 ** Number(e.target.value)).toPrecision(3)))}
              className="min-w-20 flex-1 accent-cyan-400" />
            <span className="w-16 font-mono">{level}</span>
          </label>
          <label className="flex items-center gap-1"><input type="checkbox" checked={negative}
            onChange={e => setNegative(e.target.checked)} className="accent-cyan-400" />负相</label>
          <select aria-label="ESP 映射" value={color} onChange={e => setColor(e.target.value)}
            className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1.5 max-w-60">
            <option value="">无 ESP 映射</option>
            {files.filter(f => f.path !== request.remote_path).map(f => <option key={f.path} value={f.path}>{f.name}</option>)}
          </select>
        </> : <>
          <div className="flex bg-slate-900 rounded-lg">
            {(['xy', 'xz', 'yz'] as const).map(p => <button key={p} className={choice(p === plane)}
              aria-pressed={p === plane} onClick={() => { setPlane(p); setIndex(undefined); }}>{p.toUpperCase()}</button>)}
          </div>
          <label className="flex items-center grow gap-2">
            切面层
            <input type="range" min="0" max={depth - 1} value={layer} aria-label="切面层"
              onChange={e => setIndex(Number(e.target.value))} className="min-w-20 flex-1 accent-cyan-400" />
            <span className="font-mono">{layer} / {depth - 1}</span>
          </label>
        </>}
      </fieldset>}
      {error ? <div role="alert" className="p-6 text-rose-300 flex gap-3 items-center">
        {error}<button onClick={() => setRetry(n => n + 1)} className="flex items-center gap-1 text-cyan-300"><RefreshCw size={14} />重试</button>
      </div> : <div className="relative min-h-48">
        {meta && mesh && (mesh.positive.triangle_count || mesh.has_negative
          ? <Molecule3DCanvas atoms={meta.atoms} bonds={meta.bonds} isosurface={mesh} resizable={false}
              heightClass="h-[min(58vh,580px)]" title={`等值面 · ${mesh.sampled_dimensions.join(' × ')}`} />
          : <p className="p-6 text-slate-400">当前等值下无表面，请调整等值。</p>)}
        {meta && slice && <Heatmap2DCanvas slice={slice} bonds={meta.bonds}
          colormap={slice.slice_min < 0 ? 'bwr' : 'viridis'} funcName={`${slice.plane.toUpperCase()} · ${slice.slice_coord_angstrom.toFixed(2)} Å`} />}
        {(busy || !stats) && <div role="status" className="absolute inset-0 flex items-center justify-center gap-2 bg-slate-950/70 text-cyan-200">
          <Loader2 className="animate-spin" size={16} />{meta ? '正在提取预览' : '正在读取网格'}
        </div>}
      </div>}
    </dialog>
  );
}
