import React, { useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Check,
  ClipboardPaste,
  Copy,
  Download,
  FileCode2,
  FolderOpen,
  Layers,
  Loader2,
  Palette,
  Play,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { api } from '../api/client';
import type {
  EspHistogramBin,
  EspSuiteDataset,
  EspSurfaceResult,
  MoleculeInspection,
} from '../types/quantum';
import { ExportToolbar } from './ExportToolbar';
import { FloatingPlotCard } from './FloatingPlotCard';
import { getErrorMessage } from '../utils/error';
import {
  ESP_BAR_PALETTES,
  JOURNAL_MULTI_PALETTES,
  SOLID_SWATCHES,
  sampleEspBarColor,
  type EspBarColorMode,
} from '../utils/espColormaps';

const HARTREE_TO_KCAL = 627.509474;

type InputMode = 'run' | 'folder' | 'paste';
type CompareLayout = 'single' | 'grouped' | 'overlay' | 'grid';
type ExportBg = 'white' | 'transparent' | 'dark';
type DataSource = 'auto' | 'surfarea' | 'vtx';

interface LoadedEspEntry {
  id: string;
  dataset: EspSuiteDataset;
  displayName: string;
  color: string;
}

interface HistogramStyle {
  fontFamily: string;
  titleSize: number;
  labelSize: number;
  tickSize: number;
  barFillRatio: number;
  strokeWidth: number;
  showPeakLabel: boolean;
  showZeroLine: boolean;
  showGrid: boolean;
  showTopRightSpines: boolean;
  barColorMode: EspBarColorMode;
  customStops: [string, string, string];
  multiPaletteKey: string;
  yMaxAuto: boolean;
  yMax: number;
  bg: ExportBg;
  dataSource: DataSource;
}

const DEFAULT_STYLE: HistogramStyle = {
  fontFamily: 'Arial, Helvetica, sans-serif',
  titleSize: 18,
  labelSize: 16,
  tickSize: 14,
  barFillRatio: 0.88,
  strokeWidth: 1.8,
  showPeakLabel: true,
  showZeroLine: false,
  showGrid: false,
  showTopRightSpines: false,
  barColorMode: 'bwr',
  customStops: ['#2563eb', '#e2e8f0', '#e11d48'],
  multiPaletteKey: 'npg',
  yMaxAuto: true,
  yMax: 30,
  bg: 'white',
  dataSource: 'auto',
};

interface DescriptorRowDef {
  label: string;
  unit: string;
  key: keyof EspSurfaceResult;
  digits: number;
}

const DESCRIPTOR_ROWS: DescriptorRowDef[] = [
  { label: 'Vs,min（表面极小值）', unit: 'kcal/mol', key: 'vs_min_kcal', digits: 2 },
  { label: 'Vs,max（表面极大值）', unit: 'kcal/mol', key: 'vs_max_kcal', digits: 2 },
  { label: '总表面积 SASA', unit: 'Å²', key: 'overall_area_angstrom2', digits: 2 },
  { label: '正电势面积 S+', unit: 'Å²', key: 'positive_area_angstrom2', digits: 2 },
  { label: '负电势面积 S-', unit: 'Å²', key: 'negative_area_angstrom2', digits: 2 },
  { label: '总平均电势 Vavg', unit: 'kcal/mol', key: 'overall_avg_kcal', digits: 2 },
  { label: '正平均电势 V+avg', unit: 'kcal/mol', key: 'positive_avg_kcal', digits: 2 },
  { label: '负平均电势 V-avg', unit: 'kcal/mol', key: 'negative_avg_kcal', digits: 2 },
  { label: '总方差 σ²_tot', unit: '(kcal/mol)²', key: 'sigma2_tot_kcal2', digits: 2 },
  { label: '正方差 σ²+', unit: '(kcal/mol)²', key: 'sigma2_pos_kcal2', digits: 2 },
  { label: '负方差 σ²-', unit: '(kcal/mol)²', key: 'sigma2_neg_kcal2', digits: 2 },
  { label: '电荷平衡度 ν', unit: '—', key: 'balance_nu', digits: 4 },
  { label: 'σ²_tot · ν', unit: '(kcal/mol)²', key: 'sigma2_nu_product_kcal2', digits: 2 },
  { label: '内电荷分离度 Π', unit: 'kcal/mol', key: 'internal_charge_sep_pi_kcal', digits: 2 },
  { label: '分子极性指数 MPI', unit: 'eV', key: 'mpi_ev', digits: 4 },
  { label: '分子极性指数 MPI', unit: 'kcal/mol', key: 'mpi_kcal', digits: 2 },
  { label: '非极性面积 (|ESP|≤10)', unit: 'Å²', key: 'nonpolar_area_angstrom2', digits: 2 },
  { label: '非极性面积占比', unit: '%', key: 'nonpolar_area_pct', digits: 2 },
  { label: '极性面积 (|ESP|>10)', unit: 'Å²', key: 'polar_area_angstrom2', digits: 2 },
  { label: '极性面积占比', unit: '%', key: 'polar_area_pct', digits: 2 },
  { label: '总偏度 Skewness', unit: '—', key: 'overall_skewness', digits: 3 },
  { label: '正区偏度 Skew+', unit: '—', key: 'positive_skewness', digits: 3 },
  { label: '负区偏度 Skew-', unit: '—', key: 'negative_skewness', digits: 3 },
  { label: '分子体积 Volume', unit: 'Å³', key: 'volume_angstrom3', digits: 2 },
  { label: '估算密度 ρ (M/V)', unit: 'g/cm³', key: 'density_g_cm3', digits: 4 },
];

function fmtNum(v: number | null | undefined, digits = 2): string {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : '—';
}

function niceUpper(maxVal: number): number {
  if (!Number.isFinite(maxVal) || maxVal <= 0) return 30;
  const step = maxVal <= 15 ? 2 : maxVal <= 35 ? 5 : maxVal <= 60 ? 10 : 20;
  return Math.max(step, Math.ceil((maxVal * 1.12) / step) * step);
}

function computeYTicks(yMax: number): number[] {
  const step = yMax <= 12 ? 2 : yMax <= 35 ? 5 : yMax <= 60 ? 10 : 20;
  const ticks: number[] = [];
  for (let v = 0; v <= yMax + 1e-6; v += step) {
    ticks.push(Math.round(v * 10) / 10);
  }
  return ticks;
}

function computeXTicks(xMin: number, xMax: number): number[] {
  const span = xMax - xMin;
  const step = span <= 30 ? 5 : span <= 90 ? 10 : span <= 160 ? 20 : 25;
  const start = Math.ceil(xMin / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= xMax + 1e-6; v += step) {
    ticks.push(Math.round(v * 10) / 10);
  }
  return ticks;
}

function exportSvgElementAsSvg(svgEl: SVGSVGElement, filename: string) {
  const serializer = new XMLSerializer();
  let source = serializer.serializeToString(svgEl);
  if (!source.includes('xmlns="http://www.w3.org/2000/svg"')) {
    source = source.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  const blob = new Blob([source], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function exportSvgElementAsPng(
  svgEl: SVGSVGElement,
  filename: string,
  bg: ExportBg,
  scale = 4,
) {
  const serializer = new XMLSerializer();
  let source = serializer.serializeToString(svgEl);
  if (!source.includes('xmlns="http://www.w3.org/2000/svg"')) {
    source = source.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  const vb = svgEl.viewBox.baseVal;
  const w = vb && vb.width > 0 ? vb.width : svgEl.clientWidth || 680;
  const h = vb && vb.height > 0 ? vb.height : svgEl.clientHeight || 520;
  const img = new Image();
  const blob = new Blob([source], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  img.onload = () => {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      if (bg !== 'transparent') {
        ctx.fillStyle = bg === 'dark' ? '#0f172a' : '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const a = document.createElement('a');
      a.href = canvas.toDataURL('image/png');
      a.download = filename;
      a.click();
    }
    URL.revokeObjectURL(url);
  };
  img.onerror = () => URL.revokeObjectURL(url);
  img.src = url;
}

function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

interface EspSuitePanelProps {
  inspection: MoleculeInspection | null;
}

export const EspSuitePanel: React.FC<EspSuitePanelProps> = ({ inspection }) => {
  const [inputMode, setInputMode] = useState<InputMode>('run');

  // Mode A: One-click universal Multiwfn Menu 12 runner
  const [isoVal, setIsoVal] = useState<number>(0.001);
  const [spacing, setSpacing] = useState<number>(0.25);
  const [fragment, setFragment] = useState<string>('all');
  const [nBins, setNBins] = useState<number>(10);
  const [runRangeMin, setRunRangeMin] = useState<number>(-45);
  const [runRangeMax, setRunRangeMax] = useState<number>(45);
  const [exportCubes, setExportCubes] = useState<boolean>(false);

  // Mode B: Import existing folder
  const [dirInput, setDirInput] = useState('');

  // Mode C: Paste Multiwfn text
  const [pasteLabel, setPasteLabel] = useState('');
  const [pasteText, setPasteText] = useState('');

  const [entries, setEntries] = useState<LoadedEspEntry[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [layout, setLayout] = useState<CompareLayout>('single');
  const [busy, setBusy] = useState(false);
  const [rebinBusy, setRebinBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [style, setStyle] = useState<HistogramStyle>(DEFAULT_STYLE);

  // Streaming vtx.pdb re-bin params
  const [binWidth, setBinWidth] = useState<number>(5);
  const [xMin, setXMin] = useState<number>(-35);
  const [xMax, setXMax] = useState<number>(35);

  // Universal portable VMD options
  const [extremaFilter, setExtremaFilter] = useState<'all' | 'max' | 'min'>('all');
  const [tclIso, setTclIso] = useState<number>(0.001);
  const [tclLowAu, setTclLowAu] = useState<number>(-0.042);
  const [tclHighAu, setTclHighAu] = useState<number>(0.028);
  const [tclColorMethod, setTclColorMethod] = useState<string>('BWR');
  const [tclMaterial, setTclMaterial] = useState<string>('EdgyGlass');
  const [tclOpacity, setTclOpacity] = useState<number>(0.7);
  const [tclRes, setTclRes] = useState<number>(1600);
  const [tclShowExtrema, setTclShowExtrema] = useState<boolean>(true);
  const [tclBusy, setTclBusy] = useState(false);
  const [copiedTcl, setCopiedTcl] = useState(false);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const hasWavefunction = Boolean(inspection && inspection.capabilities?.has_wavefunction !== false);

  const activeEntry = useMemo(
    () => entries.find((e) => e.id === activeId) ?? entries[0] ?? null,
    [entries, activeId],
  );

  const upsertDataset = (data: EspSuiteDataset, customName?: string) => {
    setEntries((prev) => {
      const palette =
        JOURNAL_MULTI_PALETTES[style.multiPaletteKey]?.colors ??
        JOURNAL_MULTI_PALETTES.npg.colors;
      const existingIdx =
        data.source_mode !== 'pasted-text'
          ? prev.findIndex((item) => item.dataset.dir_path === data.dir_path)
          : -1;
      if (existingIdx >= 0) {
        const next = [...prev];
        next[existingIdx] = { ...next[existingIdx], dataset: data };
        setActiveId(next[existingIdx].id);
        return next;
      }
      const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const color = palette[prev.length % palette.length];
      const nextEntry: LoadedEspEntry = {
        id,
        dataset: data,
        displayName: customName?.trim() || data.label,
        color,
      };
      if (prev.length >= 1 && layout === 'single') {
        setLayout('grouped');
      }
      setActiveId(id);
      return [...prev, nextEntry];
    });
  };

  const applyJournalPalette = (key: string) => {
    const colors = JOURNAL_MULTI_PALETTES[key]?.colors;
    if (!colors) return;
    setStyle((prev) => ({ ...prev, multiPaletteKey: key }));
    setEntries((prev) =>
      prev.map((item, idx) => ({ ...item, color: colors[idx % colors.length] })),
    );
  };

  const handleRunMenu12 = async () => {
    if (!inspection) return;
    setBusy(true);
    setError(null);
    try {
      const data = await api.runEspSuiteMenu12({
        file_path: inspection.file_path,
        isovalue: isoVal,
        grid_spacing: spacing,
        fragment: fragment.trim() || 'all',
        range_min_kcal: runRangeMin,
        range_max_kcal: runRangeMax,
        n_bins: nBins,
        export_cubes: exportCubes,
      });
      setXMin(runRangeMin);
      setXMax(runRangeMax);
      setBinWidth(Math.max(0.5, Number(((runRangeMax - runRangeMin) / Math.max(2, nBins)).toFixed(2))));
      upsertDataset(data);
    } catch (e: unknown) {
      setError(getErrorMessage(e, '运行 Multiwfn Menu 12 ESP 工作流失败'));
    } finally {
      setBusy(false);
    }
  };

  const loadFolder = async (folderPath: string) => {
    const trimmed = folderPath.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
    try {
      const data = await api.loadEspSuiteFolder({
        dir_path: trimmed,
        bin_width: binWidth,
        x_min: xMin,
        x_max: xMax,
        isovalue: tclIso,
        color_low_au: tclLowAu,
        color_high_au: tclHighAu,
      });
      upsertDataset(data);
      setDirInput('');
    } catch (e: unknown) {
      setError(getErrorMessage(e, '载入 ESP 目录失败'));
    } finally {
      setBusy(false);
    }
  };

  const handlePickFolder = async () => {
    try {
      const res = await api.openNativeFolderDialog();
      if (!res.cancelled && res.dir_path) {
        await loadFolder(res.dir_path);
      }
    } catch (e: unknown) {
      setError(getErrorMessage(e, '打开系统目录选择器失败'));
    }
  };

  const handleParsePasted = async () => {
    if (!pasteText.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const data = await api.parseEspSuiteText({
        label: pasteLabel.trim() || `mol_${entries.length + 1}`,
        sum_text: pasteText,
        surfarea_text: pasteText,
      });
      upsertDataset(data, pasteLabel.trim() || undefined);
      setPasteLabel('');
      setPasteText('');
    } catch (e: unknown) {
      setError(getErrorMessage(e, '解析粘贴文本失败'));
    } finally {
      setBusy(false);
    }
  };

  const handleRebinAll = async () => {
    if (entries.length === 0) return;
    setRebinBusy(true);
    setError(null);
    try {
      const updated = await Promise.all(
        entries.map(async (entry) => {
          const vtxPath = entry.dataset.files.vtx_pdb;
          if (!vtxPath) return entry;
          const res = await api.rebinEspSuite({
            vtx_pdb_path: vtxPath,
            bin_width: binWidth,
            x_min: xMin,
            x_max: xMax,
          });
          return {
            ...entry,
            dataset: {
              ...entry.dataset,
              histogram: res.histogram,
              vtx_count: res.vtx_count,
              vtx_min_kcal: res.vtx_min_kcal,
              vtx_max_kcal: res.vtx_max_kcal,
            },
          };
        }),
      );
      setEntries(updated);
      setStyle((prev) => ({ ...prev, dataSource: 'vtx' }));
    } catch (e: unknown) {
      setError(getErrorMessage(e, '重分箱失败'));
    } finally {
      setRebinBusy(false);
    }
  };

  const handleRegenerateTcl = async () => {
    if (!activeEntry) return;
    setTclBusy(true);
    setError(null);
    try {
      const f = activeEntry.dataset.files;
      const baseOf = (p?: string | null) =>
        p ? p.split(/[/\\]/).pop() || undefined : undefined;
      const res = await api.generateEspSuiteVmdTcl({
        prefix: activeEntry.displayName || activeEntry.dataset.label,
        isovalue: tclIso,
        color_low_au: tclLowAu,
        color_high_au: tclHighAu,
        color_method: tclColorMethod,
        material: tclMaterial,
        opacity: tclOpacity,
        resolution: tclRes,
        show_extrema: tclShowExtrema,
        mol_pdb: baseOf(f.mol_pdb),
        density_cub: baseOf(f.density_cub),
        totesp_cub: baseOf(f.totesp_cub),
        surfanalysis_pdb: baseOf(f.surfanalysis_pdb),
      });
      setEntries((prev) =>
        prev.map((item) =>
          item.id === activeEntry.id
            ? { ...item, dataset: { ...item.dataset, vmd_tcl: res.vmd_tcl } }
            : item,
        ),
      );
    } catch (e: unknown) {
      setError(getErrorMessage(e, '生成 VMD 脚本失败'));
    } finally {
      setTclBusy(false);
    }
  };

  const getBins = (entry: LoadedEspEntry): EspHistogramBin[] => {
    if (style.dataSource === 'surfarea' && entry.dataset.surfarea_bins.length > 0) {
      return entry.dataset.surfarea_bins;
    }
    if (style.dataSource === 'vtx' && entry.dataset.histogram.length > 0) {
      return entry.dataset.histogram;
    }
    // auto: prefer exact Multiwfn 12->9 integrated area table when live/pasted, else vtx.pdb histogram
    if (
      (entry.dataset.source_mode === 'menu12-live' ||
        entry.dataset.source_mode === 'pasted-text') &&
      entry.dataset.surfarea_bins.length > 0
    ) {
      return entry.dataset.surfarea_bins;
    }
    return entry.dataset.histogram.length > 0
      ? entry.dataset.histogram
      : entry.dataset.surfarea_bins;
  };

  const getBarFill = (
    entry: LoadedEspEntry,
    bin: EspHistogramBin,
    rangeMin: number,
    rangeMax: number,
  ) => {
    const span = Math.max(1e-6, rangeMax - rangeMin);
    const t = (bin.center_kcal - rangeMin) / span;
    return sampleEspBarColor(style.barColorMode, t, entry.color, style.customStops);
  };

  const removeEntry = (id: string) => {
    setEntries((prev) => {
      const next = prev.filter((e) => e.id !== id);
      if (activeId === id) {
        setActiveId(next[0]?.id ?? null);
      }
      if (next.length <= 1) {
        setLayout('single');
      }
      return next;
    });
  };

  const descriptorExportRows = useMemo(() => {
    return DESCRIPTOR_ROWS.map((row) => {
      const obj: Record<string, string> = {
        描述符: row.label,
        单位: row.unit,
      };
      entries.forEach((e) => {
        obj[e.displayName] = fmtNum(e.dataset.descriptors[row.key], row.digits);
      });
      return obj;
    });
  }, [entries]);

  const filteredExtrema = useMemo(() => {
    if (!activeEntry) return [];
    const list = activeEntry.dataset.extrema;
    const filtered =
      extremaFilter === 'all' ? list : list.filter((pt) => pt.kind === extremaFilter);
    return [...filtered].sort((a, b) => Math.abs(b.value_kcal) - Math.abs(a.value_kcal));
  }, [activeEntry, extremaFilter]);

  const extremaExportRows = useMemo(
    () =>
      filteredExtrema.map((pt) => ({
        序号: pt.index,
        类型: pt.kind === 'max' ? '极大值 (Vs,max)' : '极小值 (Vs,min)',
        'X (Å)': pt.x.toFixed(3),
        'Y (Å)': pt.y.toFixed(3),
        'Z (Å)': pt.z.toFixed(3),
        'ESP (kcal/mol)': pt.value_kcal.toFixed(2),
      })),
    [filteredExtrema],
  );

  const isDarkBg = style.bg === 'dark';
  const fgColor = isDarkBg ? '#f1f5f9' : '#111827';
  const gridColor = isDarkBg ? '#334155' : '#e5e7eb';
  const bgFill =
    style.bg === 'transparent' ? 'none' : isDarkBg ? '#0f172a' : '#ffffff';

  const activePaletteDef = ESP_BAR_PALETTES.find((p) => p.id === style.barColorMode);
  const activeColorbarGradient =
    style.barColorMode === 'custom-gradient'
      ? `linear-gradient(90deg, ${style.customStops[0]}, ${style.customStops[1]}, ${style.customStops[2]})`
      : activePaletteDef?.preview;

  const renderSinglePanel = (
    entry: LoadedEspEntry,
    ox: number,
    oy: number,
    panelW: number,
    panelH: number,
    showYLabel: boolean,
    sharedYMax?: number,
    keyPrefix = 'single',
  ) => {
    const bins = getBins(entry);
    const padL = showYLabel ? 78 : 54;
    const padR = 24;
    const padT = 48;
    const padB = 64;
    const plotW = Math.max(120, panelW - padL - padR);
    const plotH = Math.max(100, panelH - padT - padB);

    const effXMin = bins.length > 0 ? Math.min(...bins.map((b) => b.begin_kcal)) : xMin;
    const effXMax = bins.length > 0 ? Math.max(...bins.map((b) => b.end_kcal)) : xMax;
    const xSpan = Math.max(1, effXMax - effXMin);

    const peakBin = bins.reduce<EspHistogramBin | null>(
      (best, b) => (!best || b.pct > best.pct ? b : best),
      null,
    );
    const yMax = sharedYMax ?? (style.yMaxAuto ? niceUpper(peakBin?.pct ?? 20) : style.yMax);

    const xToPx = (val: number) => ox + padL + ((val - effXMin) / xSpan) * plotW;
    const yToPx = (pct: number) => oy + padT + plotH - (Math.min(pct, yMax) / yMax) * plotH;

    const xTicks = computeXTicks(effXMin, effXMax);
    const yTicks = computeYTicks(yMax);
    const axisY = oy + padT + plotH;
    const axisX = ox + padL;

    return (
      <g key={`${keyPrefix}_${entry.id}`}>
        <text
          x={axisX}
          y={oy + 30}
          fill={fgColor}
          fontFamily={style.fontFamily}
          fontSize={style.titleSize}
          fontWeight={700}
        >
          {entry.displayName}
        </text>

        {style.showGrid &&
          yTicks.map((t) => (
            <line
              key={`gy_${t}`}
              x1={axisX}
              x2={axisX + plotW}
              y1={yToPx(t)}
              y2={yToPx(t)}
              stroke={gridColor}
              strokeWidth={0.9}
              strokeDasharray="4 4"
            />
          ))}

        {style.showZeroLine && effXMin < 0 && effXMax > 0 && (
          <line
            x1={xToPx(0)}
            x2={xToPx(0)}
            y1={oy + padT}
            y2={axisY}
            stroke={isDarkBg ? '#94a3b8' : '#6b7280'}
            strokeWidth={1.1}
            strokeDasharray="5 4"
          />
        )}

        {bins.map((b, idx) => {
          const fullW = ((b.end_kcal - b.begin_kcal) / xSpan) * plotW;
          const barW = Math.max(1.5, fullW * style.barFillRatio);
          const bx = xToPx(b.center_kcal) - barW / 2;
          const by = yToPx(b.pct);
          const bh = Math.max(0, axisY - by);
          const fill = getBarFill(entry, b, effXMin, effXMax);
          const isPeak = peakBin && idx === bins.indexOf(peakBin) && b.pct > 0;
          return (
            <g key={`bar_${idx}`}>
              <rect x={bx} y={by} width={barW} height={bh} fill={fill}>
                <title>
                  {`${entry.displayName} [${b.begin_kcal.toFixed(1)}, ${b.end_kcal.toFixed(1)}] kcal/mol: ${b.pct.toFixed(2)}%${b.area_angstrom2 != null ? ` · ${b.area_angstrom2.toFixed(2)} Å²` : ''}${b.count > 0 ? ` (${b.count.toLocaleString()} pts)` : ''}`}
                </title>
              </rect>
              {style.showPeakLabel && isPeak && (
                <text
                  x={xToPx(b.center_kcal)}
                  y={Math.max(oy + padT + 14, by - 7)}
                  textAnchor="middle"
                  fill={fgColor}
                  fontFamily={style.fontFamily}
                  fontSize={Math.max(11, style.tickSize - 1)}
                  fontWeight={700}
                >
                  {`${b.pct.toFixed(1)}%`}
                </text>
              )}
            </g>
          );
        })}

        <line x1={axisX} x2={axisX} y1={oy + padT} y2={axisY} stroke={fgColor} strokeWidth={style.strokeWidth} />
        <line x1={axisX} x2={axisX + plotW} y1={axisY} y2={axisY} stroke={fgColor} strokeWidth={style.strokeWidth} />
        {style.showTopRightSpines && (
          <>
            <line x1={axisX} x2={axisX + plotW} y1={oy + padT} y2={oy + padT} stroke={fgColor} strokeWidth={style.strokeWidth} />
            <line x1={axisX + plotW} x2={axisX + plotW} y1={oy + padT} y2={axisY} stroke={fgColor} strokeWidth={style.strokeWidth} />
          </>
        )}

        {yTicks.map((t) => (
          <g key={`yt_${t}`}>
            <line x1={axisX - 6} x2={axisX} y1={yToPx(t)} y2={yToPx(t)} stroke={fgColor} strokeWidth={style.strokeWidth * 0.8} />
            <text
              x={axisX - 11}
              y={yToPx(t) + style.tickSize * 0.35}
              textAnchor="end"
              fill={fgColor}
              fontFamily={style.fontFamily}
              fontSize={style.tickSize}
            >
              {t}
            </text>
          </g>
        ))}

        {xTicks.map((t) => (
          <g key={`xt_${t}`}>
            <line x1={xToPx(t)} x2={xToPx(t)} y1={axisY} y2={axisY + 6} stroke={fgColor} strokeWidth={style.strokeWidth * 0.8} />
            <text
              x={xToPx(t)}
              y={axisY + style.tickSize + 10}
              textAnchor="middle"
              fill={fgColor}
              fontFamily={style.fontFamily}
              fontSize={style.tickSize}
            >
              {t < 0 ? `−${Math.abs(t)}` : t}
            </text>
          </g>
        ))}

        <text
          x={axisX + plotW / 2}
          y={oy + panelH - 14}
          textAnchor="middle"
          fill={fgColor}
          fontFamily={style.fontFamily}
          fontSize={style.labelSize}
        >
          ESP (kcal/mol)
        </text>
        {showYLabel && (
          <text
            x={ox + 22}
            y={oy + padT + plotH / 2}
            textAnchor="middle"
            fill={fgColor}
            fontFamily={style.fontFamily}
            fontSize={style.labelSize}
            transform={`rotate(-90 ${ox + 22} ${oy + padT + plotH / 2})`}
          >
            Area (%)
          </text>
        )}
      </g>
    );
  };

  const renderMultiCompareSvg = () => {
    const activeEntries = layout === 'single' && activeEntry ? [activeEntry] : entries;
    if (activeEntries.length === 0) return null;

    if (layout === 'single' || activeEntries.length === 1) {
      const W = 620;
      const H = 480;
      return (
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          className="w-full max-w-[660px] h-auto mx-auto block rounded-xl"
          style={{ background: bgFill === 'none' ? undefined : bgFill }}
          onContextMenu={(e) => {
            e.preventDefault();
            setSettingsOpen(true);
          }}
        >
          {bgFill !== 'none' && <rect x={0} y={0} width={W} height={H} fill={bgFill} />}
          {renderSinglePanel(activeEntries[0], 0, 0, W, H, true, undefined, 's')}
        </svg>
      );
    }

    if (layout === 'grid') {
      const cols = activeEntries.length <= 2 ? 2 : activeEntries.length <= 4 ? 2 : 3;
      const rows = Math.ceil(activeEntries.length / cols);
      const cellW = 540;
      const cellH = 420;
      const W = cols * cellW;
      const H = rows * cellH;
      const maxPeak = Math.max(
        1,
        ...activeEntries.flatMap((e) => getBins(e).map((b) => b.pct)),
      );
      const sharedYMax = style.yMaxAuto ? niceUpper(maxPeak) : style.yMax;
      return (
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          className="w-full h-auto mx-auto block rounded-xl"
          style={{ background: bgFill === 'none' ? undefined : bgFill }}
          onContextMenu={(e) => {
            e.preventDefault();
            setSettingsOpen(true);
          }}
        >
          {bgFill !== 'none' && <rect x={0} y={0} width={W} height={H} fill={bgFill} />}
          {activeEntries.map((entry, idx) => {
            const c = idx % cols;
            const r = Math.floor(idx / cols);
            return renderSinglePanel(
              entry,
              c * cellW,
              r * cellH,
              cellW,
              cellH,
              c === 0,
              sharedYMax,
              'grid',
            );
          })}
        </svg>
      );
    }

    const W = 760;
    const H = 480;
    const padL = 78;
    const padR = 28;
    const padT = 56;
    const padB = 64;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const allBins = activeEntries.flatMap((e) => getBins(e));
    const effXMin = allBins.length > 0 ? Math.min(...allBins.map((b) => b.begin_kcal)) : xMin;
    const effXMax = allBins.length > 0 ? Math.max(...allBins.map((b) => b.end_kcal)) : xMax;
    const xSpan = Math.max(1, effXMax - effXMin);
    const maxPeak = Math.max(1, ...allBins.map((b) => b.pct));
    const yMax = style.yMaxAuto ? niceUpper(maxPeak) : style.yMax;

    const xToPx = (val: number) => padL + ((val - effXMin) / xSpan) * plotW;
    const yToPx = (pct: number) => padT + plotH - (Math.min(pct, yMax) / yMax) * plotH;
    const axisY = padT + plotH;
    const xTicks = computeXTicks(effXMin, effXMax);
    const yTicks = computeYTicks(yMax);
    const nMol = activeEntries.length;

    return (
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="w-full max-w-[820px] h-auto mx-auto block rounded-xl"
        style={{ background: bgFill === 'none' ? undefined : bgFill }}
        onContextMenu={(e) => {
          e.preventDefault();
          setSettingsOpen(true);
        }}
      >
        {bgFill !== 'none' && <rect x={0} y={0} width={W} height={H} fill={bgFill} />}

        <g transform={`translate(${padL}, 24)`}>
          {activeEntries.map((entry, idx) => (
            <g key={`leg_${entry.id}`} transform={`translate(${idx * 145}, 0)`}>
              <rect
                x={0}
                y={-10}
                width={14}
                height={11}
                rx={2}
                fill={entry.color}
                fillOpacity={layout === 'overlay' ? 0.65 : 1}
              />
              <text
                x={20}
                y={0}
                fill={fgColor}
                fontFamily={style.fontFamily}
                fontSize={13}
                fontWeight={700}
              >
                {entry.displayName}
              </text>
            </g>
          ))}
        </g>

        {style.showGrid &&
          yTicks.map((t) => (
            <line
              key={`mgy_${t}`}
              x1={padL}
              x2={padL + plotW}
              y1={yToPx(t)}
              y2={yToPx(t)}
              stroke={gridColor}
              strokeWidth={0.9}
              strokeDasharray="4 4"
            />
          ))}

        {style.showZeroLine && effXMin < 0 && effXMax > 0 && (
          <line
            x1={xToPx(0)}
            x2={xToPx(0)}
            y1={padT}
            y2={axisY}
            stroke={isDarkBg ? '#94a3b8' : '#6b7280'}
            strokeWidth={1.1}
            strokeDasharray="5 4"
          />
        )}

        {activeEntries.map((entry, mIdx) => {
          const bins = getBins(entry);
          const peakBin = bins.reduce<EspHistogramBin | null>(
            (best, b) => (!best || b.pct > best.pct ? b : best),
            null,
          );
          return (
            <g key={`mseries_${entry.id}`}>
              {bins.map((b, idx) => {
                const fullW = ((b.end_kcal - b.begin_kcal) / xSpan) * plotW;
                const innerW = fullW * style.barFillRatio;
                const barW =
                  layout === 'grouped'
                    ? Math.max(1.2, innerW / nMol)
                    : Math.max(1.5, innerW);
                const bx =
                  layout === 'grouped'
                    ? xToPx(b.center_kcal) - innerW / 2 + mIdx * barW
                    : xToPx(b.center_kcal) - barW / 2;
                const by = yToPx(b.pct);
                const bh = Math.max(0, axisY - by);
                const isPeak = peakBin && idx === bins.indexOf(peakBin) && b.pct > 0;
                return (
                  <g key={`mb_${mIdx}_${idx}`}>
                    <rect
                      x={bx}
                      y={by}
                      width={barW}
                      height={bh}
                      fill={entry.color}
                      fillOpacity={layout === 'overlay' ? 0.52 : 0.96}
                      stroke={layout === 'overlay' ? entry.color : 'none'}
                      strokeWidth={layout === 'overlay' ? 1.1 : 0}
                    >
                      <title>
                        {`${entry.displayName} [${b.begin_kcal.toFixed(1)}, ${b.end_kcal.toFixed(1)}] kcal/mol: ${b.pct.toFixed(2)}%`}
                      </title>
                    </rect>
                    {style.showPeakLabel && isPeak && (
                      <text
                        x={bx + barW / 2}
                        y={Math.max(
                          padT + 14,
                          by - 6 - (layout === 'overlay' ? mIdx * 12 : 0),
                        )}
                        textAnchor="middle"
                        fill={entry.color}
                        fontFamily={style.fontFamily}
                        fontSize={11}
                        fontWeight={700}
                      >
                        {`${b.pct.toFixed(1)}%`}
                      </text>
                    )}
                  </g>
                );
              })}
            </g>
          );
        })}

        <line x1={padL} x2={padL} y1={padT} y2={axisY} stroke={fgColor} strokeWidth={style.strokeWidth} />
        <line x1={padL} x2={padL + plotW} y1={axisY} y2={axisY} stroke={fgColor} strokeWidth={style.strokeWidth} />
        {style.showTopRightSpines && (
          <>
            <line x1={padL} x2={padL + plotW} y1={padT} y2={padT} stroke={fgColor} strokeWidth={style.strokeWidth} />
            <line x1={padL + plotW} x2={padL + plotW} y1={padT} y2={axisY} stroke={fgColor} strokeWidth={style.strokeWidth} />
          </>
        )}

        {yTicks.map((t) => (
          <g key={`myt_${t}`}>
            <line x1={padL - 6} x2={padL} y1={yToPx(t)} y2={yToPx(t)} stroke={fgColor} strokeWidth={style.strokeWidth * 0.8} />
            <text
              x={padL - 11}
              y={yToPx(t) + style.tickSize * 0.35}
              textAnchor="end"
              fill={fgColor}
              fontFamily={style.fontFamily}
              fontSize={style.tickSize}
            >
              {t}
            </text>
          </g>
        ))}

        {xTicks.map((t) => (
          <g key={`mxt_${t}`}>
            <line x1={xToPx(t)} x2={xToPx(t)} y1={axisY} y2={axisY + 6} stroke={fgColor} strokeWidth={style.strokeWidth * 0.8} />
            <text
              x={xToPx(t)}
              y={axisY + style.tickSize + 10}
              textAnchor="middle"
              fill={fgColor}
              fontFamily={style.fontFamily}
              fontSize={style.tickSize}
            >
              {t < 0 ? `−${Math.abs(t)}` : t}
            </text>
          </g>
        ))}

        <text
          x={padL + plotW / 2}
          y={H - 14}
          textAnchor="middle"
          fill={fgColor}
          fontFamily={style.fontFamily}
          fontSize={style.labelSize}
        >
          ESP (kcal/mol)
        </text>
        <text
          x={22}
          y={padT + plotH / 2}
          textAnchor="middle"
          fill={fgColor}
          fontFamily={style.fontFamily}
          fontSize={style.labelSize}
          transform={`rotate(-90 22 ${padT + plotH / 2})`}
        >
          Area (%)
        </text>
      </svg>
    );
  };

  const activeSourceLabel = activeEntry
    ? style.dataSource === 'surfarea' ||
      (style.dataSource === 'auto' &&
        (activeEntry.dataset.source_mode === 'menu12-live' ||
          activeEntry.dataset.source_mode === 'pasted-text') &&
        activeEntry.dataset.surfarea_bins.length > 0)
      ? `Multiwfn 12→9 原生精确区间表 (${getBins(activeEntry).length} 档)`
      : `vtx.pdb 流式直方图 (${activeEntry.dataset.vtx_count.toLocaleString()} 顶点，实测 ${fmtNum(activeEntry.dataset.vtx_min_kcal, 2)} ~ ${fmtNum(activeEntry.dataset.vtx_max_kcal, 2)} kcal/mol)`
    : '';

  return (
    <div className="space-y-4">
      {/* Universal Workflow Input Card */}
      <div className="glass-panel rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-sky-400" />
            <div>
              <h3 className="text-sm font-bold text-slate-100">
                通用 ESP 定量分析与直方图工作流（Multiwfn Menu 12）
              </h3>
              <p className="text-[11px] text-slate-400">
                支持任意波函数文件一键跑完 Multiwfn <code className="font-mono">12→0→9</code>（自定义区间数与范围、自动保存 <code className="font-mono">sum.txt</code> / <code className="font-mono">surfarea.txt</code> / <code className="font-mono">vtx.pdb</code> / <code className="font-mono">draw_ESP.tcl</code>），也支持复用已有目录或直接粘贴终端文本。
              </p>
            </div>
          </div>
          <span className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-[11px] font-mono text-sky-300">
            已载入 {entries.length} 个体系
          </span>
        </div>

        {/* 3 Universal Entry Tabs */}
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {(
            [
              ['run', Play, '一键计算 (Menu 12)'],
              ['folder', FolderOpen, '导入已有目录'],
              ['paste', ClipboardPaste, '粘贴终端文本'],
            ] as const
          ).map(([mode, Icon, label]) => (
            <button
              key={mode}
              type="button"
              onClick={() => setInputMode(mode)}
              className={`px-3 py-1.5 rounded-xl border flex items-center gap-1.5 cursor-pointer transition-colors duration-75 ${
                inputMode === mode
                  ? 'bg-sky-500/20 border-sky-400/50 text-sky-200 font-bold'
                  : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        {/* Mode A: One-Click Multiwfn Menu 12 */}
        {inputMode === 'run' && (
          <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
              <span>
                当前波函数：
                {inspection ? (
                  <strong className="text-slate-200 font-mono ml-1">{inspection.file_name}</strong>
                ) : (
                  <span className="text-amber-300 ml-1">请先在左侧「波函数中心」载入 .fchk / .wfn / .wfx</span>
                )}
              </span>
              <span className="font-mono text-[10px] text-slate-500">
                12 → 1 → 1 → iso → 3 → spacing → 0 → 2 / 5 / 6 / 9 (kcal/mol)
              </span>
            </div>

            <div className="flex flex-wrap items-end gap-2.5">
              <label className="space-y-1">
                <span className="text-[11px] text-slate-400">等值面 ρ (a.u.)</span>
                <input
                  type="number"
                  step={0.0005}
                  min={0.0001}
                  value={isoVal}
                  onChange={(e) => setIsoVal(Math.max(0.0001, Number(e.target.value) || 0.001))}
                  className="block w-24 bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 font-mono text-slate-100"
                />
              </label>

              <label className="space-y-1">
                <span className="text-[11px] text-slate-400">格点间距 (Bohr)</span>
                <select
                  value={spacing}
                  onChange={(e) => setSpacing(Number(e.target.value))}
                  className="block bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 font-mono text-slate-100"
                >
                  <option value={0.30}>0.30 (极速)</option>
                  <option value={0.25}>0.25 (标准推荐)</option>
                  <option value={0.20}>0.20 (精细)</option>
                  <option value={0.15}>0.15 (发表级/慢)</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-[11px] text-slate-400">片段 (all 或 1-10)</span>
                <input
                  type="text"
                  value={fragment}
                  onChange={(e) => setFragment(e.target.value)}
                  className="block w-24 bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 font-mono text-slate-100"
                />
              </label>

              <label className="space-y-1">
                <span className="text-[11px] text-slate-400">区间数 N (12→9)</span>
                <div className="flex items-center gap-1">
                  <input
                    type="number"
                    min={2}
                    max={100}
                    value={nBins}
                    onChange={(e) => setNBins(Math.max(2, Math.min(100, Math.round(Number(e.target.value) || 10))))}
                    className="w-16 bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 font-mono text-slate-100"
                  />
                  {[5, 10, 14, 20].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setNBins(preset)}
                      className={`px-2 py-1 rounded-lg border font-mono text-[10px] cursor-pointer ${
                        nBins === preset
                          ? 'bg-sky-500/25 border-sky-400/50 text-sky-200 font-bold'
                          : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </label>

              <label className="space-y-1">
                <span className="text-[11px] text-slate-400">范围 (kcal/mol)</span>
                <div className="flex items-center gap-1 font-mono">
                  <input
                    type="number"
                    step={5}
                    value={runRangeMin}
                    onChange={(e) => setRunRangeMin(Number(e.target.value))}
                    className="w-16 bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-slate-100"
                  />
                  <span className="text-slate-500">~</span>
                  <input
                    type="number"
                    step={5}
                    value={runRangeMax}
                    onChange={(e) => setRunRangeMax(Number(e.target.value))}
                    className="w-16 bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-slate-100"
                  />
                </div>
              </label>

              <label className="flex items-center gap-1.5 cursor-pointer text-slate-300 pb-1">
                <input
                  type="checkbox"
                  checked={exportCubes}
                  onChange={(e) => setExportCubes(e.target.checked)}
                  className="accent-sky-400"
                />
                <span>导出 Cube</span>
              </label>

              <button
                type="button"
                disabled={busy || !hasWavefunction}
                onClick={handleRunMenu12}
                className="px-4 py-1.5 rounded-xl bg-gradient-to-r from-sky-500 to-cyan-500 hover:from-sky-400 hover:to-cyan-400 text-slate-950 font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                <span>{busy ? '正在运行 Menu 12...' : '运行并加入对比'}</span>
              </button>
            </div>
          </div>
        )}

        {/* Mode B: Import Existing Folder */}
        {inputMode === 'folder' && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handlePickFolder}
              disabled={busy}
              className="px-4 py-2 rounded-xl bg-gradient-to-r from-sky-500 to-cyan-500 hover:from-sky-400 hover:to-cyan-400 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <FolderOpen className="w-4 h-4" />}
              <span>选择 ESP 输出目录</span>
            </button>

            <input
              type="text"
              value={dirInput}
              onChange={(e) => setDirInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') loadFolder(dirInput);
              }}
              placeholder="粘贴 ESP 目录路径（含 *_sum.txt / *_vtx.pdb）..."
              className="flex-1 min-w-[220px] bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs font-mono text-slate-100 placeholder:text-slate-500"
            />

            <button
              type="button"
              onClick={() => loadFolder(dirInput)}
              disabled={busy || !dirInput.trim()}
              className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-100 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>加入对比</span>
            </button>
          </div>
        )}

        {/* Mode C: Paste Terminal Text */}
        {inputMode === 'paste' && (
          <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 space-y-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={pasteLabel}
                onChange={(e) => setPasteLabel(e.target.value)}
                placeholder="体系名称（如 H2O / Donor-A）"
                className="w-48 bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-slate-100"
              />
              <span className="text-[11px] text-slate-400">
                直接粘贴 Multiwfn <code className="font-mono">Summary of surface analysis</code> 或 <code className="font-mono">12→9</code> 区间表输出
              </span>
              <button
                type="button"
                disabled={busy || !pasteText.trim()}
                onClick={handleParsePasted}
                className="ml-auto px-3.5 py-1.5 rounded-lg bg-sky-500 text-slate-950 font-bold cursor-pointer disabled:opacity-50"
              >
                {busy ? '解析中...' : '解析并加入对比'}
              </button>
            </div>
            <textarea
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              rows={4}
              placeholder="粘贴包含 Vs,min / SASA / MPI 或 Begin End Center Area % 的 Multiwfn 输出..."
              className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2.5 font-mono text-[11px] text-slate-100"
            />
          </div>
        )}

        {/* Loaded Chips */}
        {entries.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {entries.map((entry) => {
              const isAct = entry.id === activeEntry?.id;
              return (
                <div
                  key={entry.id}
                  onClick={() => setActiveId(entry.id)}
                  className={`flex items-center gap-2 px-2.5 py-1.5 rounded-xl border text-xs cursor-pointer transition-colors duration-75 ${
                    isAct
                      ? 'bg-sky-500/15 border-sky-400/60 text-slate-100'
                      : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-600'
                  }`}
                >
                  <input
                    type="color"
                    value={entry.color}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) =>
                      setEntries((prev) =>
                        prev.map((it) =>
                          it.id === entry.id ? { ...it, color: e.target.value } : it,
                        ),
                      )
                    }
                    className="w-4 h-4 rounded border-0 bg-transparent cursor-pointer"
                    title="自定义该体系颜色"
                  />
                  <input
                    type="text"
                    value={entry.displayName}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) =>
                      setEntries((prev) =>
                        prev.map((it) =>
                          it.id === entry.id ? { ...it, displayName: e.target.value } : it,
                        ),
                      )
                    }
                    className="w-24 bg-transparent border-b border-transparent focus:border-sky-400 outline-none font-semibold text-xs"
                    title="点击修改图例/标题名称"
                  />
                  {entry.dataset.vtx_count > 0 ? (
                    <span className="font-mono text-[10px] text-slate-400">
                      {(entry.dataset.vtx_count / 1000).toFixed(0)}k pts
                    </span>
                  ) : (
                    <span className="font-mono text-[10px] text-slate-400">
                      {entry.dataset.surfarea_bins.length} bins
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      removeEntry(entry.id);
                    }}
                    className="text-slate-500 hover:text-rose-400 cursor-pointer"
                    title="移除该体系"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
          {error}
        </div>
      )}

      {entries.length === 0 ? (
        <div className="glass-panel rounded-2xl p-10 text-center space-y-2 border border-dashed border-slate-800">
          <BarChart3 className="w-10 h-10 mx-auto text-sky-400/70" />
          <p className="text-sm font-semibold text-slate-200">
            一键运行 Multiwfn Menu 12，或导入已有目录 / 粘贴终端文本即可出图
          </p>
          <p className="text-xs text-slate-400 max-w-xl mx-auto">
            完全通用：支持任意闭/开壳层有机或无机分子、任意区间数（5 / 10 / 14 / 20...）、WaveCraft 全系科学调色板（BWR / Coolwarm / RdBu / Multiwfn 彩虹 / Viridis / Plasma / Inferno / 自定义单色与三段渐变）、多分子期刊配色对比及便携相对路径 VMD 脚本。
          </p>
        </div>
      ) : (
        <>
          {/* Publication Histogram Card */}
          <div className="glass-panel rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-sky-400" />
                <h4 className="text-xs font-bold text-slate-100">
                  ESP 面积分布直方图（论文级 · 右键图表可调调色板与参数）
                </h4>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                {entries.length > 1 && (
                  <div className="flex items-center rounded-xl overflow-hidden border border-slate-800 bg-slate-950 text-[11px]">
                    {(
                      [
                        ['single', '单图'],
                        ['grouped', '分组'],
                        ['overlay', '叠加'],
                        ['grid', '并列小图'],
                      ] as const
                    ).map(([mode, label]) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setLayout(mode)}
                        className={`px-2.5 py-1 cursor-pointer transition-colors duration-75 ${
                          layout === mode
                            ? 'bg-sky-500/25 text-sky-200 font-bold'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => setSettingsOpen(true)}
                  className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-100 flex items-center gap-1.5 cursor-pointer"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 text-sky-400" />
                  <span>绘图设置 / 调色板</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    if (!svgRef.current) return;
                    const name =
                      layout === 'single' && activeEntry
                        ? `${activeEntry.displayName}_esp_hist.png`
                        : `wavecraft_esp_compare_${entries.length}mol.png`;
                    exportSvgElementAsPng(svgRef.current, name, style.bg, 4);
                  }}
                  className="px-3 py-1.5 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/40 text-sky-200 font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>PNG (4×)</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    if (!svgRef.current) return;
                    const name =
                      layout === 'single' && activeEntry
                        ? `${activeEntry.displayName}_esp_hist.svg`
                        : `wavecraft_esp_compare_${entries.length}mol.svg`;
                    exportSvgElementAsSvg(svgRef.current, name);
                  }}
                  className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>SVG</span>
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-slate-800/80 p-3 overflow-x-auto bg-slate-950/60">
              {renderMultiCompareSvg()}
              {style.barColorMode !== 'solid' && (layout === 'single' || layout === 'grid' || entries.length === 1) && (
                <div className="mt-2 flex items-center justify-center gap-2 text-[10px] font-mono text-slate-400">
                  <span>负电势 (富电子)</span>
                  <div
                    className="w-44 h-2.5 rounded-full border border-slate-700/60"
                    style={{ background: activeColorbarGradient }}
                  />
                  <span>正电势 (缺电子)</span>
                </div>
              )}
            </div>

            {activeEntry && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-400">
                <span>
                  当前聚焦：<strong className="text-slate-200">{activeEntry.displayName}</strong>
                  {' · '}
                  {activeSourceLabel}
                </span>
                <span>
                  MPI = {fmtNum(activeEntry.dataset.descriptors.mpi_kcal, 2)} kcal/mol ({fmtNum(activeEntry.dataset.descriptors.mpi_ev, 3)} eV) · 极性面积 = {fmtNum(activeEntry.dataset.descriptors.polar_area_pct, 2)}%
                </span>
              </div>
            )}
          </div>

          {/* Full 25-Descriptor Matrix Table */}
          <div className="glass-panel rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Layers className="w-4 h-4 text-cyan-400" />
                <h4 className="text-xs font-bold text-slate-100">
                  定量 ESP 表面描述符汇总（Multiwfn Menu 12 · {entries.length} 个体系）
                </h4>
              </div>
              <ExportToolbar
                title={
                  entries.length === 1
                    ? `${entries[0].displayName}_esp_descriptors`
                    : `esp_descriptors_compare_${entries.length}mol`
                }
                rows={descriptorExportRows}
              />
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-800">
              <table className="w-full text-xs">
                <thead className="bg-slate-900/90 text-slate-300 border-b border-slate-800">
                  <tr>
                    <th className="text-left px-3 py-2 font-semibold">描述符</th>
                    <th className="text-left px-2 py-2 font-semibold text-slate-400">单位</th>
                    {entries.map((e) => (
                      <th key={`th_${e.id}`} className="text-right px-3 py-2 font-bold">
                        <span className="inline-flex items-center gap-1.5">
                          <span
                            className="w-2.5 h-2.5 rounded-sm inline-block"
                            style={{ backgroundColor: e.color }}
                          />
                          {e.displayName}
                        </span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 font-mono">
                  {DESCRIPTOR_ROWS.map((row) => (
                    <tr key={`${row.key}_${row.unit}`} className="hover:bg-slate-900/40">
                      <td className="px-3 py-1.5 font-sans text-slate-200">{row.label}</td>
                      <td className="px-2 py-1.5 text-slate-400">{row.unit}</td>
                      {entries.map((e) => (
                        <td key={`td_${e.id}_${row.key}`} className="px-3 py-1.5 text-right text-slate-100">
                          {fmtNum(e.dataset.descriptors[row.key], row.digits)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Extrema Table + Universal Portable VMD Script */}
          {activeEntry && (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              <div className="glass-panel rounded-2xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-xs font-bold text-slate-100">
                      表面极值点明细 · {activeEntry.displayName}
                    </h4>
                    <p className="text-[11px] font-mono text-slate-400">
                      共 {activeEntry.dataset.extrema_stats?.total ?? activeEntry.dataset.extrema.length} 个（极大值 {activeEntry.dataset.extrema_stats?.max_count ?? 0} · 极小值 {activeEntry.dataset.extrema_stats?.min_count ?? 0}）
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="flex rounded-lg overflow-hidden border border-slate-800 bg-slate-950 text-[11px]">
                      {(
                        [
                          ['all', '全部'],
                          ['max', '极大'],
                          ['min', '极小'],
                        ] as const
                      ).map(([k, lbl]) => (
                        <button
                          key={k}
                          type="button"
                          onClick={() => setExtremaFilter(k)}
                          className={`px-2 py-1 cursor-pointer transition-colors duration-75 ${
                            extremaFilter === k
                              ? 'bg-sky-500/25 text-sky-200 font-bold'
                              : 'text-slate-400'
                          }`}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                    <ExportToolbar
                      title={`${activeEntry.displayName}_esp_extrema`}
                      rows={extremaExportRows}
                    />
                  </div>
                </div>

                <div className="max-h-64 overflow-y-auto rounded-xl border border-slate-800">
                  <table className="w-full text-[11px] font-mono">
                    <thead className="sticky top-0 bg-slate-900 text-slate-300 border-b border-slate-800">
                      <tr>
                        <th className="text-left px-2.5 py-1.5">#</th>
                        <th className="text-left px-2 py-1.5">类型</th>
                        <th className="text-right px-2 py-1.5">X (Å)</th>
                        <th className="text-right px-2 py-1.5">Y (Å)</th>
                        <th className="text-right px-2 py-1.5">Z (Å)</th>
                        <th className="text-right px-2.5 py-1.5">ESP (kcal/mol)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {filteredExtrema.slice(0, 120).map((pt) => (
                        <tr key={`ex_${pt.index}`} className="hover:bg-slate-900/40">
                          <td className="px-2.5 py-1 text-slate-400">{pt.index}</td>
                          <td className={`px-2 py-1 font-sans font-semibold ${pt.kind === 'max' ? 'text-rose-400' : 'text-sky-400'}`}>
                            {pt.kind === 'max' ? '极大' : '极小'}
                          </td>
                          <td className="px-2 py-1 text-right text-slate-300">{pt.x.toFixed(2)}</td>
                          <td className="px-2 py-1 text-right text-slate-300">{pt.y.toFixed(2)}</td>
                          <td className="px-2 py-1 text-right text-slate-300">{pt.z.toFixed(2)}</td>
                          <td className={`px-2.5 py-1 text-right font-bold ${pt.value_kcal >= 0 ? 'text-rose-300' : 'text-sky-300'}`}>
                            {pt.value_kcal.toFixed(2)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Universal Portable VMD Script */}
              <div className="glass-panel rounded-2xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <FileCode2 className="w-4 h-4 text-emerald-400" />
                    <h4 className="text-xs font-bold text-slate-100">
                      通用可移植 VMD 渲染脚本（相对路径 · 跨平台）
                    </h4>
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(activeEntry.dataset.vmd_tcl);
                        setCopiedTcl(true);
                        window.setTimeout(() => setCopiedTcl(false), 1800);
                      }}
                      className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer"
                    >
                      {copiedTcl ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedTcl ? '已复制' : '复制'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        downloadTextFile(
                          `${activeEntry.displayName}_draw_ESP.tcl`,
                          activeEntry.dataset.vmd_tcl,
                        )
                      }
                      className="px-2.5 py-1 rounded-lg bg-emerald-500/20 border border-emerald-400/40 text-emerald-200 font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>下载 .tcl</span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono">
                  <label className="space-y-0.5 text-slate-300">
                    <span className="font-sans text-[10px] text-slate-400">VMD 色阶</span>
                    <select
                      value={tclColorMethod}
                      onChange={(e) => setTclColorMethod(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 text-slate-100"
                    >
                      <option value="BWR">BWR (蓝白红)</option>
                      <option value="BGR">BGR (蓝绿红)</option>
                      <option value="RWB">RWB (红白蓝)</option>
                      <option value="RGB">RGB (红绿蓝)</option>
                      <option value="Viridis">Viridis</option>
                    </select>
                  </label>
                  <label className="space-y-0.5 text-slate-300">
                    <span className="font-sans text-[10px] text-slate-400">表面材质</span>
                    <select
                      value={tclMaterial}
                      onChange={(e) => setTclMaterial(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 text-slate-100"
                    >
                      <option value="EdgyGlass">EdgyGlass</option>
                      <option value="Glossy">Glossy</option>
                      <option value="AOShiny">AOShiny</option>
                      <option value="Transparent">Transparent</option>
                      <option value="Diffuse">Diffuse</option>
                    </select>
                  </label>
                  <label className="space-y-0.5 text-slate-300">
                    <span className="font-sans text-[10px] text-slate-400">不透明度</span>
                    <input
                      type="number"
                      step={0.05}
                      min={0.1}
                      max={1}
                      value={tclOpacity}
                      onChange={(e) => setTclOpacity(Math.max(0.1, Math.min(1, parseFloat(e.target.value) || 0.7)))}
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 text-slate-100"
                    />
                  </label>
                  <label className="space-y-0.5 text-slate-300">
                    <span className="font-sans text-[10px] text-slate-400">分辨率 (px)</span>
                    <input
                      type="number"
                      step={200}
                      min={800}
                      max={3840}
                      value={tclRes}
                      onChange={(e) => setTclRes(Math.max(800, Math.min(3840, Number(e.target.value) || 1600)))}
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 text-slate-100"
                    />
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                  <label className="flex items-center gap-1 text-slate-300">
                    <span>iso</span>
                    <input
                      type="number"
                      step={0.0005}
                      value={tclIso}
                      onChange={(e) => setTclIso(parseFloat(e.target.value) || 0.001)}
                      className="w-20 bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 text-slate-100"
                    />
                  </label>
                  <label className="flex items-center gap-1 text-sky-300">
                    <span>min</span>
                    <input
                      type="number"
                      step={0.005}
                      value={tclLowAu}
                      onChange={(e) => setTclLowAu(parseFloat(e.target.value) || -0.042)}
                      className="w-20 bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 text-sky-200"
                    />
                  </label>
                  <label className="flex items-center gap-1 text-rose-300">
                    <span>max</span>
                    <input
                      type="number"
                      step={0.005}
                      value={tclHighAu}
                      onChange={(e) => setTclHighAu(parseFloat(e.target.value) || 0.028)}
                      className="w-20 bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 text-rose-200"
                    />
                  </label>
                  <span className="text-slate-400 text-[10px]">
                    ({(tclLowAu * HARTREE_TO_KCAL).toFixed(1)}~{(tclHighAu * HARTREE_TO_KCAL).toFixed(1)} kcal/mol)
                  </span>
                  <label className="flex items-center gap-1 font-sans text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={tclShowExtrema}
                      onChange={(e) => setTclShowExtrema(e.target.checked)}
                      className="accent-sky-400"
                    />
                    <span>极值点</span>
                  </label>
                  <button
                    type="button"
                    disabled={tclBusy}
                    onClick={handleRegenerateTcl}
                    className="px-2.5 py-1 rounded-lg bg-sky-500/20 border border-sky-400/40 text-sky-200 font-semibold cursor-pointer font-sans"
                  >
                    {tclBusy ? '更新中...' : '更新脚本'}
                  </button>
                </div>

                <pre className="max-h-48 overflow-auto rounded-xl bg-slate-950 border border-slate-800 p-3 text-[11px] font-mono text-slate-200 leading-relaxed">
                  {activeEntry.dataset.vmd_tcl}
                </pre>

                <div className="flex flex-wrap gap-1.5 text-[10px] font-mono">
                  {(
                    [
                      ['sum_txt', 'sum.txt'],
                      ['surfarea_txt', 'surfarea.txt'],
                      ['vtx_pdb', 'vtx.pdb'],
                      ['surfanalysis_pdb', 'surfanalysis.pdb'],
                      ['mol_pdb', 'mol.pdb'],
                      ['density_cub', 'density/surf.cub'],
                      ['totesp_cub', 'ESP/mapfunc.cub'],
                      ['fchk', 'wavefunction'],
                    ] as const
                  ).map(([k, label]) => {
                    const present = Boolean(activeEntry.dataset.files[k]);
                    return (
                      <span
                        key={k}
                        className={`px-2 py-0.5 rounded-md border ${
                          present
                            ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                            : 'bg-slate-900 border-slate-800 text-slate-500'
                        }`}
                      >
                        {present ? '✓' : '—'} {label}
                      </span>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* Draggable & Resizable Histogram Settings Card */}
      <FloatingPlotCard
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        title="ESP 直方图出版级绘图设置与调色板"
        subtitle="支持全系科学色板、自定义单色/三段渐变、期刊对比配色与实时重分箱"
        storageKey="esp_suite_hist"
        widthClass="w-[min(700px,94vw)]"
        onReset={() => {
          setStyle(DEFAULT_STYLE);
          setBinWidth(5);
          setXMin(-35);
          setXMax(35);
        }}
      >
        <div className="space-y-4 text-xs">
          {/* Palette Section */}
          <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 space-y-2.5">
            <div className="flex items-center gap-1.5 font-semibold text-sky-300">
              <Palette className="w-3.5 h-3.5" />
              <span>科学调色板（单图 / 并列小图）</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
              {ESP_BAR_PALETTES.map((pal) => (
                <button
                  key={pal.id}
                  type="button"
                  onClick={() => setStyle((s) => ({ ...s, barColorMode: pal.id }))}
                  className={`p-1.5 rounded-lg border text-left cursor-pointer transition-colors duration-75 ${
                    style.barColorMode === pal.id
                      ? 'bg-sky-500/20 border-sky-400/60 text-slate-100'
                      : 'bg-slate-900 border-slate-800 text-slate-400 hover:border-slate-600'
                  }`}
                >
                  <div
                    className="h-2.5 w-full rounded-sm mb-1"
                    style={{ background: pal.preview }}
                  />
                  <div className="text-[10px] font-medium truncate">{pal.label}</div>
                </button>
              ))}
            </div>

            {style.barColorMode === 'solid' && activeEntry && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <span className="text-[11px] text-slate-400">当前体系单色：</span>
                {SOLID_SWATCHES.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    onClick={() =>
                      setEntries((prev) =>
                        prev.map((it) =>
                          it.id === activeEntry.id ? { ...it, color: hex } : it,
                        ),
                      )
                    }
                    className={`w-5 h-5 rounded-md border cursor-pointer ${
                      activeEntry.color.toLowerCase() === hex.toLowerCase()
                        ? 'border-white scale-110'
                        : 'border-slate-700'
                    }`}
                    style={{ backgroundColor: hex }}
                    title={hex}
                  />
                ))}
                <input
                  type="color"
                  value={activeEntry.color}
                  onChange={(e) =>
                    setEntries((prev) =>
                      prev.map((it) =>
                        it.id === activeEntry.id ? { ...it, color: e.target.value } : it,
                      ),
                    )
                  }
                  className="w-7 h-6 rounded border-0 bg-transparent cursor-pointer"
                  title="任意自定义颜色"
                />
              </div>
            )}

            {style.barColorMode === 'custom-gradient' && (
              <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px]">
                {(['低 (负电势)', '中 (零点)', '高 (正电势)'] as const).map((lbl, idx) => (
                  <label key={lbl} className="flex items-center gap-1.5 text-slate-300">
                    <span>{lbl}</span>
                    <input
                      type="color"
                      value={style.customStops[idx]}
                      onChange={(e) =>
                        setStyle((s) => {
                          const next: [string, string, string] = [...s.customStops];
                          next[idx] = e.target.value;
                          return { ...s, customStops: next };
                        })
                      }
                      className="w-7 h-6 rounded border-0 bg-transparent cursor-pointer"
                    />
                  </label>
                ))}
              </div>
            )}

            {entries.length > 1 && (
              <div className="pt-2 border-t border-slate-800/80 flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-slate-400 mr-1">多分子期刊配色：</span>
                {Object.entries(JOURNAL_MULTI_PALETTES).map(([key, def]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => applyJournalPalette(key)}
                    className={`px-2 py-1 rounded-lg border text-[10px] flex items-center gap-1 cursor-pointer ${
                      style.multiPaletteKey === key
                        ? 'bg-sky-500/20 border-sky-400/50 text-sky-200 font-bold'
                        : 'bg-slate-900 border-slate-800 text-slate-300'
                    }`}
                  >
                    <span className="inline-flex gap-0.5">
                      {def.colors.slice(0, 4).map((c) => (
                        <span
                          key={c}
                          className="w-2 h-2 rounded-full"
                          style={{ backgroundColor: c }}
                        />
                      ))}
                    </span>
                    <span>{def.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Data Source & Rebinning */}
          <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-sky-300">数据来源与分箱参数</span>
              <div className="flex rounded-lg overflow-hidden border border-slate-800 bg-slate-900 text-[10px]">
                {(
                  [
                    ['auto', '智能'],
                    ['surfarea', 'Multiwfn 12→9 原生表'],
                    ['vtx', 'vtx.pdb 流式分箱'],
                  ] as const
                ).map(([src, lbl]) => (
                  <button
                    key={src}
                    type="button"
                    onClick={() => setStyle((s) => ({ ...s, dataSource: src }))}
                    className={`px-2 py-1 cursor-pointer ${
                      style.dataSource === src
                        ? 'bg-sky-500/25 text-sky-200 font-bold'
                        : 'text-slate-400'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <label className="space-y-1">
                <span className="text-slate-400">vtx 柱宽 (kcal/mol)</span>
                <input
                  type="number"
                  step={0.5}
                  min={0.5}
                  max={25}
                  value={binWidth}
                  onChange={(e) => setBinWidth(Math.max(0.5, Number(e.target.value) || 5))}
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 font-mono text-slate-100"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-400">X 下限</span>
                <input
                  type="number"
                  step={5}
                  value={xMin}
                  onChange={(e) => setXMin(Number(e.target.value))}
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 font-mono text-slate-100"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-400">X 上限</span>
                <input
                  type="number"
                  step={5}
                  value={xMax}
                  onChange={(e) => setXMax(Number(e.target.value))}
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 font-mono text-slate-100"
                />
              </label>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                disabled={rebinBusy || entries.length === 0}
                onClick={handleRebinAll}
                className="px-3 py-1 rounded-lg bg-sky-500 text-slate-950 font-bold cursor-pointer disabled:opacity-50"
              >
                {rebinBusy ? '重分箱中...' : '对 vtx.pdb 应用重分箱'}
              </button>
            </div>
          </div>

          {/* Typography & Layout */}
          <div className="grid grid-cols-3 gap-3">
            <label className="space-y-1">
              <span className="text-slate-400">图表字体</span>
              <select
                value={style.fontFamily}
                onChange={(e) => setStyle((s) => ({ ...s, fontFamily: e.target.value }))}
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2 py-1.5 text-slate-100"
              >
                <option value="Arial, Helvetica, sans-serif">Arial</option>
                <option value="'Times New Roman', serif">Times New Roman</option>
                <option value="Helvetica, Arial, sans-serif">Helvetica</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-slate-400">导出背景</span>
              <select
                value={style.bg}
                onChange={(e) =>
                  setStyle((s) => ({ ...s, bg: e.target.value as ExportBg }))
                }
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2 py-1.5 text-slate-100"
              >
                <option value="white">纯白（论文印刷）</option>
                <option value="transparent">透明（PPT/AI）</option>
                <option value="dark">深色（屏幕展示）</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-slate-400">柱宽占比 ({Math.round(style.barFillRatio * 100)}%)</span>
              <input
                type="range"
                min={0.55}
                max={0.98}
                step={0.02}
                value={style.barFillRatio}
                onChange={(e) =>
                  setStyle((s) => ({ ...s, barFillRatio: parseFloat(e.target.value) }))
                }
                className="w-full accent-sky-400 mt-1.5"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-slate-300">
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={style.showPeakLabel}
                onChange={(e) =>
                  setStyle((s) => ({ ...s, showPeakLabel: e.target.checked }))
                }
                className="accent-sky-400"
              />
              <span>峰值标注</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={style.showZeroLine}
                onChange={(e) =>
                  setStyle((s) => ({ ...s, showZeroLine: e.target.checked }))
                }
                className="accent-sky-400"
              />
              <span>零线</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={style.showGrid}
                onChange={(e) =>
                  setStyle((s) => ({ ...s, showGrid: e.target.checked }))
                }
                className="accent-sky-400"
              />
              <span>虚线网格</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={style.showTopRightSpines}
                onChange={(e) =>
                  setStyle((s) => ({ ...s, showTopRightSpines: e.target.checked }))
                }
                className="accent-sky-400"
              />
              <span>闭合边框</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={style.yMaxAuto}
                onChange={(e) =>
                  setStyle((s) => ({ ...s, yMaxAuto: e.target.checked }))
                }
                className="accent-sky-400"
              />
              <span>Y 上限自动</span>
            </label>
            {!style.yMaxAuto && (
              <input
                type="number"
                min={5}
                max={100}
                step={5}
                value={style.yMax}
                onChange={(e) =>
                  setStyle((s) => ({ ...s, yMax: Math.max(5, Number(e.target.value) || 30) }))
                }
                className="w-16 bg-slate-950 border border-slate-800 rounded-lg px-2 py-0.5 font-mono text-slate-100"
              />
            )}
          </div>
        </div>
      </FloatingPlotCard>
    </div>
  );
};
