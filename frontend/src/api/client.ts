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

async function reqJson<T>(url: string, init?: RequestInit): Promise<T> {
  const isPublic = url === '/health' || url === '/session';
  const token = isPublic ? '' : await ensureSessionToken();
  const buildHeaders = (tok: string): HeadersInit => ({
    'Content-Type': 'application/json',
    ...(tok ? { 'X-WaveCraft-Token': tok } : {}),
    ...(init?.headers || {}),
  });

  let res = await fetch(`${BASE}${url}`, {
    ...init,
    headers: buildHeaders(token),
  });
  if (res.status === 401 && !isPublic) {
    const refreshed = await ensureSessionToken(true);
    if (refreshed) {
      res = await fetch(`${BASE}${url}`, {
        ...init,
        headers: buildHeaders(refreshed),
      });
    }
  }
  const text = await res.text();
  let data: any;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(text || `HTTP ${res.status}`);
  }
  if (!res.ok) {
    throw new Error(data?.error || `请求失败 (${res.status})`);
  }
  return data as T;
}

export const api = {
  health: () => reqJson<HealthInfo>('/health'),
  getConfig: () => reqJson<WaveCraftConfig>('/config'),
  updateConfig: (cfg: WaveCraftConfig) =>
    reqJson<WaveCraftConfig>('/config', { method: 'POST', body: JSON.stringify(cfg) }),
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
      let data: any;
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        throw new Error(`上传失败: HTTP ${res.status}`);
      }
      if (!res.ok) throw new Error(data?.error || `上传失败 (${res.status})`);
      return data;
    } catch (err: any) {
      if (err.name === 'TypeError' && (err.message?.includes('fetch') || err.message?.includes('NetworkError'))) {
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
  }) =>
    reqJson<{
      task_id: string;
      cube_id: string | null;
      color_cube_id: string | null;
      slice_2d: Slice2DData | null;
      isosurface: DualIsosurfaceResult | null;
      color_range_au: [number, number];
      surface_range_au?: [number, number] | null;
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

  getCubeIsosurface: (
    cube_id: string,
    isovalue: number,
    opts?: {
      color_cube_id?: string | null;
      color_mode?: string;
      color_min?: number;
      color_max?: number;
    }
  ) => {
    const q = new URLSearchParams({ isovalue: String(isovalue) });
    if (opts?.color_cube_id) q.set('color_cube_id', opts.color_cube_id);
    if (opts?.color_mode) q.set('color_mode', opts.color_mode);
    if (opts?.color_min !== undefined) q.set('color_min', String(opts.color_min));
    if (opts?.color_max !== undefined) q.set('color_max', String(opts.color_max));
    return reqJson<DualIsosurfaceResult>(`/cube/${cube_id}/isosurface?${q.toString()}`);
  },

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
    const token = await ensureSessionToken();
    const res = await fetch(`${BASE}/weak-interaction/${encodeURIComponent(taskId)}/raw-scatter`, {
      method: 'GET',
      headers: token ? { 'X-WaveCraft-Token': token } : {},
      cache: 'no-store',
    });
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
    mesh?: any;
    report_markdown?: string;
    export_csv?: boolean;
    export_obj?: boolean;
    export_cubes?: boolean;
    export_report?: boolean;
    export_log?: boolean;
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
      recommended_zero_key: string;
      providers: Array<{
        id: string;
        mode: 'prompt_handoff' | 'cli_bridge' | 'openai_api';
        name: string;
        available: boolean;
        installed?: boolean;
        models?: string[];
        base_url?: string;
        risk_level: 'zero_risk' | 'low_risk';
        description: string;
        setup_hint: string;
      }>;
    }>('/agent/bridges'),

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

  testRemoteServer: (config: any) =>
    reqJson<{
      ok: boolean;
      message: string;
      uname?: string;
      cpu_model?: string;
      remote_multiwfn_path?: string | null;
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
  }) =>
    reqJson<{
      ok: boolean;
      exit_code: number;
      stdout: string;
      stderr: string;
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
  }) =>
    reqJson<{
      ok: boolean;
      exit_code: number;
      stdout: string;
      stderr: string;
      work_dir?: string;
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

  saveRemoteConfig: (config: any) =>
    reqJson<{ ok: boolean }>('/remote/config', {
      method: 'POST',
      body: JSON.stringify(config),
    }),

  getHpcProfiles: () =>
    reqJson<{
      ok: boolean;
      profiles_dir: string;
      count: number;
      profiles: Array<{
        id: string;
        name: string;
        transport: string;
        scheduler: string;
        ssh_host: string;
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
  }) =>
    reqJson<{
      ok: boolean;
      preview_only: boolean;
      software: string;
      scheduler: string;
      cpus: number;
      mem_gb: number;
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

  saveCustomMenuTemplates: (templates: any[]) =>
    reqJson<{ ok: boolean }>('/menu/custom-templates', {
      method: 'POST',
      body: JSON.stringify({ templates }),
    }),

  downloadUrl: (path: string) =>
    `${BASE}/download?path=${encodeURIComponent(path)}${
      cachedSessionToken ? `&token=${encodeURIComponent(cachedSessionToken)}` : ''
    }`,
};
