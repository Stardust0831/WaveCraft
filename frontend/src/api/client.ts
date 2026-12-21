import { decodeDualIsosurfaceBinary } from '../utils/isosurfaceBinary';
import type {
  AromaticityResult,
  BondOrderEntry,
  CdftAtomEntry,
  ChargeEntry,
  CriticalPoint,
  DosCurve,
  DualIsosurfaceResult,
  EspSurfaceResult,
  ExampleFileInfo,
  FuzzyResult,
  HealthInfo,
  LinePoint,
  MenuCategory,
  MoleculeInspection,
  MultipoleResult,
  NciPoint,
  OrbitalCompositionEntry,
  OrbitalInfo,
  PlanarityResult,
  RealspaceFunctionDef,
  Slice2DData,
  SpectrumCurve,
  TaskRecord,
  WaveCraftConfig,
  BatchWorkflowRow,
  MultiwfnAutodetectResult,
  CliBridgeTestResult,
} from '../types/quantum';

const BASE = '/api';
let cachedSessionToken: string | null = null;
let pendingSessionPromise: Promise<string> | null = null;

async function ensureSessionToken(forceRefresh = false): Promise<string> {
  if (cachedSessionToken && !forceRefresh) {
    return cachedSessionToken;
  }
  if (!pendingSessionPromise || forceRefresh) {
    pendingSessionPromise = fetch(`${BASE}/session`, { cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) return '';
        const data = await res.json();
        const tok = typeof data?.token === 'string' ? data.token : '';
        cachedSessionToken = tok;
        return tok;
      })
      .catch(() => '')
      .finally(() => {
        pendingSessionPromise = null;
      });
  }
  return pendingSessionPromise;
}

async function safeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch (err) {
    if (init?.signal?.aborted) throw err;
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `无法连接 WaveCraft 本地引擎 (${detail || '网络中断'})：请确认 WaveCraft 后台服务仍在运行、端口未变更，若刚重启服务请刷新页面后重试。`
    );
  }
}

async function sessionFetch(url: string, init?: RequestInit): Promise<Response> {
  const isPublic = url === '/health' || url === '/session';
  const token = isPublic ? '' : await ensureSessionToken();
  const buildHeaders = (tok: string): HeadersInit => ({
    'Content-Type': 'application/json',
    ...(tok ? { 'X-WaveCraft-Token': tok } : {}),
    ...(init?.headers || {}),
  });

  let res = await safeFetch(`${BASE}${url}`, {
    ...init,
    headers: buildHeaders(token),
  });
  if (res.status === 401 && !isPublic) {
    const refreshed = await ensureSessionToken(true);
    if (refreshed) {
      res = await safeFetch(`${BASE}${url}`, {
        ...init,
        headers: buildHeaders(refreshed),
      });
    }
  }
  return res;
}

async function reqJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await sessionFetch(url, init);
  const text = await res.text();
  let data: Record<string, unknown>;
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    throw new Error(text || `HTTP ${res.status}`);
  }
  if (!res.ok) {
    const errMsg = typeof data?.error === 'string' ? data.error : '';
    throw new Error(errMsg || `请求失败 (${res.status})`);
  }
  return data as T;
}

