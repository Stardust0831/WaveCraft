import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { MolecularControls } from './MolecularControls';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Camera,
  Check,
  Compass,
  Copy,
  Crosshair,
  Download,
  Eye,
  EyeOff,
  GripHorizontal,
  Hash,
  Layers,
  Maximize2,
  Minimize2,
  MousePointer2,
  Move,
  Palette,
  PenTool,
  Redo2,
  RotateCw,
  Ruler,
  Scan,
  Tag,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  auToEv,
  auToKcal,
  drawPublicationColorbar,
  formatSigned,
  renderStandaloneColorbarPng,
  type PublicationBgMode,
  type SecondaryEspUnit,
} from '../utils/publicationExport';
import { exportCanvasFigure, type ExportFigureFormat } from '../utils/figureExport';
import type {
  Atom3D,
  BondLink,
  BondOrderEntry,
  ChargeEntry,
  CriticalPoint,
  DualIsosurfaceResult,
  IsosurfaceMesh,
  UnitCell,
  VibrationalMode,
} from '../types/quantum';
import { Tooltip } from './Tooltip';
import { ColorPickerDialog, ColorSwatchButton } from './ColorPickerDialog';

export interface CustomColorScaleConfig {
  min: number;
  max: number;
  low: string;
  mid: string;
  high: string;
}

const CANVAS_BG_STORAGE_KEY = 'wavecraft_3d_canvas_bg_v1';

