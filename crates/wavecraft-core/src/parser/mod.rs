use encoding_rs::{GBK, UTF_16BE, UTF_16LE};

/// Compile a static regex exactly once using OnceLock (zero repeated compile overhead).
macro_rules! cached_re {
    ($pat:expr) => {{
        static RE: ::std::sync::OnceLock<::regex::Regex> = ::std::sync::OnceLock::new();
        RE.get_or_init(|| ::regex::Regex::new($pat).expect("valid static regex"))
    }};
}
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io::{BufRead, Read};
use std::path::Path;

use crate::cube::{BOHR_TO_ANGSTROM, HARTREE_TO_EV};

pub(super) const MAX_LINE_BYTES: u64 = 4 * 1024 * 1024;
pub(super) const MAX_STREAM_ARRAY_ITEMS: usize = 2_000_000;

/// Decode raw text bytes from quantum chemistry outputs into a UTF-8 `String`.
/// Handles UTF-16LE/BE BOM (e.g. Windows PowerShell `orca job.inp > job.out`),
/// UTF-8 BOM, plain UTF-8, and GBK (Windows Chinese locales).
pub fn decode_text_bytes(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let (cow, _) = UTF_16LE.decode_without_bom_handling(&bytes[2..]);
        return cow.into_owned();
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let (cow, _) = UTF_16BE.decode_without_bom_handling(&bytes[2..]);
        return cow.into_owned();
    }
    let slice = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    if let Ok(s) = std::str::from_utf8(slice) {
        return s.to_string();
    }
    let (cow, _, _) = GBK.decode(slice);
    cow.into_owned()
}

/// Byte-level streaming line reader that handles both UTF-8 and GBK (Windows Chinese locales)
/// without silently dropping non-UTF-8 lines, while bounding maximum single-line allocation.
pub(super) struct LossyLines<R: BufRead> {
    reader: R,
    buf: Vec<u8>,
}

impl<R: BufRead> LossyLines<R> {
    pub(super) fn new(reader: R) -> Self {
        Self {
            reader,
            buf: Vec::with_capacity(256),
        }
    }
}

impl<R: BufRead> Iterator for LossyLines<R> {
    type Item = String;