export const api = {
  health: () => reqJson<HealthInfo>('/health'),
  getConfig: () => reqJson<WaveCraftConfig>('/config'),
  updateConfig: (cfg: WaveCraftConfig) =>
    reqJson<WaveCraftConfig>('/config', { method: 'POST', body: JSON.stringify(cfg) }),
  autodetectMultiwfn: (params?: { apply?: boolean; dir?: string }) =>
    reqJson<MultiwfnAutodetectResult>('/multiwfn/autodetect', {
      method: 'POST',
      body: JSON.stringify(params || {}),
    }),
  listExamples: () => reqJson<ExampleFileInfo[]>('/examples'),
  getMenuCatalog: () =>
    reqJson<{ categories: MenuCategory[]; realspace_functions: RealspaceFunctionDef[] }>(
      '/menu-catalog'
    ),
  listTasks: () => reqJson<TaskRecord[]>('/tasks'),
  clearTasks: () => reqJson<{ cleared: boolean }>('/tasks', { method: 'DELETE' }),

  uploadFile: async (file: File): Promise<{ file_path: string; file_name: string; size_bytes: number }> => {
    const form = new FormData();
    form.append('file', file);
    try {
      let token = await ensureSessionToken();
      let res = await fetch(`${BASE}/upload`, {
        method: 'POST',
        headers: token ? { 'X-WaveCraft-Token': token } : undefined,
        body: form,
      });
      if (res.status === 401) {
        token = await ensureSessionToken(true);
        res = await fetch(`${BASE}/upload`, {
          method: 'POST',
          headers: token ? { 'X-WaveCraft-Token': token } : undefined,
          body: form,
        });
      }
      const text = await res.text();
      let data: Record<string, unknown>;
      try {
        data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        throw new Error(`上传失败: HTTP ${res.status}`);
      }
      if (!res.ok) {
        const errMsg = typeof data?.error === 'string' ? data.error : '';
        throw new Error(errMsg || `上传失败 (${res.status})`);
      }
      return data as { file_path: string; file_name: string; size_bytes: number };
    } catch (err: unknown) {
      if (
        err instanceof TypeError &&
        (err.message?.includes('fetch') || err.message?.includes('NetworkError'))
      ) {
        throw new Error(`无法连接服务或上传中断 (${(file.size / 1024 / 1024).toFixed(1)} MB)`);
      }
      throw err;
    }
  },

  openNativeFileDialog: () =>
    reqJson<{ file_path: string | null; cancelled: boolean }>('/dialog/open-file', {
      method: 'POST',
      body: '{}',
    }),

  openNativeFolderDialog: () =>
    reqJson<{ dir_path: string | null; cancelled: boolean }>('/dialog/folder', {
      method: 'POST',
      body: '{}',
    }),

  inspectMolecule: (file_path: string) => {
    const cleanPath = file_path.trim().replace(/^["']|["']$/g, '');
    return reqJson<MoleculeInspection>('/inspect', {
      method: 'POST',
      body: JSON.stringify({ file_path: cleanPath }),
    });
  },

  calculateCharges: (file_path: string, method: string) =>
    reqJson<{
      task_id: string;
      method: string;
      charges: ChargeEntry[];
      duration_ms: number;
      stdout: string;
    }>('/charges', {
      method: 'POST',
      body: JSON.stringify({ file_path, method }),
    }),

  compareCharges: (file_path: string, methods: string[]) =>
    reqJson<{
      series: { method: string; charges: ChargeEntry[]; duration_ms: number }[];
    }>('/charges/compare', {
      method: 'POST',
      body: JSON.stringify({ file_path, methods }),
    }),

  calculateBondOrders: (file_path: string, method: string) =>
    reqJson<{
      task_id: string;
      method: string;
      bond_orders: BondOrderEntry[];
      duration_ms: number;
      stdout: string;
    }>('/bonds', {
      method: 'POST',
      body: JSON.stringify({ file_path, method }),
    }),

  calculateOrbitalComposition: (file_path: string, orbital_index: number, method: string) =>
    reqJson<{
      task_id: string;
      orbital_index: number;
      method: string;
      compositions: OrbitalCompositionEntry[];
      duration_ms: number;
      stdout: string;
    }>('/orbital/composition', {
      method: 'POST',
      body: JSON.stringify({ file_path, orbital_index, method }),
    }),

  computeOrbitalCube: (
    file_path: string,
    orbital_index: number,
    grid_quality: string,
    isovalue: number
  ) =>
    reqJson<{
      task_id: string;
      cube_id: string;
      cube_path: string;
      duration_ms: number;
      slice_2d: Slice2DData;
      isosurface: DualIsosurfaceResult;
      stdout: string;
    }>('/orbital/cube', {
      method: 'POST',
      body: JSON.stringify({ file_path, orbital_index, grid_quality, isovalue }),
    }),

  computeRealspace: (params: {
    file_path: string;
    func_id: string;
    grid_quality: string;
    isovalue: number;
    plane: string;
  }) =>
    reqJson<{
      task_id: string;
      cube_id: string;
      cube_path: string;
      duration_ms: number;
      slice_2d: Slice2DData;
      isosurface: DualIsosurfaceResult;
      stdout: string;
    }>('/realspace', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  computeEspMappedSurface: (params: {
    file_path: string;
    grid_quality?: string;
    isovalue?: number;
    color_min_au?: number;
    color_max_au?: number;
    auto_range?: boolean;
    color_low?: string;
    color_mid?: string;
    color_high?: string;
  }) =>
    reqJson<{
      task_id: string;
      cube_id: string | null;
      color_cube_id: string | null;
      slice_2d: Slice2DData | null;
      isosurface: DualIsosurfaceResult | null;
      color_range_au: [number, number];
      surface_range_au?: [number, number] | null;
      shell_optimized?: boolean;
      duration_ms: number;
      stdout: string;
    }>('/realspace/esp-mapped', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  getCubeSlice: (cube_id: string, plane: string, index?: number) => {
    const q = new URLSearchParams({ plane });
    if (index !== undefined) q.set('index', String(index));
    return reqJson<Slice2DData>(`/cube/${cube_id}/slice?${q.toString()}`);
  },

  getCubeIsosurface: async (
    cube_id: string,
    isovalue: number,
    opts?: {
      color_cube_id?: string | null;
      color_mode?: string;
      color_min?: number;
      color_max?: number;
      color_low?: string;
      color_mid?: string;
      color_high?: string;
      include_colors?: boolean;
    },
    signal?: AbortSignal
  ) => {
    const q = new URLSearchParams({ isovalue: String(isovalue) });
    if (opts?.color_cube_id) q.set('color_cube_id', opts.color_cube_id);
    if (opts?.color_mode) q.set('color_mode', opts.color_mode);
    if (opts?.color_min !== undefined) q.set('color_min', String(opts.color_min));
    if (opts?.color_max !== undefined) q.set('color_max', String(opts.color_max));
    if (opts?.color_low) q.set('color_low', opts.color_low);
    if (opts?.color_mid) q.set('color_mid', opts.color_mid);
    if (opts?.color_high) q.set('color_high', opts.color_high);
    // Existing color-only callers still need RGB. The ESP editor requests scalars only.
    if (opts?.color_cube_id && opts.include_colors !== false) q.set('include_colors', 'true');
    const path = `/cube/${cube_id}/isosurface`;
    const res = await sessionFetch(`${path}/binary?${q}`, { signal });
    if (res.ok && res.headers.get('content-type')?.includes('application/octet-stream')) {
      return decodeDualIsosurfaceBinary(await res.arrayBuffer());
    }
    if (res.ok || res.status === 404 || res.status === 405) {
      return reqJson<DualIsosurfaceResult>(`${path}?${q}`, { signal });
    }
    const error = await res.json().catch(() => null);
    throw new Error(error?.error || `请求失败 (${res.status})`);
  },

  getManualInfo: () =>
    reqJson<{
      official_links: {
        manual_pdf: string;
        manual_page: string;
        download?: string;
        overview?: string;
        homepage: string;
        forum_zh: string;
        forum_en: string;
        sobereva_blog: string;
      };
      wavecraft_manual_online?: string;
      local_manual_detected: boolean;
      local_manual_path?: string | null;
      sobko_kb_detected: boolean;
      sobko_kb_path?: string | null;
      chapters: Array<{
        section: string;
        title: string;
        menu_path: string;
        summary: string;
        url: string;
      }>;
    }>('/manual/info'),

  calculateDos: (params: {
    file_path: string;
    fwhm_ev: number;
    broadening: string;
    num_points?: number;
  }) =>
    reqJson<{
      curve: DosCurve;
      orbitals: OrbitalInfo[];
      duration_ms: number;
      stdout: string;
    }>('/dos', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  calculateSpectrum: (params: {
    file_path: string;
    spec_type: string;
    fwhm: number;
    broadening: string;
  }) =>
    reqJson<{
      curve: SpectrumCurve;
      thermochemistry: Record<string, any>;
      peak_count: number;
      normal_modes?: import('../types/quantum').VibrationalMode[];
    }>('/spectrum', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  calculateWeakInteraction: (params: {
    file_path: string;
    method: string;
    grid_quality: string;
    output_mode: 'scatter' | 'cube' | 'both';
    fragment_atoms?: string;
    isovalue?: number;
  }) =>
    reqJson<{
      task_id: string;
      method: string;
      mode: string;
      scatter_points: NciPoint[];
      scatter_packed_b64?: string;
      scatter_packed_count?: number;
      scatter_raw_count?: number;
      scatter_is_intra?: boolean;
      cube_id?: string | null;
      color_cube_id?: string | null;
      slice_2d?: Slice2DData | null;
      isosurface?: DualIsosurfaceResult | null;
      duration_ms: number;
      stdout: string;
    }>('/weak-interaction', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  fetchWeakInteractionRawScatter: async (
    taskId: string
  ): Promise<{ xy: Float32Array; count: number; isIntra: boolean }> => {
    const url = `${BASE}/weak-interaction/${encodeURIComponent(taskId)}/raw-scatter`;
    let token = await ensureSessionToken();
    let res = await safeFetch(url, {
      method: 'GET',
      headers: token ? { 'X-WaveCraft-Token': token } : {},
      cache: 'no-store',
    });
    if (res.status === 401) {
      token = await ensureSessionToken(true);
      if (token) {
        res = await safeFetch(url, {
          method: 'GET',
          headers: { 'X-WaveCraft-Token': token },
          cache: 'no-store',
        });
      }
    }
    if (!res.ok) {
      let msg = `读取全量原始点失败 (${res.status})`;
      try {
        const j = await res.json();
        if (j?.error) msg = j.error;
      } catch {
        // ignore
      }
      throw new Error(msg);
    }
    const buf = await res.arrayBuffer();
    const xy = new Float32Array(buf);
    const count = Number(res.headers.get('x-wavecraft-point-count') || Math.floor(xy.length / 2));
    const isIntra = res.headers.get('x-wavecraft-is-intra') === '1';
    return { xy, count, isIntra };
  },

  calculateAim: (file_path: string) =>
    reqJson<{
      task_id: string;
      critical_points: CriticalPoint[];
      duration_ms: number;
      stdout: string;
    }>('/aim', {
      method: 'POST',
      body: JSON.stringify({ file_path }),
    }),

  calculateAromaticity: (file_path: string, method: string, ring_atoms: string) =>
    reqJson<{
      task_id: string;
      method: string;
      ring_atoms?: string;
      aromaticity: AromaticityResult;
      duration_ms: number;
      stdout: string;
    }>('/aromaticity', {
      method: 'POST',
      body: JSON.stringify({ file_path, method, ring_atoms }),
    }),

  calculateLine: (params: {
    file_path: string;
    func_id: string;
    atom1: number;
    atom2: number;
  }) =>
    reqJson<{
      task_id: string;
      func_id: string;
      atom1: number;
      atom2: number;
      points: LinePoint[];
      duration_ms: number;
      stdout: string;
    }>('/line', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  calculateFuzzy: (file_path: string, method = 'li_di') =>
    reqJson<{
      task_id: string;
      analysis: string;
      fuzzy: FuzzyResult;
      duration_ms: number;
      stdout: string;
    }>('/fuzzy', {
      method: 'POST',
      body: JSON.stringify({ file_path, method }),
    }),

  calculateCdft: (file_path: string, method = 'ow_fukui') =>
    reqJson<{
      task_id: string;
      mode: string;
      entries: CdftAtomEntry[];
      duration_ms: number;
      stdout: string;
    }>('/cdft', {
      method: 'POST',
      body: JSON.stringify({ file_path, method }),
    }),

  calculateMultipole: (file_path: string) =>
    reqJson<{
      task_id: string;
      multipole: MultipoleResult;
      duration_ms: number;
      stdout: string;
    }>('/multipole', {
      method: 'POST',
      body: JSON.stringify({ file_path }),
    }),

  calculateFragmentMultipole: (params: {
    file_path: string;
    fragments: string[];
    partition?: 'becke' | 'hirshfeld';
    origin_mode?: 'centroid' | 'origin';
  }) =>
    reqJson<import('../types/quantum').FragmentDipoleResponse>('/multipole/fragments', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  calculatePlanarity: (file_path: string, heavy_only = true) =>
    reqJson<{
      task_id: string;
      heavy_only: boolean;
      planarity: PlanarityResult;
      duration_ms: number;
      stdout: string;
    }>('/planarity', {
      method: 'POST',
      body: JSON.stringify({ file_path, heavy_only }),
    }),

  calculateEspSurface: (file_path: string, grid_spacing = 0.25) =>
    reqJson<{
      task_id: string;
      grid_spacing: number;
      esp: EspSurfaceResult;
      duration_ms: number;
      stdout: string;
    }>('/esp-surface', {
      method: 'POST',
      body: JSON.stringify({ file_path, grid_spacing }),
    }),

  runOscBatchWorkflow: (params: {
    file_paths: string[];
    include_mpp?: boolean;
    include_esp?: boolean;
    esp_grid_spacing?: number;
  }) =>
    reqJson<{
      count: number;
      rows: BatchWorkflowRow[];
    }>('/workflow/osc-batch', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  scanBatchDir: (params: { dir_path: string; recursive?: boolean; extensions?: string[] }) =>
    reqJson<{
      dir_path: string;
      count: number;
      truncated: boolean;
      file_paths: string[];
    }>('/batch/scan-dir', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  createBatchJob: (params: {
    file_paths: string[];
    include_dipole?: boolean;
    include_mpp?: boolean;
    include_esp?: boolean;
    esp_grid_spacing?: number;
    custom_commands?: string[];
    concurrency?: number;
    skip_paths?: string[];
  }) =>
    reqJson<{
      job_id: string;
      status: string;
      total: number;
      concurrency: number;
    }>('/batch/jobs', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  getBatchJob: (jobId: string) =>
    reqJson<import('../types/quantum').BatchJobRecord>(`/batch/jobs/${encodeURIComponent(jobId)}`),

  listBatchJobs: () =>
    reqJson<{ jobs: import('../types/quantum').BatchJobRecord[]; count: number }>('/batch/jobs'),

  rollbackBatchJob: (
    jobId: string,
    mode: 'reset_failed' | 'reset_all' | 'restore_snapshot',
    snapshot_index?: number
  ) =>
    reqJson<import('../types/quantum').BatchJobRecord>(
      `/batch/jobs/${encodeURIComponent(jobId)}/rollback`,
      {
        method: 'POST',
        body: JSON.stringify({ mode, snapshot_index }),
      }
    ),

  cancelBatchJob: (jobId: string) =>
    reqJson<{ job_id: string; status: string }>(
      `/batch/jobs/${encodeURIComponent(jobId)}/cancel`,
      { method: 'POST' }
    ),

  getLiveTasks: () =>
    reqJson<{ active: import('../types/quantum').ActiveTaskProgress[] }>('/tasks/live'),

  cancelTask: (taskId: string) =>
    reqJson<{ task_id: string; cancelled: boolean }>(
      `/tasks/${encodeURIComponent(taskId)}/cancel`,
      { method: 'POST' }
    ),

  listSessionArtifacts: () =>
    reqJson<{ files: import('../types/quantum').GeneratedFileInfo[]; count: number }>(
      '/session/artifacts'
    ),

  startInteractiveSession: (file_path: string, initial_commands?: string[]) =>
    reqJson<import('../types/quantum').InteractivePollResponse>('/multiwfn/interactive/start', {
      method: 'POST',
      body: JSON.stringify({ file_path, initial_commands }),
    }),

  sendInteractiveInput: (session_id: string, input: string) =>
    reqJson<{ ok: boolean }>('/multiwfn/interactive/send', {
      method: 'POST',
      body: JSON.stringify({ session_id, input }),
    }),

  pollInteractiveSession: (session_id: string, cursor = 0) =>
    reqJson<import('../types/quantum').InteractivePollResponse>(
      `/multiwfn/interactive/poll?session_id=${encodeURIComponent(session_id)}&cursor=${cursor}`
    ),

  stopInteractiveSession: (session_id: string) =>
    reqJson<{ ok: boolean }>('/multiwfn/interactive/stop', {
      method: 'POST',
      body: JSON.stringify({ session_id }),
    }),

  exportInteractiveFiles: (session_id: string, target_dir: string, file_paths?: string[]) =>
    reqJson<{ ok: boolean; count: number; files_written: string[]; target_dir: string }>(
      '/multiwfn/interactive/export-files',
      {
        method: 'POST',
        body: JSON.stringify({ session_id, target_dir, file_paths }),
      }
    ),

  runMultiwfnSelfTest: (sample_file?: string) =>
    reqJson<{
      ok: boolean;
      passed: number;
      total: number;
      duration_ms: number;
      sample_file: string;
      multiwfn_version: { version?: string; release_date?: string; banner?: string };
      checks: { id: string; name: string; passed: boolean; duration_ms: number; detail: string }[];
    }>('/multiwfn/self-test', {
      method: 'POST',
      body: JSON.stringify(sample_file ? { sample_file } : {}),
    }),

  exportStructure: (file_path: string, format: string) =>
    reqJson<{
      task_id: string;
      filename: string;
      exported_path: string;
      size_bytes: number;
      preview: string;
      duration_ms: number;
    }>('/export', {
      method: 'POST',
      body: JSON.stringify({ file_path, format }),
    }),

  executeRaw: (file_path: string, commands: string[], task_name?: string) =>
    reqJson<{
      task_id: string;
      duration_ms: number;
      stdout: string;
      stderr: string;
      generated_files: string[];
      cube_id?: string | null;
      charges: ChargeEntry[];
      bond_orders: BondOrderEntry[];
      slice_2d?: Slice2DData | null;
      isosurface?: DualIsosurfaceResult | null;
    }>('/execute-raw', {
      method: 'POST',
      body: JSON.stringify({ file_path, commands, task_name }),
    }),

  exportSave: (params: {
    file_path: string;
    target_dir?: string;
    custom_filename?: string;
    task_id?: string;
    points?: NciPoint[];
    mesh?: DualIsosurfaceResult | Record<string, unknown> | null;
    report_markdown?: string;
    export_csv?: boolean;
    export_obj?: boolean;
    export_cubes?: boolean;
    export_report?: boolean;
    export_log?: boolean;
    export_xyz?: boolean;
    xyz_content?: string;
    artifact_paths?: string[];
    log_content?: string;
  }) =>
    reqJson<{
      ok: boolean;
      target_dir: string;
      files_written: string[];
      count: number;
      message: string;
    }>('/export-save', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  searchSobko: (query: string, top_k?: number) =>
    reqJson<{
      query: string;
      count: number;
      results: Array<{
        chunk_id: string;
        title: string;
        text: string;
        canonical_url?: string;
      }>;
    }>('/sobko/search', {
      method: 'POST',
      body: JSON.stringify({ query, top_k }),
    }),

  fetchAgentModels: (params?: { api_url?: string; api_key?: string }) =>
    reqJson<{
      object: string;
      data: Array<{
        id: string;
        display_name?: string;
        context_length?: number;
        max_context_length?: number;
        max_tokens?: number;
        max_completion_tokens?: number;
        supports_images?: boolean;
        supports_thinking?: boolean;
        recommended?: boolean;
      }>;
    }>('/agent/models', {
      method: 'POST',
      body: JSON.stringify(params || {}),
    }),

  fetchAgentBridges: () =>
    reqJson<{
      ok: boolean;
      sobko_kb?: { detected: boolean; path?: string | null };
      server_llm?: { configured: boolean; base_url: string; model: string };
      recommended_zero_key: string;
      providers: Array<{
        id: string;
        mode: 'prompt_handoff' | 'cli_bridge' | 'openai_api';
        name: string;
        available: boolean;
        installed?: boolean;
        bin_path?: string;
        models?: string[];
        base_url?: string;
        risk_level: 'zero_risk' | 'low_risk';
        description: string;
        setup_hint: string;
      }>;
    }>('/agent/bridges'),

  testAgentBridge: (params: { provider: string; timeout_secs?: number; prompt?: string }) =>
    reqJson<CliBridgeTestResult>('/agent/bridges/test', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  agentChat: (params: {
    prompt: string;
    file_path?: string;
    api_url?: string;
    api_key?: string;
    model?: string;
    reasoning_effort?: 'none' | 'low' | 'medium' | 'high';
    max_tokens?: number;
    images?: string[];
    provider_mode?: 'openai_api' | 'prompt_handoff' | 'cli_bridge';
    cli_provider?: 'gemini' | 'codex' | 'claude' | 'local_browser_gemini';
    temperature?: number;
    grid_quality?: string;
    fragment_atoms?: string;
    multiwfn_timeout_secs?: number;
    llm_timeout_secs?: number;
    cli_timeout_secs?: number;
    sobko_chunks_path?: string;
  }) =>
    reqJson<{
      answer: string;
      report_markdown: string;
      ready_prompt?: string;
      bridge_mode?: string;
      steps: Array<{
        type: string;
        title: string;
        detail: string;
      }>;
      model_used: string;
    }>('/agent/chat', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  testRemoteServer: (config: Record<string, unknown>) =>
    reqJson<{
      ok: boolean;
      message: string;
      remote_home?: string;
      uname?: string;
      cpu_model?: string;
      cpu_cores?: number | null;
      remote_multiwfn_path?: string | null;
      detected_multiwfn_paths?: string[];
      scheduler?: string;
      error?: string;
    }>('/remote/test', {
      method: 'POST',
      body: JSON.stringify(config),
    }),

  listRemoteFiles: (params: {
    host: string;
    port: number;
    username: string;
    password?: string;
    key_path?: string;
    remote_dir?: string;
    pattern?: string;
    is_wsl?: boolean;
    distro?: string;
  }) =>
    reqJson<{
      ok: boolean;
      current_dir: string;
      count: number;
      files: Array<{
        name: string;
        path: string;
        size: number;
        is_dir: boolean;
        mtime: number;
        is_quantum_file: boolean;
        ext: string;
      }>;
      error?: string;
    }>('/remote/files', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  fetchRemoteFile: (params: {
    host: string;
    port: number;
    username: string;
    password?: string;
    key_path?: string;
    remote_path: string;
    is_wsl?: boolean;
    distro?: string;
  }) =>
    reqJson<{
      ok: boolean;
      remote_path: string;
      local_path: string;
      filename: string;
      size_bytes: number;
      duration_seconds: number;
      message: string;
      error?: string;
    }>('/remote/fetch', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  readRemoteFile: (params: {
    host: string;
    port: number;
    username: string;
    password?: string;
    key_path?: string;
    remote_path: string;
    is_wsl?: boolean;
    distro?: string;
  }) =>
    reqJson<{
      ok: boolean;
      remote_path: string;
      content: string;
      size: number;
      error?: string;
    }>('/remote/read-file', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  writeRemoteFile: (params: {
    host: string;
    port: number;
    username: string;
    password?: string;
    key_path?: string;
    remote_path: string;
    content: string;
    is_wsl?: boolean;
    distro?: string;
  }) =>
    reqJson<{
      ok: boolean;
      remote_path: string;
      bytes_written: number;
      message: string;
      error?: string;
    }>('/remote/write-file', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  uploadRemoteFile: (params: {
    host: string;
    port: number;
    username: string;
    password?: string;
    key_path?: string;
    local_path: string;
    remote_dir?: string;
    remote_name?: string;
    is_wsl?: boolean;
    distro?: string;
  }) =>
    reqJson<{
      ok: boolean;
      remote_path: string;
      filename: string;
      size_bytes: number;
      duration_seconds: number;
      message: string;
      error?: string;
    }>('/remote/upload-file', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  execRemoteCmd: (params: {
    host: string;
    port: number;
    username: string;
    password?: string;
    key_path?: string;
    command: string;
    work_dir?: string;
    is_wsl?: boolean;
    distro?: string;
    exec_timeout?: number;
  }) =>
    reqJson<{
      ok: boolean;
      exit_code: number;
      stdout: string;
      stderr: string;
      work_dir?: string;
      is_wsl?: boolean;
      error?: string;
    }>('/remote/exec-cmd', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  execRemoteMultiwfn: (params: {
    host: string;
    port: number;
    username: string;
    password?: string;
    key_path?: string;
    remote_file: string;
    commands: string[];
    multiwfn_bin?: string;
    work_dir?: string;
    is_wsl?: boolean;
    distro?: string;
    exec_timeout?: number;
  }) =>
    reqJson<{
      ok: boolean;
      exit_code: number;
      stdout: string;
      stderr: string;
      work_dir?: string;
      created_files?: Array<{ name: string; path: string; size: number }>;
      error?: string;
    }>('/remote/exec-multiwfn', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  getRemoteConfig: () =>
    reqJson<{
      servers: Array<{
        id: string;
        name: string;
        host: string;
        port: number;
        username: string;
        password?: string;
        key_path?: string;
        remote_work_dir?: string;
        remote_multiwfn_path?: string;
      }>;
    }>('/remote/config'),

  saveRemoteConfig: (config: Record<string, unknown>) =>
    reqJson<{ ok: boolean }>('/remote/config', {
      method: 'POST',
      body: JSON.stringify(config),
    }),

  getHpcProfiles: () =>
    reqJson<{
      ok: boolean;
      profiles_dir: string;
      count: number;
      wsl_distros?: string[];
      profiles: Array<{
        id: string;
        name: string;
        transport: string;
        scheduler: string;
        ssh_host: string;
        username?: string;
        portal_url: string;
        allowed_workdir: string;
        default_partition: string;
        exclude_nodes: string;
        allowed_nodes: string;
        max_cpus_safe: number | null;
        max_mem_gb_safe: number | null;
        scratch_mode: string;
        scratch_root: string;
        remote_multiwfn_path: string;
      }>;
      tools: {
        ssh: boolean;
        wsl: boolean;
        hpc_web_copilot_cli: boolean;
      };
    }>('/remote/hpc-profiles'),

  probeHpcCluster: (params: {
    is_wsl?: boolean;
    distro?: string;
    ssh_host?: string;
    host?: string;
    port?: number;
    username?: string;
    password?: string;
    key_path?: string;
    scheduler?: string;
    timeout?: number;
  }) =>
    reqJson<{
      ok: boolean;
      readonly: boolean;
      transport: string;
      host_info: string;
      scheduler: string;
      nodes: Array<{
        node: string;
        partition: string;
        state: string;
        cpus_aiot: string;
        mem_mb: string;
        free_mem_mb: string;
        load: string;
      }>;
      nodes_raw: string;
      queue: Array<{
        job_id: string;
        name: string;
        state: string;
        elapsed: string;
        nodes: string;
        partition: string;
      }>;
      queue_raw: string;
      software: Record<string, string>;
      detected_multiwfn_paths?: string[];
      error?: string;
    }>('/remote/hpc-probe', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  generateHpcJobScript: (params: {
    software: 'gaussian' | 'multiwfn' | 'orca' | 'gromacs';
    scheduler?: 'slurm' | 'sge' | 'pbs';
    job_name?: string;
    input_file?: string;
    cpus?: number;
    mem_gb?: number;
    partition?: string;
    exclude_nodes?: string;
    allowed_workdir?: string;
    max_cpus_safe?: number | null;
    max_mem_gb_safe?: number | null;
    scratch_mode?: string;
    scratch_root?: string;
    g16_mem_ratio?: number;
    kmp_stacksize?: string;
    remote_multiwfn_path?: string;
  }) =>
    reqJson<{
      ok: boolean;
      preview_only: boolean;
      software: string;
      scheduler: string;
      cpus: number;
      mem_gb: number;
      input_file?: string;
      warnings: string[];
      script: string;
    }>('/remote/hpc-gen-job', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  getCustomMenuTemplates: () =>
    reqJson<{
      templates: Array<{
        id: string;
        name: string;
        description: string;
        commands: string[];
        created_at?: string;
      }>;
    }>('/menu/custom-templates'),

  saveCustomMenuTemplates: (
    templates: Array<{
      id: string;
      name: string;
      category?: string;
      description: string;
      commands: string[];
      created_at?: string;
    }>,
  ) =>
    reqJson<{ ok: boolean }>('/menu/custom-templates', {
      method: 'POST',
      body: JSON.stringify({ templates }),
    }),

  getArchiveHistory: () =>
    reqJson<{
      history: import('../types/quantum').ArchiveExportRecord[];
      count: number;
    }>('/archive/history'),

  rollbackArchiveExport: (snapshotId: string) =>
    reqJson<{
      ok: boolean;
      snapshot_id: string;
      restored_count: number;
      removed_count: number;
      message: string;
    }>(`/archive/rollback/${encodeURIComponent(snapshotId)}`, {
      method: 'POST',
    }),

  scanExistingArchiveDir: (dir_path: string) =>
    reqJson<{
      dir_path: string;
      count: number;
      items: import('../types/quantum').ExistingArchiveItem[];
    }>('/archive/scan-existing', {
      method: 'POST',
      body: JSON.stringify({ dir_path }),
    }),

  buildSupercell: (params: {
    atoms: import('../types/quantum').Atom3D[];
    unit_cell: import('../types/quantum').UnitCell;
    na: number;
    nb: number;
    nc: number;
  }) =>
    reqJson<{
      atoms: import('../types/quantum').Atom3D[];
      bonds: import('../types/quantum').BondLink[];
      unit_cell: import('../types/quantum').UnitCell;
      repeats: [number, number, number];
      formula: string;
    }>('/pbc/supercell', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  loadEspSuiteFolder: (params: {
    dir_path: string;
    bin_width?: number;
    x_min?: number;
    x_max?: number;
    isovalue?: number;
    color_low_au?: number;
    color_high_au?: number;
  }) =>
    reqJson<import('../types/quantum').EspSuiteDataset>('/esp-suite/load-folder', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  rebinEspSuite: (params: {
    vtx_pdb_path: string;
    bin_width?: number;
    x_min?: number;
    x_max?: number;
  }) =>
    reqJson<{
      ok: boolean;
      histogram: import('../types/quantum').EspHistogramBin[];
      vtx_count: number;
      vtx_min_kcal?: number | null;
      vtx_max_kcal?: number | null;
    }>('/esp-suite/rebin', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  runEspSuiteMenu12: (params: {
    file_path: string;
    isovalue?: number;
    grid_spacing?: number;
    fragment?: string;
    range_min_kcal?: number;
    range_max_kcal?: number;
    n_bins?: number;
    export_cubes?: boolean;
    timeout_secs?: number;
  }) =>
    reqJson<import('../types/quantum').EspSuiteDataset>('/esp-suite/run-menu12', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  parseEspSuiteText: (params: {
    label?: string;
    sum_text?: string;
    surfarea_text?: string;
  }) =>
    reqJson<import('../types/quantum').EspSuiteDataset>('/esp-suite/parse-text', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  generateEspSuiteVmdTcl: (params: {
    prefix: string;
    isovalue?: number;
    color_low_au?: number;
    color_high_au?: number;
    color_method?: string;
    material?: string;
    opacity?: number;
    resolution?: number;
    show_extrema?: boolean;
    mol_pdb?: string;
    density_cub?: string;
    totesp_cub?: string;
    surfanalysis_pdb?: string;
  }) =>
    reqJson<{
      ok: boolean;
      filename: string;
      vmd_tcl: string;
    }>('/esp-suite/vmd-tcl', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  downloadUrl: (path: string) =>
    `${BASE}/download?path=${encodeURIComponent(path)}${
      cachedSessionToken ? `&token=${encodeURIComponent(cachedSessionToken)}` : ''
    }`,
};
