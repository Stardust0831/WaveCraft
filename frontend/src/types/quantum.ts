export type WorkspaceId =
  | 'file-hub'
  | 'structure-orbital'
  | 'realspace'
  | 'charges'
  | 'bonds'
  | 'orbitals'
  | 'dos'
  | 'spectrum'
  | 'weak-interaction'
  | 'advanced'
  | 'menu-explorer'
  | 'ai-agent'
  | 'export-hub'
  | 'linux-server';

export interface RemoteServerProfile {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  password?: string;
  key_path?: string;
  remote_work_dir?: string;
  remote_multiwfn_path?: string;
  is_wsl?: boolean;
  distro?: string;
}

export interface RemoteFileInfo {
  name: string;
  path: string;
  size: number;
  is_dir: boolean;
  mtime: number;
  is_quantum_file: boolean;
  ext: string;
}

export interface CustomMenuTemplate {
  id: string;
  name: string;
  description: string;
  commands: string[];
  created_at?: string;
}

export interface HealthInfo {
  status: string;
  version: string;
  engine: string;
  multiwfn_found: boolean;
  multiwfn_path: string | null;
  multiwfn_version?: string | null;
  multiwfn_release_date?: string | null;
  multiwfn_banner?: string | null;
  examples_dir: string | null;
  threads: number;
}

export interface WaveCraftConfig {
  multiwfn_path: string | null;
  examples_dir: string | null;
  default_threads: number;
  multiwfn_timeout_secs: number;
  work_dir_root: string;
  recent_files: string[];
  theme: string;
  language: string;
}

export interface ExampleFileInfo {
  name: string;
  path: string;
  relative_path: string;
  category: string;
  extension: string;
  size_bytes: number;
}

export interface Atom3D {
  index: number;
  symbol: string;
  atomic_number: number;
  x: number;
  y: number;
  z: number;
  color: string;
  covalent_radius: number;
  vdw_radius: number;
  charge?: number | null;
}

export interface BondLink {
  atom1: number;
  atom2: number;
  symbol1: string;
  symbol2: string;
  length: number;
  order: number;
}

export interface UnitCell {
  a: number;
  b: number;
  c: number;
  alpha: number;
  beta: number;
  gamma: number;
  vectors: [[number, number, number], [number, number, number], [number, number, number]];
  space_group?: string | null;
  source: string;
}

export interface WavefunctionSummary {
  formula?: string | null;
  total_energy_hartree?: number | null;
  virial_ratio?: number | null;
  num_electrons?: number | null;
  alpha_electrons?: number | null;
  beta_electrons?: number | null;
  num_basis_functions?: number | null;
  num_gtfs?: number | null;
  num_atoms?: number | null;
  net_charge?: number | null;
  multiplicity?: number | null;
  dipole_moment?: number | null;
  molecular_weight?: number | null;
  point_group?: string | null;
  wavefunction_type?: string | null;
  occ_start?: number | null;
  occ_end?: number | null;
  homo_index?: number | null;
  lumo_index?: number | null;
  homo_energy_ev?: number | null;
  lumo_energy_ev?: number | null;
  homo_lumo_gap_ev?: number | null;
  title?: string | null;
  unit_cell?: UnitCell | null;
}

export interface OrbitalInfo {
  index: number;
  energy_hartree: number;
  energy_ev: number;
  occupancy: number;
  spin_type: string;
  label?: string | null;
}

export interface FormatCapabilities {
  source_extension: string;
  format_family: string;
  converted_from?: string | null;
  has_geometry: boolean;
  has_energy: boolean;
  has_wavefunction: boolean;
  has_orbital_energies: boolean;
  has_homo_lumo: boolean;
  has_vibrational_frequencies: boolean;
  has_excited_states: boolean;
  has_thermochemistry: boolean;
  wavefunction_note: string;
  supported_analyses: string[];
  limitations: string[];
  remediation: string[];
}

export interface MoleculeInspection {
  file_path: string;
  file_name: string;
  extension: string;
  file_size: number;
  atoms: Atom3D[];
  bonds: BondLink[];
  summary: WavefunctionSummary;
  orbitals: OrbitalInfo[];
  raw_output: string;
  capabilities?: FormatCapabilities;
}