function createAtomLabelSprite(
  symbol: string,
  index: number,
  showSymbol: boolean,
  showIndex: boolean,
  chargeText?: string,
  isSelected: boolean = false
): THREE.Sprite | null {
  if (!showSymbol && !showIndex && !chargeText) {
    return null;
  }

  const canvas = document.createElement('canvas');
  const dpr = 3;
  const ctx = canvas.getContext('2d')!;

  const symbolFont = '700 20px "Segoe UI", system-ui, -apple-system, Arial, sans-serif';
  const indexFont = '600 16px "Segoe UI", system-ui, -apple-system, Arial, sans-serif';
  const chargeFont = '500 13px "Segoe UI", system-ui, -apple-system, Arial, sans-serif';

  let symW = 0;
  if (showSymbol) {
    ctx.font = symbolFont;
    symW = Math.ceil(ctx.measureText(symbol).width);
  }

  const indexStr = showSymbol ? `${index}` : `#${index}`;
  let idxW = 0;
  if (showIndex) {
    ctx.font = indexFont;
    idxW = Math.ceil(ctx.measureText(indexStr).width);
  }

  let chgW = 0;
  if (chargeText) {
    ctx.font = chargeFont;
    chgW = Math.ceil(ctx.measureText(chargeText).width) + 4;
  }

  const padX = 7;
  const spacing = showSymbol && showIndex ? 3 : 0;
  const w = symW + spacing + idxW + chgW + padX * 2;
  const h = 26;

  canvas.width = w * dpr;
  canvas.height = h * dpr;
  ctx.scale(dpr, dpr);

  // Pill badge background with rounded corners
  const r = 6;
  ctx.beginPath();
  ctx.moveTo(r, 0);
  ctx.lineTo(w - r, 0);
  ctx.quadraticCurveTo(w, 0, w, r);
  ctx.lineTo(w, h - r);
  ctx.quadraticCurveTo(w, h, w - r, h);
  ctx.lineTo(r, h);
  ctx.quadraticCurveTo(0, h, 0, h - r);
  ctx.lineTo(0, r);
  ctx.quadraticCurveTo(0, 0, r, 0);
  ctx.closePath();

  ctx.fillStyle = isSelected ? 'rgba(8, 47, 73, 0.94)' : 'rgba(10, 16, 30, 0.90)';
  ctx.fill();
  ctx.strokeStyle = isSelected ? '#38bdf8' : 'rgba(148, 163, 184, 0.55)';
  ctx.lineWidth = isSelected ? 1.8 : 1.0;
  ctx.stroke();

  ctx.textBaseline = 'middle';
  let curX = padX;

  // Draw Element Symbol in crisp bold white
  if (showSymbol) {
    ctx.font = symbolFont;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(symbol, curX, h / 2);
    curX += symW + spacing;
  }

  // Draw Atom Index in distinct cyan / sky color
  if (showIndex) {
    ctx.font = indexFont;
    ctx.textAlign = 'left';
    ctx.fillStyle = isSelected ? '#bae6fd' : '#38bdf8';
    ctx.fillText(indexStr, curX, h / 2);
    curX += idxW;
  }

  // Draw Charge if available
  if (chargeText) {
    curX += 4;
    ctx.font = chargeFont;
    ctx.fillStyle = chargeText.startsWith('+') ? '#4ade80' : chargeText.startsWith('-') ? '#f87171' : '#cbd5e1';
    ctx.fillText(chargeText, curX, h / 2);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;

  const mat = new THREE.SpriteMaterial({
    map: tex,
    transparent: true,
    depthTest: true,
    depthWrite: false,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.renderOrder = 40;
  const worldH = 0.22;
  sprite.scale.set(worldH * (w / h), worldH, 1);
  sprite.userData = { atomIndex: index, isAtomLabel: true };
  return sprite;
}

function formatAtomSelectionRanges(indices: number[]): string {
  if (indices.length === 0) return '';
  const sorted = [...new Set(indices)].sort((a, b) => a - b);
  const ranges: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === prev + 1) {
      prev = sorted[i];
    } else {
      ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
      start = sorted[i];
      prev = sorted[i];
    }
  }
  ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
  return ranges.join(',');
}

function pointInPolygon(x: number, y: number, poly: { x: number; y: number }[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y;
    const xj = poly[j].x, yj = poly[j].y;
    const intersect =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export interface DipoleArrowStyleConfig {
  color: string;
  scale: number;
  shaftRadius: number;
  headRadius: number;
  headLengthRatio: number;
  originMode: 'centroid' | 'origin';
  showLabel: boolean;
  showComponents: boolean;
  showFragments: boolean;
}

export const DEFAULT_DIPOLE_STYLE: DipoleArrowStyleConfig = {
  color: '#f59e0b',
  scale: 1.0,
  shaftRadius: 0.11,
  headRadius: 0.26,
  headLengthRatio: 0.24,
  originMode: 'centroid',
  showLabel: true,
  showComponents: false,
  showFragments: true,
};

export interface FragmentDipoleVector {
  label: string;
  x: number;
  y: number;
  z: number;
  total?: number;
  origin: [number, number, number];
  color?: string;
  visible?: boolean;
  scale?: number;
  shaftRadius?: number;
  headRadius?: number;
  headLengthRatio?: number;
  showLabel?: boolean;
}

export interface PlanarityVisualConfig {
  autoLimit: boolean;
  limitAngstrom: number;
  overflowBlack: boolean;
  vmdOutline: boolean;
  showPlane: boolean;
  planeColor: string;
  planeOpacity: number;
}

export const DEFAULT_PLANARITY_VISUAL: PlanarityVisualConfig = {
  autoLimit: true,
  limitAngstrom: 2.0,
  overflowBlack: false,
  vmdOutline: true,
  showPlane: true,
  planeColor: '#38bdf8',
  planeOpacity: 0.22,
};

export interface FragmentStyleSpec {
  atomIndices: number[];
  color?: string | null;
  opacity: number;
}

interface Molecule3DCanvasProps {
  atoms: Atom3D[];
  bonds: BondLink[];
  charges?: ChargeEntry[];
  bondOrders?: BondOrderEntry[];
  isosurface?: DualIsosurfaceResult | null;
  criticalPoints?: CriticalPoint[];
  dipoleVector?: { x: number; y: number; z: number; total?: number } | null;
  fragmentDipoles?: FragmentDipoleVector[];
  dipoleStyle?: DipoleArrowStyleConfig;
  atomDeviations?: { atom_index: number; deviation_angstrom: number }[];
  planeEquation?: [number, number, number, number] | null;
  planarityStyle?: PlanarityVisualConfig;
  unitCell?: UnitCell | null;
  fragmentStyles?: FragmentStyleSpec[];
  isoOpacity?: number;
  isoPosColor?: string;
  isoNegColor?: string;
  onIsoOpacityChange?: (v: number) => void;
  onSelectFragmentAtoms?: (rangeExpr: string) => void;
  /** Synchronized atom indices (1-based) to highlight from bond/angle/dihedral tables (2=bond, 3=angle, 4=dihedral) */
  highlightedAtoms?: number[];
  /** Optional HUD label for the currently highlighted geometry element */
  highlightLabel?: string;
  /** Optional custom color scale (range + 3 stops) for BGR/BWR mapped surfaces */
  customColorScale?: CustomColorScaleConfig;
  /** Callback when user edits the colorbar range or stop colors */
  onColorScaleChange?: (cfg: CustomColorScaleConfig) => void;
  /** Optional vibrational normal mode for GaussView-style 3D oscillation & vector arrows */
  vibrationalMode?: VibrationalMode | null;
  /** Whether vibrational animation is playing */
  vibPlaying?: boolean;
  /** Visual amplitude multiplier (default 1.0) */
  vibAmplitude?: number;
  /** Oscillation speed multiplier (default 1.0) */
  vibSpeed?: number;
  /** Show equilibrium displacement vector arrows */
  vibShowVectors?: boolean;
  title?: string;
  heightClass?: string;
  defaultHeight?: number;
  resizable?: boolean;
}

export function deviationToBwrHex(ds: number, limit: number, overflowBlack = false): number {
  const safeLim = Math.max(0.05, limit);
  if (overflowBlack && Math.abs(ds) > safeLim) {
    return 0x111827;
  }
  const norm = Math.max(-1, Math.min(1, ds / safeLim));
  const c = new THREE.Color();
  if (norm < 0) {
    const t = -norm;
    c.setRGB(1.0 - 0.88 * t, 1.0 - 0.88 * t, 1.0, THREE.SRGBColorSpace);
  } else {
    const t = norm;
    c.setRGB(1.0, 1.0 - 0.88 * t, 1.0 - 0.88 * t, THREE.SRGBColorSpace);
  }
  return c.getHex();
}

function makeTextBadgeSprite(text: string, bgHex: string, fgHex = '#ffffff'): THREE.Sprite {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const font = 'bold 28px Arial, Helvetica, sans-serif';
  ctx.font = font;
  const tw = ctx.measureText(text).width;
  canvas.width = Math.max(120, Math.ceil(tw + 32));
  canvas.height = 48;
  ctx.font = font;
  ctx.fillStyle = bgHex;
  ctx.beginPath();
  ctx.roundRect(2, 2, canvas.width - 4, canvas.height - 4, 10);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.45)';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = fgHex;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 1);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  const mat = new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true });
  const sp = new THREE.Sprite(mat);
  sp.renderOrder = 10;
  sp.scale.set((canvas.width / 48) * 0.55, 0.55, 1);
  return sp;
}

type RenderStyle = 'ball-stick' | 'spacefill' | 'wireframe' | 'licorice';

export function chargeToHexColor(q: number): number {
  // Negative -> warm red/amber, Neutral -> slate-white, Positive -> sky/indigo blue
  const clamped = Math.max(-1.0, Math.min(1.0, q));
  const c = new THREE.Color();
  if (clamped < 0) {
    const t = Math.abs(clamped);
    c.setRGB(0.92, 0.92 - 0.62 * t, 0.94 - 0.68 * t, THREE.SRGBColorSpace);
  } else {
    const t = clamped;
    c.setRGB(0.92 - 0.68 * t, 0.92 - 0.36 * t, 0.95, THREE.SRGBColorSpace);
  }
  return c.getHex();
}

function buildMeshGeometry(mesh: IsosurfaceMesh): THREE.BufferGeometry {
  const geom = new THREE.BufferGeometry();
  geom.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(mesh.positions, 3)
  );
  if (mesh.normals.length === mesh.positions.length) {
    geom.setAttribute(
      'normal',
      new THREE.Float32BufferAttribute(mesh.normals, 3)
    );
  }
  // Vertex color binding for mapped isosurfaces (e.g. sign(lambda2)*rho or ESP).
  // Backend emits sRGB [0..1]; Three.js r152+ ColorManagement expects LINEAR RGB vertex colors.
  if (mesh.colors && mesh.colors.length === mesh.positions.length) {
    const lin = new Float32Array(mesh.colors.length);
    for (let i = 0; i < mesh.colors.length; i++) {
      const c = Math.max(0, Math.min(1, mesh.colors[i]));
      lin[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    }
    geom.setAttribute('color', new THREE.Float32BufferAttribute(lin, 3));
  }
  geom.setIndex(mesh.indices);
  if (mesh.normals.length !== mesh.positions.length) {
    geom.computeVertexNormals();
  }
  return geom;
}

export const Molecule3DCanvas: React.FC<Molecule3DCanvasProps> = ({
  atoms,
  bonds,
  charges,
  bondOrders,
  isosurface,
  criticalPoints,
  dipoleVector,
  fragmentDipoles,
  dipoleStyle,
  atomDeviations,
  planeEquation,
  planarityStyle,
  unitCell,
  fragmentStyles,
  isoOpacity = 0.62,
  isoPosColor = '#0ea5e9',
  isoNegColor = '#f43f5e',
  onIsoOpacityChange,
  onSelectFragmentAtoms,
  highlightedAtoms,
  highlightLabel,
  customColorScale,
  onColorScaleChange,
  vibrationalMode = null,
  vibPlaying = false,
  vibAmplitude = 1.0,
  vibSpeed = 1.0,
  vibShowVectors = false,
  title = '3D 量子分子视口',
  heightClass = 'h-[500px]',
  defaultHeight,
  resizable = true,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<MolecularControls | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const atomMeshesRef = useRef<THREE.Mesh[]>([]);
  const centerOffsetRef = useRef<THREE.Vector3>(new THREE.Vector3());
  const vibAtomsRef = useRef<{ mesh: THREE.Mesh; base: THREE.Vector3; dispIndex: number }[]>([]);
  const vibBondsRef = useRef<
    {
      mesh: THREE.Mesh;
      idx1: number;
      idx2: number;
      radius: number;
      perpSign: number;
      perpSep: number;
      dashFrac: number;
      lenScale: number;
    }[]
  >([]);
  const vibModeRef = useRef<VibrationalMode | null>(vibrationalMode);
  const vibPlayingRef = useRef<boolean>(vibPlaying);
  const vibAmplitudeRef = useRef<number>(vibAmplitude);
  const vibSpeedRef = useRef<number>(vibSpeed);
  const vibPhaseRef = useRef<number>(0);
  const vibLastTimeRef = useRef<number>(0);
  const vibArrowsGroupRef = useRef<THREE.Group | null>(null);
  vibModeRef.current = vibrationalMode;
  vibPlayingRef.current = vibPlaying;
  vibAmplitudeRef.current = vibAmplitude;
  vibSpeedRef.current = vibSpeed;
  const lastMoleculeKeyRef = useRef<string>('');
  const hasFittedVisibleRef = useRef<boolean>(false);

  // Dynamic Viewport Height & Fullscreen Maximize state (responsive to screen height)
  const initialHeight = useMemo(() => {
    const base = defaultHeight
      ? defaultHeight
      : (() => {
          const match = heightClass.match(/h-\[(\d+)px\]/);
          return match ? parseInt(match[1], 10) : 480;
        })();
    if (typeof window !== 'undefined' && window.innerHeight > 0) {
      const cap = Math.max(360, Math.round(window.innerHeight * 0.62));
      return Math.min(base, cap);
    }
    return base;
  }, [defaultHeight, heightClass]);

  const [viewportHeight, setViewportHeight] = useState<number>(initialHeight);
  const [isMaximized, setIsMaximized] = useState(false);
  const [isDraggingHeight, setIsDraggingHeight] = useState(false);
  const dragStartYRef = useRef(0);
  const dragStartHeightRef = useRef(0);

  // 3D Viewport Background Color (persisted across sessions)
  const [canvasBg, setCanvasBg] = useState<string>(() => {
    try {
      const saved = localStorage.getItem(CANVAS_BG_STORAGE_KEY);
      if (saved && /^#[0-9a-fA-F]{6}$/.test(saved)) return saved;
    } catch {
      // ignore
    }
    return '#070b12';
  });
  const [bgPickerOpen, setBgPickerOpen] = useState(false);
  const [showBondOrders, setShowBondOrders] = useState(true);
  const [bgrEditOpen, setBgrEditOpen] = useState(false);
  const [bgrDraft, setBgrDraft] = useState<CustomColorScaleConfig>(() => ({
    min: customColorScale?.min ?? -0.05,
    max: customColorScale?.max ?? 0.05,
    low: customColorScale?.low ?? '#0000ff',
    mid: customColorScale?.mid ?? '#00ff00',
    high: customColorScale?.high ?? '#ff0000',
  }));

  useEffect(() => {
    if (customColorScale) {
      setBgrDraft(customColorScale);
    }
  }, [customColorScale]);

  const updateCanvasBg = (hex: string) => {
    setCanvasBg(hex);
    try {
      localStorage.setItem(CANVAS_BG_STORAGE_KEY, hex);
    } catch {
      // ignore
    }
  };

  // Rotation control mode: trackball (unconstrained 360° tumbling with no polar lock) vs orbit
  // 3D Rotation control mode: 'free' = 360° unconstrained molecular trackball tumbling ("上下翻转"); 'horizon' = locked world-Y up
  const [rotationMode, setRotationMode] = useState<'free' | 'horizon'>('free');
  const [dragAction, setDragAction] = useState<'rotate' | 'pan'>('rotate');
  const [selectMode, setSelectMode] = useState<'none' | 'box' | 'lasso'>('none');
  const [boxSelect, setBoxSelect] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const [lassoPoints, setLassoPoints] = useState<{ x: number; y: number }[]>([]);
  const isDrawingSelectionRef = useRef(false);
  const [copiedRange, setCopiedRange] = useState(false);

  const [style, setStyle] = useState<RenderStyle>('ball-stick');
  const [autoRotate, setAutoRotate] = useState(false);
  const autoRotateRef = useRef(false);
  autoRotateRef.current = autoRotate;

  // 独立控制: 元素符号 (showSymbols) 与原子序号 (showIndices) 分离，默认全部关闭 (Default OFF)
  const [showSymbols, setShowSymbols] = useState(false);
  const [showIndices, setShowIndices] = useState(false);
  const [labelScope, setLabelScope] = useState<'all' | 'heavy' | 'selected'>('all');
  const labelsRef = useRef<{ sprite: THREE.Sprite; atomIndex: number; pos: THREE.Vector3; radius: number }[]>([]);
  const pickableObjectsRef = useRef<THREE.Object3D[]>([]);
  const [colorByCharge, setColorByCharge] = useState(false);
  const [showIso, setShowIso] = useState(true);
  const [isoWireframe, setIsoWireframe] = useState(false);
  const [antiClip, setAntiClip] = useState(true);
  const maxMolRadiusRef = useRef<number>(4.0);
  const [pubPanelOpen, setPubPanelOpen] = useState(false);
  const [pubBgMode, setPubBgMode] = useState<PublicationBgMode>('transparent');
  const [pubScale, setPubScale] = useState<number>(3);
  const [pubIncludeColorbar, setPubIncludeColorbar] = useState(true);
  const [espSecondaryUnit, setEspSecondaryUnit] = useState<SecondaryEspUnit>('a.u.');
  const [selectedIndices, setSelectedIndices] = useState<number[]>([]);
  const undoStackRef = useRef<number[][]>([]);
  const redoStackRef = useRef<number[][]>([]);
  const [historyVersion, setHistoryVersion] = useState(0);

  const commitSelection = (nextOrUpdater: number[] | ((prev: number[]) => number[])) => {
    setSelectedIndices((prev) => {
      const next = typeof nextOrUpdater === 'function' ? nextOrUpdater(prev) : nextOrUpdater;
      if (prev.length === next.length && prev.every((v, i) => v === next[i])) {
        return prev;
      }
      undoStackRef.current.push(prev);
      if (undoStackRef.current.length > 40) undoStackRef.current.shift();
      redoStackRef.current = [];
      setHistoryVersion((v) => v + 1);
      return next;
    });
  };

  const undoSelection = () => {
    const prev = undoStackRef.current.pop();
    if (!prev) return;
    setSelectedIndices((curr) => {
      redoStackRef.current.push(curr);
      setHistoryVersion((v) => v + 1);
      return prev;
    });
  };

  const redoSelection = () => {
    const next = redoStackRef.current.pop();
    if (!next) return;
    setSelectedIndices((curr) => {
      undoStackRef.current.push(curr);
      setHistoryVersion((v) => v + 1);
      return next;
    });
  };

  // Keyboard shortcut listener: F (Fullscreen), Esc (Exit Fullscreen / Clear Selection), Ctrl+Z/Y (Undo/Redo)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redoSelection();
        else undoSelection();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redoSelection();
        return;
      }
      if (e.key === 'f' || e.key === 'F') {
        setIsMaximized((v) => !v);
      } else if (e.key === 'Escape') {
        if (isMaximized) setIsMaximized(false);
        else if (selectMode !== 'none') setSelectMode('none');
        else if (selectedIndices.length > 0) commitSelection([]);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isMaximized, selectMode, selectedIndices.length]);

  const startDragHeight = (e: React.MouseEvent) => {
    e.preventDefault();
    setIsDraggingHeight(true);
    dragStartYRef.current = e.clientY;
    dragStartHeightRef.current = viewportHeight;

    const onMouseMove = (ev: MouseEvent) => {
      const delta = ev.clientY - dragStartYRef.current;
      const nextH = Math.max(260, Math.min(1200, dragStartHeightRef.current + delta));
      setViewportHeight(nextH);
    };

    const onMouseUp = () => {
      setIsDraggingHeight(false);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  };

  const setCameraPreset = (view: 'side' | 'top' | 'front' | 'fit') => {
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    if (!cam || !ctrl) return;
    const center = centerOffsetRef.current;
    let maxR = 2.0;
    let minX = 0, maxX = 0, minY = 0, maxY = 0, minZ = 0, maxZ = 0;
    if (atoms.length > 0) {
      minX = atoms[0].x - center.x; maxX = minX;
      minY = atoms[0].y - center.y; maxY = minY;
      minZ = atoms[0].z - center.z; maxZ = minZ;
      for (const a of atoms) {
        const dx = a.x - center.x;
        const dy = a.y - center.y;
        const dz = a.z - center.z;
        const d = Math.hypot(dx, dy, dz);
        if (d > maxR) maxR = d;
        if (dx < minX) minX = dx; if (dx > maxX) maxX = dx;
        if (dy < minY) minY = dy; if (dy > maxY) maxY = dy;
        if (dz < minZ) minZ = dz; if (dz > maxZ) maxZ = dz;
      }
    }
    // Expand for isosurface bounds if present
    if (isosurface) maxR *= 1.35;

    // Viewport-adaptive camera distance calculation based on PerspectiveCamera vertical FOV & aspect ratio
    const aspect = Math.max(0.4, cam.aspect || 1.6);
    const halfFovRad = THREE.MathUtils.degToRad(cam.fov * 0.5);
    const fitDistVert = (maxR * 1.45) / Math.tan(halfFovRad);
    const fitDistHoriz = (maxR * 1.45) / (Math.tan(halfFovRad) * aspect);
    const dist = Math.max(Math.max(fitDistVert, fitDistHoriz), 3.6);

    // Reset control targets and cancel any lingering momentum
    ctrl.rotVelocity.set(0, 0);
    ctrl.panVelocity.set(0, 0);
    ctrl.target.set(0, 0, 0);

    if (view === 'side') {
      // 90° Side View along X-axis: ideal for observing π-π stacking layer separation
      cam.position.set(dist * 1.4, 0, 0);
      cam.up.set(0, 0, 1);
    } else if (view === 'top') {
      // Top View along Y-axis
      cam.position.set(0, dist * 1.4, 0);
      cam.up.set(0, 0, -1);
    } else if (view === 'front') {
      // Front View along Z-axis
      cam.position.set(0, 0, dist * 1.4);
      cam.up.set(0, 1, 0);
    } else {
      // True 3D Isometric View: Avoid edge-on viewing if molecule is planar in XY/YZ/ZX
      const spanX = maxX - minX;
      const spanY = maxY - minY;
      const spanZ = maxZ - minZ;
      // If flat in Z (e.g. planar aromatic ring in XY plane), tilt camera elevation by 35°
      if (spanZ < 0.35 * Math.max(spanX, spanY)) {
        cam.position.set(dist * 0.95, dist * 0.85, dist * 1.25);
      } else if (spanX < 0.35 * Math.max(spanY, spanZ)) {
        cam.position.set(dist * 1.25, dist * 0.85, dist * 0.95);
      } else {
        cam.position.set(dist * 1.05, dist * 0.75, dist * 1.2);
      }
      cam.up.set(0, 1, 0);
    }
    cam.lookAt(0, 0, 0);
    cam.updateProjectionMatrix();
    ctrl.update();
  };

  // AI Agent & External Software Command Listener
  useEffect(() => {
    const handle3DAction = (ev: Event) => {
      const customEv = ev as CustomEvent<{ action: string; value?: any }>;
      if (!customEv.detail) return;
      const { action, value } = customEv.detail;
      if (action === 'setStyle' && (value === 'ball-stick' || value === 'spacefill' || value === 'wireframe' || value === 'licorice')) {
        setStyle(value);
      } else if (action === 'setShowSymbols') {
        setShowSymbols(Boolean(value));
      } else if (action === 'setShowIndices') {
        setShowIndices(Boolean(value));
      } else if (action === 'toggleSymbols') {
        setShowSymbols((v) => !v);
      } else if (action === 'toggleIndices') {
        setShowIndices((v) => !v);
      } else if (action === 'resetCamera' || action === 'fit') {
        setCameraPreset('fit');
      } else if (action === 'setCameraPreset' && (value === 'side' || value === 'top' || value === 'front' || value === 'fit')) {
        setCameraPreset(value);
      } else if (action === 'setRotationMode' && (value === 'free' || value === 'horizon')) {
        setRotationMode(value);
      } else if (action === 'setSelectMode') {
        setSelectMode(value || 'none');
      } else if (action === 'clearSelection') {
        commitSelection([]);
      }
    };
    window.addEventListener('wavecraft-3d-action', handle3DAction);
    return () => window.removeEventListener('wavecraft-3d-action', handle3DAction);
  }, []);

  const chargeMap = useMemo(() => {
    const m = new Map<number, number>();
    if (charges) {
      for (const c of charges) m.set(c.index, c.charge);
    }
    return m;
  }, [charges]);

  const bondOrderMap = useMemo(() => {
    const m = new Map<string, number>();
    if (bondOrders) {
      for (const b of bondOrders) {
        const key =
          b.atom1_index < b.atom2_index
            ? `${b.atom1_index}-${b.atom2_index}`
            : `${b.atom2_index}-${b.atom1_index}`;
        m.set(key, b.bond_order);
      }
    }
    return m;
  }, [bondOrders]);

  useEffect(() => {
    if (charges && charges.length > 0) {
      setColorByCharge(true);
    }
  }, [charges]);

  useEffect(() => {
    setSelectedIndices((prev) => prev.filter((idx) => atoms.some((a) => a.index === idx)));
  }, [atoms]);

  const measurementText = useMemo(() => {
    if (selectedIndices.length === 0) return '点击原子可测距 / 键角 / 二面角';
    const picked = selectedIndices
      .map((id) => atoms.find((a) => a.index === id))
      .filter((x): x is Atom3D => !!x);
    if (picked.length === 1) {
      const a = picked[0];
      const q = chargeMap.get(a.index);
      return `已选 ${a.symbol}${a.index} (${a.x.toFixed(3)}, ${a.y.toFixed(3)}, ${a.z.toFixed(3)} Å)${
        q !== undefined ? ` · q=${q.toFixed(4)}` : ''
      }`;
    }
    if (picked.length === 2) {
      const [a, b] = picked;
      const dist = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
      return `距离 ${a.symbol}${a.index}—${b.symbol}${b.index} = ${dist.toFixed(4)} Å`;
    }
    if (picked.length === 3) {
      const [a, b, c] = picked;
      const v1 = new THREE.Vector3(a.x - b.x, a.y - b.y, a.z - b.z);
      const v2 = new THREE.Vector3(c.x - b.x, c.y - b.y, c.z - b.z);
      const angle = THREE.MathUtils.radToDeg(v1.angleTo(v2));
      return `键角 ∠(${a.symbol}${a.index}-${b.symbol}${b.index}-${c.symbol}${c.index}) = ${angle.toFixed(2)}°`;
    }
    if (picked.length === 4) {
      const [a, b, c, d] = picked;
      const b1 = new THREE.Vector3(b.x - a.x, b.y - a.y, b.z - a.z);
      const b2 = new THREE.Vector3(c.x - b.x, c.y - b.y, c.z - b.z).normalize();
      const b3 = new THREE.Vector3(d.x - c.x, d.y - c.y, d.z - c.z);
      const n1 = new THREE.Vector3().crossVectors(b1, b2);
      const n2 = new THREE.Vector3().crossVectors(b2, b3);
      const crossN = new THREE.Vector3().crossVectors(n1, n2);
      const sinPhi = crossN.dot(b2);
      const cosPhi = n1.dot(n2);
      const dihedral = THREE.MathUtils.radToDeg(Math.atan2(sinPhi, cosPhi));
      return `二面角 φ(${a.symbol}${a.index}-${b.symbol}${b.index}-${c.symbol}${c.index}-${d.symbol}${d.index}) = ${dihedral.toFixed(2)}°`;
    }
    return `已选 ${picked.length} 个原子`;
  }, [selectedIndices, atoms, chargeMap]);

  // Setup Three.js scene once
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(canvasBg);
    sceneRef.current = scene;

    const width = Math.max(el.clientWidth, 320);
    const height = Math.max(el.clientHeight, 260);
    const camera = new THREE.PerspectiveCamera(42, width / height, 0.05, 500);
    camera.position.set(0, 0, 10);
    cameraRef.current = camera;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        preserveDrawingBuffer: true,
        alpha: true,
      });
    } catch {
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    el.innerHTML = '';
    el.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    const controls = new MolecularControls(camera, renderer.domElement, {
      rotationMode,
      rotateSpeed: 1.0,
      panSpeed: 1.0,
      enableDamping: true,
      dampingFactor: 0.08,
    });
    controls.dragAction = dragAction;
    controlsRef.current = controls;

    // Studio three-point lighting
    const ambient = new THREE.AmbientLight(0xdbeafe, 0.75);
    scene.add(ambient);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.35);
    keyLight.position.set(8, 12, 14);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.65);
    rimLight.position.set(-10, -8, -10);
    scene.add(rimLight);

    const fillLight = new THREE.DirectionalLight(0xa78bfa, 0.35);
    fillLight.position.set(0, -10, 6);
    scene.add(fillLight);

    let lastObservedW = 0;
    const ro = new ResizeObserver(() => {
      if (!containerRef.current || !rendererRef.current || !cameraRef.current) return;
      const w = containerRef.current.clientWidth;
      const h = containerRef.current.clientHeight;
      if (w <= 10 || h <= 10) {
        lastObservedW = 0;
        return; // workspace is hidden (display: none)
      }
      cameraRef.current.aspect = w / h;
      cameraRef.current.updateProjectionMatrix();
      rendererRef.current.setSize(w, h);
      controlsRef.current?.handleResize?.();

      // When tab switches from hidden (w=0) to visible, or hasn't been fitted yet, automatically center camera!
      if ((lastObservedW <= 10 && w > 50) || !hasFittedVisibleRef.current) {
        hasFittedVisibleRef.current = true;
        requestAnimationFrame(() => {
          setCameraPreset('fit');
        });
      }
      lastObservedW = w;
    });
    ro.observe(el);

    const handleWorkspaceSwitch = () => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          setCameraPreset('fit');
        });
      });
    };
    window.addEventListener('wavecraft-workspace-switch', handleWorkspaceSwitch);
    window.addEventListener('wavecraft-fit-3d', handleWorkspaceSwitch);

    let rafId = 0;
    const dir = new THREE.Vector3();
    const animate = () => {
      rafId = requestAnimationFrame(animate);
      const ctrl = controlsRef.current;
      if (autoRotateRef.current && camera && ctrl) {
        const offset = camera.position.clone().sub(ctrl.target);
        offset.applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.01);
        camera.position.copy(ctrl.target).add(offset);
        camera.lookAt(ctrl.target);
      }
      ctrl?.update();

      // 1. Billboarding for all selection rings so they NEVER disappear or turn into flat lines during "上下翻转"
      if (camera) {
        scene.traverse((obj) => {
          if (obj.userData?.isSelectionRing) {
            obj.quaternion.copy(camera.quaternion);
          }
        });
      }

      // 2. Dynamically orient each atom label sprite on the front hemisphere surface facing the camera
      if (camera && labelsRef.current.length > 0) {
        const camPos = camera.position;
        const labels = labelsRef.current;
        for (let i = 0; i < labels.length; i++) {
          const item = labels[i];
          dir.subVectors(camPos, item.pos).normalize();
          item.sprite.position.copy(item.pos).addScaledVector(dir, item.radius * 0.95 + 0.04);
        }
      }

      // 3. Adaptive near/far clip planes based on camera distance for rock-solid WebGL Z-buffer precision
      if (camera && ctrl) {
        const camDist = camera.position.distanceTo(ctrl.target);
        const targetNear = Math.max(0.05, Math.min(camDist * 0.025, 1.2));
        const targetFar = Math.max(600, camDist * 10 + maxMolRadiusRef.current * 4);
        if (Math.abs(camera.near - targetNear) > 0.02 || Math.abs(camera.far - targetFar) > 50) {
          camera.near = targetNear;
          camera.far = targetFar;
          camera.updateProjectionMatrix();
        }
      }

      // 4. GaussView-style vibrational normal-mode oscillation (zero allocation, preserves camera)
      const activeMode = vibModeRef.current;
      const vAtoms = vibAtomsRef.current;
      if (vAtoms.length > 0) {
        const nowMs = performance.now();
        const dt = vibLastTimeRef.current > 0 ? Math.min(0.05, (nowMs - vibLastTimeRef.current) / 1000) : 0;
        vibLastTimeRef.current = nowMs;

        if (activeMode && vibPlayingRef.current) {
          vibPhaseRef.current += dt * 4.5 * Math.max(0.1, vibSpeedRef.current);
        } else if (!activeMode) {
          vibPhaseRef.current = 0;
        }

        const sinVal = activeMode ? Math.sin(vibPhaseRef.current) : 0;
        let maxDisp = 1e-6;
        if (activeMode) {
          for (let i = 0; i < activeMode.displacements.length; i++) {
            const d = activeMode.displacements[i];
            const n = Math.hypot(d[0], d[1], d[2]);
            if (n > maxDisp) maxDisp = n;
          }
        }
        const scale = activeMode ? (0.55 * Math.max(0.05, vibAmplitudeRef.current) * sinVal) / maxDisp : 0;

        for (let i = 0; i < vAtoms.length; i++) {
          const item = vAtoms[i];
          if (activeMode && item.dispIndex < activeMode.displacements.length) {
            const d = activeMode.displacements[item.dispIndex];
            item.mesh.position.set(
              item.base.x + d[0] * scale,
              item.base.y + d[1] * scale,
              item.base.z + d[2] * scale
            );
          } else {
            item.mesh.position.copy(item.base);
          }
        }

        const vBonds = vibBondsRef.current;
        if (vBonds.length > 0) {
          const upVec = new THREE.Vector3(0, 1, 0);
          const dVec = new THREE.Vector3();
          const uVec = new THREE.Vector3();
          const midVec = new THREE.Vector3();
          const refAx = new THREE.Vector3();
          const pVec = new THREE.Vector3();
          for (let i = 0; i < vBonds.length; i++) {
            const b = vBonds[i];
            const a1 = vAtoms[b.idx1];
            const a2 = vAtoms[b.idx2];
            if (!a1 || !a2) continue;
            const p1 = a1.mesh.position;
            const p2 = a2.mesh.position;
            dVec.subVectors(p2, p1);
            const len = dVec.length();
            if (len < 1e-4) continue;
            uVec.copy(dVec).divideScalar(len);
            b.mesh.quaternion.setFromUnitVectors(upVec, uVec);
            midVec.addVectors(p1, p2).multiplyScalar(0.5);
            if (b.dashFrac !== 0) {
              midVec.addScaledVector(uVec, b.dashFrac * len);
            }
            if (b.perpSign !== 0 && b.perpSep > 0) {
              refAx.set(Math.abs(uVec.z) < 0.9 ? 0 : 1, 0, Math.abs(uVec.z) < 0.9 ? 1 : 0);
              pVec.crossVectors(uVec, refAx).normalize();
              midVec.addScaledVector(pVec, b.perpSign * b.perpSep);
            }
            b.mesh.position.copy(midVec);
            b.mesh.scale.set(b.radius, len * b.lenScale, b.radius);
          }
        }
      }

      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      window.removeEventListener('wavecraft-workspace-switch', handleWorkspaceSwitch);
      window.removeEventListener('wavecraft-fit-3d', handleWorkspaceSwitch);
      controlsRef.current?.dispose();
      renderer.dispose();
      rendererRef.current = null;
      sceneRef.current = null;
      controlsRef.current = null;
    };
  }, []);

  // Synchronize rotationMode ('free' | 'horizon') and dragAction ('rotate' | 'pan') seamlessly
  useEffect(() => {
    if (controlsRef.current) {
      controlsRef.current.rotationMode = rotationMode;
      controlsRef.current.dragAction = dragAction;
      controlsRef.current.enabled = selectMode === 'none';
    }
  }, [rotationMode, dragAction, selectMode]);


  // Populate / update geometry when molecule, style, charges, or isosurface changes
  useEffect(() => {
    const scene = sceneRef.current;
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    if (!scene || !camera || !controls) return;

    // Remove previous dynamic group
    const prevGroup = scene.getObjectByName('wavecraft-mol-group');
    if (prevGroup) {
      prevGroup.traverse((obj) => {
        if ((obj as THREE.Mesh).geometry) (obj as THREE.Mesh).geometry.dispose();
        const mat = (obj as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
        const disposeMat = (m: THREE.Material) => {
          if ((m as THREE.SpriteMaterial).map) {
            (m as THREE.SpriteMaterial).map?.dispose();
          }
          m.dispose();
        };
        if (Array.isArray(mat)) mat.forEach(disposeMat);
        else if (mat) disposeMat(mat);
      });
      scene.remove(prevGroup);
    }

    const group = new THREE.Group();
    group.name = 'wavecraft-mol-group';
    atomMeshesRef.current = [];
    vibAtomsRef.current = [];
    vibBondsRef.current = [];
    const atomArrayIdxByNum = new Map<number, number>();
    pickableObjectsRef.current = [];
    labelsRef.current = [];

    // Compute molecule centroid
    const center = new THREE.Vector3();
    if (atoms.length > 0) {
      for (const a of atoms) {
        center.x += a.x;
        center.y += a.y;
        center.z += a.z;
      }
      center.divideScalar(atoms.length);
    }
    centerOffsetRef.current.copy(center);

    const sphereGeo = new THREE.SphereGeometry(1, 32, 24);
    const cylGeo = new THREE.CylinderGeometry(1, 1, 1, 18);

    const effPlanarity = planarityStyle || DEFAULT_PLANARITY_VISUAL;
    const effDipole = dipoleStyle || DEFAULT_DIPOLE_STYLE;
    const devMap = new Map<number, number>();
    let maxAbsDev = 0.5;
    if (atomDeviations && atomDeviations.length > 0) {
      for (const d of atomDeviations) {
        devMap.set(d.atom_index, d.deviation_angstrom);
        maxAbsDev = Math.max(maxAbsDev, Math.abs(d.deviation_angstrom));
      }
    }
    const devLimit = effPlanarity.autoLimit ? maxAbsDev : Math.max(0.05, effPlanarity.limitAngstrom);
    const hasPlanarityColor = Boolean(atomDeviations && atomDeviations.length > 0);
    const outlineMat =
      hasPlanarityColor && effPlanarity.vmdOutline
        ? new THREE.MeshBasicMaterial({ color: 0x0f172a, side: THREE.BackSide })
        : null;

    // Optional per-fragment custom color & opacity map
    const fragStyleMap = new Map<number, { color?: string | null; opacity: number }>();
    if (fragmentStyles && fragmentStyles.length > 0) {
      for (const fs of fragmentStyles) {
        const op = Math.max(0.05, Math.min(1.0, fs.opacity));
        for (const idx of fs.atomIndices) {
          fragStyleMap.set(idx, { color: fs.color, opacity: op });
        }
      }
    }

    // Atoms
    for (const atom of atoms) {
      let radius = Math.max(0.22, atom.covalent_radius * 0.42);
      if (style === 'spacefill') radius = atom.vdw_radius * 0.72;
      if (style === 'wireframe') radius = 0.09;
      if (style === 'licorice') radius = 0.16;

      const q = chargeMap.get(atom.index);
      const dev = devMap.get(atom.index);
      const fs = fragStyleMap.get(atom.index);
      const atomOpacity = fs ? fs.opacity : 1.0;
      const colorHex =
        dev !== undefined
          ? deviationToBwrHex(dev, devLimit, effPlanarity.overflowBlack)
          : colorByCharge && q !== undefined
            ? chargeToHexColor(q)
            : fs?.color
              ? new THREE.Color(fs.color).getHex()
              : new THREE.Color(atom.color || '#94a3b8').getHex();

      const isSelected = selectedIndices.includes(atom.index);
      const mat = new THREE.MeshStandardMaterial({
        color: colorHex,
        roughness: hasPlanarityColor ? 0.22 : 0.25,
        metalness: hasPlanarityColor ? 0.08 : 0.15,
        transparent: atomOpacity < 0.999,
        opacity: atomOpacity,
        depthWrite: atomOpacity >= 0.5,
        emissive: isSelected ? new THREE.Color('#38bdf8') : new THREE.Color(0x000000),
        emissiveIntensity: isSelected ? 0.55 : 0.0,
      });

      const mesh = new THREE.Mesh(sphereGeo, mat);
      mesh.position.set(atom.x - center.x, atom.y - center.y, atom.z - center.z);
      mesh.scale.setScalar(radius);
      mesh.userData = { atomIndex: atom.index };
      group.add(mesh);
      atomArrayIdxByNum.set(atom.index, vibAtomsRef.current.length);
      vibAtomsRef.current.push({
        mesh,
        base: mesh.position.clone(),
        dispIndex: vibAtomsRef.current.length,
      });
      atomMeshesRef.current.push(mesh);
      pickableObjectsRef.current.push(mesh);

      if (outlineMat && dev !== undefined) {
        const outlineMesh = new THREE.Mesh(sphereGeo, outlineMat);
        outlineMesh.position.copy(mesh.position);
        outlineMesh.scale.setScalar(radius * 1.11);
        group.add(outlineMesh);
      }

      if (isSelected) {
        const ringGeo = new THREE.RingGeometry(radius * 1.25, radius * 1.45, 32);
        const ringMat = new THREE.MeshBasicMaterial({
          color: 0x38bdf8,
          side: THREE.DoubleSide,
        });
        const ring = new THREE.Mesh(ringGeo, ringMat);
        ring.position.copy(mesh.position);
        ring.userData = { atomIndex: atom.index, isSelectionRing: true };
        group.add(ring);
        pickableObjectsRef.current.push(ring);
      }
    }

    // Bonds
    if (style !== 'spacefill') {
      const atomMap = new Map(atoms.map((a) => [a.index, a]));
      const up = new THREE.Vector3(0, 1, 0);

      for (const bond of bonds) {
        const a1 = atomMap.get(bond.atom1);
        const a2 = atomMap.get(bond.atom2);
        if (!a1 || !a2) continue;

        const p1 = new THREE.Vector3(a1.x - center.x, a1.y - center.y, a1.z - center.z);
        const p2 = new THREE.Vector3(a2.x - center.x, a2.y - center.y, a2.z - center.z);
        const dir = new THREE.Vector3().subVectors(p2, p1);
        const len = dir.length();
        if (len < 1e-4) continue;

        const mid = new THREE.Vector3().addVectors(p1, p2).multiplyScalar(0.5);
        const key =
          bond.atom1 < bond.atom2
            ? `${bond.atom1}-${bond.atom2}`
            : `${bond.atom2}-${bond.atom1}`;
        const realOrder = bondOrderMap.get(key) ?? bond.order;

        const unitDir = dir.clone().normalize();
        const quat = new THREE.Quaternion().setFromUnitVectors(up, unitDir);

        // Build a stable perpendicular vector in the local molecular plane (if neighbor exists)
        const refAxis = Math.abs(unitDir.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
        const perp = new THREE.Vector3().crossVectors(unitDir, refAxis).normalize();

        const baseRadius =
          style === 'wireframe'
            ? 0.045
            : style === 'licorice'
              ? 0.16
              : 0.092;

        const hasExplicitOrder = bondOrderMap.has(key);
        const fs1 = fragStyleMap.get(bond.atom1);
        const fs2 = fragStyleMap.get(bond.atom2);
        const bondOpacity = Math.min(fs1?.opacity ?? 1.0, fs2?.opacity ?? 1.0);
        const sameFragColor =
          fs1?.color && fs2?.color && fs1.color.toLowerCase() === fs2.color.toLowerCase()
            ? new THREE.Color(fs1.color).getHex()
            : null;
        const mat = new THREE.MeshStandardMaterial({
          color: sameFragColor ?? (hasExplicitOrder && realOrder >= 1.4 ? 0x38bdf8 : 0x64748b),
          roughness: 0.35,
          metalness: 0.2,
          transparent: bondOpacity < 0.999,
          opacity: bondOpacity,
          depthWrite: bondOpacity >= 0.5,
        });

        const bi1 = atomArrayIdxByNum.get(bond.atom1);
        const bi2 = atomArrayIdxByNum.get(bond.atom2);
        const addCyl = (
          offsetVec: THREE.Vector3,
          radius: number,
          segLen: number,
          centerPos: THREE.Vector3 = mid,
          perpSign = 0,
          perpSep = 0,
          dashFrac = 0,
          lenScale = 1.0
        ) => {
          const cyl = new THREE.Mesh(cylGeo, mat);
          cyl.position.copy(centerPos).add(offsetVec);
          cyl.quaternion.copy(quat);
          cyl.scale.set(radius, segLen, radius);
          group.add(cyl);
          if (bi1 !== undefined && bi2 !== undefined) {
            vibBondsRef.current.push({
              mesh: cyl,
              idx1: bi1,
              idx2: bi2,
              radius,
              perpSign,
              perpSep,
              dashFrac,
              lenScale,
            });
          }
        };

        if (showBondOrders && style !== 'licorice' && realOrder >= 2.5) {
          // Triple bond: 3 parallel cylinders
          const r = baseRadius * 0.58;
          const sep = r * 2.25;
          addCyl(new THREE.Vector3(0, 0, 0), r, len, mid, 0, 0, 0, 1.0);
          addCyl(perp.clone().multiplyScalar(sep), r, len * 0.92, mid, 1, sep, 0, 0.92);
          addCyl(perp.clone().multiplyScalar(-sep), r, len * 0.92, mid, -1, sep, 0, 0.92);
        } else if (showBondOrders && style !== 'licorice' && realOrder >= 1.75) {
          // Double bond: 2 parallel cylinders
          const r = baseRadius * 0.68;
          const sep = r * 1.45;
          addCyl(perp.clone().multiplyScalar(sep), r, len * 0.95, mid, 1, sep, 0, 0.95);
          addCyl(perp.clone().multiplyScalar(-sep), r, len * 0.95, mid, -1, sep, 0, 0.95);
        } else if (showBondOrders && style !== 'licorice' && realOrder >= 1.25) {
          // Aromatic / conjugated 1.5 bond: 1 solid + 1 dashed parallel cylinder
          const r = baseRadius * 0.68;
          const sep = r * 1.4;
          addCyl(perp.clone().multiplyScalar(sep), r, len, mid, 1, sep, 0, 1.0);
          const dashCount = 4;
          const dashLen = (len * 0.78) / (dashCount * 2 - 1);
          const dashLenFrac = 0.78 / (dashCount * 2 - 1);
          for (let d = 0; d < dashCount; d++) {
            const frac = -0.39 + (d / Math.max(1, dashCount - 1)) * 0.78;
            const dashCenter = mid.clone().addScaledVector(unitDir, frac * len);
            addCyl(perp.clone().multiplyScalar(-sep), r * 0.78, dashLen, dashCenter, -1, sep, frac, dashLenFrac);
          }
        } else {
          // Single bond (uniform radius unless explicit quantum bondOrders overlay is active)
          const bondRadius =
            style === 'wireframe'
              ? 0.045
              : style === 'licorice'
                ? 0.16
                : hasExplicitOrder
                  ? Math.min(0.16, 0.075 + Math.max(0, realOrder - 0.5) * 0.035)
                  : 0.092;
          addCyl(new THREE.Vector3(0, 0, 0), bondRadius, len, mid, 0, 0, 0, 1.0);
        }
      }
    }

    // Synchronized Table -> 3D Geometry Highlight (1=atom, 2=bond, 3=angle, 4=dihedral)
    if (highlightedAtoms && highlightedAtoms.length >= 1) {
      const hAtomMap = new Map<number, Atom3D>();
      for (const a of atoms) hAtomMap.set(a.index, a);
      const hUp = new THREE.Vector3(0, 1, 0);
      const hCylGeo = new THREE.CylinderGeometry(1, 1, 1, 16);
      const hPts: { atom: Atom3D; pos: THREE.Vector3 }[] = [];
      for (const idx of highlightedAtoms) {
        const a = hAtomMap.get(idx);
        if (a) {
          hPts.push({
            atom: a,
            pos: new THREE.Vector3(a.x - center.x, a.y - center.y, a.z - center.z),
          });
        }
      }
      if (hPts.length >= 1) {
        const haloMat = new THREE.MeshBasicMaterial({
          color: 0xf59e0b,
          transparent: true,
          opacity: 0.42,
          depthWrite: false,
        });
        for (const hp of hPts) {
          const halo = new THREE.Mesh(
            new THREE.SphereGeometry(Math.max(0.42, hp.atom.covalent_radius * 0.68), 20, 16),
            haloMat
          );
          halo.position.copy(hp.pos);
          group.add(halo);
        }
        const tubeMat = new THREE.MeshStandardMaterial({
          color: 0xfbbf24,
          emissive: 0xf59e0b,
          emissiveIntensity: 0.55,
          roughness: 0.25,
        });
        for (let k = 0; k < hPts.length - 1; k++) {
          const pA = hPts[k].pos;
          const pB = hPts[k + 1].pos;
          const seg = new THREE.Vector3().subVectors(pB, pA);
          const segLen = seg.length();
          if (segLen > 1e-4) {
            const cyl = new THREE.Mesh(hCylGeo, tubeMat);
            cyl.position.copy(pA).add(pB).multiplyScalar(0.5);
            cyl.quaternion.setFromUnitVectors(hUp, seg.clone().normalize());
            cyl.scale.set(0.145, segLen, 0.145);
            group.add(cyl);
          }
        }
        // Angle arc for 3 highlighted atoms (a - b - c)
        if (hPts.length === 3) {
          const v1 = new THREE.Vector3().subVectors(hPts[0].pos, hPts[1].pos).normalize();
          const v2 = new THREE.Vector3().subVectors(hPts[2].pos, hPts[1].pos).normalize();
          const arcR = 0.72;
          const arcPts: THREE.Vector3[] = [];
          for (let s = 0; s <= 18; s++) {
            const t = s / 18;
            const dirVec = new THREE.Vector3().copy(v1).lerp(v2, t).normalize().multiplyScalar(arcR);
            arcPts.push(hPts[1].pos.clone().add(dirVec));
          }
          const arcGeom = new THREE.BufferGeometry().setFromPoints(arcPts);
          const arcLine = new THREE.Line(
            arcGeom,
            new THREE.LineBasicMaterial({ color: 0x38bdf8, linewidth: 2 })
          );
          group.add(arcLine);
        }
        // Translucent dihedral wing triangles for 4 highlighted atoms (a - b - c - d)
        if (hPts.length === 4) {
          const wingGeom = new THREE.BufferGeometry();
          const p0 = hPts[0].pos;
          const p1 = hPts[1].pos;
          const p2 = hPts[2].pos;
          const p3 = hPts[3].pos;
          wingGeom.setAttribute(
            'position',
            new THREE.Float32BufferAttribute(
              [
                p0.x, p0.y, p0.z, p1.x, p1.y, p1.z, p2.x, p2.y, p2.z,
                p1.x, p1.y, p1.z, p2.x, p2.y, p2.z, p3.x, p3.y, p3.z,
              ],
              3
            )
          );
          wingGeom.computeVertexNormals();
          const wingMat = new THREE.MeshBasicMaterial({
            color: 0x38bdf8,
            transparent: true,
            opacity: 0.24,
            side: THREE.DoubleSide,
            depthWrite: false,
          });
          group.add(new THREE.Mesh(wingGeom, wingMat));
        }
      }
    }

    // Critical Points (AIM Topology)
    if (criticalPoints && criticalPoints.length > 0) {
      const cpGeo = new THREE.SphereGeometry(0.11, 20, 16);
      for (const cp of criticalPoints) {
        const cpColor =
          cp.cp_type_code === 1
            ? 0xc084fc
            : cp.cp_type_code === 2
              ? 0xf97316
              : cp.cp_type_code === 3
                ? 0xfacc15
                : 0x22c55e;
        const cpMat = new THREE.MeshStandardMaterial({
          color: cpColor,
          emissive: cpColor,
          emissiveIntensity: 0.35,
          roughness: 0.2,
        });
        const m = new THREE.Mesh(cpGeo, cpMat);
        m.position.set(cp.x - center.x, cp.y - center.y, cp.z - center.z);
        group.add(m);
      }
    }

    // Dual-phase 3D Marching Cubes Isosurface (Zero-penetration opaque OR 2-pass FrontSide depth-prepass translucent)
    if (showIso && isosurface) {
      const isOpaque = isoOpacity >= 0.99;
      const addIsosurfaceLayer = (geom: THREE.BufferGeometry, colorHex: number, hasColors: boolean) => {
        if (!isOpaque && !isoWireframe) {
          // Pass 1: Depth Pre-Pass locks ONLY the closest outward shell so back faces & far dimer lobes NEVER stripe or bleed through
          const depthMat = new THREE.MeshBasicMaterial({
            colorWrite: false,
            depthWrite: true,
            depthTest: true,
            side: THREE.FrontSide,
          });
          const depthMesh = new THREE.Mesh(geom, depthMat);
          depthMesh.position.set(-center.x, -center.y, -center.z);
          depthMesh.renderOrder = 10;
          group.add(depthMesh);
        }

        const mat = new THREE.MeshPhysicalMaterial({
          color: hasColors ? 0xffffff : colorHex,
          vertexColors: hasColors,
          transparent: !isOpaque,
          opacity: isOpaque ? 1.0 : isoOpacity,
          roughness: 0.28,
          metalness: 0.08,
          side: isoWireframe ? THREE.DoubleSide : THREE.FrontSide,
          wireframe: isoWireframe,
          depthWrite: isOpaque,
          depthTest: true,
          depthFunc: isOpaque ? THREE.LessEqualDepth : THREE.LessEqualDepth,
        });
        const mesh = new THREE.Mesh(geom, mat);
        mesh.position.set(-center.x, -center.y, -center.z);
        mesh.renderOrder = isOpaque ? 2 : 11;
        group.add(mesh);
      };

      if (isosurface.positive && isosurface.positive.triangle_count > 0) {
        const hasColors = !!(isosurface.positive.colors && isosurface.positive.colors.length > 0);
        const posGeom = buildMeshGeometry(isosurface.positive);
        const posColorHex = new THREE.Color(isoPosColor || '#0ea5e9').getHex();
        addIsosurfaceLayer(posGeom, posColorHex, hasColors);
      }

      if (isosurface.negative && isosurface.negative.triangle_count > 0) {
        const hasColors = !!(isosurface.negative.colors && isosurface.negative.colors.length > 0);
        const negGeom = buildMeshGeometry(isosurface.negative);
        const negColorHex = new THREE.Color(isoNegColor || '#f43f5e').getHex();
        addIsosurfaceLayer(negGeom, negColorHex, hasColors);
      }
    }

    // Native WebGL Sprite Atom Labels (Zero lag, dual-color crisp pill, camera-facing anchor)
    const shouldRenderLabels = (showSymbols || showIndices || (colorByCharge && chargeMap.size > 0)) && atoms.length > 0;
    if (shouldRenderLabels) {
      const labeledAtoms = atoms.filter((a) => {
        if (labelScope === 'selected') {
          return selectedIndices.includes(a.index);
        }
        if (labelScope === 'heavy') {
          return a.symbol !== 'H' || selectedIndices.includes(a.index);
        }
        return true;
      });

      for (const a of labeledAtoms) {
        const q = chargeMap.get(a.index);
        const chargeText = colorByCharge && q !== undefined
          ? `${q >= 0 ? '+' : ''}${q.toFixed(2)}`
          : undefined;
        const isSelected = selectedIndices.includes(a.index);
        const sprite = createAtomLabelSprite(
          a.symbol,
          a.index,
          showSymbols,
          showIndices,
          chargeText,
          isSelected
        );
        if (!sprite) continue;
        const radius =
          style === 'spacefill'
            ? a.vdw_radius * 0.72
            : style === 'wireframe'
              ? 0.14
              : style === 'licorice'
                ? 0.16
                : Math.max(0.22, a.covalent_radius * 0.42);
        const atomPos = new THREE.Vector3(a.x - center.x, a.y - center.y, a.z - center.z);
        sprite.position.copy(atomPos);
        group.add(sprite);
        labelsRef.current.push({ sprite, atomIndex: a.index, pos: atomPos, radius });
        pickableObjectsRef.current.push(sprite);
      }
    }

    // Optional fitted least-squares MPP/SDP reference plane
    if (hasPlanarityColor && effPlanarity.showPlane && planeEquation && atoms.length > 0) {
      const [pa, pb, pc, pd] = planeEquation;
      const normal = new THREE.Vector3(pa, pb, pc);
      const nLen = normal.length();
      if (nLen > 1e-6) {
        normal.divideScalar(nLen);
        let maxR = 2.0;
        for (const a of atoms) {
          const r = Math.hypot(a.x - center.x, a.y - center.y, a.z - center.z);
          if (r > maxR) maxR = r;
        }
        const distCenter = (pa * center.x + pb * center.y + pc * center.z + pd) / nLen;
        const planeOrigin = normal.clone().multiplyScalar(-distCenter);
        const side = maxR * 2.1;
        const planeGeo = new THREE.PlaneGeometry(side, side);
        const planeMat = new THREE.MeshBasicMaterial({
          color: new THREE.Color(effPlanarity.planeColor || '#38bdf8'),
          transparent: true,
          opacity: Math.max(0.05, Math.min(0.65, effPlanarity.planeOpacity)),
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const planeMesh = new THREE.Mesh(planeGeo, planeMat);
        planeMesh.position.copy(planeOrigin);
        planeMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
        group.add(planeMesh);
      }
    }

    const addDipoleArrow = (
      vec: THREE.Vector3,
      originLocal: THREE.Vector3,
      colorHex: string,
      length: number,
      shaftR: number,
      headR: number,
      headRatio: number,
      label?: string
    ) => {
      const mag = vec.length();
      if (mag <= 1e-4) return;
      const safeLen = Math.max(0.6, length);
      const headLen = safeLen * Math.max(0.12, Math.min(0.5, headRatio));
      const shaftLen = Math.max(0.2, safeLen - headLen);
      const dirVec = vec.clone().normalize();

      const arrowGroup = new THREE.Group();
      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(colorHex),
        emissive: new THREE.Color(colorHex),
        emissiveIntensity: 0.22,
        roughness: 0.22,
        metalness: 0.35,
      });
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(shaftR, shaftR, shaftLen, 20), mat);
      shaft.position.y = shaftLen / 2;
      arrowGroup.add(shaft);

      const cone = new THREE.Mesh(new THREE.ConeGeometry(headR, headLen, 24), mat);
      cone.position.y = shaftLen + headLen / 2;
      arrowGroup.add(cone);

      arrowGroup.position.copy(originLocal);
      arrowGroup.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dirVec);
      group.add(arrowGroup);

      if (label) {
        const sp = makeTextBadgeSprite(label, colorHex);
        sp.position.copy(originLocal.clone().add(dirVec.clone().multiplyScalar(safeLen + 0.65)));
        group.add(sp);
      }
    };

    // 3D Total Dipole Moment Vector Arrow (proportional to molecular span * user scale)
    if (dipoleVector) {
      const dv = new THREE.Vector3(dipoleVector.x, dipoleVector.y, dipoleVector.z);
      const mag = dv.length();
      if (mag > 1e-4) {
        let maxR = 1.5;
        for (const a of atoms) {
          const r = Math.hypot(a.x - center.x, a.y - center.y, a.z - center.z);
          if (r > maxR) maxR = r;
        }
        const baseLen = Math.max(2.2, Math.min(8.0, maxR * 0.85));
        const arrowLen = baseLen * Math.max(0.25, Math.min(3.0, effDipole.scale));
        const dirVec = dv.clone().normalize();
        const originLocal =
          effDipole.originMode === 'origin'
            ? new THREE.Vector3(-center.x, -center.y, -center.z)
            : dirVec.clone().multiplyScalar(-arrowLen * 0.32);

        addDipoleArrow(
          dv,
          originLocal,
          effDipole.color || '#f59e0b',
          arrowLen,
          effDipole.shaftRadius,
          effDipole.headRadius,
          effDipole.headLengthRatio,
          effDipole.showLabel ? `μ = ${(dipoleVector.total ?? mag).toFixed(2)} D` : undefined
        );

        if (effDipole.showComponents) {
          const comps: Array<[THREE.Vector3, string, string]> = [
            [new THREE.Vector3(dv.x, 0, 0), '#ef4444', `μx ${dv.x.toFixed(2)}`],
            [new THREE.Vector3(0, dv.y, 0), '#10b981', `μy ${dv.y.toFixed(2)}`],
            [new THREE.Vector3(0, 0, dv.z), '#3b82f6', `μz ${dv.z.toFixed(2)}`],
          ];
          for (const [cv, col, lbl] of comps) {
            const cm = cv.length();
            if (cm > 0.05) {
              addDipoleArrow(
                cv,
                originLocal,
                col,
                arrowLen * (cm / mag),
                effDipole.shaftRadius * 0.6,
                effDipole.headRadius * 0.65,
                effDipole.headLengthRatio,
                effDipole.showLabel ? lbl : undefined
              );
            }
          }
        }
      }
    }

    // Optional 3D Fragment Dipole Arrows (anchored at each fragment centroid)
    if (effDipole.showFragments && fragmentDipoles && fragmentDipoles.length > 0) {
      let maxR = 1.5;
      for (const a of atoms) {
        const r = Math.hypot(a.x - center.x, a.y - center.y, a.z - center.z);
        if (r > maxR) maxR = r;
      }
      const refMag = Math.max(
        1.0,
        ...fragmentDipoles.map((fd) => fd.total ?? Math.hypot(fd.x, fd.y, fd.z))
      );
      const fragPalette = ['#06b6d4', '#ec4899', '#8b5cf6', '#10b981', '#eab308', '#f97316'];
      fragmentDipoles.forEach((fd, idx) => {
        if (fd.visible === false) return;
        const fv = new THREE.Vector3(fd.x, fd.y, fd.z);
        const fmag = fv.length();
        if (fmag <= 1e-4) return;
        const originLocal = new THREE.Vector3(
          fd.origin[0] - center.x,
          fd.origin[1] - center.y,
          fd.origin[2] - center.z
        );
        const fScale = fd.scale ?? effDipole.scale;
        const flen =
          Math.max(1.4, Math.min(6.0, maxR * 0.55)) *
          Math.max(0.35, Math.min(1.4, fmag / refMag)) *
          Math.max(0.25, Math.min(3.5, fScale));
        const col = fd.color || fragPalette[idx % fragPalette.length];
        const fShaft = fd.shaftRadius ?? effDipole.shaftRadius * 0.85;
        const fHead = fd.headRadius ?? effDipole.headRadius * 0.85;
        const fHeadRatio = fd.headLengthRatio ?? effDipole.headLengthRatio;
        const fShowLabel = fd.showLabel !== undefined ? fd.showLabel : effDipole.showLabel;
        addDipoleArrow(
          fv,
          originLocal,
          col,
          flen,
          fShaft,
          fHead,
          fHeadRatio,
          fShowLabel ? `${fd.label}: ${(fd.total ?? fmag).toFixed(2)} D` : undefined
        );
      });
    }

    // Optional PBC Unit-Cell Parallelepiped Wireframe Box (a=red, b=green, c=blue)
    if (unitCell && unitCell.vectors?.length === 3) {
      const o = new THREE.Vector3(-center.x, -center.y, -center.z);
      const va = new THREE.Vector3(...unitCell.vectors[0]);
      const vb = new THREE.Vector3(...unitCell.vectors[1]);
      const vc = new THREE.Vector3(...unitCell.vectors[2]);
      const p000 = o.clone();
      const p100 = o.clone().add(va);
      const p010 = o.clone().add(vb);
      const p001 = o.clone().add(vc);
      const p110 = p100.clone().add(vb);
      const p101 = p100.clone().add(vc);
      const p011 = p010.clone().add(vc);
      const p111 = p110.clone().add(vc);

      const addEdge = (u: THREE.Vector3, v: THREE.Vector3, colorHex: number, opacity = 0.85) => {
        const g = new THREE.BufferGeometry().setFromPoints([u, v]);
        const m = new THREE.LineBasicMaterial({ color: colorHex, transparent: opacity < 1, opacity });
        group.add(new THREE.Line(g, m));
      };
      // Crystallographic basis axes at origin
      addEdge(p000, p100, 0xef4444, 1.0); // a (red)
      addEdge(p000, p010, 0x22c55e, 1.0); // b (green)
      addEdge(p000, p001, 0x3b82f6, 1.0); // c (blue)
      // Remaining 9 parallelepiped edges
      addEdge(p100, p110, 0x38bdf8, 0.65);
      addEdge(p100, p101, 0x38bdf8, 0.65);
      addEdge(p010, p110, 0x38bdf8, 0.65);
      addEdge(p010, p011, 0x38bdf8, 0.65);
      addEdge(p001, p101, 0x38bdf8, 0.65);
      addEdge(p001, p011, 0x38bdf8, 0.65);
      addEdge(p110, p111, 0x38bdf8, 0.65);
      addEdge(p101, p111, 0x38bdf8, 0.65);
      addEdge(p011, p111, 0x38bdf8, 0.65);
    }

    scene.add(group);

    // Auto-center and fit camera squarely whenever molecule changes or loads
    if (atoms.length > 0) {
      let maxR = 2.0;
      for (const a of atoms) {
        const d = Math.hypot(a.x - center.x, a.y - center.y, a.z - center.z);
        if (d > maxR) maxR = d;
      }
      if (isosurface) maxR *= 1.25;
      maxMolRadiusRef.current = maxR;
      controls.minDistance = antiClip ? Math.max(1.2, maxR * 0.45) : 0.25;

      const currentMolKey = `${atoms.length}_${atoms[0].x.toFixed(2)}_${atoms[atoms.length - 1].z.toFixed(2)}_${criticalPoints?.length || 0}`;
      if (lastMoleculeKeyRef.current !== currentMolKey) {
        lastMoleculeKeyRef.current = currentMolKey;
        hasFittedVisibleRef.current = false;
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            setCameraPreset('fit');
          });
        });
      }
    }
  }, [
    atoms,
    bonds,
    style,
    colorByCharge,
    chargeMap,
    bondOrderMap,
    selectedIndices,
    isosurface,
    showIso,
    isoOpacity,
    isoPosColor,
    isoNegColor,
    isoWireframe,
    dipoleVector,
    fragmentDipoles,
    dipoleStyle,
    atomDeviations,
    planeEquation,
    planarityStyle,
    unitCell,
    fragmentStyles,
    criticalPoints,
    showSymbols,
    showIndices,
    labelScope,
    antiClip,
    showBondOrders,
    highlightedAtoms,
  ]);

  // Decoupled normal-mode displacement vector arrows (never rebuilds molecule or resets camera)
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    if (vibArrowsGroupRef.current) {
      scene.remove(vibArrowsGroupRef.current);
      vibArrowsGroupRef.current.traverse((obj) => {
        if ((obj as THREE.Mesh).geometry) (obj as THREE.Mesh).geometry.dispose();
        const m = (obj as THREE.Mesh).material;
        if (m) (Array.isArray(m) ? m : [m]).forEach((mat) => mat.dispose());
      });
      vibArrowsGroupRef.current = null;
    }
    if (!vibrationalMode || !vibShowVectors || vibAtomsRef.current.length === 0) return;

    const arrowGroup = new THREE.Group();
    arrowGroup.name = 'vibrational-vectors';
    let maxDisp = 1e-6;
    for (const d of vibrationalMode.displacements) {
      const n = Math.hypot(d[0], d[1], d[2]);
      if (n > maxDisp) maxDisp = n;
    }
    const arrowColor = vibrationalMode.is_imaginary ? 0xf59e0b : 0x22d3ee;
    const visualScale = (1.35 * Math.max(0.2, vibAmplitude)) / maxDisp;

    for (const item of vibAtomsRef.current) {
      if (item.dispIndex >= vibrationalMode.displacements.length) continue;
      const d = vibrationalMode.displacements[item.dispIndex];
      const norm = Math.hypot(d[0], d[1], d[2]);
      if (norm < maxDisp * 0.06) continue;
      const dirVec = new THREE.Vector3(d[0], d[1], d[2]).normalize();
      const length = Math.max(0.22, norm * visualScale);
      const arrow = new THREE.ArrowHelper(
        dirVec,
        item.base,
        length,
        arrowColor,
        Math.min(0.28, length * 0.34),
        Math.min(0.16, length * 0.2)
      );
      arrowGroup.add(arrow);
    }
    scene.add(arrowGroup);
    vibArrowsGroupRef.current = arrowGroup;
    return () => {
      if (vibArrowsGroupRef.current === arrowGroup) {
        scene.remove(arrowGroup);
        vibArrowsGroupRef.current = null;
      }
    };
  }, [vibrationalMode, vibShowVectors, vibAmplitude, atoms]);

  useEffect(() => {
    if (sceneRef.current) {
      sceneRef.current.background = new THREE.Color(canvasBg);
    }
  }, [canvasBg]);

  useEffect(() => {
    if (controlsRef.current) {
      controlsRef.current.minDistance = antiClip
        ? Math.max(1.2, maxMolRadiusRef.current * 0.45)
        : 0.25;
    }
  }, [antiClip]);

  // Dedicated on-screen D-pad navigation helpers
  const nudgePan = (dx: number, dy: number) => {
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    if (!cam || !ctrl) return;
    const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0).normalize();
    const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1).normalize();
    const dist = cam.position.distanceTo(ctrl.target);
    const step = Math.max(0.3, dist * 0.08);
    const shift = new THREE.Vector3()
      .addScaledVector(right, dx * step)
      .addScaledVector(up, dy * step);
    cam.position.add(shift);
    ctrl.target.add(shift);
    ctrl.update();
  };

  const nudgeZoom = (factor: number) => {
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    if (!cam || !ctrl) return;
    const offset = cam.position.clone().sub(ctrl.target);
    const minLen = antiClip ? Math.max(1.2, maxMolRadiusRef.current * 0.45) : 0.25;
    const newLen = Math.max(minLen, Math.min(300, offset.length() * factor));
    offset.setLength(newLen);
    cam.position.copy(ctrl.target).add(offset);
    ctrl.update();
  };

  const recenterOrigin = () => {
    setCameraPreset('fit');
  };

  const selectionRangeExpr = useMemo(
    () => formatAtomSelectionRanges(selectedIndices),
    [selectedIndices]
  );

  const handleCanvasClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (selectMode !== 'none') return;
    const el = containerRef.current;
    const cam = cameraRef.current;
    if (!el || !cam || atomMeshesRef.current.length === 0) return;

    const rect = el.getBoundingClientRect();
    const mouse = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(mouse, cam);
    const hits = raycaster.intersectObjects(pickableObjectsRef.current, false);
    if (hits.length > 0) {
      const atomIdx = hits[0].object.userData?.atomIndex as number | undefined;
      if (atomIdx !== undefined) {
        const multi = e.ctrlKey || e.metaKey || e.shiftKey;
        commitSelection((prev) => {
          if (prev.includes(atomIdx)) return prev.filter((x) => x !== atomIdx);
          const next = [...prev, atomIdx];
          if (multi) return next;
          return next.length > 4 ? next.slice(next.length - 4) : next;
        });
      }
    } else if (selectedIndices.length > 0 && !(e.ctrlKey || e.metaKey || e.shiftKey)) {
      commitSelection([]);
    }
  };

  const handleViewportMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (selectMode === 'none' || e.button !== 0) return;
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    isDrawingSelectionRef.current = true;
    if (selectMode === 'box') {
      setBoxSelect({ x1: x, y1: y, x2: x, y2: y });
    } else if (selectMode === 'lasso') {
      setLassoPoints([{ x, y }]);
    }
  };

  const handleViewportMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isDrawingSelectionRef.current || selectMode === 'none') return;
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
    if (selectMode === 'box') {
      setBoxSelect((prev) => (prev ? { ...prev, x2: x, y2: y } : null));
    } else if (selectMode === 'lasso') {
      setLassoPoints((prev) => {
        const last = prev[prev.length - 1];
        if (!last || Math.hypot(x - last.x, y - last.y) >= 4) {
          return [...prev, { x, y }];
        }
        return prev;
      });
    }
  };

  const handleViewportMouseUp = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isDrawingSelectionRef.current || selectMode === 'none') return;
    isDrawingSelectionRef.current = false;
    const el = containerRef.current;
    const cam = cameraRef.current;
    if (!el || !cam) {
      setBoxSelect(null);
      setLassoPoints([]);
      return;
    }

    const w = el.clientWidth;
    const h = el.clientHeight;
    cam.updateMatrixWorld();
    const center = centerOffsetRef.current;
    const proj = new THREE.Vector3();
    const picked: number[] = [];

    if (selectMode === 'box' && boxSelect) {
      const minX = Math.min(boxSelect.x1, boxSelect.x2);
      const maxX = Math.max(boxSelect.x1, boxSelect.x2);
      const minY = Math.min(boxSelect.y1, boxSelect.y2);
      const maxY = Math.max(boxSelect.y1, boxSelect.y2);
      if (maxX - minX > 4 && maxY - minY > 4) {
        for (const a of atoms) {
          proj.set(a.x - center.x, a.y - center.y, a.z - center.z).project(cam);
          if (proj.z >= 1) continue;
          const sx = (proj.x * 0.5 + 0.5) * w;
          const sy = (-proj.y * 0.5 + 0.5) * h;
          if (sx >= minX && sx <= maxX && sy >= minY && sy <= maxY) {
            picked.push(a.index);
          }
        }
      }
    } else if (selectMode === 'lasso' && lassoPoints.length >= 3) {
      for (const a of atoms) {
        proj.set(a.x - center.x, a.y - center.y, a.z - center.z).project(cam);
        if (proj.z >= 1) continue;
        const sx = (proj.x * 0.5 + 0.5) * w;
        const sy = (-proj.y * 0.5 + 0.5) * h;
        if (pointInPolygon(sx, sy, lassoPoints)) {
          picked.push(a.index);
        }
      }
    }

    if (picked.length > 0) {
      if (e.shiftKey) {
        commitSelection((prev) => [...new Set([...prev, ...picked])]);
      } else if (e.altKey) {
        const rm = new Set(picked);
        commitSelection((prev) => prev.filter((id) => !rm.has(id)));
      } else {
        commitSelection(picked);
      }
    } else if (!e.shiftKey && !e.altKey && selectedIndices.length > 0) {
      commitSelection([]);
    }

    setBoxSelect(null);
    setLassoPoints([]);
  };

  const resetView = () => {
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    if (!cam || !ctrl) return;
    const center = centerOffsetRef.current;
    let maxR = 2.0;
    for (const a of atoms) {
      const d = Math.hypot(a.x - center.x, a.y - center.y, a.z - center.z);
      if (d > maxR) maxR = d;
    }
    cam.position.set(maxR * 2.0, maxR * 1.15, maxR * 2.5);
    ctrl.target.set(0, 0, 0);
    ctrl.update();
  };

  const exportSnapshot = (
    bgMode: PublicationBgMode = 'dark',
    scaleFactor = 1,
    includeColorbar = false,
    format: ExportFigureFormat = 'png-600'
  ) => {
    const renderer = rendererRef.current;
    const scene = sceneRef.current;
    const camera = cameraRef.current;
    const container = containerRef.current;
    if (!renderer || !scene || !camera || !container) return;

    const origW = Math.max(container.clientWidth, 320);
    const origH = Math.max(container.clientHeight, 260);
    const origPixelRatio = renderer.getPixelRatio();
    const origBg = scene.background;

    // Temporarily hide selection rings and reset selection emissive highlights so exported figure is 100% pure
    const hiddenObjects: THREE.Object3D[] = [];
    const restoredEmissives: { mat: THREE.MeshStandardMaterial; intensity: number }[] = [];
    scene.traverse((obj) => {
      if (obj.userData?.isSelectionRing && obj.visible) {
        obj.visible = false;
        hiddenObjects.push(obj);
      }
      if (obj instanceof THREE.Mesh && obj.userData?.atomIndex !== undefined) {
        const mat = obj.material as THREE.MeshStandardMaterial;
        if (mat && mat.emissiveIntensity > 0) {
          restoredEmissives.push({ mat, intensity: mat.emissiveIntensity });
          mat.emissiveIntensity = 0;
        }
      }
    });

    if (bgMode === 'transparent') {
      scene.background = null;
      renderer.setClearColor(0x000000, 0);
    } else if (bgMode === 'white') {
      scene.background = new THREE.Color('#ffffff');
      renderer.setClearColor(0xffffff, 1);
    } else {
      scene.background = new THREE.Color('#070b12');
      renderer.setClearColor(0x070b12, 1);
    }

    const effectiveScale = Math.max(1, Math.min(4, scaleFactor));
    renderer.setPixelRatio(effectiveScale);
    renderer.setSize(origW, origH, false);
    renderer.render(scene, camera);

    const hasMappedScale =
      includeColorbar &&
      (isosurface?.color_scale === 'bwr' || isosurface?.color_scale === 'bgr');

    const renderW = renderer.domElement.width;
    const renderH = renderer.domElement.height;
    const footerH = hasMappedScale ? Math.round(135 * effectiveScale) : 0;
    const outCanvas = document.createElement('canvas');
    outCanvas.width = renderW;
    outCanvas.height = renderH + footerH;
    const ctx = outCanvas.getContext('2d');
    if (ctx) {
      if (bgMode === 'white') {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, outCanvas.width, outCanvas.height);
      } else if (bgMode === 'dark') {
        ctx.fillStyle = '#070b12';
        ctx.fillRect(0, 0, outCanvas.width, outCanvas.height);
      }
      ctx.drawImage(renderer.domElement, 0, 0);
      if (hasMappedScale) {
        const barW = Math.round(renderW * 0.64);
        const barX = Math.round((renderW - barW) / 2);
        const barH = Math.round(22 * effectiveScale);
        const barY = renderH + Math.round((footerH - barH) / 2);
        const [minAu, maxAu] = isosurface?.color_range ??
          (isosurface?.color_scale === 'bwr' ? [-0.042, 0.028] : [-0.05, 0.05]);
        drawPublicationColorbar(ctx, {
          x: barX,
          y: barY,
          width: barW,
          barHeight: barH,
          minAu,
          maxAu,
          colorScale: isosurface?.color_scale === 'bwr' ? 'bwr' : 'bgr',
          secondaryUnit: espSecondaryUnit,
          darkText: bgMode !== 'dark',
          scaleFactor: effectiveScale,
        });
      }
    }

    // Restore interactive viewport seamlessly
    scene.background = origBg;
    renderer.setClearColor(0x070b12, 1);
    renderer.setPixelRatio(origPixelRatio);
    renderer.setSize(origW, origH, false);
    for (const obj of hiddenObjects) obj.visible = true;
    for (const item of restoredEmissives) item.mat.emissiveIntensity = item.intensity;
    renderer.render(scene, camera);

    const suffix =
      bgMode === 'transparent'
        ? `pub_${effectiveScale}x_transparent`
        : bgMode === 'white'
          ? `pub_${effectiveScale}x_white`
          : `view_${effectiveScale}x`;
    exportCanvasFigure(outCanvas, `wavecraft_3d_${suffix}`, format, bgMode === 'transparent');
  };

  const exportStandaloneColorbar = () => {
    const scaleType: 'bwr' | 'bgr' = isosurface?.color_scale === 'bgr' ? 'bgr' : 'bwr';
    const [minAu, maxAu] = isosurface?.color_range ??
      (scaleType === 'bwr' ? [-0.042, 0.028] : [-0.04, 0.02]);
    const url = renderStandaloneColorbarPng(minAu, maxAu, scaleType, espSecondaryUnit, pubBgMode);
    if (!url) return;
    const a = document.createElement('a');
    a.href = url;
    a.download = `wavecraft_${scaleType}_colorbar_kcal_${espSecondaryUnit.replace(/\./g, '')}.png`;
    a.click();
  };

  return (
    <div
      className={
        isMaximized
          ? 'fixed inset-0 z-50 bg-[#070b12] p-4 flex flex-col'
          : 'glass-panel rounded-2xl overflow-hidden flex flex-col'
      }
    >
      {/* Toolbar */}
      <div className="px-3.5 py-2.5 border-b border-slate-800/80 flex items-center justify-between gap-2 flex-wrap bg-slate-950/70">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-slate-200">{title}</span>
          <span className="text-[11px] font-mono px-2 py-0.5 rounded-md bg-slate-800 text-slate-400">
            {atoms.length} 原子 · {bonds.length} 键
          </span>
          {isosurface && (
            <span className="text-[11px] font-mono px-2 py-0.5 rounded-md bg-sky-500/15 text-sky-300 border border-sky-500/25">
              等值面 {(isosurface.positive.triangle_count + (isosurface.negative?.triangle_count || 0)).toLocaleString()} 三角面
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {/* Quick Camera Angles: Front (+Z), Side (+X), Top (+Y), Reset */}
          <div className="flex items-center bg-slate-900 border border-slate-800 rounded-lg p-0.5 text-[11px]">
            <Tooltip content="标准 XY 正视图（沿 +Z 轴正视共轭分子平面）" title="标准正视图">
              <button
                onClick={() => setCameraPreset('front')}
                className="px-2 py-0.5 rounded text-slate-300 hover:text-cyan-300 hover:bg-slate-800 transition cursor-pointer font-medium"
              >
                正视
              </button>
            </Tooltip>
            <Tooltip content="垂直于二聚体堆积平面，观察层间距与夹心层" title="90° 侧视角">
              <button
                onClick={() => setCameraPreset('side')}
                className="px-2 py-0.5 rounded text-slate-400 hover:text-cyan-300 hover:bg-slate-800 transition cursor-pointer"
              >
                侧视
              </button>
            </Tooltip>
            <Tooltip content="从上方俯瞰分子平面骨架" title="顶视图">
              <button
                onClick={() => setCameraPreset('top')}
                className="px-2 py-0.5 rounded text-slate-400 hover:text-cyan-300 hover:bg-slate-800 transition cursor-pointer"
              >
                顶视
              </button>
            </Tooltip>
            <Tooltip content="自适应重置三维视口居中与轴测投影" title="视口复位">
              <button
                onClick={() => setCameraPreset('fit')}
                className="px-2 py-0.5 rounded text-slate-400 hover:text-cyan-300 hover:bg-slate-800 transition cursor-pointer"
              >
                复位
              </button>
            </Tooltip>
          </div>

          {(['ball-stick', 'spacefill', 'wireframe', 'licorice'] as RenderStyle[]).map((s) => (
            <Tooltip
              key={s}
              content={`切换为${
                s === 'ball-stick'
                  ? '球棍模型 (Ball-Stick)'
                  : s === 'spacefill'
                    ? '范德华空间填充模型 (CPK)'
                    : s === 'licorice'
                      ? '甘草棒模型 (Licorice · 原子与键等粗平滑管道)'
                      : '纯线框模型 (Wireframe)'
              }`}
            >
              <button
                onClick={() => setStyle(s)}
                className={`px-2 py-1 rounded-lg text-[11px] font-medium transition cursor-pointer ${
                  style === s
                    ? 'bg-sky-500/20 text-sky-300 border border-sky-400/40'
                    : 'bg-slate-900 text-slate-400 border border-slate-800 hover:text-slate-200'
                }`}
              >
                {s === 'ball-stick'
                  ? '球棍'
                  : s === 'spacefill'
                    ? '空间填充'
                    : s === 'licorice'
                      ? '甘草棒'
                      : '线框'}
              </button>
            </Tooltip>
          ))}

          {charges && charges.length > 0 && (
            <Tooltip content="按原子电荷量为原子渲染色阶 (负电荷暖红，正电荷冷蓝)" title="原子电荷着色">
              <button
                onClick={() => setColorByCharge((v) => !v)}
                className={`px-2 py-1 rounded-lg text-[11px] font-medium transition cursor-pointer ${
                  colorByCharge
                    ? 'bg-rose-500/20 text-rose-200 border border-rose-400/40'
                    : 'bg-slate-900 text-slate-400 border border-slate-800'
                }`}
              >
                电荷着色
              </button>
            </Tooltip>
          )}

          {isosurface && (
            <>
              <Tooltip content="显示或隐藏 3D 空间等值面网格" title="等值面可见性">
                <button
                  onClick={() => setShowIso((v) => !v)}
                  className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] transition cursor-pointer ${
                    showIso
                      ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-400/40'
                      : 'bg-slate-900 text-slate-400 border border-slate-800'
                  }`}
                >
                  {showIso ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                  <span>等值面</span>
                </button>
              </Tooltip>

              <Tooltip content="以纯三角网格模式透视内部空间结构" title="等值面线框">
                <button
                  onClick={() => setIsoWireframe((v) => !v)}
                  className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] transition cursor-pointer ${
                    isoWireframe
                      ? 'bg-violet-500/20 text-violet-200 border border-violet-400/40'
                      : 'bg-slate-900 text-slate-400 border border-slate-800'
                  }`}
                >
                  <Layers className="w-3 h-3" />
                  <span>网格</span>
                </button>
              </Tooltip>
            </>
          )}

          {/* 独立 元素符号 按钮 (默认关闭) */}
          <Tooltip
            content={
              showSymbols
                ? '当前: 开启元素符号 (如 C, H, O, Cl) · 点击关闭'
                : '当前: 关闭元素符号 (默认关闭) · 点击开启'
            }
            title={`元素标签: ${showSymbols ? '开' : '关'}`}
          >
            <button
              onClick={() => setShowSymbols((v) => !v)}
              className={`flex items-center gap-1 px-2 py-1 rounded-lg border transition cursor-pointer text-xs ${
                showSymbols
                  ? 'bg-sky-500/20 border-sky-400/50 text-sky-200 shadow-[0_0_10px_rgba(56,189,248,0.25)]'
                  : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-300'
              }`}
            >
              <Tag className="w-3.5 h-3.5" />
              <span className="text-[10px] font-medium">元素</span>
            </button>
          </Tooltip>

          {/* 独立 原子序号 按钮 (默认关闭) */}
          <Tooltip
            content={
              showIndices
                ? '当前: 开启原子序号 (如 #1, #2, #5) · 点击关闭'
                : '当前: 关闭原子序号 (默认关闭) · 点击开启'
            }
            title={`原子序号: ${showIndices ? '开' : '关'}`}
          >
            <button
              onClick={() => setShowIndices((v) => !v)}
              className={`flex items-center gap-1 px-2 py-1 rounded-lg border transition cursor-pointer text-xs ${
                showIndices
                  ? 'bg-indigo-500/20 border-indigo-400/50 text-indigo-200 shadow-[0_0_10px_rgba(99,102,241,0.25)]'
                  : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-300'
              }`}
            >
              <Hash className="w-3.5 h-3.5" />
              <span className="text-[10px] font-medium">序号</span>
            </button>
          </Tooltip>

          {/* 仅在元素或序号开启时呈现显示范围切换 */}
          {(showSymbols || showIndices) && (
            <Tooltip
              content={
                labelScope === 'all'
                  ? '当前显示范围: 所有原子 · 点击切换为仅非氢原子'
                  : labelScope === 'heavy'
                    ? '当前显示范围: 仅非氢重原子 · 点击切换为仅选中原子'
                    : '当前显示范围: 仅选中原子 · 点击切换为所有原子'
              }
              title={`显示范围: ${
                labelScope === 'all' ? '全部' : labelScope === 'heavy' ? '非氢' : '仅选中'
              }`}
            >
              <button
                onClick={() => {
                  setLabelScope((prev) => {
                    if (prev === 'all') return 'heavy';
                    if (prev === 'heavy') return 'selected';
                    return 'all';
                  });
                }}
                className="flex items-center gap-1 px-2 py-1 rounded-lg border border-cyan-500/30 bg-cyan-950/40 text-cyan-300 transition cursor-pointer text-xs hover:border-cyan-400/60"
              >
                <span className="text-[10px] text-slate-400">范围:</span>
                <span className="text-[10px] font-medium">
                  {labelScope === 'all' ? '全部' : labelScope === 'heavy' ? '非氢' : '仅选中'}
                </span>
              </button>
            </Tooltip>
          )}

          <Tooltip
            content={
              showBondOrders
                ? '当前已开启自动单/双/三键与芳香键(1.5)渲染；点击切换为统一单键'
                : '当前为统一单键模式；点击开启单/双/三键与芳香键识别渲染'
            }
            title="单/双/三键显示"
          >
            <button
              onClick={() => setShowBondOrders((v) => !v)}
              className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium transition cursor-pointer ${
                showBondOrders
                  ? 'bg-sky-500/20 text-sky-200 border border-sky-400/40'
                  : 'bg-slate-900 text-slate-400 border border-slate-800 hover:text-slate-200'
              }`}
            >
              <span className="font-mono text-[10px]">≡</span>
              <span>{showBondOrders ? '单/双/三键' : '仅单键'}</span>
            </button>
          </Tooltip>

          {/* Always-visible 3D Canvas Background Color Selector (Presets + Professional Color Picker) */}
          <div className="flex items-center gap-1 bg-slate-900 border border-slate-800 rounded-lg px-1.5 py-0.5">
            <span className="text-[10px] text-slate-400 hidden md:inline">底色:</span>
            {(
              [
                ['#070b12', '深空暗底'],
                ['#ffffff', '纯白底'],
                ['#f1f5f9', '论文浅灰'],
              ] as const
            ).map(([hex, tip]) => (
              <button
                key={hex}
                type="button"
                onClick={() => updateCanvasBg(hex)}
                title={tip}
                className={`w-4 h-4 rounded-sm border cursor-pointer transition ${
                  canvasBg.toLowerCase() === hex
                    ? 'border-sky-400 ring-1 ring-sky-400 scale-110'
                    : 'border-slate-600 hover:border-slate-400'
                }`}
                style={{ backgroundColor: hex }}
              />
            ))}
            <Tooltip content="打开专业调色板自定义任意 3D 画布背景底色" title="自定义底色">
              <button
                type="button"
                onClick={() => setBgPickerOpen(true)}
                className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-200 cursor-pointer transition"
              >
                <Palette className="w-3 h-3 text-sky-400" />
                <span className="hidden xl:inline">调色板</span>
              </button>
            </Tooltip>
          </div>

          <Tooltip content="围绕分子质心轴平滑自动旋转" title="自动旋转">
            <button
              onClick={() => setAutoRotate((v) => !v)}
              className={`p-1.5 rounded-lg border transition cursor-pointer ${
                autoRotate
                  ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-300'
                  : 'bg-slate-900 border-slate-800 text-slate-400'
              }`}
            >
              <RotateCw className={`w-3.5 h-3.5 ${autoRotate ? 'animate-spin' : ''}`} />
            </button>
          </Tooltip>

          <Tooltip
            content={
              rotationMode === 'free'
                ? '当前: 360°自由立体翻转（支持上下连续翻转、零极点卡死、零视角反转）· 点击切换为水平锁定'
                : '当前: 水平锁定环绕（保持重力向上）· 点击切换为 360°自由翻转'
            }
            title="空间翻转模式"
          >
            <button
              onClick={() => setRotationMode((m) => (m === 'free' ? 'horizon' : 'free'))}
              className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium transition cursor-pointer ${
                rotationMode === 'free'
                  ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-400/40 shadow-sm'
                  : 'bg-slate-900 text-slate-400 border border-slate-800 hover:text-slate-200'
              }`}
            >
              <Compass className="w-3.5 h-3.5" />
              <span>{rotationMode === 'free' ? '360°自由翻转' : '水平锁定'}</span>
            </button>
          </Tooltip>

          <Tooltip
            content="切换左键拖拽行为：默认左键旋转/右键平移；开启「左键平移」后可直接左键拖移分子位置（适合触控板）"
            title="左键移动/平移"
            position="bottom"
          >
            <button
              onClick={() => setDragAction((a) => (a === 'rotate' ? 'pan' : 'rotate'))}
              className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium transition cursor-pointer ${
                dragAction === 'pan'
                  ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/40 shadow-sm'
                  : 'bg-slate-900 text-slate-400 border border-slate-800 hover:text-slate-200'
              }`}
            >
              <Move className="w-3.5 h-3.5" />
              <span>{dragAction === 'pan' ? '平移中' : '平移'}</span>
            </button>
          </Tooltip>

          {/* Quick height presets */}
          {!isMaximized && resizable && (
            <div className="hidden sm:flex items-center bg-slate-900 border border-slate-800 rounded-lg p-0.5 text-[10px] font-mono">
              <Tooltip content="视口高度 380px，紧凑型展示" title="紧凑尺寸" position="bottom">
                <button
                  onClick={() => setViewportHeight(380)}
                  className={`px-1.5 py-0.5 rounded transition cursor-pointer ${
                    viewportHeight <= 400 ? 'bg-sky-500/20 text-sky-300 font-bold' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  紧凑
                </button>
              </Tooltip>
              <Tooltip content="视口高度 540px，兼顾结构与参数" title="标准尺寸" position="bottom">
                <button
                  onClick={() => setViewportHeight(540)}
                  className={`px-1.5 py-0.5 rounded transition cursor-pointer ${
                    viewportHeight > 400 && viewportHeight <= 600 ? 'bg-sky-500/20 text-sky-300 font-bold' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  标准
                </button>
              </Tooltip>
              <Tooltip content="视口高度 760px，超大视界精细剖析" title="大屏巨幕" position="bottom">
                <button
                  onClick={() => setViewportHeight(760)}
                  className={`px-1.5 py-0.5 rounded transition cursor-pointer ${
                    viewportHeight > 600 ? 'bg-sky-500/20 text-sky-300 font-bold' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  巨幕
                </button>
              </Tooltip>
            </div>
          )}

          {/* Fullscreen / Maximize */}
          <Tooltip
            content={isMaximized ? "退出全屏视口模式" : "铺满全屏沉浸式观察分子 3D 几何构型与等值面"}
            title={isMaximized ? "退出全屏" : "全屏放大"}
            shortcut="F / Esc"
            position="bottom"
          >
            <button
              onClick={() => setIsMaximized((v) => !v)}
              className={`p-1.5 rounded-lg border transition cursor-pointer ${
                isMaximized
                  ? 'bg-amber-500/20 border-amber-400/40 text-amber-200'
                  : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-sky-300'
              }`}
            >
              {isMaximized ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            </button>
          </Tooltip>

          <Tooltip content="快捷导出当前 3D 视口高保真 PNG" title="快捷截图" position="bottom">
            <button
              onClick={() => exportSnapshot('dark', 2, false)}
              className="p-1.5 rounded-lg bg-slate-900 border border-slate-800 text-slate-400 hover:text-sky-300 transition cursor-pointer"
            >
              <Camera className="w-3.5 h-3.5" />
            </button>
          </Tooltip>

          <Tooltip
            content="导出 300-DPI 透明/纯白出版级论文插图，支持一键叠加双单位 BWR 色标 (kcal/mol & a.u./eV)"
            title="出版级科研出图"
            position="bottom"
          >
            <button
              onClick={() => setPubPanelOpen((v) => !v)}
              className={`px-2 py-1 rounded-lg border text-[11px] font-semibold flex items-center gap-1 transition cursor-pointer ${
                pubPanelOpen
                  ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200'
                  : 'bg-slate-900 border-slate-800 text-slate-300 hover:text-emerald-300 hover:border-emerald-500/40'
              }`}
            >
              <Download className="w-3 h-3" />
              <span>出版出图</span>
            </button>
          </Tooltip>
        </div>
      </div>

      {/* Viewport Canvas Container */}
      <div
        className="relative w-full bg-[#070b12] overflow-hidden select-none"
        style={{
          height: isMaximized ? 'calc(100vh - 80px)' : `${viewportHeight}px`,
        }}
      >
        <div
          ref={containerRef}
          onClick={handleCanvasClick}
          onContextMenu={(e) => e.preventDefault()}
          className={`w-full h-full ${
            selectMode !== 'none'
              ? 'cursor-crosshair'
              : dragAction === 'pan'
                ? 'cursor-move'
                : 'cursor-grab active:cursor-grabbing'
          }`}
        />

        {/* Dedicated interactive overlay during Box & Lasso mode to cleanly intercept drag events */}
        {selectMode !== 'none' && (
          <div
            className="absolute inset-0 z-20 cursor-crosshair"
            onMouseDown={handleViewportMouseDown}
            onMouseMove={handleViewportMouseMove}
            onMouseUp={handleViewportMouseUp}
          />
        )}

        {/* Box & Lasso Selection Live Overlay */}
        {(boxSelect || lassoPoints.length > 0) && (
          <svg className="pointer-events-none absolute inset-0 w-full h-full z-20">
            {boxSelect && (
              <rect
                x={Math.min(boxSelect.x1, boxSelect.x2)}
                y={Math.min(boxSelect.y1, boxSelect.y2)}
                width={Math.abs(boxSelect.x2 - boxSelect.x1)}
                height={Math.abs(boxSelect.y2 - boxSelect.y1)}
                fill="rgba(56, 189, 248, 0.14)"
                stroke="#38bdf8"
                strokeWidth="1.5"
                strokeDasharray="5 3"
                rx="4"
              />
            )}
            {lassoPoints.length > 1 && (
              <polygon
                points={lassoPoints.map((p) => `${p.x},${p.y}`).join(' ')}
                fill="rgba(168, 85, 247, 0.16)"
                stroke="#c084fc"
                strokeWidth="1.75"
                strokeDasharray="5 3"
              />
            )}
          </svg>
        )}

        {/* Top-Left Floating Interaction Mode & 3D Navigation Dock (Always Visible) */}
        {atoms.length > 0 && (
          <div className="absolute top-3 left-3 z-30 pointer-events-auto flex flex-col gap-1.5">
            {/* Mode Switcher: Rotate / Pan / Box Select / Lasso Select */}
            <div className="flex items-center gap-0.5 bg-[#0a101e] border border-slate-700/90 rounded-xl p-1 shadow-xl text-xs">
              <Tooltip content="左键旋转分子；按住 Ctrl/Shift 点击原子可多选" title="浏览/旋转" position="bottom">
                <button
                  onClick={() => {
                    setSelectMode('none');
                    setDragAction('rotate');
                  }}
                  className={`flex items-center gap-1 px-2 py-1 rounded-lg transition cursor-pointer ${
                    selectMode === 'none' && dragAction === 'rotate'
                      ? 'bg-sky-500/25 text-sky-200 border border-sky-400/40 font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <MousePointer2 className="w-3 h-3" />
                  <span>旋转</span>
                </button>
              </Tooltip>

              <Tooltip content="左键直接平移分子位置（也可直接用右侧方向键微调）" title="平移模式" position="bottom">
                <button
                  onClick={() => {
                    setSelectMode('none');
                    setDragAction('pan');
                  }}
                  className={`flex items-center gap-1 px-2 py-1 rounded-lg transition cursor-pointer ${
                    selectMode === 'none' && dragAction === 'pan'
                      ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-400/40 font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Move className="w-3 h-3" />
                  <span>平移</span>
                </button>
              </Tooltip>

              <Tooltip content="左键拖拽拉出矩形框批量选中原子（按住 Shift 加选，Alt 减选）" title="矩形框选" position="bottom">
                <button
                  onClick={() => setSelectMode((m) => (m === 'box' ? 'none' : 'box'))}
                  className={`flex items-center gap-1 px-2 py-1 rounded-lg transition cursor-pointer ${
                    selectMode === 'box'
                      ? 'bg-cyan-500/25 text-cyan-200 border border-cyan-400/40 font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Scan className="w-3 h-3" />
                  <span>框选</span>
                </button>
              </Tooltip>

              <Tooltip content="左键自由手绘闭合套索，精准选中不规则分子片段（支持 Shift 加选 / Alt 减选）" title="套索多选" position="bottom">
                <button
                  onClick={() => setSelectMode((m) => (m === 'lasso' ? 'none' : 'lasso'))}
                  className={`flex items-center gap-1 px-2 py-1 rounded-lg transition cursor-pointer ${
                    selectMode === 'lasso'
                      ? 'bg-violet-500/25 text-violet-200 border border-violet-400/40 font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <PenTool className="w-3 h-3" />
                  <span>套索</span>
                </button>
              </Tooltip>
            </div>

            {/* Dedicated On-Screen Move / Center / Zoom Bar */}
            <div className="inline-flex self-start items-center gap-1 bg-[#0a101e] border border-slate-700/90 rounded-xl p-1 shadow-xl">
              <Tooltip content="向左移动" position="bottom">
                <button
                  onClick={() => nudgePan(1, 0)}
                  className="p-1 rounded-lg bg-slate-900/90 hover:bg-slate-800 text-slate-300 hover:text-sky-300 transition cursor-pointer"
                >
                  <ArrowLeft className="w-3 h-3" />
                </button>
              </Tooltip>
              <Tooltip content="向上移动" position="bottom">
                <button
                  onClick={() => nudgePan(0, -1)}
                  className="p-1 rounded-lg bg-slate-900/90 hover:bg-slate-800 text-slate-300 hover:text-sky-300 transition cursor-pointer"
                >
                  <ArrowUp className="w-3 h-3" />
                </button>
              </Tooltip>
              <Tooltip content="向下移动" position="bottom">
                <button
                  onClick={() => nudgePan(0, 1)}
                  className="p-1 rounded-lg bg-slate-900/90 hover:bg-slate-800 text-slate-300 hover:text-sky-300 transition cursor-pointer"
                >
                  <ArrowDown className="w-3 h-3" />
                </button>
              </Tooltip>
              <Tooltip content="向右移动" position="bottom">
                <button
                  onClick={() => nudgePan(-1, 0)}
                  className="p-1 rounded-lg bg-slate-900/90 hover:bg-slate-800 text-slate-300 hover:text-sky-300 transition cursor-pointer"
                >
                  <ArrowRight className="w-3 h-3" />
                </button>
              </Tooltip>

              <div className="w-px h-4 bg-slate-800 mx-0.5" />

              <Tooltip content="把旋转中心归位到分子质心（解决平移后旋转偏心）" title="中心归位" position="bottom">
                <button
                  onClick={recenterOrigin}
                  className="p-1 rounded-lg bg-sky-500/20 hover:bg-sky-500/35 text-sky-300 border border-sky-400/30 transition cursor-pointer"
                >
                  <Crosshair className="w-3 h-3" />
                </button>
              </Tooltip>
              <Tooltip content="放大分子" position="bottom">
                <button
                  onClick={() => nudgeZoom(0.84)}
                  className="p-1 rounded-lg bg-slate-900/90 hover:bg-slate-800 text-slate-300 hover:text-sky-300 transition cursor-pointer"
                >
                  <ZoomIn className="w-3 h-3" />
                </button>
              </Tooltip>
              <Tooltip content="缩小分子" position="bottom">
                <button
                  onClick={() => nudgeZoom(1.18)}
                  className="p-1 rounded-lg bg-slate-900/90 hover:bg-slate-800 text-slate-300 hover:text-sky-300 transition cursor-pointer"
                >
                  <ZoomOut className="w-3 h-3" />
                </button>
              </Tooltip>
            </div>
          </div>
        )}

        {/* Synchronized Table Highlight HUD Banner */}
        {highlightLabel && highlightedAtoms && highlightedAtoms.length >= 1 && (
          <div className="absolute bottom-12 left-3 z-30 pointer-events-none bg-[#0a101e]/95 border border-amber-400/60 text-amber-200 px-3 py-1.5 rounded-xl shadow-xl text-xs font-mono flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
            <span>{highlightLabel}</span>
          </div>
        )}

        {/* Floating Scientific BGR Colorbar (for mapped NCI / IGMH — defaults to VMD IGM_inter.vmd [-0.05, +0.05] BGR) */}
        {isosurface?.color_scale === 'bgr' && !pubPanelOpen && (() => {
          const activeMin = customColorScale?.min ?? isosurface.color_range?.[0] ?? -0.05;
          const activeMax = customColorScale?.max ?? isosurface.color_range?.[1] ?? 0.05;
          const activeLow = customColorScale?.low ?? '#0000ff';
          const activeMid = customColorScale?.mid ?? '#00ff00';
          const activeHigh = customColorScale?.high ?? '#ff0000';
          const midVal = (activeMin + activeMax) * 0.5;
          const isVmdPreset =
            Math.abs(activeMin + 0.05) < 1e-6 &&
            Math.abs(activeMax - 0.05) < 1e-6 &&
            activeLow.toLowerCase() === '#0000ff' &&
            activeMid.toLowerCase() === '#00ff00' &&
            activeHigh.toLowerCase() === '#ff0000';
          const isClassicPreset =
            Math.abs(activeMin + 0.04) < 1e-6 &&
            Math.abs(activeMax - 0.02) < 1e-6 &&
            activeLow.toLowerCase() === '#0d40f2' &&
            activeMid.toLowerCase() === '#0dd926' &&
            activeHigh.toLowerCase() === '#f21f1f';
          const presetActiveCls =
            'px-1.5 py-0.5 rounded bg-sky-500/20 border border-sky-400/60 text-sky-100 font-semibold cursor-pointer';
          const presetIdleCls =
            'px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300 hover:text-white cursor-pointer';
          return (
            <div className="absolute top-3 right-3 z-20 pointer-events-auto bg-[#0a101e]/96 border border-slate-700/85 rounded-xl p-2.5 shadow-xl flex flex-col gap-1.5 w-56">
              <div className="flex items-center justify-between text-[11px] font-semibold text-slate-100">
                <span>sign(λ₂)ρ 映射色阶</span>
                <div className="flex items-center gap-1.5">
                  <span className="font-mono text-cyan-300 text-[10px]">a.u.</span>
                  {onColorScaleChange && (
                    <button
                      type="button"
                      onClick={() => setBgrEditOpen((v) => !v)}
                      title="自定义色阶范围与停靠颜色 (支持专业调色板)"
                      className={`p-0.5 rounded border text-[10px] flex items-center gap-0.5 cursor-pointer transition ${
                        bgrEditOpen
                          ? 'bg-sky-500/25 border-sky-400/50 text-sky-200'
                          : 'bg-slate-900 border-slate-700 text-slate-300 hover:text-white'
                      }`}
                    >
                      <Palette className="w-3 h-3" />
                      <span>调色</span>
                    </button>
                  )}
                </div>
              </div>
              <div
                className="h-3 rounded-full w-full border border-slate-700/60 shadow-inner"
                style={{
                  background: `linear-gradient(to right, ${activeLow} 0%, ${activeMid} 50%, ${activeHigh} 100%)`,
                }}
              />
              <div className="flex justify-between text-[10px] font-mono text-slate-300">
                <span style={{ color: activeLow === '#0000ff' ? '#60a5fa' : activeLow }}>
                  &le; {activeMin.toFixed(2)}
                </span>
                <span style={{ color: activeMid === '#00ff00' ? '#4ade80' : activeMid }}>
                  {midVal.toFixed(2)}
                </span>
                <span style={{ color: activeHigh === '#ff0000' ? '#f87171' : activeHigh }}>
                  &ge; {activeMax >= 0 ? `+${activeMax.toFixed(2)}` : activeMax.toFixed(2)}
                </span>
              </div>
              <div className="flex justify-between text-[10px] text-slate-300 leading-tight pt-0.5 border-t border-slate-800">
                <span className="text-blue-300">强吸引</span>
                <span className="text-emerald-300">范德华/π-π</span>
                <span className="text-rose-300">位阻排斥</span>
              </div>

              {bgrEditOpen && onColorScaleChange && (
                <div className="mt-1 pt-2 border-t border-slate-800 space-y-2 text-[10px]">
                  <div className="flex flex-wrap gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        const cfg = { min: -0.05, max: 0.05, low: '#0000ff', mid: '#00ff00', high: '#ff0000' };
                        setBgrDraft(cfg);
                        onColorScaleChange(cfg);
                      }}
                      className={`${isVmdPreset ? presetActiveCls : presetIdleCls} transition`}
                    >
                      VMD默认 (-0.05~+0.05)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const cfg = { min: -0.04, max: 0.02, low: '#0d40f2', mid: '#0dd926', high: '#f21f1f' };
                        setBgrDraft(cfg);
                        onColorScaleChange(cfg);
                      }}
                      className={`${isClassicPreset ? presetActiveCls : presetIdleCls} transition`}
                    >
                      经典 (-0.04~+0.02)
                    </button>
                    {!isVmdPreset && !isClassicPreset && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-400/40 text-amber-200">
                        自定义
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <label className="flex flex-col gap-0.5 text-slate-400">
                      <span>下限 (a.u.)</span>
                      <input
                        type="number"
                        step="0.005"
                        value={bgrDraft.min}
                        onChange={(e) => setBgrDraft((d) => ({ ...d, min: Number(e.target.value) }))}
                        className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 font-mono text-slate-100"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5 text-slate-400">
                      <span>上限 (a.u.)</span>
                      <input
                        type="number"
                        step="0.005"
                        value={bgrDraft.max}
                        onChange={(e) => setBgrDraft((d) => ({ ...d, max: Number(e.target.value) }))}
                        className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 font-mono text-slate-100"
                      />
                    </label>
                  </div>
                  <div className="flex items-center justify-between gap-1">
                    <ColorSwatchButton
                      value={bgrDraft.low}
                      onChange={(low) => setBgrDraft((d) => ({ ...d, low }))}
                      title="选择色阶下限颜色 (吸引)"
                      label="低"
                      className="flex-1 justify-center py-0.5 px-1"
                    />
                    <ColorSwatchButton
                      value={bgrDraft.mid}
                      onChange={(mid) => setBgrDraft((d) => ({ ...d, mid }))}
                      title="选择色阶中值颜色 (范德华)"
                      label="中"
                      className="flex-1 justify-center py-0.5 px-1"
                    />
                    <ColorSwatchButton
                      value={bgrDraft.high}
                      onChange={(high) => setBgrDraft((d) => ({ ...d, high }))}
                      title="选择色阶上限颜色 (排斥)"
                      label="高"
                      className="flex-1 justify-center py-0.5 px-1"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      if (bgrDraft.max > bgrDraft.min) {
                        onColorScaleChange(bgrDraft);
                      }
                    }}
                    className="w-full py-1 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold cursor-pointer transition"
                  >
                    应用自定义色阶
                  </button>
                </div>
              )}
            </div>
          );
        })()}

        {/* Publication-Grade High-DPI Export Popover */}
        {pubPanelOpen && (
          <div className="absolute top-3 right-3 z-30 pointer-events-auto w-72 max-w-[calc(100%-1.5rem)] bg-[#0a101e] border border-emerald-500/50 rounded-2xl p-3.5 shadow-2xl space-y-2.5 text-xs">
            <div className="flex items-center justify-between border-b border-slate-800 pb-2">
              <span className="font-bold text-emerald-300">出版级高 DPI 论文出图</span>
              <button
                onClick={() => setPubPanelOpen(false)}
                className="text-slate-400 hover:text-slate-200 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="space-y-1">
              <div className="text-[10px] text-slate-400">画布背景</div>
              <div className="grid grid-cols-3 gap-1">
                {(
                  [
                    ['transparent', '透明背景'],
                    ['white', '纯白底'],
                    ['dark', '暗黑底'],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    onClick={() => setPubBgMode(mode)}
                    className={`px-2 py-1 rounded-lg text-[11px] border cursor-pointer transition ${
                      pubBgMode === mode
                        ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200 font-semibold'
                        : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] text-slate-400">超采样分辨率</span>
              <div className="flex gap-1">
                {[2, 3, 4].map((s) => (
                  <button
                    key={s}
                    onClick={() => setPubScale(s)}
                    className={`px-2 py-0.5 rounded-md font-mono text-[10px] border cursor-pointer ${
                      pubScale === s
                        ? 'bg-sky-500/20 border-sky-400/50 text-sky-200 font-bold'
                        : 'bg-slate-900 border-slate-800 text-slate-400'
                    }`}
                  >
                    {s}× {s === 3 ? '(300 DPI)' : ''}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={pubIncludeColorbar}
                  onChange={(e) => setPubIncludeColorbar(e.target.checked)}
                  className="accent-emerald-400"
                />
                <span>叠加双单位色标</span>
              </label>
              <div className="flex items-center gap-1 text-[10px] font-mono">
                <span className="text-slate-500">kcal +</span>
                {(['a.u.', 'eV'] as const).map((u) => (
                  <button
                    key={u}
                    onClick={() => setEspSecondaryUnit(u)}
                    className={`px-1.5 py-0.5 rounded border cursor-pointer ${
                      espSecondaryUnit === u
                        ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-200'
                        : 'bg-slate-900 border-slate-800 text-slate-400'
                    }`}
                  >
                    {u}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-1 gap-1.5 pt-1">
              <button
                onClick={() => {
                  exportSnapshot(pubBgMode, pubScale, pubIncludeColorbar, pubScale >= 4 ? 'png-600' : 'png-300');
                  setPubPanelOpen(false);
                }}
                className="w-full py-1.5 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-500 hover:from-emerald-400 hover:to-cyan-400 text-slate-950 font-bold text-xs cursor-pointer"
              >
                导出出版级 PNG ({pubScale}×)
              </button>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  onClick={() => {
                    exportSnapshot(pubBgMode, Math.max(3, pubScale), pubIncludeColorbar, 'tiff-600');
                    setPubPanelOpen(false);
                  }}
                  className="py-1 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-amber-200 text-[11px] font-semibold cursor-pointer"
                >
                  TIFF (600 DPI)
                </button>
                <button
                  onClick={() => {
                    exportSnapshot(pubBgMode, Math.max(3, pubScale), pubIncludeColorbar, 'pdf');
                    setPubPanelOpen(false);
                  }}
                  className="py-1 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-sky-200 text-[11px] font-semibold cursor-pointer"
                >
                  PDF (ACS 6.5in)
                </button>
              </div>
              <button
                onClick={exportStandaloneColorbar}
                className="w-full py-1 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 text-[11px] cursor-pointer"
              >
                单独导出统一双单位 BWR 色标 PNG
              </button>
            </div>
          </div>
        )}

        {/* Floating Scientific Dual-Unit BWR Colorbar (for ESP) */}
        {isosurface?.color_scale === 'bwr' && !pubPanelOpen && (() => {
          const [minAu, maxAu] = isosurface.color_range ?? [-0.042, 0.028];
          const midAu = 0.5 * (minAu + maxAu);
          const secVal = (v: number) =>
            espSecondaryUnit === 'eV' ? formatSigned(auToEv(v), 2) : formatSigned(v, 3);
          return (
            <div className="absolute top-3 right-3 pointer-events-auto bg-[#0a101e]/96 border border-slate-700/85 rounded-xl p-2.5 shadow-xl flex flex-col gap-1.5 w-60">
              <div className="flex items-center justify-between text-[11px] font-semibold text-slate-100">
                <span>ESP 静电势双单位 BWR</span>
                <button
                  onClick={() =>
                    setEspSecondaryUnit((u) => (u === 'a.u.' ? 'eV' : 'a.u.'))
                  }
                  className="font-mono text-cyan-300 text-[10px] px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 hover:border-cyan-400 cursor-pointer"
                  title="点击切换副单位: a.u. / eV"
                >
                  kcal/mol · {espSecondaryUnit}
                </button>
              </div>
              {/* Primary ticks: kcal/mol */}
              <div className="flex justify-between text-[10px] font-mono text-slate-100">
                <span className="text-blue-300">{formatSigned(auToKcal(minAu), 1)}</span>
                <span className="text-slate-100">{formatSigned(auToKcal(midAu), 1)}</span>
                <span className="text-rose-300">{formatSigned(auToKcal(maxAu), 1)}</span>
              </div>
              <div
                className="h-3 rounded-full w-full border border-slate-700/60 shadow-inner"
                style={{
                  background:
                    'linear-gradient(to right, #1a1aff 0%, #ffffff 50%, #ff1a1a 100%)',
                }}
              />
              {/* Secondary ticks: a.u. or eV */}
              <div className="flex justify-between text-[10px] font-mono text-slate-300">
                <span className="text-blue-300">{secVal(minAu)}</span>
                <span className="text-slate-200">{secVal(midAu)}</span>
                <span className="text-rose-300">{secVal(maxAu)}</span>
              </div>
              <div className="flex justify-between items-center text-[10px] text-slate-300 pt-0.5 border-t border-slate-800">
                <span className="text-blue-300">富电子 (−)</span>
                <button
                  onClick={exportStandaloneColorbar}
                  className="text-emerald-300 hover:underline cursor-pointer"
                >
                  导出色标
                </button>
                <span className="text-rose-300">缺电子 (+)</span>
              </div>
            </div>
          );
        })()}

        {/* Floating BWR Planarity Deviation Colorbar (VMD MPP.vmd style) */}
        {atomDeviations && atomDeviations.length > 0 && isosurface?.color_scale !== 'bwr' && !pubPanelOpen && (() => {
          const effP = planarityStyle || DEFAULT_PLANARITY_VISUAL;
          const autoMax = Math.max(0.5, ...atomDeviations.map((d) => Math.abs(d.deviation_angstrom)));
          const lim = effP.autoLimit ? autoMax : Math.max(0.05, effP.limitAngstrom);
          return (
            <div className="absolute top-3 right-3 pointer-events-auto bg-[#0a101e]/94 border border-slate-700/85 rounded-xl p-2.5 shadow-xl flex flex-col gap-1.5 w-52">
              <div className="flex items-center justify-between text-[11px] font-semibold text-slate-100">
                <span>MPP 平面偏离 d_s</span>
                <span className="font-mono text-cyan-300 text-[10px]">Å (BWR)</span>
              </div>
              <div className="flex justify-between text-[10px] font-mono">
                <span className="text-blue-300">-{lim.toFixed(2)}</span>
                <span className="text-slate-100">0.00</span>
                <span className="text-rose-300">+{lim.toFixed(2)}</span>
              </div>
              <div
                className="h-2.5 rounded-full w-full border border-slate-700/60"
                style={{
                  background: 'linear-gradient(to right, #1f1fff 0%, #ffffff 50%, #ff1f1f 100%)',
                }}
              />
              {effP.overflowBlack && (
                <div className="text-[10px] text-slate-400 text-center">
                  |d_s| &gt; {lim.toFixed(2)} Å 以深色溢出显示
                </div>
              )}
            </div>
          );
        })()}

        {/* Empty State */}
        {atoms.length === 0 && (
          <div className="absolute inset-0 flex flex-col items-center justify-center text-slate-500 pointer-events-none">
            <p className="text-sm font-medium">暂无三维分子结构</p>
            <p className="text-xs mt-1">请在顶部加载波函数或分子坐标文件</p>
          </div>
        )}

        {/* Bottom HUD: Measurement + Multi-Selection Range & Fragment Binding */}
        <div className="absolute bottom-2.5 left-3 right-3 flex items-center justify-between gap-2 pointer-events-none flex-wrap">
          <div className="pointer-events-auto flex items-center gap-2 flex-wrap px-3 py-1.5 rounded-xl bg-[#0a101e] border border-slate-700/90 text-xs text-slate-200 shadow-lg">
            <Ruler className="w-3.5 h-3.5 text-sky-400 shrink-0" />
            <span className="font-mono">
              {selectedIndices.length > 4
                ? `已选 ${selectedIndices.length} 个原子 · 范围: ${selectionRangeExpr}`
                : measurementText}
            </span>
            {selectedIndices.length > 0 && (
              <>
                <Tooltip content={`复制 Multiwfn 原子序号范围: ${selectionRangeExpr}`} position="top">
                  <button
                    onClick={() => {
                      navigator.clipboard.writeText(selectionRangeExpr);
                      setCopiedRange(true);
                      setTimeout(() => setCopiedRange(false), 1800);
                    }}
                    className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-cyan-300 font-mono text-[10px] transition cursor-pointer"
                  >
                    {copiedRange ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedRange ? '已复制' : selectionRangeExpr}</span>
                  </button>
                </Tooltip>

                {onSelectFragmentAtoms && (
                  <Tooltip content="直接将当前选中的原子范围填入弱相互作用「片段1」输入框" title="联动分析" position="top">
                    <button
                      onClick={() => onSelectFragmentAtoms(selectionRangeExpr)}
                      className="px-2 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/35 text-emerald-300 border border-emerald-400/35 text-[10px] font-semibold transition cursor-pointer"
                    >
                      设为片段1
                    </button>
                  </Tooltip>
                )}

                <Tooltip content="反选当前分子中未选中的其余原子" position="top">
                  <button
                    onClick={() => {
                      const sel = new Set(selectedIndices);
                      commitSelection(atoms.filter((a) => !sel.has(a.index)).map((a) => a.index));
                    }}
                    className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px] transition cursor-pointer"
                  >
                    反选
                  </button>
                </Tooltip>

                <button
                  onClick={() => commitSelection([])}
                  className="flex items-center gap-0.5 text-slate-400 hover:text-rose-300 text-[10px] cursor-pointer"
                >
                  <X className="w-3 h-3" />
                  <span>清除</span>
                </button>
              </>
            )}
            {(undoStackRef.current.length > 0 || redoStackRef.current.length > 0 || historyVersion > 0) && (
              <div className="flex items-center gap-0.5 pl-1 border-l border-slate-800">
                <Tooltip content="撤销上一步选择" shortcut="Ctrl+Z" position="top">
                  <button
                    disabled={undoStackRef.current.length === 0}
                    onClick={undoSelection}
                    className="p-0.5 rounded text-slate-400 hover:text-sky-300 disabled:opacity-30 cursor-pointer disabled:cursor-default"
                  >
                    <Undo2 className="w-3 h-3" />
                  </button>
                </Tooltip>
                <Tooltip content="重做选择" shortcut="Ctrl+Y" position="top">
                  <button
                    disabled={redoStackRef.current.length === 0}
                    onClick={redoSelection}
                    className="p-0.5 rounded text-slate-400 hover:text-sky-300 disabled:opacity-30 cursor-pointer disabled:cursor-default"
                  >
                    <Redo2 className="w-3 h-3" />
                  </button>
                </Tooltip>
              </div>
            )}
          </div>

          {isosurface && onIsoOpacityChange && (
            <div className="pointer-events-auto flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#0a101e] border border-slate-700/90 text-xs text-slate-200 shadow-lg flex-wrap">
              <button
                type="button"
                onClick={() => setAntiClip((v) => !v)}
                className={`px-2 py-0.5 rounded-lg border text-[11px] font-semibold cursor-pointer transition ${
                  antiClip
                    ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200'
                    : 'bg-slate-900 border-slate-700 text-slate-400'
                }`}
                title="限制相机最小缩放距离，防止缩进等值面内部引发穿透/截断"
              >
                {antiClip ? '防穿透锁定' : '自由穿行'}
              </button>
              <button
                type="button"
                onClick={() => onIsoOpacityChange(isoOpacity >= 0.99 ? 0.68 : 1.0)}
                className={`px-2 py-0.5 rounded-lg border text-[11px] font-semibold cursor-pointer transition ${
                  isoOpacity >= 0.99
                    ? 'bg-sky-500/25 border-sky-400/60 text-sky-100'
                    : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-sky-400'
                }`}
                title="100% 实心表面不透底；<100% 采用前表面深度预写半透明壳层，背面的轨道/碎片不会穿透前景"
              >
                {isoOpacity >= 0.99 ? '实心表面' : '半透壳层'}
              </button>
              <span>透明度</span>
              <input
                type="range"
                min={0.15}
                max={1.0}
                step={0.05}
                value={isoOpacity}
                onChange={(e) => onIsoOpacityChange(parseFloat(e.target.value))}
                className="w-20 accent-sky-400 cursor-pointer"
              />
              <span className="font-mono w-9 text-right">{Math.round(isoOpacity * 100)}%</span>
            </div>
          )}
        </div>
      </div>

      {/* Draggable Height Resize Handle */}
      {resizable && !isMaximized && (
        <div
          onMouseDown={startDragHeight}
          className={`w-full h-3 bg-slate-900/90 hover:bg-sky-500/30 border-t border-slate-800 flex items-center justify-center cursor-row-resize transition select-none group ${
            isDraggingHeight ? 'bg-sky-500/40' : ''
          }`}
          title="上下拖拽动态调整视口高度"
        >
          <div className="flex items-center gap-1.5 text-slate-500 group-hover:text-sky-300 transition-colors">
            <GripHorizontal className="w-3.5 h-3.5" />
            <span className="text-[10px] font-mono opacity-0 group-hover:opacity-100 transition-opacity">
              {viewportHeight}px (拖拽自由伸缩)
            </span>
          </div>
        </div>
      )}
      <ColorPickerDialog
        open={bgPickerOpen}
        value={canvasBg}
        title="自定义 3D 画布背景底色 / Select 3D Background Color"
        onConfirm={(hex) => {
          updateCanvasBg(hex);
          setBgPickerOpen(false);
        }}
        onCancel={() => setBgPickerOpen(false)}
      />
    </div>
  );
};