    fn next(&mut self) -> Option<Self::Item> {
        self.buf.clear();
        let mut limited = (&mut self.reader).take(MAX_LINE_BYTES);
        match limited.read_until(b'\n', &mut self.buf) {
            Ok(0) | Err(_) => None,
            Ok(_) => {
                while matches!(self.buf.last(), Some(b'\n' | b'\r')) {
                    self.buf.pop();
                }
                if let Ok(s) = std::str::from_utf8(&self.buf) {
                    Some(s.to_string())
                } else {
                    let (cow, _, _) = GBK.decode(&self.buf);
                    Some(cow.into_owned())
                }
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Atom3D {
    pub index: usize,
    pub symbol: String,
    pub atomic_number: u8,
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub color: String,
    pub covalent_radius: f64,
    pub vdw_radius: f64,
    pub charge: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BondLink {
    pub atom1: usize,
    pub atom2: usize,
    pub symbol1: String,
    pub symbol2: String,
    pub length: f64,
    pub order: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UnitCell {
    pub a: f64,
    pub b: f64,
    pub c: f64,
    pub alpha: f64,
    pub beta: f64,
    pub gamma: f64,
    /// Lattice vectors `[a_vec, b_vec, c_vec]` in Angstrom.
    pub vectors: [[f64; 3]; 3],
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub space_group: Option<String>,
    pub source: String,
}

/// Convert crystallographic cell parameters `(a, b, c, alpha, beta, gamma)` (Å, deg)
/// into Cartesian lattice vectors `[a_vec, b_vec, c_vec]` using the standard convention
/// where `a` lies along +X and `b` lies in the XY plane.
pub fn unit_cell_vectors(
    a: f64,
    b: f64,
    c: f64,
    alpha_deg: f64,
    beta_deg: f64,
    gamma_deg: f64,
) -> [[f64; 3]; 3] {
    let alpha = alpha_deg.to_radians();
    let beta = beta_deg.to_radians();
    let gamma = gamma_deg.to_radians();
    let cos_a = alpha.cos();
    let cos_b = beta.cos();
    let cos_g = gamma.cos();
    let sin_g = gamma.sin().max(1e-9);

    let ax = a;
    let bx = b * cos_g;
    let by = b * sin_g;
    let cx = c * cos_b;
    let cy = c * (cos_a - cos_b * cos_g) / sin_g;
    let cz_sq = (c * c - cx * cx - cy * cy).max(0.0);
    let cz = cz_sq.sqrt();
    [[ax, 0.0, 0.0], [bx, by, 0.0], [cx, cy, cz]]
}

pub(super) fn vectors_to_cell_params(v: [[f64; 3]; 3]) -> (f64, f64, f64, f64, f64, f64) {
    let norm = |u: [f64; 3]| (u[0] * u[0] + u[1] * u[1] + u[2] * u[2]).sqrt();
    let dot = |u: [f64; 3], w: [f64; 3]| u[0] * w[0] + u[1] * w[1] + u[2] * w[2];
    let a = norm(v[0]);
    let b = norm(v[1]);
    let c = norm(v[2]);
    let angle = |u: [f64; 3], w: [f64; 3], lu: f64, lw: f64| -> f64 {
        if lu < 1e-9 || lw < 1e-9 {
            return 90.0;
        }
        (dot(u, w) / (lu * lw)).clamp(-1.0, 1.0).acos().to_degrees()
    };
    let alpha = angle(v[1], v[2], b, c);
    let beta = angle(v[0], v[2], a, c);
    let gamma = angle(v[0], v[1], a, b);
    (a, b, c, alpha, beta, gamma)
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct WavefunctionSummary {
    pub formula: Option<String>,
    pub total_energy_hartree: Option<f64>,
    pub virial_ratio: Option<f64>,
    pub num_electrons: Option<f64>,
    pub alpha_electrons: Option<f64>,
    pub beta_electrons: Option<f64>,
    pub num_basis_functions: Option<usize>,
    pub num_gtfs: Option<usize>,
    pub num_atoms: Option<usize>,
    pub net_charge: Option<f64>,
    pub multiplicity: Option<usize>,
    pub dipole_moment: Option<f64>,
    pub molecular_weight: Option<f64>,
    pub point_group: Option<String>,
    pub wavefunction_type: Option<String>,
    pub occ_start: Option<usize>,
    pub occ_end: Option<usize>,
    pub homo_index: Option<usize>,
    pub lumo_index: Option<usize>,
    pub homo_energy_ev: Option<f64>,
    pub lumo_energy_ev: Option<f64>,
    pub homo_lumo_gap_ev: Option<f64>,
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_unrestricted: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub core_electrons: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alpha_homo_index: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alpha_lumo_index: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alpha_homo_energy_ev: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alpha_lumo_energy_ev: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alpha_gap_ev: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub beta_homo_index: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub beta_lumo_index: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub beta_homo_energy_ev: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub beta_lumo_energy_ev: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub beta_gap_ev: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit_cell: Option<UnitCell>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct FormatCapabilities {
    pub source_extension: String,
    pub format_family: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub converted_from: Option<String>,
    pub has_geometry: bool,
    pub has_energy: bool,
    pub has_wavefunction: bool,
    pub has_orbital_energies: bool,
    pub has_homo_lumo: bool,
    pub has_vibrational_frequencies: bool,
    pub has_excited_states: bool,
    pub has_thermochemistry: bool,
    pub wavefunction_note: String,
    pub supported_analyses: Vec<String>,
    pub limitations: Vec<String>,
    pub remediation: Vec<String>,
}

#[derive(Debug, Clone, Default)]
pub struct FormatMarkers {
    pub geometry: bool,
    pub energy: bool,
    pub vibrational: bool,
    pub excited: bool,
    pub thermochemistry: bool,
    pub orbital_table: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrbitalInfo {
    pub index: usize,
    pub energy_hartree: f64,
    pub energy_ev: f64,
    pub occupancy: f64,
    pub spin_type: String,
    pub label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChargeEntry {
    pub index: usize,
    pub element: String,
    pub charge: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BondOrderEntry {
    pub atom1_index: usize,
    pub atom2_index: usize,
    pub atom1: String,
    pub atom2: String,
    pub bond_order: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrbitalCompositionEntry {
    pub atom_index: usize,
    pub element: String,
    pub percentage: f64,
    pub s_pct: Option<f64>,
    pub p_pct: Option<f64>,
    pub d_pct: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DosPoint {
    pub energy_ev: f64,
    pub tdos: f64,
    pub occupied_dos: f64,
    pub virtual_dos: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DosCurve {
    pub points: Vec<DosPoint>,
    pub homo_energy_ev: Option<f64>,
    pub lumo_energy_ev: Option<f64>,
    pub gap_ev: Option<f64>,
    pub fwhm_ev: f64,
    pub broadening: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpectrumPeak {
    pub index: usize,
    pub x_value: f64, // cm^-1 for IR/Raman/VCD/ROA, eV or nm for UV-Vis/ECD, ppm for NMR
    pub energy_ev: Option<f64>,
    pub wavelength_nm: Option<f64>,
    pub intensity: f64,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpectrumCurve {
    pub x_values: Vec<f64>,
    pub y_values: Vec<f64>,
    pub peaks: Vec<SpectrumPeak>,
    pub x_label: String,
    pub y_label: String,
    pub spectrum_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CriticalPoint {
    pub index: usize,
    pub cp_type_code: i32, // 1=(3,-3) NCP, 2=(3,-1) BCP, 3=(3,+1) RCP, 4=(3,+3) CCP
    pub cp_type_label: String,
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub rho: Option<f64>,
    pub laplacian: Option<f64>,
    pub elf: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NciPoint {
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub sign_lambda2_rho: f64,
    pub rdg: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dg_intra: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dg_total: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AromaticityResult {
    pub nics_values: Vec<f64>,
    pub flu: Option<f64>,
    pub homa: Option<f64>,
    pub bird: Option<f64>,
    pub mci: Option<f64>,
    pub pdi: Option<f64>,
    pub shannon_index: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ThermochemistryInfo {
    pub zero_point_energy: Option<f64>,
    pub thermal_energy: Option<f64>,
    pub enthalpy: Option<f64>,
    pub gibbs_free_energy: Option<f64>,
    pub entropy: Option<f64>,
    pub heat_capacity: Option<f64>,
    pub temperature: Option<f64>,
    pub frequencies: Vec<f64>,
}

/// Normal-mode vibrational eigenvector parsed from Gaussian `.log`/`.out` or ORCA `.out`.
/// Validation bounds (`<= 2000` atoms, `<= 3N` modes) inspired by MatterViz frequency viewer
/// (https://github.com/Stardust0831/Multiwfn).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VibrationalMode {
    pub index: usize,
    pub frequency_cm1: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ir_intensity: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raman_activity: Option<f64>,
    pub is_imaginary: bool,
    pub label: String,
    /// Per-atom Cartesian displacement vectors `[dx, dy, dz]` in atom order.
    pub displacements: Vec<[f64; 3]>,
}

pub struct ElementMeta {
    pub z: u8,
    pub symbol: &'static str,
    pub name_zh: &'static str,
    pub color: &'static str,
    pub covalent_radius: f64,
    pub vdw_radius: f64,
}

const ELEMENTS: &[ElementMeta] = &[
    ElementMeta { z: 0, symbol: "Bq", name_zh: "虚原子", color: "#94a3b8", covalent_radius: 0.30, vdw_radius: 1.00 },
    ElementMeta { z: 1, symbol: "H", name_zh: "氢", color: "#f8fafc", covalent_radius: 0.31, vdw_radius: 1.20 },
    ElementMeta { z: 2, symbol: "He", name_zh: "氦", color: "#67e8f9", covalent_radius: 0.28, vdw_radius: 1.40 },
    ElementMeta { z: 3, symbol: "Li", name_zh: "锂", color: "#c084fc", covalent_radius: 1.28, vdw_radius: 1.82 },
    ElementMeta { z: 4, symbol: "Be", name_zh: "铍", color: "#84cc16", covalent_radius: 0.96, vdw_radius: 1.53 },
    ElementMeta { z: 5, symbol: "B", name_zh: "硼", color: "#fda4af", covalent_radius: 0.84, vdw_radius: 1.92 },
    ElementMeta { z: 6, symbol: "C", name_zh: "碳", color: "#64748b", covalent_radius: 0.76, vdw_radius: 1.70 },
    ElementMeta { z: 7, symbol: "N", name_zh: "氮", color: "#3b82f6", covalent_radius: 0.71, vdw_radius: 1.55 },
    ElementMeta { z: 8, symbol: "O", name_zh: "氧", color: "#ef4444", covalent_radius: 0.66, vdw_radius: 1.52 },
    ElementMeta { z: 9, symbol: "F", name_zh: "氟", color: "#22c55e", covalent_radius: 0.57, vdw_radius: 1.47 },
    ElementMeta { z: 10, symbol: "Ne", name_zh: "氖", color: "#38bdf8", covalent_radius: 0.58, vdw_radius: 1.54 },
    ElementMeta { z: 11, symbol: "Na", name_zh: "钠", color: "#a855f7", covalent_radius: 1.66, vdw_radius: 2.27 },
    ElementMeta { z: 12, symbol: "Mg", name_zh: "镁", color: "#4ade80", covalent_radius: 1.41, vdw_radius: 1.73 },
    ElementMeta { z: 13, symbol: "Al", name_zh: "铝", color: "#94a3b8", covalent_radius: 1.21, vdw_radius: 1.84 },
    ElementMeta { z: 14, symbol: "Si", name_zh: "硅", color: "#fbbf24", covalent_radius: 1.11, vdw_radius: 2.10 },
    ElementMeta { z: 15, symbol: "P", name_zh: "磷", color: "#f97316", covalent_radius: 1.07, vdw_radius: 1.80 },
    ElementMeta { z: 16, symbol: "S", name_zh: "硫", color: "#eab308", covalent_radius: 1.05, vdw_radius: 1.80 },
    ElementMeta { z: 17, symbol: "Cl", name_zh: "氯", color: "#10b981", covalent_radius: 1.02, vdw_radius: 1.75 },
    ElementMeta { z: 18, symbol: "Ar", name_zh: "氩", color: "#22d3ee", covalent_radius: 1.06, vdw_radius: 1.88 },
    ElementMeta { z: 19, symbol: "K", name_zh: "钾", color: "#9333ea", covalent_radius: 2.03, vdw_radius: 2.75 },
    ElementMeta { z: 20, symbol: "Ca", name_zh: "钙", color: "#16a34a", covalent_radius: 1.76, vdw_radius: 2.31 },
    ElementMeta { z: 21, symbol: "Sc", name_zh: "钪", color: "#cbd5e1", covalent_radius: 1.70, vdw_radius: 2.11 },
    ElementMeta { z: 22, symbol: "Ti", name_zh: "钛", color: "#94a3b8", covalent_radius: 1.60, vdw_radius: 2.00 },
    ElementMeta { z: 23, symbol: "V", name_zh: "钒", color: "#94a3b8", covalent_radius: 1.53, vdw_radius: 2.00 },
    ElementMeta { z: 24, symbol: "Cr", name_zh: "铬", color: "#60a5fa", covalent_radius: 1.39, vdw_radius: 2.00 },
    ElementMeta { z: 25, symbol: "Mn", name_zh: "锰", color: "#c084fc", covalent_radius: 1.39, vdw_radius: 2.00 },
    ElementMeta { z: 26, symbol: "Fe", name_zh: "铁", color: "#ea580c", covalent_radius: 1.32, vdw_radius: 2.00 },
    ElementMeta { z: 27, symbol: "Co", name_zh: "钴", color: "#f472b6", covalent_radius: 1.26, vdw_radius: 2.00 },
    ElementMeta { z: 28, symbol: "Ni", name_zh: "镍", color: "#22c55e", covalent_radius: 1.24, vdw_radius: 1.63 },
    ElementMeta { z: 29, symbol: "Cu", name_zh: "铜", color: "#d97706", covalent_radius: 1.32, vdw_radius: 1.40 },
    ElementMeta { z: 30, symbol: "Zn", name_zh: "锌", color: "#64748b", covalent_radius: 1.22, vdw_radius: 1.39 },
    ElementMeta { z: 31, symbol: "Ga", name_zh: "镓", color: "#a16207", covalent_radius: 1.22, vdw_radius: 1.87 },
    ElementMeta { z: 32, symbol: "Ge", name_zh: "锗", color: "#0d9488", covalent_radius: 1.20, vdw_radius: 2.11 },
    ElementMeta { z: 33, symbol: "As", name_zh: "砷", color: "#a855f7", covalent_radius: 1.19, vdw_radius: 1.85 },
    ElementMeta { z: 34, symbol: "Se", name_zh: "硒", color: "#f59e0b", covalent_radius: 1.20, vdw_radius: 1.90 },
    ElementMeta { z: 35, symbol: "Br", name_zh: "溴", color: "#b91c1c", covalent_radius: 1.20, vdw_radius: 1.85 },
    ElementMeta { z: 36, symbol: "Kr", name_zh: "氪", color: "#38bdf8", covalent_radius: 1.16, vdw_radius: 2.02 },
    ElementMeta { z: 44, symbol: "Ru", name_zh: "钌", color: "#06b6d4", covalent_radius: 1.46, vdw_radius: 2.05 },
    ElementMeta { z: 45, symbol: "Rh", name_zh: "铑", color: "#0891b2", covalent_radius: 1.42, vdw_radius: 2.00 },
    ElementMeta { z: 46, symbol: "Pd", name_zh: "钯", color: "#0e7490", covalent_radius: 1.39, vdw_radius: 1.63 },
    ElementMeta { z: 47, symbol: "Ag", name_zh: "银", color: "#cbd5e1", covalent_radius: 1.45, vdw_radius: 1.72 },
    ElementMeta { z: 53, symbol: "I", name_zh: "碘", color: "#7e22ce", covalent_radius: 1.39, vdw_radius: 1.98 },
    ElementMeta { z: 54, symbol: "Xe", name_zh: "氙", color: "#0284c7", covalent_radius: 1.40, vdw_radius: 2.16 },
    ElementMeta { z: 75, symbol: "Re", name_zh: "铼", color: "#38bdf8", covalent_radius: 1.51, vdw_radius: 2.05 },
    ElementMeta { z: 78, symbol: "Pt", name_zh: "铂", color: "#cbd5e1", covalent_radius: 1.36, vdw_radius: 1.75 },
    ElementMeta { z: 79, symbol: "Au", name_zh: "金", color: "#facc15", covalent_radius: 1.36, vdw_radius: 1.66 },
];

pub fn element_by_z(z: u8) -> &'static ElementMeta {
    ELEMENTS
        .iter()
        .find(|e| e.z == z)
        .unwrap_or(&ELEMENTS[0])
}

pub fn element_by_symbol(sym: &str) -> &'static ElementMeta {
    let clean = sym.trim();
    ELEMENTS
        .iter()
        .find(|e| e.symbol.eq_ignore_ascii_case(clean))
        .unwrap_or(&ELEMENTS[0])
}

pub fn atomic_symbol(z: u8) -> &'static str {
    element_by_z(z).symbol
}

pub fn make_atom(index: usize, symbol_or_z: &str, x: f64, y: f64, z: f64) -> Atom3D {
    let meta = if let Ok(zn) = symbol_or_z.trim().parse::<u8>() {
        element_by_z(zn)
    } else {
        element_by_symbol(symbol_or_z)
    };
    let sym = if meta.z == 0 && !symbol_or_z.trim().is_empty() {
        symbol_or_z.trim().to_string()
    } else {
        meta.symbol.to_string()
    };
    Atom3D {
        index,
        symbol: sym,
        atomic_number: meta.z,
        x,
        y,
        z,
        color: meta.color.to_string(),
        covalent_radius: meta.covalent_radius,
        vdw_radius: meta.vdw_radius,
        charge: None,
    }
}

fn is_monovalent_terminal(z: u8) -> bool {
    matches!(z, 1 | 9 | 17 | 35 | 53) // H, F, Cl, Br, I
}

fn infer_pair_bond_order(z1: u8, z2: u8, dist: f64, sum_rcov: f64) -> f64 {
    if is_monovalent_terminal(z1) || is_monovalent_terminal(z2) {
        return 1.0;
    }
    let (lo, hi) = if z1 <= z2 { (z1, z2) } else { (z2, z1) };
    match (lo, hi) {
        // C-C: triple <= 1.24, double <= 1.36, aromatic/conjugated 1.36..1.43, single > 1.43
        (6, 6) => {
            if dist <= 1.24 {
                3.0
            } else if dist <= 1.36 {
                2.0
            } else {
                1.0
            }
        }
        // C-N: triple <= 1.19, double <= 1.32, single > 1.32
        (6, 7) => {
            if dist <= 1.19 {
                3.0
            } else if dist <= 1.32 {
                2.0
            } else {
                1.0
            }
        }
        // C-O: triple (CO) <= 1.16, double (C=O) <= 1.27, single > 1.27
        (6, 8) => {
            if dist <= 1.16 {
                3.0
            } else if dist <= 1.27 {
                2.0
            } else {
                1.0
            }
        }
        // N-N: triple <= 1.14, double <= 1.29
        (7, 7) => {
            if dist <= 1.14 {
                3.0
            } else if dist <= 1.29 {
                2.0
            } else {
                1.0
            }
        }
        // N-O: double <= 1.25
        (7, 8) => {
            if dist <= 1.25 {
                2.0
            } else {
                1.0
            }
        }
        // O-O: double (O2) <= 1.26
        (8, 8) => {
            if dist <= 1.26 {
                2.0
            } else {
                1.0
            }
        }
        // C-S: double (C=S) <= 1.66
        (6, 16) => {
            if dist <= 1.66 {
                2.0
            } else {
                1.0
            }
        }
        // O-S (S=O) <= 1.52, O-P (P=O) <= 1.54
        (8, 16) => {
            if dist <= 1.52 {
                2.0
            } else {
                1.0
            }
        }
        (8, 15) => {
            if dist <= 1.54 {
                2.0
            } else {
                1.0
            }
        }
        // General heuristic for other p-block multiple bonds
        _ => {
            if dist < 0.78 * sum_rcov {
                3.0
            } else if dist < 0.87 * sum_rcov {
                2.0
            } else {
                1.0
            }
        }
    }
}

fn is_aromatic_bond_length(z1: u8, z2: u8, dist: f64) -> bool {
    let (lo, hi) = if z1 <= z2 { (z1, z2) } else { (z2, z1) };
    match (lo, hi) {
        (6, 6) => (1.35..=1.445).contains(&dist),
        (6, 7) => (1.30..=1.41).contains(&dist),
        (7, 7) => (1.27..=1.39).contains(&dist),
        (6, 8) => (1.31..=1.40).contains(&dist),
        (6, 16) => (1.67..=1.77).contains(&dist),
        (7, 8) => (1.30..=1.42).contains(&dist),
        _ => false,
    }
}

pub fn compute_bonds(atoms: &[Atom3D]) -> Vec<BondLink> {
    let mut bonds = Vec::new();
    let n = atoms.len();
    for i in 0..n {
        for j in (i + 1)..n {
            let a = &atoms[i];
            let b = &atoms[j];
            let dx = a.x - b.x;
            let dy = a.y - b.y;
            let dz = a.z - b.z;
            let dist = (dx * dx + dy * dy + dz * dz).sqrt();
            let sum_rcov = a.covalent_radius + b.covalent_radius;
            let threshold = 1.25 * sum_rcov;
            if dist > 0.35 && dist <= threshold {
                let order = infer_pair_bond_order(a.atomic_number, b.atomic_number, dist, sum_rcov);
                bonds.push(BondLink {
                    atom1: a.index,
                    atom2: b.index,
                    symbol1: a.symbol.clone(),
                    symbol2: b.symbol.clone(),
                    length: (dist * 10000.0).round() / 10000.0,
                    order,
                });
            }
        }
    }

    // Detect 5- and 6-membered conjugated/aromatic rings and mark their ring bonds as order 1.5
    if !bonds.is_empty() && n <= 2500 {
        let mut idx_by_atom: std::collections::HashMap<usize, usize> =
            std::collections::HashMap::with_capacity(n);
        for (pos, a) in atoms.iter().enumerate() {
            idx_by_atom.insert(a.index, pos);
        }
        let mut adj: Vec<Vec<(usize, usize)>> = vec![Vec::new(); n];
        for (bi, b) in bonds.iter().enumerate() {
            if let (Some(&u), Some(&v)) = (idx_by_atom.get(&b.atom1), idx_by_atom.get(&b.atom2)) {
                adj[u].push((v, bi));
                adj[v].push((u, bi));
            }
        }
        let mut aromatic_bond_flags = vec![false; bonds.len()];
        for (bi, b) in bonds.iter().enumerate() {
            let (Some(&u), Some(&v)) = (idx_by_atom.get(&b.atom1), idx_by_atom.get(&b.atom2)) else {
                continue;
            };
            if !is_aromatic_bond_length(atoms[u].atomic_number, atoms[v].atomic_number, b.length) {
                continue;
            }
            // BFS for shortest alternate path between u and v using only aromatic-eligible edges of length 4 or 5 (5- or 6-membered ring)
            let mut visited = vec![false; n];
            let mut queue = std::collections::VecDeque::new();
            visited[u] = true;
            queue.push_back((u, 0usize));
            let mut in_arom_ring = false;
            while let Some((cur, depth)) = queue.pop_front() {
                if depth >= 5 {
                    continue;
                }
                for &(nxt, eidx) in &adj[cur] {
                    if eidx == bi {
                        continue;
                    }
                    let eb = &bonds[eidx];
                    if !is_aromatic_bond_length(
                        atoms[cur].atomic_number,
                        atoms[nxt].atomic_number,
                        eb.length,
                    ) {
                        continue;
                    }
                    if nxt == v && (depth == 3 || depth == 4) {
                        in_arom_ring = true;
                        break;
                    }
                    if !visited[nxt] && nxt != v {
                        visited[nxt] = true;
                        queue.push_back((nxt, depth + 1));
                    }
                }
                if in_arom_ring {
                    break;
                }
            }
            if in_arom_ring {
                aromatic_bond_flags[bi] = true;
            }
        }
        for (bi, is_arom) in aromatic_bond_flags.into_iter().enumerate() {
            if is_arom {
                bonds[bi].order = 1.5;
            }
        }
    }

    bonds
}

pub fn compute_formula(atoms: &[Atom3D]) -> String {
    if atoms.is_empty() {
        return String::new();
    }
    let mut counts: BTreeMap<String, usize> = BTreeMap::new();
    for a in atoms {
        *counts.entry(a.symbol.clone()).or_insert(0) += 1;
    }
    // Hill system: C first, then H, then alphabetical
    let mut parts = Vec::new();
    if let Some(c) = counts.remove("C") {
        parts.push(if c == 1 {
            "C".to_string()
        } else {
            format!("C{c}")
        });
        if let Some(h) = counts.remove("H") {
            parts.push(if h == 1 {
                "H".to_string()
            } else {
                format!("H{h}")
            });
        }
    }
    for (sym, cnt) in counts {
        parts.push(if cnt == 1 {
            sym
        } else {
            format!("{sym}{cnt}")
        });
    }
    parts.join("")
}

/// Lightweight marker scan over text-based quantum chemistry logs (.out/.log). It lets the
/// inspection result honestly report which analyses are possible (frequencies, TD-DFT excited
/// states, thermochemistry, printed orbital eigenvalues) without requiring a Multiwfn run.
pub fn scan_format_markers(path: &Path) -> FormatMarkers {
    let mut markers = FormatMarkers::default();
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    if !matches!(ext.as_str(), "out" | "log") {
        return markers;
    }
    let Ok(mut file) = fs::File::open(path) else {
        return markers;
    };
    let mut bom = [0u8; 2];
    let n_bom = file.read(&mut bom).unwrap_or(0);
    let _ = std::io::Seek::seek(&mut file, std::io::SeekFrom::Start(0));
    let is_utf16 = n_bom == 2 && (bom == [0xFF, 0xFE] || bom == [0xFE, 0xFF]);

    let scan_line = |markers: &mut FormatMarkers, line: &str| {
        if line.contains("Standard orientation:")
            || line.contains("Input orientation:")
            || line.contains("CARTESIAN COORDINATES (ANGSTROEM)")
            || line.contains("CARTESIAN COORDINATES (A.U.)")
        {
            markers.geometry = true;
        }
        if line.contains("SCF Done:")
            || line.contains("FINAL SINGLE POINT ENERGY")
            || line.contains("Total Energy")
            || line.contains("E(B3LYP)")
            || line.contains("E(UHF)")
            || line.contains("E(RHF)")
        {
            markers.energy = true;
        }
        if line.contains("Frequencies --")
            || line.contains("VIBRATIONAL FREQUENCIES")
            || line.contains("NORMAL MODES")
            || line.contains("IR SPECTRUM")
            || line.contains("RAMAN SPECTRUM")
        {
            markers.vibrational = true;
        }
        if (line.contains("Excited State") && (line.contains("f=") || line.contains("eV")))
            || line.contains("ABSORPTION SPECTRUM VIA TRANSITION ELECTRIC DIPOLE MOMENTS")
            || line.contains("TD-DFT/TDA EXCITED STATES")
            || line.contains("ORCA EXCITED STATES")
            || line.contains("CIS/TD")
        {
            markers.excited = true;
        }
        if line.contains("Zero-point correction=")
            || line.contains("Thermal correction to Gibbs Free Energy=")
            || line.contains("Sum of electronic and thermal Free Energies=")
            || line.contains("GIBBS FREE ENERGY")
            || line.contains("Final Gibbs free energy")
        {
            markers.thermochemistry = true;
        }
        if line.contains("eigenvalues --")
            || line.contains("ORBITAL ENERGIES")
            || (line.contains("Alpha") && line.contains("virt."))
        {
            markers.orbital_table = true;
        }
    };

    if is_utf16 {
        let meta_len = file.metadata().map(|m| m.len()).unwrap_or(0);
        if meta_len <= 64 * 1024 * 1024 {
            let mut raw = Vec::new();
            if file.read_to_end(&mut raw).is_ok() {
                let decoded = decode_text_bytes(&raw);
                for line in decoded.lines() {
                    scan_line(&mut markers, line);
                }
                return markers;
            }
        }
    }

    let reader = std::io::BufReader::with_capacity(128 * 1024, file);
    for line in LossyLines::new(reader) {
        scan_line(&mut markers, &line);
    }
    markers
}

/// Fast direct parser for quantum chemistry formats. Uses BufReader streaming with early exit
/// so even multi-GB files (e.g. 5GB .fchk, 10GB .cube, 2GB .out) are parsed in milliseconds without high memory usage.
pub fn quick_inspect_file(path: &Path) -> (Vec<Atom3D>, WavefunctionSummary, Vec<OrbitalInfo>) {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let file_name_upper = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_uppercase();

    let Ok(mut file) = fs::File::open(path) else {
        return (Vec::new(), WavefunctionSummary::default(), Vec::new());
    };
    if matches!(ext.as_str(), "out" | "log") {
        let mut bom = [0u8; 2];
        let n_bom = file.read(&mut bom).unwrap_or(0);
        let _ = std::io::Seek::seek(&mut file, std::io::SeekFrom::Start(0));
        if n_bom == 2 && (bom == [0xFF, 0xFE] || bom == [0xFE, 0xFF]) {
            let meta_len = file.metadata().map(|m| m.len()).unwrap_or(0);
            if meta_len <= 64 * 1024 * 1024 {
                let mut raw = Vec::new();
                if file.read_to_end(&mut raw).is_ok() {
                    let decoded = decode_text_bytes(&raw);
                    return parse_gaussian_log_stream(std::io::Cursor::new(decoded.as_bytes()));
                }
            }
        }
    }
    let reader = std::io::BufReader::with_capacity(128 * 1024, file);

    if file_name_upper.starts_with("POSCAR") || file_name_upper.starts_with("CONTCAR") || ext == "vasp" {
        return parse_poscar_stream(reader);
    }

    match ext.as_str() {
        "fch" | "fchk" => parse_fchk_stream(reader),
        "cub" | "cube" => parse_cube_stream(reader),
        "xyz" => parse_xyz_stream(reader),
        "pdb" => parse_pdb_stream(reader),
        "cif" => parse_cif_stream(reader),
        "wfn" => parse_wfn_stream(reader),
        "wfx" => parse_wfx_stream(reader),
        "gjf" | "com" => parse_gjf_stream(reader),
        "out" | "log" => parse_gaussian_log_stream(reader),
        "molden" => parse_molden_stream(reader),
        _ => (Vec::new(), WavefunctionSummary::default(), Vec::new()),
    }
}

fn tag_orbital_label(orb_num: usize, homo_idx: usize) -> Option<String> {
    if homo_idx == 0 {
        return None;
    }
    if orb_num == homo_idx {
        Some("HOMO".to_string())
    } else if orb_num + 1 == homo_idx {
        Some("HOMO-1".to_string())
    } else if orb_num + 2 == homo_idx {
        Some("HOMO-2".to_string())
    } else if orb_num == homo_idx + 1 {
        Some("LUMO".to_string())
    } else if orb_num == homo_idx + 2 {
        Some("LUMO+1".to_string())
    } else if orb_num == homo_idx + 3 {
        Some("LUMO+2".to_string())
    } else {
        None
    }
}

fn tag_spin_orbital_label(local_num: usize, homo_local: usize, spin_tag: &str) -> Option<String> {
    if homo_local == 0 {
        return None;
    }
    if local_num == homo_local {
        Some(format!("HOMO({spin_tag})"))
    } else if local_num + 1 == homo_local {
        Some(format!("HOMO-1({spin_tag})"))
    } else if local_num == homo_local + 1 {
        Some(format!("LUMO({spin_tag})"))
    } else if local_num == homo_local + 2 {
        Some(format!("LUMO+1({spin_tag})"))
    } else {
        None
    }
}

pub(super) fn assign_orbital_labels(orbitals: &mut [OrbitalInfo]) {
    let has_spin_split = orbitals
        .iter()
        .any(|o| o.spin_type == "Alpha" || o.spin_type == "Beta");
    if has_spin_split {
        let mut alpha_pos = 0usize;
        let mut alpha_homo = 0usize;
        let mut beta_pos = 0usize;
        let mut beta_homo = 0usize;
        for o in orbitals.iter() {
            if o.spin_type == "Beta" {
                beta_pos += 1;
                if o.occupancy > 0.01 {
                    beta_homo = beta_pos;
                }
            } else {
                alpha_pos += 1;
                if o.occupancy > 0.01 {
                    alpha_homo = alpha_pos;
                }
            }
        }
        let mut a_i = 0usize;
        let mut b_i = 0usize;
        for o in orbitals.iter_mut() {
            if o.spin_type == "Beta" {
                b_i += 1;
                o.label = tag_spin_orbital_label(b_i, beta_homo, "β");
            } else {
                a_i += 1;
                o.label = tag_spin_orbital_label(a_i, alpha_homo, "α");
            }
        }
    } else {
        let homo_idx = orbitals
            .iter()
            .filter(|o| o.occupancy > 0.01)
            .map(|o| o.index)
            .max()
            .unwrap_or(0);
        for orb in orbitals.iter_mut() {
            orb.label = tag_orbital_label(orb.index, homo_idx);
        }
    }
}

pub fn enrich_homo_lumo(summary: &mut WavefunctionSummary, orbitals: &[OrbitalInfo]) {
    let round4 = |v: f64| (v * 10000.0).round() / 10000.0;
    let has_beta = orbitals.iter().any(|o| o.spin_type == "Beta");

    if has_beta {
        summary.is_unrestricted = Some(true);
        let alpha_orbs: Vec<&OrbitalInfo> =
            orbitals.iter().filter(|o| o.spin_type != "Beta").collect();
        let beta_orbs: Vec<&OrbitalInfo> =
            orbitals.iter().filter(|o| o.spin_type == "Beta").collect();

        let (a_homo, a_lumo) = frontier_pair(&alpha_orbs);
        if let Some(h) = a_homo {
            summary.alpha_homo_index = Some(h.index);
            summary.alpha_homo_energy_ev = Some(round4(h.energy_ev));
            summary.homo_index = Some(h.index);
            summary.homo_energy_ev = Some(round4(h.energy_ev));
        }
        if let Some(l) = a_lumo {
            summary.alpha_lumo_index = Some(l.index);
            summary.alpha_lumo_energy_ev = Some(round4(l.energy_ev));
            summary.lumo_index = Some(l.index);
            summary.lumo_energy_ev = Some(round4(l.energy_ev));
        }
        if let (Some(he), Some(le)) = (summary.alpha_homo_energy_ev, summary.alpha_lumo_energy_ev) {
            let g = round4(le - he);
            summary.alpha_gap_ev = Some(g);
            summary.homo_lumo_gap_ev = Some(g);
        }

        let (b_homo, b_lumo) = frontier_pair(&beta_orbs);
        if let Some(h) = b_homo {
            summary.beta_homo_index = Some(h.index);
            summary.beta_homo_energy_ev = Some(round4(h.energy_ev));
        }
        if let Some(l) = b_lumo {
            summary.beta_lumo_index = Some(l.index);
            summary.beta_lumo_energy_ev = Some(round4(l.energy_ev));
        }
        if let (Some(he), Some(le)) = (summary.beta_homo_energy_ev, summary.beta_lumo_energy_ev) {
            summary.beta_gap_ev = Some(round4(le - he));
        }
        return;
    }

    let refs: Vec<&OrbitalInfo> = orbitals.iter().collect();
    let (last_occ, first_vir) = frontier_pair(&refs);
    if let Some(h) = last_occ {
        summary.homo_index = Some(h.index);
        summary.homo_energy_ev = Some(round4(h.energy_ev));
    }
    if let Some(l) = first_vir {
        summary.lumo_index = Some(l.index);
        summary.lumo_energy_ev = Some(round4(l.energy_ev));
    }
    if let (Some(he), Some(le)) = (summary.homo_energy_ev, summary.lumo_energy_ev) {
        summary.homo_lumo_gap_ev = Some(round4(le - he));
    }
}

fn frontier_pair<'a>(orbs: &[&'a OrbitalInfo]) -> (Option<&'a OrbitalInfo>, Option<&'a OrbitalInfo>) {
    let mut last_occ: Option<&'a OrbitalInfo> = None;
    let mut first_vir: Option<&'a OrbitalInfo> = None;
    for &orb in orbs {
        if orb.occupancy > 0.01 {
            last_occ = Some(orb);
        } else if first_vir.is_none() {
            first_vir = Some(orb);
        }
    }
    (last_occ, first_vir)
}

mod fchk;
mod multiwfn_out;
mod spectra;
mod structure;
mod wfn_wfx;

use fchk::{parse_cube_stream, parse_fchk_stream, parse_gaussian_log_stream};
pub use multiwfn_out::*;
pub use spectra::*;
pub use structure::parse_xyz_text;
use structure::{
    parse_cif_stream, parse_gjf_stream, parse_pdb_stream, parse_poscar_stream, parse_xyz_stream,
};
use wfn_wfx::{parse_molden_stream, parse_wfn_stream, parse_wfx_stream};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_orbitals_and_gap() {
        let sample = r#"
 Orb:    12 Ene(au/eV):  -0.296447   -8.0667 Occ: 2.000000 Type:A+B
 Orb:    13 Ene(au/eV):  -0.296447   -8.0667 Occ: 2.000000 Type:A+B
 Orb:    14 Ene(au/eV):   0.025820    0.7026 Occ: 0.000000 Type:A+B
"#;
        let orbs = parse_orbitals(sample);
        assert_eq!(orbs.len(), 3);
        assert_eq!(orbs[1].label.as_deref(), Some("HOMO"));
        assert_eq!(orbs[2].label.as_deref(), Some("LUMO"));
        let mut summary = WavefunctionSummary::default();
        enrich_homo_lumo(&mut summary, &orbs);
        assert!((summary.homo_lumo_gap_ev.unwrap() - 8.7693).abs() < 1e-3);
    }

    #[test]
    fn test_parse_critical_points_multiwfn38_cpprop_format() {
        let cps_txt = "  2\n   1   0.00000000  -4.68040757   0.00000000  1\n   2   0.00000000   0.00000000   0.00000000  3\n";
        let cpprop_txt = r#"
 ----------------   CP     1,     Type (3,-3)   ----------------
 Density of all electrons:  0.4233954160E+00
 Laplacian of electron density: -0.1889174879E+02
 Electron localization function (ELF):  0.9999616866E+00
 ----------------   CP     2,     Type (3,+1)   ----------------
 Density of all electrons:  0.2091230000E-01
 Laplacian of electron density:  0.1589000000E+00
 Electron localization function (ELF):  0.7123400000E-01
"#;
        let cps = parse_critical_points("", Some(cps_txt), Some(cpprop_txt));
        assert_eq!(cps.len(), 2);
        assert!((cps[0].rho.unwrap() - 0.423395416).abs() < 1e-6);
        assert!((cps[0].laplacian.unwrap() + 18.89174879).abs() < 1e-5);
        assert!((cps[0].elf.unwrap() - 0.9999616866).abs() < 1e-6);
        assert!((cps[1].rho.unwrap() - 0.0209123).abs() < 1e-6);
        assert!((cps[1].laplacian.unwrap() - 0.1589).abs() < 1e-6);
    }

    #[test]
    fn test_parse_aromaticity_multiwfn38_outputs() {
        let out = r#"
 HOMA value is    0.987406
 Bird aromaticity index is   99.999997
 The multicenter bond order:    0.0862804242
 PDI value is    0.104762
 FLU value is    0.000000
 Shannon aromaticity index:    0.000000
"#;
        let res = parse_aromaticity(out);
        assert!((res.homa.unwrap() - 0.987406).abs() < 1e-6);
        assert!((res.bird.unwrap() - 99.999997).abs() < 1e-5);
        assert!((res.mci.unwrap() - 0.0862804242).abs() < 1e-6);
        assert!((res.pdi.unwrap() - 0.104762).abs() < 1e-6);
        assert!((res.flu.unwrap() - 0.0).abs() < 1e-6);
        assert!((res.shannon_index.unwrap() - 0.0).abs() < 1e-6);
    }

    #[test]
    fn test_parse_nci_points_2d_grid_preserves_mid_band_without_gap() {
        use std::fmt::Write;
        let mut txt = String::new();
        // 80,000 dense baseline points (< 0.002)
        for i in 0..80_000 {
            let x = -0.05 + 0.10 * ((i % 400) as f64 / 399.0);
            let y = 0.00005 + 0.0018 * ((i / 400) as f64 / 200.0);
            let _ = writeln!(txt, "{y:.6} 0.0 0.0 {x:.6}");
        }
        // 25,000 points forming a continuous H-bond spike from y=0.002 to y=0.050
        for i in 0..25_000 {
            let frac = i as f64 / 24_999.0;
            let y = 0.002 + 0.048 * frac;
            let x = -0.025 + 0.004 * ((i % 25) as f64 / 24.0 - 0.5);
            let _ = writeln!(txt, "{y:.6} 0.0 0.0 {x:.6}");
        }
        let sampled = parse_nci_points(&txt, 24_000);
        assert!(sampled.len() <= 24_000);
        assert!(sampled.len() > 1_000);
        // Crucial regression check: mid-band [0.003, 0.012) must remain densely populated (never decimated into a blank gap)
        let mid_band = sampled
            .iter()
            .filter(|p| p.rdg >= 0.003 && p.rdg < 0.012)
            .count();
        let top_band = sampled.iter().filter(|p| p.rdg >= 0.020).count();
        assert!(mid_band >= 150, "mid_band too sparse ({mid_band}), risk of missing chunk!");
        assert!(top_band >= 150, "top_band too sparse ({top_band})");
    }

    #[test]
    fn test_pbc_cif_poscar_and_pdb_cryst1_parsers() {
        let cif = r#"
data_hex_cof
_cell_length_a    22.55600
_cell_length_b    22.55600
_cell_length_c     6.80000
_cell_angle_alpha 90.0
_cell_angle_beta  90.0
_cell_angle_gamma 120.0
_symmetry_space_group_name_H-M 'P 1'
loop_
_atom_site_label
_atom_site_type_symbol
_atom_site_fract_x
_atom_site_fract_y
_atom_site_fract_z
O1 O 0.5000(2) 0.5000 0.2500
C1 C 0.0000 0.5000 0.0000
"#;
        let (atoms, summary, _) = parse_cif_stream(std::io::Cursor::new(cif.as_bytes()));
        assert_eq!(atoms.len(), 2);
        let cell = summary.unit_cell.expect("CIF unit cell parsed");
        assert!((cell.gamma - 120.0).abs() < 1e-6);
        assert_eq!(cell.space_group.as_deref(), Some("P 1"));
        assert!((atoms[0].z - 1.7).abs() < 1e-5);
        assert!((atoms[1].x - (-5.639)).abs() < 1e-3);

        let poscar = "\
Si diamond
1.0
  0.000000 2.715000 2.715000
  2.715000 0.000000 2.715000
  2.715000 2.715000 0.000000
Si
2
Direct
  0.00 0.00 0.00
  0.25 0.25 0.25
";
        let (patoms, psummary, _) = parse_poscar_stream(std::io::Cursor::new(poscar.as_bytes()));
        assert_eq!(patoms.len(), 2);
        let pcell = psummary.unit_cell.expect("POSCAR unit cell parsed");
        assert!((pcell.alpha - 60.0).abs() < 1e-4);
        assert!((patoms[1].x - 1.3575).abs() < 1e-4);

        let pdb = "CRYST1    5.589    5.589    4.695  90.00  90.00  90.00 P -4 21 m\nHETATM    1  C   URE A   1       0.000   2.794   1.541  1.00  0.00           C\nEND\n";
        let (datoms, dsummary, _) = parse_pdb_stream(std::io::Cursor::new(pdb.as_bytes()));
        assert_eq!(datoms.len(), 1);
        let dcell = dsummary.unit_cell.expect("PDB CRYST1 parsed");
        assert!((dcell.a - 5.589).abs() < 1e-4);
        assert_eq!(dcell.source, "PDB CRYST1");
    }

    #[test]
    fn test_parse_nci_points_single_fragment_intramolecular_fallback() {
        let txt = "\
0.00000000E+00 0.01500000E+00 0.01500000E+00 -0.02000000E+00
0.00000000E+00 0.03200000E+00 0.03200000E+00  0.01800000E+00
";
        let pts = parse_nci_points(txt, 1000);
        assert_eq!(pts.len(), 2, "Single-fragment intramolecular IGM/IGMH must fall back to dg_intra");
        assert!((pts[0].rdg - 0.015).abs() < 1e-6);
        assert!((pts[1].rdg - 0.032).abs() < 1e-6);
    }

    #[test]
    fn test_parse_bond_orders_laplacian_and_ibsi() {
        let lbo = "\
 The bond orders >=  0.050000
 #    1:    1(C )    2(H ):  0.826834
 #    2:    1(C )    5(Cl):  0.419510
";
        let lbo_entries = parse_bond_orders(lbo);
        assert_eq!(lbo_entries.len(), 2);
        assert_eq!(lbo_entries[0].atom1, "1(C)");
        assert_eq!(lbo_entries[0].atom2, "2(H)");
        assert!((lbo_entries[0].bond_order - 0.826834).abs() < 1e-6);

        let ibsi = "\
    1(C )    2(H )  Dist:  1.0903   Int(dg_pair): 0.45052   IBSI: 0.66878
    1(C )    5(Cl)  Dist:  1.8035   Int(dg_pair): 0.58930   IBSI: 0.31974
";
        let ibsi_entries = parse_bond_orders(ibsi);
        assert_eq!(ibsi_entries.len(), 2);
        assert!((ibsi_entries[0].bond_order - 0.66878).abs() < 1e-6);
        assert!((ibsi_entries[1].bond_order - 0.31974).abs() < 1e-6);
    }

    #[test]
    fn test_compute_bonds_single_double_triple_and_aromatic() {
        let mk = |idx: usize, sym: &str, x: f64, y: f64, z: f64| make_atom(idx, sym, x, y, z);
        // C-C single (1.53 A)
        let b_single = compute_bonds(&[mk(1, "C", 0.0, 0.0, 0.0), mk(2, "C", 1.53, 0.0, 0.0)]);
        assert_eq!(b_single.len(), 1);
        assert!((b_single[0].order - 1.0).abs() < 1e-6);

        // C=C double (1.33 A)
        let b_double = compute_bonds(&[mk(1, "C", 0.0, 0.0, 0.0), mk(2, "C", 1.33, 0.0, 0.0)]);
        assert_eq!(b_double.len(), 1);
        assert!((b_double[0].order - 2.0).abs() < 1e-6);

        // C#C triple (1.20 A)
        let b_triple = compute_bonds(&[mk(1, "C", 0.0, 0.0, 0.0), mk(2, "C", 1.20, 0.0, 0.0)]);
        assert_eq!(b_triple.len(), 1);
        assert!((b_triple[0].order - 3.0).abs() < 1e-6);

        // Benzene 6-membered aromatic ring (R = 1.395 A => C-C = 1.395 A => order 1.5)
        let mut ring = Vec::new();
        for k in 0..6 {
            let ang = (k as f64) * std::f64::consts::PI / 3.0;
            ring.push(mk(k + 1, "C", 1.395 * ang.cos(), 1.395 * ang.sin(), 0.0));
        }
        let b_arom = compute_bonds(&ring);
        assert_eq!(b_arom.len(), 6);
        assert!(b_arom.iter().all(|b| (b.order - 1.5).abs() < 1e-6));
    }

    #[test]
    fn test_decode_text_bytes_utf16_utf8_and_gbk() {
        let sample = "IR SPECTRUM\n  6:  1306.12  0.0020  10.16  0.0004 (0 0 0)\n";
        // UTF-16LE with BOM (Windows PowerShell redirection format)
        let mut u16le = vec![0xFFu8, 0xFEu8];
        for cu in sample.encode_utf16() {
            u16le.extend_from_slice(&cu.to_le_bytes());
        }
        assert_eq!(decode_text_bytes(&u16le), sample);

        // UTF-16BE with BOM
        let mut u16be = vec![0xFEu8, 0xFFu8];
        for cu in sample.encode_utf16() {
            u16be.extend_from_slice(&cu.to_be_bytes());
        }
        assert_eq!(decode_text_bytes(&u16be), sample);

        // UTF-8 BOM
        let mut u8bom = vec![0xEFu8, 0xBBu8, 0xBFu8];
        u8bom.extend_from_slice(sample.as_bytes());
        assert_eq!(decode_text_bytes(&u8bom), sample);

        // GBK Chinese bytes
        let (gbk_bytes, _, _) = GBK.encode("甲烷频率计算");
        assert_eq!(decode_text_bytes(&gbk_bytes), "甲烷频率计算");
    }

    #[test]
    fn test_parse_orca_ch4_ir_spectrum_ignores_scf_and_orbital_tables() {
        let orca_ch4 = "\
                                 * O   R   C   A *
                         Program Version 6.0.1  -  RELEASE   -
  1   -40.123456    0.000000    0.010000
  2   -40.234567   -0.020000    0.008700
 12   -40.512345    0.000000    0.000000

----------------
ORBITAL ENERGIES
----------------
  NO   OCC          E(Eh)            E(eV)
   0   2.0000     -9.894200      -269.2561
   1   2.0000     -0.623100       -16.9554

-----------------------
VIBRATIONAL FREQUENCIES
-----------------------
     0:       0.00 cm**-1
     1:       0.00 cm**-1
     2:       0.00 cm**-1
     3:       0.00 cm**-1
     4:       0.00 cm**-1
     5:       0.00 cm**-1
     6:    1306.12 cm**-1
     7:    1306.15 cm**-1
     8:    1306.18 cm**-1
     9:    1534.40 cm**-1
    10:    1534.42 cm**-1
    11:    2917.05 cm**-1
    12:    3019.20 cm**-1
    13:    3019.25 cm**-1
    14:    3019.30 cm**-1

-----------
IR SPECTRUM
-----------

 Mode   freq       eps      Int      T**2         TX        TY        TZ
       cm**-1   L/(mol*cm) km/mol    a.u.
----------------------------------------------------------------------------
  6:   1306.12   0.002910   14.70  0.000695  ( 0.026363  0.000000  0.000000)
  7:   1306.15   0.002910   14.70  0.000695  ( 0.000000  0.026363  0.000000)
  8:   1306.18   0.002910   14.70  0.000695  ( 0.000000  0.000000  0.026363)
  9:   1534.40   0.000000    0.00  0.000000  ( 0.000000  0.000000  0.000000)
 10:   1534.42   0.000000    0.00  0.000000  ( 0.000000  0.000000  0.000000)
 11:   2917.05   0.000000    0.00  0.000000  ( 0.000000  0.000000  0.000000)
 12:   3019.20   0.004420   22.34  0.000456  ( 0.021354  0.000000  0.000000)
 13:   3019.25   0.004420   22.34  0.000456  ( 0.000000  0.021354  0.000000)
 14:   3019.30   0.004420   22.34  0.000456  ( 0.000000  0.000000  0.021354)

* The epsilon (eps) is given for a Dirac delta lineshape.
The first frequency considered to be a vibration is 6

Summary of contributions to the inner energy U:
Electronic energy                ...   -40.51234500 Eh
Zero point energy                ...     0.04450000 Eh
Total correction                         0.04730000 Eh
Total Enthalpy                   ...   -40.46410000 Eh
Final Gibbs free energy          ...   -40.48520000 Eh
G-E(el)                          ...     0.02714500 Eh
";
        let peaks = parse_spectrum_peaks(orca_ch4, "IR");
        assert_eq!(peaks.len(), 9, "CH4 has exactly 9 vibrational modes in ORCA IR SPECTRUM");
        assert_eq!(peaks[0].index, 6);
        assert!((peaks[0].x_value - 1306.12).abs() < 1e-6);
        assert!((peaks[0].intensity - 14.70).abs() < 1e-6);
        assert!((peaks[3].intensity - 0.0).abs() < 1e-6);
        assert_eq!(peaks[8].index, 14);
        assert!((peaks[8].x_value - 3019.30).abs() < 1e-6);
        assert!((peaks[8].intensity - 22.34).abs() < 1e-6);

        let curve = build_spectrum_curve(&peaks, "IR", 20.0, "Gaussian", 300);
        assert!(curve.y_values.iter().copied().fold(0.0, f64::max) > 40.0);

        let thermo = parse_thermochemistry(orca_ch4);
        assert_eq!(thermo.frequencies.len(), 9);
        assert!((thermo.zero_point_energy.unwrap() - 0.0445).abs() < 1e-6);
        assert!((thermo.thermal_energy.unwrap() - 0.0473).abs() < 1e-6);
        assert!((thermo.enthalpy.unwrap() - (-40.4641 - -40.512345)).abs() < 1e-6);
        assert!((thermo.gibbs_free_energy.unwrap() - 0.027145).abs() < 1e-6);
    }

    #[test]
    fn test_parse_orca_log_without_ir_block_returns_empty_not_garbage() {
        let orca_sp = "\
                                 * O   R   C   A *
  1   -40.123456    0.000000    0.010000
  2   -40.234567   -0.020000    0.008700
ORBITAL ENERGIES
   0   2.0000     -9.894200      -269.2561
   1   2.0000     -0.623100       -16.9554
FINAL SINGLE POINT ENERGY -40.512345
";
        let peaks = parse_spectrum_peaks(orca_sp, "IR");
        assert!(peaks.is_empty(), "ORCA log without IR SPECTRUM must not scrape SCF/orbital rows");
    }

    #[test]
    fn test_parse_orca_legacy_ir_and_raman_formats() {
        let orca4_ir = "\
-----------
IR SPECTRUM
-----------
Mode   freq (cm**-1)   T**2         TX         TY         TZ
------------------------------------------------------------
  6:   1306.12         0.000695  ( 0.026363  0.000000  0.000000)
";
        let p_ir = parse_spectrum_peaks(orca4_ir, "IR");
        assert_eq!(p_ir.len(), 1);
        assert!((p_ir[0].x_value - 1306.12).abs() < 1e-6);
        assert!((p_ir[0].intensity - 0.000695).abs() < 1e-6);
        assert!(p_ir[0].label.contains("T²="));

        let orca_raman = "\
--------------
RAMAN SPECTRUM
--------------
 Mode   freq       Activity     Depolarization
       cm**-1     A**4/amu
-----------------------------------------------
  6:   1306.12      0.543210     0.750000
 11:   2917.05    112.400000     0.000000
";
        let p_ra = parse_spectrum_peaks(orca_raman, "Raman");
        assert_eq!(p_ra.len(), 2);
        assert!((p_ra[1].x_value - 2917.05).abs() < 1e-6);
        assert!((p_ra[1].intensity - 112.4).abs() < 1e-6);
    }

    #[test]
    fn test_parse_orca_uvvis_and_ecd_spectra() {
        let orca6_td = "\
                                 * O   R   C   A *
-----------------------------------------------------------------------------
         ABSORPTION SPECTRUM VIA TRANSITION ELECTRIC DIPOLE MOMENTS
-----------------------------------------------------------------------------
     Transition      Energy     Energy  Wavelength fosc(D2)      D2        DX        DY        DZ
                      (eV)      (cm-1)    (nm)                 (au**2)    (au)      (au)      (au)
-----------------------------------------------------------------------------
0-1A -> 1-1A         3.500000   28229.4   354.2   0.450000000   5.2500   0.1  0.2  2.2
0-1A -> 2-1A         4.800000   38714.6   258.3   0.120000000   1.0200   0.5  0.1  0.8

-----------
CD SPECTRUM
-----------
     Transition      Energy     Energy  Wavelength    R         MX        MY        MZ
                      (eV)      (cm-1)    (nm)    (1e-40*cgs)  (au)      (au)      (au)
-----------------------------------------------------------------------------
0-1A -> 1-1A         3.500000   28229.4   354.2   -15.2500      0.1       0.2       0.3
0-1A -> 2-1A         4.800000   38714.6   258.3    22.8000      0.1       0.2       0.3
";
        let uv = parse_spectrum_peaks(orca6_td, "UV-Vis");
        assert_eq!(uv.len(), 2);
        assert!((uv[0].x_value - 354.2).abs() < 1e-6);
        assert!((uv[0].intensity - 0.45).abs() < 1e-6);

        let ecd = parse_spectrum_peaks(orca6_td, "ECD");
        assert_eq!(ecd.len(), 2);
        assert!((ecd[0].intensity - (-15.25)).abs() < 1e-6);
        assert!((ecd[1].intensity - 22.80).abs() < 1e-6);
    }

    #[test]
    fn test_parse_orca_utf16le_coordinates_and_energy() {
        let orca_ch4 = "\
                                 * O   R   C   A *
---------------------------------
CARTESIAN COORDINATES (ANGSTROEM)
---------------------------------
  C      0.000000    0.000000    0.000000
  H      0.629118    0.629118    0.629118
  H     -0.629118   -0.629118    0.629118
  H     -0.629118    0.629118   -0.629118
  H      0.629118   -0.629118   -0.629118

----------------------------
FINAL SINGLE POINT ENERGY      -40.5123456789
";
        let (atoms, summary, _) =
            parse_gaussian_log_stream(std::io::Cursor::new(orca_ch4.as_bytes()));
        assert_eq!(atoms.len(), 5);
        assert_eq!(summary.formula.as_deref(), Some("CH4"));
        assert!((summary.total_energy_hartree.unwrap() - (-40.5123456789)).abs() < 1e-9);
    }
}