export interface MultiwfnAutodetectResult {
  found: boolean;
  multiwfn_path: string | null;
  previous_path: string | null;
  changed: boolean;
  applied: boolean;
  source: string;
  searched_roots: string[];
  env_vars_checked: string[];
  env_vars_set: string[];
  message: string;
  hints: string[];
}

export interface CliBridgeTestResult {
  ok: boolean;
  provider: string;
  bin_path: string | null;
  command_preview: string;
  exit_code: number | null;
  timed_out: boolean;
  duration_ms: number;
  output: string;
  error: string;
  diagnosis: string;
  stderr_tail: string;
  stdout_tail: string;
}

export interface ChargeEntry {
  index: number;
  element: string;
  charge: number;
}

export interface BondOrderEntry {
  atom1_index: number;
  atom2_index: number;
  atom1: string;
  atom2: string;
  bond_order: number;
}

export interface OrbitalCompositionEntry {
  atom_index: number;
  element: string;
  percentage: number;
}

export interface CubeMetadata {
  title: string;
  comment: string;
  dimensions: [number, number, number];
  origin_angstrom: [number, number, number];
  bounds_angstrom: [[number, number], [number, number], [number, number]];
  min_value: number;
  max_value: number;
  atom_count: number;
  voxel_count: number;
}

export interface ProjectedAtom2D {
  index: number;
  symbol: string;
  u: number;
  v: number;
  dist_to_plane: number;
}

export interface Slice2DData {
  plane: string;
  slice_index: number;
  max_index: number;
  slice_coord_angstrom: number;
  width: number;
  height: number;
  extent: [number, number, number, number];
  u_label: string;
  v_label: string;
  values: number[];
  slice_min: number;
  slice_max: number;
  global_min: number;
  global_max: number;
  projected_atoms: ProjectedAtom2D[];
}

export interface IsosurfaceMesh {
  positions: number[] | Float32Array;
  normals: number[] | Float32Array;
  colors?: number[] | Float32Array;
  scalars?: number[] | Float32Array;
  indices: number[] | Uint32Array;
  vertex_count: number;
  triangle_count: number;
}

export interface DualIsosurfaceResult {
  isovalue: number;
  has_negative: boolean;
  positive: IsosurfaceMesh;
  negative?: IsosurfaceMesh | null;
  metadata: CubeMetadata;
  color_scale?: string;
  color_range?: [number, number];
  surface_value_range?: [number, number];
}

export interface DosPoint {
  energy_ev: number;
  tdos: number;
  occupied_dos: number;
  virtual_dos: number;
}

export interface DosCurve {
  points: DosPoint[];
  homo_energy_ev?: number | null;
  lumo_energy_ev?: number | null;
  gap_ev?: number | null;
  fwhm_ev: number;
  broadening: string;
}

export interface SpectrumPeak {
  index: number;
  x_value: number;
  energy_ev?: number | null;
  wavelength_nm?: number | null;
  intensity: number;
  label: string;
}

export interface VibrationalMode {
  index: number;
  frequency_cm1: number;
  ir_intensity?: number | null;
  raman_activity?: number | null;
  is_imaginary: boolean;
  label: string;
  displacements: [number, number, number][];
}

export interface SpectrumCurve {
  x_values: number[];
  y_values: number[];
  peaks: SpectrumPeak[];
  x_label: string;
  y_label: string;
  spectrum_type: string;
}

export interface CriticalPoint {
  index: number;
  cp_type_code: number;
  cp_type_label: string;
  x: number;
  y: number;
  z: number;
  rho?: number | null;
  laplacian?: number | null;
  elf?: number | null;
}

export interface NciPoint {
  x: number;
  y: number;
  z: number;
  sign_lambda2_rho: number;
  rdg: number;
  dg_intra?: number | null;
  dg_total?: number | null;
}

export interface AromaticityResult {
  nics_values: number[];
  flu?: number | null;
  homa?: number | null;
  bird?: number | null;
  mci?: number | null;
  pdi?: number | null;
  shannon_index?: number | null;
}

export interface RealspaceFunctionDef {
  id: string;
  menu_num: number;
  name: string;
  formula: string;
  description: string;
  signed: boolean;
}

export interface MenuParam {
  key: string;
  name: string;
  param_type: 'int' | 'float' | 'select' | 'text';
  default_value: string;
  options: string[];
  description: string;
}

export interface MenuFunctionTemplate {
  id: string;
  main_id: string;
  sub_id: string;
  name: string;
  description: string;
  result_type: string;
  params: MenuParam[];
  command_template: string[];
}

export interface MenuCategory {
  id: string;
  name: string;
  description: string;
  icon: string;
  items: MenuFunctionTemplate[];
}

export interface TaskRecord {
  id: string;
  name: string;
  input_file: string;
  commands: string[];
  status: 'running' | 'completed' | 'failed';
  started_at: string;
  completed_at?: string | null;
  duration_ms?: number | null;
  error?: string | null;
  generated_files: string[];
}

export interface LinePoint {
  x_angstrom: number;
  y_angstrom: number;
  z_angstrom: number;
  dist_angstrom: number;
  value: number;
}

export interface FuzzyLiEntry {
  index: number;
  element: string;
  localization_index: number;
}

export interface FuzzyResult {
  li_entries: FuzzyLiEntry[];
  di_matrix: number[][];
}

export interface MultipoleResult {
  dipole_debye?: number | null;
  dipole_xyz_debye?: [number, number, number] | null;
  spatial_extent_r2?: number | null;
  quadrupole_xx_yy_zz?: [number, number, number] | null;
}

export interface CdftAtomEntry {
  index: number;
  element: string;
  f_minus?: number | null;
  f_plus?: number | null;
  f_zero?: number | null;
  dual_descriptor?: number | null;
}

export interface AtomDeviation {
  atom_index: number;
  element: string;
  deviation_angstrom: number;
}

export interface PlanarityResult {
  mpp_angstrom?: number | null;
  sdp_angstrom?: number | null;
  max_positive_angstrom?: number | null;
  max_negative_angstrom?: number | null;
  plane_equation?: [number, number, number, number] | null;
  atom_deviations: AtomDeviation[];
}

export interface FragmentDipoleItem {
  label: string;
  atom_expr: string;
  atom_count: number;
  partition: string;
  origin_mode: string;
  origin_angstrom: [number, number, number];
  num_electrons?: number | null;
  net_charge?: number | null;
  dipole_debye?: number | null;
  dipole_xyz_debye?: [number, number, number] | null;
  dipole_xyz_au?: [number, number, number] | null;
  spatial_extent_r2?: number | null;
}

export interface FragmentDipoleResponse {
  task_id: string;
  partition: string;
  origin_mode: string;
  fragments: FragmentDipoleItem[];
  pairwise_angles: { pair: string; angle_deg: number }[];
  duration_ms: number;
  stdout: string;
}

export interface ExistingArchiveItem {
  name: string;
  path: string;
  kind: string;
  size_bytes: number;
  modified_at?: string | null;
  reusable_json?: Record<string, any> | null;
}

export interface ReusedAnalysisPayload {
  kind: 'planarity_json' | 'multipole_json' | 'fragment_dipole_json' | 'esp_surface_json' | 'aim_json';
  source_path: string;
  source_name: string;
  data: Record<string, any>;
}

export interface EspSurfaceResult {
  volume_angstrom3?: number | null;
  density_g_cm3?: number | null;
  vs_min_kcal?: number | null;
  vs_max_kcal?: number | null;
  overall_area_angstrom2?: number | null;
  positive_area_angstrom2?: number | null;
  negative_area_angstrom2?: number | null;
  overall_avg_kcal?: number | null;
  positive_avg_kcal?: number | null;
  negative_avg_kcal?: number | null;
  sigma2_tot_kcal2?: number | null;
  sigma2_pos_kcal2?: number | null;
  sigma2_neg_kcal2?: number | null;
  balance_nu?: number | null;
  sigma2_nu_product_kcal2?: number | null;
  internal_charge_sep_pi_kcal?: number | null;
  mpi_ev?: number | null;
  mpi_kcal?: number | null;
  nonpolar_area_angstrom2?: number | null;
  nonpolar_area_pct?: number | null;
  polar_area_angstrom2?: number | null;
  polar_area_pct?: number | null;
  overall_skewness?: number | null;
  positive_skewness?: number | null;
  negative_skewness?: number | null;
}

export interface EspHistogramBin {
  begin_kcal: number;
  end_kcal: number;
  center_kcal: number;
  area_angstrom2?: number | null;
  count: number;
  pct: number;
}

export interface EspSurfaceExtremum {
  index: number;
  kind: 'max' | 'min' | string;
  x: number;
  y: number;
  z: number;
  value_kcal: number;
}

export interface EspSuiteDataset {
  ok: boolean;
  source_mode?: 'menu12-live' | 'folder' | 'pasted-text' | string;
  duration_ms?: number | null;
  label: string;
  dir_path: string;
  files: {
    sum_txt?: string | null;
    surfarea_txt?: string | null;
    vtx_pdb?: string | null;
    surfanalysis_pdb?: string | null;
    mol_pdb?: string | null;
    density_cub?: string | null;
    totesp_cub?: string | null;
    fchk?: string | null;
  };
  descriptors: EspSurfaceResult;
  histogram: EspHistogramBin[];
  surfarea_bins: EspHistogramBin[];
  vtx_count: number;
  vtx_min_kcal?: number | null;
  vtx_max_kcal?: number | null;
  extrema: EspSurfaceExtremum[];
  extrema_stats?: {
    total: number;
    max_count: number;
    min_count: number;
  };
  vmd_tcl: string;
}

export interface BatchWorkflowRow {
  name: string;
  file_path: string;
  atom_count: number;
  homo_ev?: number | null;
  lumo_ev?: number | null;
  gap_ev?: number | null;
  dipole_debye?: number | null;
  mpp_angstrom?: number | null;
  sdp_angstrom?: number | null;
  esp?: EspSurfaceResult | null;
}

export interface ActiveTaskProgress {
  task_id: string;
  name: string;
  input_file: string;
  started_at: string;
  elapsed_ms: number;
  latest_line: string;
  progress_pct?: number | null;
  low_mem_retry: boolean;
}

export interface GeneratedFileInfo {
  name: string;
  path: string;
  extension: string;
  size_bytes: number;
  task_name: string;
  task_id: string;
  created_at?: string;
  molecule_name?: string;
}

export interface ArchiveBackupEntry {
  dest_path: string;
  backup_path: string;
}

export interface ArchiveExportRecord {
  snapshot_id: string;
  timestamp: string;
  molecule_name: string;
  target_dir: string;
  files_written: string[];
  overwritten_backups: ArchiveBackupEntry[];
  rolled_back: boolean;
  rolled_back_at?: string | null;
}

export interface InteractivePollResponse {
  session_id: string;
  alive: boolean;
  exit_code?: number | null;
  chunk: string;
  next_cursor: number;
  work_dir: string;
  input_file: string;
  command_history: string[];
  generated_files: GeneratedFileInfo[];
}

export interface BatchJobSnapshot {
  timestamp: string;
  label: string;
  status: string;
  done: number;
  succeeded: number;
  failed: number;
  rows: (BatchWorkflowRow & {
    status?: string;
    error?: string | null;
    duration_ms?: number;
    custom_stdout_tail?: string | null;
  })[];
}

export interface BatchJobRecord {
  job_id: string;
  status: string;
  created_at: string;
  completed_at?: string | null;
  total: number;
  done: number;
  succeeded: number;
  failed: number;
  concurrency: number;
  include_dipole?: boolean;
  include_mpp?: boolean;
  include_esp?: boolean;
  custom_commands?: string[] | null;
  snapshots?: BatchJobSnapshot[];
  rows: (BatchWorkflowRow & {
    status: string;
    error?: string | null;
    duration_ms: number;
    custom_stdout_tail?: string | null;
  })[];
}
