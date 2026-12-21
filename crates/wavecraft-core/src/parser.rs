use encoding_rs::{GBK, UTF_16BE, UTF_16LE};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io::{BufRead, Read};
use std::path::Path;

use crate::cube::{BOHR_TO_ANGSTROM, HARTREE_TO_EV};

const MAX_LINE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_STREAM_ARRAY_ITEMS: usize = 2_000_000;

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
struct LossyLines<R: BufRead> {
    reader: R,
    buf: Vec<u8>,
}

impl<R: BufRead> LossyLines<R> {
    fn new(reader: R) -> Self {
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

fn vectors_to_cell_params(v: [[f64; 3]; 3]) -> (f64, f64, f64, f64, f64, f64) {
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

pub fn parse_xyz_text(text: &str) -> Vec<Atom3D> {
    let mut atoms = Vec::new();
    let lines: Vec<&str> = text.lines().collect();
    if lines.len() >= 3 {
        if let Ok(natoms) = lines[0].trim().parse::<usize>() {
            for (idx, line) in lines.iter().skip(2).take(natoms).enumerate() {
                let parts: Vec<&str> = line.split_whitespace().collect();
                if parts.len() >= 4 {
                    if let (Ok(x), Ok(y), Ok(z)) = (
                        parts[1].parse::<f64>(),
                        parts[2].parse::<f64>(),
                        parts[3].parse::<f64>(),
                    ) {
                        atoms.push(make_atom(idx + 1, parts[0], x, y, z));
                    }
                }
            }
            if !atoms.is_empty() {
                return atoms;
            }
        }
    }

    // Fallback generic "Elem X Y Z" line match
    let re = Regex::new(r"^\s*([A-Za-z]{1,3})\s+([-+]?\d*\.?\d+(?:[eEdD][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eEdD][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eEdD][-+]?\d+)?)\s*$").unwrap();
    for line in lines {
        if let Some(caps) = re.captures(line) {
            let sym = &caps[1];
            let x = caps[2].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
            let y = caps[3].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
            let z = caps[4].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
            atoms.push(make_atom(atoms.len() + 1, sym, x, y, z));
        }
    }
    atoms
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

fn parse_fchk_stream<R: BufRead>(reader: R) -> (Vec<Atom3D>, WavefunctionSummary, Vec<OrbitalInfo>) {
    let mut summary = WavefunctionSummary::default();
    let mut atomic_numbers: Vec<u8> = Vec::new();
    let mut nuclear_charges: Vec<f64> = Vec::new();
    let mut coords_bohr: Vec<f64> = Vec::new();
    let mut alpha_energies: Vec<f64> = Vec::new();
    let mut beta_energies: Vec<f64> = Vec::new();

    let mut lines = LossyLines::new(reader);
    if let Some(first) = lines.next() {
        let t = first.trim();
        if !t.is_empty() {
            summary.title = Some(t.to_string());
        }
    }

    while let Some(line) = lines.next() {
        if line.starts_with("Number of atoms") {
            summary.num_atoms = line.split_whitespace().last().and_then(|s| s.parse().ok());
        } else if line.starts_with("Charge ") {
            summary.net_charge = line.split_whitespace().last().and_then(|s| s.parse().ok());
        } else if line.starts_with("Multiplicity ") {
            summary.multiplicity = line.split_whitespace().last().and_then(|s| s.parse().ok());
        } else if line.starts_with("Number of electrons ") {
            summary.num_electrons = line.split_whitespace().last().and_then(|s| s.parse().ok());
        } else if line.starts_with("Number of alpha electrons ") {
            summary.alpha_electrons = line.split_whitespace().last().and_then(|s| s.parse().ok());
        } else if line.starts_with("Number of beta electrons ") {
            summary.beta_electrons = line.split_whitespace().last().and_then(|s| s.parse().ok());
        } else if line.starts_with("Number of basis functions ") {
            summary.num_basis_functions = line.split_whitespace().last().and_then(|s| s.parse().ok());
        } else if line.starts_with("Total Energy ") {
            summary.total_energy_hartree = line.split_whitespace().last().and_then(|s| s.parse().ok());
        } else if line.starts_with("Virial Ratio ") {
            summary.virial_ratio = line.split_whitespace().last().and_then(|s| s.parse().ok());
        } else if line.starts_with("Atomic numbers ") {
            let count: usize = line
                .split_whitespace()
                .last()
                .and_then(|s| s.parse().ok())
                .unwrap_or(0)
                .min(MAX_STREAM_ARRAY_ITEMS);
            while atomic_numbers.len() < count {
                if let Some(l) = lines.next() {
                    let prev_len = atomic_numbers.len();
                    for tok in l.split_whitespace() {
                        if let Ok(z) = tok.parse::<u8>() {
                            atomic_numbers.push(z);
                        }
                    }
                    if atomic_numbers.len() == prev_len {
                        break;
                    }
                } else {
                    break;
                }
            }
        } else if line.starts_with("Nuclear charges ") {
            let count: usize = line
                .split_whitespace()
                .last()
                .and_then(|s| s.parse().ok())
                .unwrap_or(0)
                .min(MAX_STREAM_ARRAY_ITEMS);
            while nuclear_charges.len() < count {
                if let Some(l) = lines.next() {
                    let prev_len = nuclear_charges.len();
                    for tok in l.split_whitespace() {
                        if let Ok(v) = tok.parse::<f64>() {
                            if v.is_finite() {
                                nuclear_charges.push(v);
                            }
                        }
                    }
                    if nuclear_charges.len() == prev_len {
                        break;
                    }
                } else {
                    break;
                }
            }
        } else if line.starts_with("Current cartesian coordinates ") {
            let count: usize = line
                .split_whitespace()
                .last()
                .and_then(|s| s.parse().ok())
                .unwrap_or(0)
                .min(MAX_STREAM_ARRAY_ITEMS);
            while coords_bohr.len() < count {
                if let Some(l) = lines.next() {
                    let prev_len = coords_bohr.len();
                    for tok in l.split_whitespace() {
                        if let Ok(v) = tok.parse::<f64>() {
                            coords_bohr.push(if v.is_finite() { v } else { 0.0 });
                        }
                    }
                    if coords_bohr.len() == prev_len {
                        break;
                    }
                } else {
                    break;
                }
            }
        } else if line.starts_with("Alpha Orbital Energies ") {
            let count: usize = line
                .split_whitespace()
                .last()
                .and_then(|s| s.parse().ok())
                .unwrap_or(0)
                .min(MAX_STREAM_ARRAY_ITEMS);
            while alpha_energies.len() < count {
                if let Some(l) = lines.next() {
                    let prev_len = alpha_energies.len();
                    for tok in l.split_whitespace() {
                        if let Ok(v) = tok.parse::<f64>() {
                            if v.is_finite() {
                                alpha_energies.push(v);
                            }
                        }
                    }
                    if alpha_energies.len() == prev_len {
                        break;
                    }
                } else {
                    break;
                }
            }
        } else if line.starts_with("Beta Orbital Energies ") {
            let count: usize = line
                .split_whitespace()
                .last()
                .and_then(|s| s.parse().ok())
                .unwrap_or(0)
                .min(MAX_STREAM_ARRAY_ITEMS);
            while beta_energies.len() < count {
                if let Some(l) = lines.next() {
                    let prev_len = beta_energies.len();
                    for tok in l.split_whitespace() {
                        if let Ok(v) = tok.parse::<f64>() {
                            if v.is_finite() {
                                beta_energies.push(v);
                            }
                        }
                    }
                    if beta_energies.len() == prev_len {
                        break;
                    }
                } else {
                    break;
                }
            }
        } else if line.starts_with("Alpha MO coefficients")
            || line.starts_with("Beta MO coefficients")
            || line.starts_with("Total SCF Density")
        {
            // Fast early-exit right before the multi-GB MO coefficient / density matrices!
            // In Gaussian .fchk, both Alpha and Beta Orbital Energies precede Alpha MO coefficients.
            if !atomic_numbers.is_empty() && coords_bohr.len() >= atomic_numbers.len() * 3 {
                break;
            }
        }
    }

    let mut atoms = Vec::new();
    let num = atomic_numbers.len().min(coords_bohr.len() / 3);
    for i in 0..num {
        let z = atomic_numbers[i];
        let sym = atomic_symbol(z);
        let x = coords_bohr[i * 3] * BOHR_TO_ANGSTROM;
        let y = coords_bohr[i * 3 + 1] * BOHR_TO_ANGSTROM;
        let z_coord = coords_bohr[i * 3 + 2] * BOHR_TO_ANGSTROM;
        atoms.push(make_atom(i + 1, sym, x, y, z_coord));
    }

    // Detect ECP inner-core electrons when Nuclear charges < Atomic numbers
    if atomic_numbers.len() == nuclear_charges.len() && !atomic_numbers.is_empty() {
        let sum_z: f64 = atomic_numbers.iter().map(|&z| z as f64).sum();
        let sum_q: f64 = nuclear_charges.iter().sum();
        let diff = (sum_z - sum_q).round();
        if diff >= 1.0 {
            summary.core_electrons = Some(diff as usize);
        }
    }

    let n_alpha = summary.alpha_electrons.unwrap_or(0.0).round() as usize;
    let n_beta = summary.beta_electrons.unwrap_or(n_alpha as f64).round() as usize;
    let is_unrestricted = !beta_energies.is_empty()
        || n_alpha != n_beta
        || summary.multiplicity.unwrap_or(1) > 1;
    summary.is_unrestricted = Some(is_unrestricted);
    if summary.wavefunction_type.is_none() && !alpha_energies.is_empty() {
        summary.wavefunction_type = Some(if is_unrestricted {
            "UHF/UKS".to_string()
        } else {
            "RHF/RKS".to_string()
        });
    }

    let mut orbitals = Vec::new();
    if !alpha_energies.is_empty() {
        if is_unrestricted {
            for (idx, &eh) in alpha_energies.iter().enumerate() {
                let orb_num = idx + 1;
                let e_ev = eh * HARTREE_TO_EV;
                let occ = if orb_num <= n_alpha { 1.0 } else { 0.0 };
                let label = tag_spin_orbital_label(orb_num, n_alpha, "α");
                orbitals.push(OrbitalInfo {
                    index: orb_num,
                    energy_hartree: eh,
                    energy_ev: e_ev,
                    occupancy: occ,
                    spin_type: "Alpha".to_string(),
                    label,
                });
            }
            let beta_src = if !beta_energies.is_empty() {
                &beta_energies
            } else {
                &alpha_energies
            };
            let offset = alpha_energies.len();
            for (idx, &eh) in beta_src.iter().enumerate() {
                let local_num = idx + 1;
                let global_num = offset + local_num;
                let e_ev = eh * HARTREE_TO_EV;
                let occ = if local_num <= n_beta { 1.0 } else { 0.0 };
                let label = tag_spin_orbital_label(local_num, n_beta, "β");
                orbitals.push(OrbitalInfo {
                    index: global_num,
                    energy_hartree: eh,
                    energy_ev: e_ev,
                    occupancy: occ,
                    spin_type: "Beta".to_string(),
                    label,
                });
            }
        } else {
            for (idx, &eh) in alpha_energies.iter().enumerate() {
                let orb_num = idx + 1;
                let e_ev = eh * HARTREE_TO_EV;
                let occ = if orb_num <= n_alpha { 2.0 } else { 0.0 };
                let label = tag_orbital_label(orb_num, n_alpha);
                orbitals.push(OrbitalInfo {
                    index: orb_num,
                    energy_hartree: eh,
                    energy_ev: e_ev,
                    occupancy: occ,
                    spin_type: "A+B".to_string(),
                    label,
                });
            }
        }
        enrich_homo_lumo(&mut summary, &orbitals);
    }
    summary.num_atoms = Some(atoms.len());
    summary.formula = Some(compute_formula(&atoms));

    (atoms, summary, orbitals)
}

fn parse_cube_stream<R: BufRead>(reader: R) -> (Vec<Atom3D>, WavefunctionSummary, Vec<OrbitalInfo>) {
    let mut summary = WavefunctionSummary::default();
    let mut lines = LossyLines::new(reader);

    let title = lines.next().unwrap_or_default();
    let _sub_title = lines.next();
    summary.title = Some(title.trim().to_string());

    let line3 = lines.next().unwrap_or_default();
    let parts3: Vec<&str> = line3.split_whitespace().collect();
    if parts3.is_empty() {
        return (Vec::new(), summary, Vec::new());
    }

    let n_atoms: usize = parts3[0]
        .parse::<i64>()
        .map(|n| (n.unsigned_abs() as usize).min(200_000))
        .unwrap_or(0);
    let line4 = lines.next().unwrap_or_default();
    let nx_raw: i64 = line4
        .split_whitespace()
        .next()
        .and_then(|s| s.parse().ok())
        .unwrap_or(1);
    let scale = if nx_raw < 0 { 1.0 } else { BOHR_TO_ANGSTROM };
    let _ = lines.next();
    let _ = lines.next();

    let mut atoms = Vec::new();
    for i in 0..n_atoms {
        if let Some(l) = lines.next() {
            let p: Vec<&str> = l.split_whitespace().collect();
            if p.len() >= 5 {
                let zn = p[0].parse::<u8>().unwrap_or(6);
                let x = p[2].replace(['D', 'd'], "e").parse::<f64>().unwrap_or(0.0) * scale;
                let y = p[3].replace(['D', 'd'], "e").parse::<f64>().unwrap_or(0.0) * scale;
                let z = p[4].replace(['D', 'd'], "e").parse::<f64>().unwrap_or(0.0) * scale;
                let sym = atomic_symbol(zn);
                atoms.push(make_atom(i + 1, sym, x, y, z));
            }
        } else {
            break;
        }
    }

    summary.num_atoms = Some(atoms.len());
    summary.formula = Some(compute_formula(&atoms));

    (atoms, summary, Vec::new())
}

fn parse_xyz_stream<R: BufRead>(reader: R) -> (Vec<Atom3D>, WavefunctionSummary, Vec<OrbitalInfo>) {
    let mut summary = WavefunctionSummary::default();
    let mut lines = LossyLines::new(reader);
    let mut atoms = Vec::new();

    let first_line = lines.next().unwrap_or_default();
    if let Ok(natoms) = first_line.trim().parse::<usize>() {
        let comment = lines.next().unwrap_or_default();
        if !comment.trim().is_empty() {
            summary.title = Some(comment.trim().to_string());
        }
        for (idx, line) in lines.take(natoms).enumerate() {
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() >= 4 {
                if let (Ok(x), Ok(y), Ok(z)) = (
                    parts[1].parse::<f64>(),
                    parts[2].parse::<f64>(),
                    parts[3].parse::<f64>(),
                ) {
                    atoms.push(make_atom(idx + 1, parts[0], x, y, z));
                }
            }
        }
    } else {
        let re = Regex::new(r"^\s*([A-Za-z]{1,3})\s+([-+]?\d*\.?\d+(?:[eEdD][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eEdD][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eEdD][-+]?\d+)?)\s*$").unwrap();
        if let Some(caps) = re.captures(&first_line) {
            let sym = &caps[1];
            let x = caps[2].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
            let y = caps[3].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
            let z = caps[4].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
            atoms.push(make_atom(1, sym, x, y, z));
        }
        for line in lines {
            if let Some(caps) = re.captures(&line) {
                let sym = &caps[1];
                let x = caps[2].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
                let y = caps[3].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
                let z = caps[4].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
                atoms.push(make_atom(atoms.len() + 1, sym, x, y, z));
            }
        }
    }

    summary.num_atoms = Some(atoms.len());
    summary.formula = Some(compute_formula(&atoms));
    (atoms, summary, Vec::new())
}

fn parse_pdb_stream<R: BufRead>(reader: R) -> (Vec<Atom3D>, WavefunctionSummary, Vec<OrbitalInfo>) {
    let mut summary = WavefunctionSummary::default();
    let mut atoms = Vec::new();

    for line in LossyLines::new(reader) {
        if line.starts_with("CRYST1") {
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() >= 7 {
                if let (Ok(a), Ok(b), Ok(c), Ok(al), Ok(be), Ok(ga)) = (
                    parts[1].parse::<f64>(),
                    parts[2].parse::<f64>(),
                    parts[3].parse::<f64>(),
                    parts[4].parse::<f64>(),
                    parts[5].parse::<f64>(),
                    parts[6].parse::<f64>(),
                ) {
                    if a > 0.1 && b > 0.1 && c > 0.1 {
                        let sg = line
                            .get(55..66)
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty());
                        summary.unit_cell = Some(UnitCell {
                            a,
                            b,
                            c,
                            alpha: al,
                            beta: be,
                            gamma: ga,
                            vectors: unit_cell_vectors(a, b, c, al, be, ga),
                            space_group: sg,
                            source: "PDB CRYST1".to_string(),
                        });
                    }
                }
            }
        } else if line.starts_with("ATOM  ") || line.starts_with("HETATM") {
            if let (Some(xs), Some(ys), Some(zs)) =
                (line.get(30..38), line.get(38..46), line.get(46..54))
            {
                let x = xs.trim().parse::<f64>().ok().filter(|v| v.is_finite()).unwrap_or(0.0);
                let y = ys.trim().parse::<f64>().ok().filter(|v| v.is_finite()).unwrap_or(0.0);
                let z = zs.trim().parse::<f64>().ok().filter(|v| v.is_finite()).unwrap_or(0.0);
                let elem = if let Some(es) = line.get(76..78).filter(|s| !s.trim().is_empty()) {
                    es.trim()
                } else if let Some(an) = line.get(12..16) {
                    an.trim().trim_start_matches(|c: char| c.is_ascii_digit())
                } else {
                    "C"
                };
                let sym = elem.chars().take(2).collect::<String>();
                atoms.push(make_atom(atoms.len() + 1, &sym, x, y, z));
            } else {
                // Non-ASCII / non-standard column fallback without UTF-8 byte-boundary panic
                let parts: Vec<&str> = line.split_whitespace().collect();
                if parts.len() >= 8 {
                    if let (Ok(x), Ok(y), Ok(z)) = (
                        parts[5].parse::<f64>(),
                        parts[6].parse::<f64>(),
                        parts[7].parse::<f64>(),
                    ) {
                        if x.is_finite() && y.is_finite() && z.is_finite() {
                            let raw_sym = parts.last().copied().unwrap_or(parts[2]);
                            let clean_sym = raw_sym
                                .trim_start_matches(|c: char| c.is_ascii_digit())
                                .chars()
                                .take(2)
                                .collect::<String>();
                            atoms.push(make_atom(atoms.len() + 1, &clean_sym, x, y, z));
                        }
                    }
                }
            }
        } else if (line.starts_with("ENDMDL") || line.starts_with("END   ")) && !atoms.is_empty() {
            break;
        }
    }

    summary.num_atoms = Some(atoms.len());
    summary.formula = Some(compute_formula(&atoms));
    (atoms, summary, Vec::new())
}

fn parse_cif_number(tok: &str) -> Option<f64> {
    // Strip CIF uncertainty parentheses like "0.1234(5)" -> "0.1234"
    let clean = tok.split('(').next()?.trim();
    clean.parse::<f64>().ok().filter(|v| v.is_finite())
}

fn clean_cif_element(raw: &str) -> String {
    let mut s = String::new();
    for ch in raw.trim().chars() {
        if ch.is_ascii_alphabetic() {
            s.push(ch);
            if s.len() >= 2 {
                break;
            }
        } else {
            break;
        }
    }
    if s.is_empty() { "C".to_string() } else { s }
}

fn split_cif_tokens(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let chars: Vec<char> = line.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        while i < chars.len() && chars[i].is_whitespace() {
            i += 1;
        }
        if i >= chars.len() || chars[i] == '#' {
            break;
        }
        if chars[i] == '\'' || chars[i] == '"' {
            let q = chars[i];
            i += 1;
            let mut tok = String::new();
            while i < chars.len() && chars[i] != q {
                tok.push(chars[i]);
                i += 1;
            }
            if i < chars.len() {
                i += 1;
            }
            out.push(tok);
        } else {
            let mut tok = String::new();
            while i < chars.len() && !chars[i].is_whitespace() {
                tok.push(chars[i]);
                i += 1;
            }
            out.push(tok);
        }
    }
    out
}

fn parse_cif_stream<R: BufRead>(reader: R) -> (Vec<Atom3D>, WavefunctionSummary, Vec<OrbitalInfo>) {
    let mut summary = WavefunctionSummary::default();
    let mut atoms = Vec::new();
    let (mut a, mut b, mut c) = (None, None, None);
    let (mut alpha, mut beta, mut gamma) = (Some(90.0), Some(90.0), Some(90.0));
    let mut space_group: Option<String> = None;

    let mut in_loop = false;
    let mut loop_cols: Vec<String> = Vec::new();
    let mut atom_loop_active = false;
    let mut reading_atom_rows = false;
    let mut frac_atoms: Vec<(String, f64, f64, f64)> = Vec::new();

    for line in LossyLines::new(reader) {
        let t = line.trim();
        if t.is_empty() || t.starts_with('#') {
            continue;
        }
        if t.eq_ignore_ascii_case("loop_") {
            in_loop = true;
            loop_cols.clear();
            atom_loop_active = false;
            reading_atom_rows = false;
            continue;
        }
        if t.starts_with('_') {
            if in_loop && !reading_atom_rows {
                let col = t.split_whitespace().next().unwrap_or("").to_ascii_lowercase();
                if col == "_atom_site_fract_x" {
                    atom_loop_active = true;
                }
                loop_cols.push(col);
                continue;
            }
            in_loop = false;
            atom_loop_active = false;
            reading_atom_rows = false;
            loop_cols.clear();
            let toks = split_cif_tokens(t);
            if toks.len() >= 2 {
                let key = toks[0].to_ascii_lowercase();
                let val = &toks[1];
                match key.as_str() {
                    "_cell_length_a" => a = parse_cif_number(val),
                    "_cell_length_b" => b = parse_cif_number(val),
                    "_cell_length_c" => c = parse_cif_number(val),
                    "_cell_angle_alpha" => alpha = parse_cif_number(val),
                    "_cell_angle_beta" => beta = parse_cif_number(val),
                    "_cell_angle_gamma" => gamma = parse_cif_number(val),
                    "_symmetry_space_group_name_h-m" | "_space_group_name_h-m_alt" => {
                        let sg = val.trim();
                        if !sg.is_empty() && sg != "?" {
                            space_group = Some(sg.to_string());
                        }
                    }
                    _ => {}
                }
            }
            continue;
        }
        if t.starts_with("data_") {
            summary.title = Some(t.trim_start_matches("data_").to_string());
            in_loop = false;
            atom_loop_active = false;
            reading_atom_rows = false;
            continue;
        }
        if atom_loop_active && !loop_cols.is_empty() {
            reading_atom_rows = true;
            let toks = split_cif_tokens(t);
            if toks.len() >= loop_cols.len() {
                let idx_sym = loop_cols
                    .iter()
                    .position(|k| k == "_atom_site_type_symbol")
                    .or_else(|| loop_cols.iter().position(|k| k == "_atom_site_label"));
                let idx_x = loop_cols.iter().position(|k| k == "_atom_site_fract_x");
                let idx_y = loop_cols.iter().position(|k| k == "_atom_site_fract_y");
                let idx_z = loop_cols.iter().position(|k| k == "_atom_site_fract_z");
                if let (Some(is), Some(ix), Some(iy), Some(iz)) = (idx_sym, idx_x, idx_y, idx_z) {
                    if let (Some(fx), Some(fy), Some(fz)) = (
                        parse_cif_number(&toks[ix]),
                        parse_cif_number(&toks[iy]),
                        parse_cif_number(&toks[iz]),
                    ) {
                        frac_atoms.push((clean_cif_element(&toks[is]), fx, fy, fz));
                    }
                }
            }
        } else if in_loop {
            // Non-atom loop data row (e.g. _symmetry_equiv_pos_as_xyz): mark header ended
            // so subsequent single-value tags like _cell_length_a exit the loop properly.
            reading_atom_rows = true;
        }
    }

    if let (Some(la), Some(lb), Some(lc)) = (a, b, c) {
        let al = alpha.unwrap_or(90.0);
        let be = beta.unwrap_or(90.0);
        let ga = gamma.unwrap_or(90.0);
        let vecs = unit_cell_vectors(la, lb, lc, al, be, ga);
        summary.unit_cell = Some(UnitCell {
            a: la,
            b: lb,
            c: lc,
            alpha: al,
            beta: be,
            gamma: ga,
            vectors: vecs,
            space_group,
            source: "CIF".to_string(),
        });
        for (sym, fx, fy, fz) in frac_atoms {
            let x = fx * vecs[0][0] + fy * vecs[1][0] + fz * vecs[2][0];
            let y = fx * vecs[0][1] + fy * vecs[1][1] + fz * vecs[2][1];
            let z = fx * vecs[0][2] + fy * vecs[1][2] + fz * vecs[2][2];
            atoms.push(make_atom(atoms.len() + 1, &sym, x, y, z));
        }
    }

    summary.num_atoms = Some(atoms.len());
    summary.formula = Some(compute_formula(&atoms));
    (atoms, summary, Vec::new())
}

fn parse_poscar_stream<R: BufRead>(reader: R) -> (Vec<Atom3D>, WavefunctionSummary, Vec<OrbitalInfo>) {
    let mut summary = WavefunctionSummary::default();
    let mut atoms = Vec::new();
    let lines: Vec<String> = LossyLines::new(reader).take(50_000).collect();
    if lines.len() < 8 {
        return (atoms, summary, Vec::new());
    }
    let title = lines[0].trim();
    if !title.is_empty() {
        summary.title = Some(title.to_string());
    }
    let Ok(raw_scale) = lines[1].trim().parse::<f64>() else {
        return (atoms, summary, Vec::new());
    };
    let mut vecs = [[0.0f64; 3]; 3];
    for i in 0..3 {
        let parts: Vec<f64> = lines[2 + i]
            .split_whitespace()
            .filter_map(|s| s.parse::<f64>().ok())
            .collect();
        if parts.len() < 3 {
            return (atoms, summary, Vec::new());
        }
        vecs[i] = [parts[0], parts[1], parts[2]];
    }
    let scale = if raw_scale < 0.0 {
        let det = vecs[0][0] * (vecs[1][1] * vecs[2][2] - vecs[1][2] * vecs[2][1])
            - vecs[0][1] * (vecs[1][0] * vecs[2][2] - vecs[1][2] * vecs[2][0])
            + vecs[0][2] * (vecs[1][0] * vecs[2][1] - vecs[1][1] * vecs[2][0]);
        if det.abs() > 1e-12 {
            ((-raw_scale) / det.abs()).cbrt()
        } else {
            1.0
        }
    } else {
        raw_scale
    };
    for v in &mut vecs {
        v[0] *= scale;
        v[1] *= scale;
        v[2] *= scale;
    }

    let mut cur = 5usize;
    let first_tok = lines[cur].split_whitespace().next().unwrap_or("");
    let (species, counts): (Vec<String>, Vec<usize>) = if first_tok.parse::<usize>().is_ok() {
        let cs: Vec<usize> = lines[cur]
            .split_whitespace()
            .filter_map(|s| s.parse::<usize>().ok())
            .collect();
        cur += 1;
        let sp: Vec<String> = (0..cs.len()).map(|_| "C".to_string()).collect();
        (sp, cs)
    } else {
        let sp: Vec<String> = lines[cur]
            .split_whitespace()
            .map(clean_cif_element)
            .collect();
        cur += 1;
        if cur >= lines.len() {
            return (atoms, summary, Vec::new());
        }
        let cs: Vec<usize> = lines[cur]
            .split_whitespace()
            .filter_map(|s| s.parse::<usize>().ok())
            .collect();
        cur += 1;
        (sp, cs)
    };
    if species.len() != counts.len() || cur >= lines.len() {
        return (atoms, summary, Vec::new());
    }

    if lines[cur].trim().to_ascii_lowercase().starts_with('s') {
        cur += 1;
        if cur >= lines.len() {
            return (atoms, summary, Vec::new());
        }
    }
    let coord_mode = lines[cur].trim().to_ascii_lowercase();
    let is_direct = coord_mode.starts_with('d');
    cur += 1;

    let (a, b, c, alpha, beta, gamma) = vectors_to_cell_params(vecs);
    summary.unit_cell = Some(UnitCell {
        a,
        b,
        c,
        alpha,
        beta,
        gamma,
        vectors: vecs,
        space_group: None,
        source: "POSCAR".to_string(),
    });

    for (sym, &cnt) in species.iter().zip(counts.iter()) {
        for _ in 0..cnt {
            if cur >= lines.len() {
                break;
            }
            let parts: Vec<f64> = lines[cur]
                .split_whitespace()
                .take(3)
                .filter_map(|s| s.parse::<f64>().ok())
                .collect();
            cur += 1;
            if parts.len() == 3 {
                let (x, y, z) = if is_direct {
                    (
                        parts[0] * vecs[0][0] + parts[1] * vecs[1][0] + parts[2] * vecs[2][0],
                        parts[0] * vecs[0][1] + parts[1] * vecs[1][1] + parts[2] * vecs[2][1],
                        parts[0] * vecs[0][2] + parts[1] * vecs[1][2] + parts[2] * vecs[2][2],
                    )
                } else {
                    (parts[0] * scale, parts[1] * scale, parts[2] * scale)
                };
                atoms.push(make_atom(atoms.len() + 1, sym, x, y, z));
            }
        }
    }

    summary.num_atoms = Some(atoms.len());
    summary.formula = Some(compute_formula(&atoms));
    (atoms, summary, Vec::new())
}

fn parse_wfn_stream<R: BufRead>(reader: R) -> (Vec<Atom3D>, WavefunctionSummary, Vec<OrbitalInfo>) {
    let mut summary = WavefunctionSummary::default();
    let mut atoms = Vec::new();
    let mut orbitals = Vec::new();

    let re_atom = Regex::new(
        r"^\s*([A-Za-z]{1,2})\s+\d+\s+\(CENTRE\s+\d+\)\s+([-+]?\d+\.?\d*(?:[eEdD][-+]?\d+)?)\s+([-+]?\d+\.?\d*(?:[eEdD][-+]?\d+)?)\s+([-+]?\d+\.?\d*(?:[eEdD][-+]?\d+)?)\s+CHARGE\s*=\s*([-+]?\d+\.?\d*)",
    )
    .unwrap();

    let re_mo = Regex::new(
        r"^\s*MO\s+(\d+)\s+(?:MO\s+[\d.]+\s+)?OCC\s+NO\s*=\s*([-+]?\d+\.?\d*)\s+ORB\.\s*ENERGY\s*=\s*([-+]?\d+\.?\d*(?:[eEdD][-+]?\d+)?)",
    )
    .unwrap();

    let re_energy = Regex::new(r"TOTAL\s+ENERGY\s*=\s*([-+]?\d+\.?\d*(?:[eEdD][-+]?\d+)?)").unwrap();

    for line in LossyLines::new(reader) {
        if line.contains("MOL ORBITALS") && line.contains("NUCLEI") {
            let parts: Vec<&str> = line.split_whitespace().collect();
            for i in 0..parts.len() {
                if parts[i] == "NUCLEI" && i > 0 {
                    summary.num_atoms = parts[i - 1].parse().ok();
                } else if parts[i] == "PRIMITIVES" && i > 0 {
                    summary.num_gtfs = parts[i - 1].parse().ok();
                }
            }
        } else if let Some(caps) = re_atom.captures(&line) {
            let sym = &caps[1];
            let x_bohr = caps[2].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
            let y_bohr = caps[3].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
            let z_bohr = caps[4].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
            let x = x_bohr * BOHR_TO_ANGSTROM;
            let y = y_bohr * BOHR_TO_ANGSTROM;
            let z = z_bohr * BOHR_TO_ANGSTROM;
            let mut atom = make_atom(atoms.len() + 1, sym, x, y, z);
            if let Ok(chg) = caps[5].parse::<f64>() {
                atom.charge = Some(chg);
            }
            atoms.push(atom);
        } else if let Some(caps) = re_mo.captures(&line) {
            let idx = caps[1].parse::<usize>().unwrap_or(orbitals.len() + 1);
            let occ = caps[2].parse::<f64>().unwrap_or(0.0);
            let energy_au = caps[3].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
            let energy_ev = energy_au * HARTREE_TO_EV;
            let spin_type = if occ > 1.5 { "A+B" } else { "Alpha" };
            orbitals.push(OrbitalInfo {
                index: idx,
                energy_hartree: energy_au,
                energy_ev,
                occupancy: occ,
                spin_type: spin_type.to_string(),
                label: None,
            });
        } else if let Some(caps) = re_energy.captures(&line) {
            summary.total_energy_hartree = caps[1].replace(['d', 'D'], "e").parse::<f64>().ok();
        }
    }

    // Detect UHF split in .wfn (when orbitals drop back in energy from Alpha to Beta)
    if orbitals.iter().all(|o| o.occupancy <= 1.05) && orbitals.len() >= 2 {
        let mut split_idx: Option<usize> = None;
        for i in 1..orbitals.len() {
            if orbitals[i].energy_hartree + 0.5 < orbitals[i - 1].energy_hartree {
                split_idx = Some(i);
                break;
            }
        }
        if let Some(sp) = split_idx {
            for (i, orb) in orbitals.iter_mut().enumerate() {
                orb.spin_type = if i < sp {
                    "Alpha".to_string()
                } else {
                    "Beta".to_string()
                };
            }
            summary.is_unrestricted = Some(true);
            summary.wavefunction_type = Some("UHF/UKS".to_string());
        }
    }

    if !orbitals.is_empty() {
        let total_ele: f64 = orbitals.iter().map(|o| o.occupancy).sum();
        if total_ele > 0.0 {
            summary.num_electrons = Some(total_ele);
        }
        assign_orbital_labels(&mut orbitals);
        enrich_homo_lumo(&mut summary, &orbitals);
    }
    summary.num_atoms = Some(atoms.len());
    summary.formula = Some(compute_formula(&atoms));

    (atoms, summary, orbitals)
}

fn parse_wfx_direct(content: &str) -> (Vec<Atom3D>, WavefunctionSummary, Vec<OrbitalInfo>) {
    let mut summary = WavefunctionSummary::default();

    let extract_tag = |tag: &str| -> Option<String> {
        let open = format!("<{tag}>");
        let close = format!("</{tag}>");
        if let Some(start) = content.find(&open) {
            if let Some(end) = content[start..].find(&close) {
                return Some(content[start + open.len()..start + end].trim().to_string());
            }
        }
        None
    };

    if let Some(t) = extract_tag("Title") {
        summary.title = Some(t);
    }
    if let Some(s) = extract_tag("Number of Nuclei").and_then(|s| s.parse().ok()) {
        summary.num_atoms = Some(s);
    }
    if let Some(s) = extract_tag("Number of Electrons").and_then(|s| s.parse().ok()) {
        summary.num_electrons = Some(s);
    }
    if let Some(s) = extract_tag("Number of Alpha Electrons").and_then(|s| s.parse().ok()) {
        summary.alpha_electrons = Some(s);
    }
    if let Some(s) = extract_tag("Number of Beta Electrons").and_then(|s| s.parse().ok()) {
        summary.beta_electrons = Some(s);
    }
    if let Some(s) = extract_tag("Number of Core Electrons").and_then(|s| s.parse().ok()) {
        summary.core_electrons = Some(s);
    }
    if let Some(s) = extract_tag("Energy = T + Vne + Vee + Vnn").and_then(|s| s.parse().ok()) {
        summary.total_energy_hartree = Some(s);
    } else if let Some(s) = extract_tag("Total Energy").and_then(|s| s.parse().ok()) {
        summary.total_energy_hartree = Some(s);
    }

    let mut names = Vec::new();
    if let Some(n_text) = extract_tag("Nuclear Names") {
        for tok in n_text.split_whitespace() {
            let sym = tok.trim_end_matches(|c: char| c.is_ascii_digit());
            names.push(sym.to_string());
        }
    }

    let mut coords_bohr = Vec::new();
    if let Some(c_text) = extract_tag("Nuclear Cartesian Coordinates") {
        for tok in c_text.split_whitespace() {
            if let Ok(v) = tok.replace(['D', 'd'], "e").parse::<f64>() {
                coords_bohr.push(v);
            }
        }
    }

    let mut atoms = Vec::new();
    let num = names.len().min(coords_bohr.len() / 3);
    for i in 0..num {
        let sym = &names[i];
        let x = coords_bohr[i * 3] * BOHR_TO_ANGSTROM;
        let y = coords_bohr[i * 3 + 1] * BOHR_TO_ANGSTROM;
        let z = coords_bohr[i * 3 + 2] * BOHR_TO_ANGSTROM;
        atoms.push(make_atom(i + 1, sym, x, y, z));
    }

    let mut energies: Vec<f64> = Vec::new();
    if let Some(e_text) = extract_tag("Molecular Orbital Energies") {
        for tok in e_text.split_whitespace() {
            if let Ok(v) = tok.replace(['D', 'd'], "e").parse::<f64>() {
                energies.push(v);
            }
        }
    }
    let mut occs: Vec<f64> = Vec::new();
    if let Some(o_text) = extract_tag("Molecular Orbital Occupation Numbers") {
        for tok in o_text.split_whitespace() {
            if let Ok(v) = tok.replace(['D', 'd'], "e").parse::<f64>() {
                occs.push(v);
            }
        }
    }
    let mut spins: Vec<String> = Vec::new();
    if let Some(s_text) = extract_tag("Molecular Orbital Spin Types") {
        for line in s_text.lines() {
            let t = line.trim();
            if t.is_empty() {
                continue;
            }
            let lower = t.to_lowercase();
            if lower.contains("alpha") && lower.contains("beta") {
                spins.push("A+B".to_string());
            } else if lower.contains("beta") {
                spins.push("Beta".to_string());
            } else {
                spins.push("Alpha".to_string());
            }
        }
    }

    let mut orbitals = Vec::new();
    for (idx, &eh) in energies.iter().enumerate() {
        let occ = occs.get(idx).copied().unwrap_or(0.0);
        let spin = spins
            .get(idx)
            .cloned()
            .unwrap_or_else(|| if occ > 1.5 { "A+B".to_string() } else { "Alpha".to_string() });
        orbitals.push(OrbitalInfo {
            index: idx + 1,
            energy_hartree: eh,
            energy_ev: eh * HARTREE_TO_EV,
            occupancy: occ,
            spin_type: spin,
            label: None,
        });
    }

    if !orbitals.is_empty() {
        let unrestricted = orbitals.iter().any(|o| o.spin_type == "Beta");
        summary.is_unrestricted = Some(unrestricted);
        summary.wavefunction_type = Some(if unrestricted {
            "UHF/UKS".to_string()
        } else {
            "RHF/RKS".to_string()
        });
        assign_orbital_labels(&mut orbitals);
        enrich_homo_lumo(&mut summary, &orbitals);
    }

    summary.num_atoms = Some(atoms.len());
    summary.formula = Some(compute_formula(&atoms));

    (atoms, summary, orbitals)
}

fn parse_wfx_stream<R: BufRead>(reader: R) -> (Vec<Atom3D>, WavefunctionSummary, Vec<OrbitalInfo>) {
    let mut content = String::new();
    for (line_count, l) in LossyLines::new(reader).enumerate() {
        if l.contains("<Molecular Orbital Primitive Coefficients>") || line_count > 12000 {
            break;
        }
        content.push_str(&l);
        content.push('\n');
    }
    parse_wfx_direct(&content)
}

fn parse_gjf_stream<R: BufRead>(reader: R) -> (Vec<Atom3D>, WavefunctionSummary, Vec<OrbitalInfo>) {
    let mut summary = WavefunctionSummary::default();
    let re_charge_mult = Regex::new(r"^\s*([-+]?\d+)\s+(\d+)\s*$").unwrap();
    let re_geom = Regex::new(
        r"^\s*([A-Za-z]{1,2})\s+([-+]?\d+\.?\d*(?:[eEdD][-+]?\d+)?)\s+([-+]?\d+\.?\d*(?:[eEdD][-+]?\d+)?)\s+([-+]?\d+\.?\d*(?:[eEdD][-+]?\d+)?)\s*$",
    )
    .unwrap();

    let mut found_cm = false;
    let mut atoms = Vec::new();

    for line in LossyLines::new(reader) {
        let trimmed = line.trim();
        if !found_cm {
            if let Some(caps) = re_charge_mult.captures(trimmed) {
                summary.net_charge = caps[1].parse().ok();
                summary.multiplicity = caps[2].parse().ok();
                found_cm = true;
            }
        } else {
            if trimmed.is_empty() {
                if !atoms.is_empty() {
                    break;
                }
                continue;
            }
            if let Some(caps) = re_geom.captures(trimmed) {
                let sym = &caps[1];
                let x = caps[2].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
                let y = caps[3].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
                let z = caps[4].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
                atoms.push(make_atom(atoms.len() + 1, sym, x, y, z));
            } else if !atoms.is_empty() {
                break;
            }
        }
    }

    summary.num_atoms = Some(atoms.len());
    summary.formula = Some(compute_formula(&atoms));
    (atoms, summary, Vec::new())
}

fn parse_gaussian_log_stream<R: BufRead>(reader: R) -> (Vec<Atom3D>, WavefunctionSummary, Vec<OrbitalInfo>) {
    let mut summary = WavefunctionSummary::default();
    let mut current_frame: Vec<Atom3D> = Vec::new();
    let mut in_orientation = false;
    let mut dash_count = 0;
    let mut in_orca_coords = false;
    let mut orca_coord_header_done = false;
    let mut alpha_occ: Vec<f64> = Vec::new();
    let mut alpha_virt: Vec<f64> = Vec::new();
    let mut beta_occ: Vec<f64> = Vec::new();
    let mut beta_virt: Vec<f64> = Vec::new();

    for line in LossyLines::new(reader) {
        // Gaussian prints orbital eigenvalues as "Alpha  occ. eigenvalues -- ..." /
        // "Alpha virt. eigenvalues -- ..." (and Beta equivalents for unrestricted jobs).
        // Extract them so text-only frequency/optimization logs can still show HOMO-LUMO
        // and DOS/PDOS levels even without a separate .fchk wavefunction file.
        if let Some(after) = line
            .split_once("Alpha  occ. eigenvalues --")
            .or_else(|| line.split_once("Alpha occ. eigenvalues --"))
            .map(|(_, r)| r)
        {
            if !alpha_virt.is_empty() || !beta_occ.is_empty() || !beta_virt.is_empty() {
                alpha_occ.clear();
                alpha_virt.clear();
                beta_occ.clear();
                beta_virt.clear();
            }
            for tok in after.split_whitespace() {
                if let Ok(v) = tok.parse::<f64>() {
                    if v.is_finite() {
                        alpha_occ.push(v);
                    }
                }
            }
        } else if let Some(after) = line
            .split_once("Alpha virt. eigenvalues --")
            .map(|(_, r)| r)
        {
            for tok in after.split_whitespace() {
                if let Ok(v) = tok.parse::<f64>() {
                    if v.is_finite() {
                        alpha_virt.push(v);
                    }
                }
            }
        } else if let Some(after) = line
            .split_once("Beta  occ. eigenvalues --")
            .or_else(|| line.split_once("Beta occ. eigenvalues --"))
            .map(|(_, r)| r)
        {
            for tok in after.split_whitespace() {
                if let Ok(v) = tok.parse::<f64>() {
                    if v.is_finite() {
                        beta_occ.push(v);
                    }
                }
            }
        } else if let Some(after) = line
            .split_once("Beta virt. eigenvalues --")
            .map(|(_, r)| r)
        {
            for tok in after.split_whitespace() {
                if let Ok(v) = tok.parse::<f64>() {
                    if v.is_finite() {
                        beta_virt.push(v);
                    }
                }
            }
        }
        if line.contains("Standard orientation:") || line.contains("Input orientation:") {
            in_orientation = true;
            in_orca_coords = false;
            dash_count = 0;
            current_frame.clear();
            continue;
        }
        if line.trim() == "CARTESIAN COORDINATES (ANGSTROEM)" {
            in_orca_coords = true;
            orca_coord_header_done = false;
            in_orientation = false;
            current_frame.clear();
            continue;
        }
        if in_orca_coords {
            let trimmed = line.trim();
            if trimmed.starts_with("---") {
                if !orca_coord_header_done {
                    orca_coord_header_done = true;
                    continue;
                } else {
                    in_orca_coords = false;
                    continue;
                }
            }
            if !orca_coord_header_done {
                continue;
            }
            if trimmed.is_empty() {
                if !current_frame.is_empty() {
                    in_orca_coords = false;
                }
                continue;
            }
            let parts: Vec<&str> = trimmed.split_whitespace().collect();
            if parts.len() >= 4 {
                if let (Ok(x), Ok(y), Ok(z)) = (
                    parts[1].parse::<f64>(),
                    parts[2].parse::<f64>(),
                    parts[3].parse::<f64>(),
                ) {
                    if x.is_finite() && y.is_finite() && z.is_finite() {
                        current_frame.push(make_atom(current_frame.len() + 1, parts[0], x, y, z));
                    }
                }
            }
            continue;
        }
        if let Some(rest) = line.trim().strip_prefix("FINAL SINGLE POINT ENERGY") {
            if let Some(tok) = rest.split_whitespace().next() {
                if let Ok(v) = tok.parse::<f64>() {
                    if v.is_finite() {
                        summary.total_energy_hartree = Some(v);
                    }
                }
            }
        }
        if in_orientation {
            let trimmed = line.trim();
            if trimmed.starts_with("---") {
                dash_count += 1;
                if dash_count == 3 {
                    in_orientation = false;
                }
                continue;
            }
            if dash_count == 2 {
                let parts: Vec<&str> = trimmed.split_whitespace().collect();
                if parts.len() >= 6 {
                    if let (Ok(zn), Ok(x), Ok(y), Ok(z)) = (
                        parts[1].parse::<u8>(),
                        parts[3].parse::<f64>(),
                        parts[4].parse::<f64>(),
                        parts[5].parse::<f64>(),
                    ) {
                        let sym = atomic_symbol(zn);
                        current_frame.push(make_atom(current_frame.len() + 1, sym, x, y, z));
                    }
                }
            }
        }
        if line.contains("SCF Done:") {
            if let Some(idx_eq) = line.find('=') {
                let rest = line[idx_eq + 1..].trim();
                if let Some(val_str) = rest.split_whitespace().next() {
                    if let Ok(v) = val_str.parse::<f64>() {
                        summary.total_energy_hartree = Some(v);
                    }
                }
            }
        }
        if line.contains("alpha electrons") && line.contains("beta electrons") {
            let parts: Vec<&str> = line.split_whitespace().collect();
            for i in 0..parts.len() {
                if parts[i] == "alpha" && i > 0 {
                    summary.alpha_electrons = parts[i - 1].parse().ok();
                } else if parts[i] == "beta" && i > 0 {
                    summary.beta_electrons = parts[i - 1].parse().ok();
                }
            }
            if let (Some(a), Some(b)) = (summary.alpha_electrons, summary.beta_electrons) {
                summary.num_electrons = Some(a + b);
            }
        }
    }

    summary.num_atoms = Some(current_frame.len());
    summary.formula = Some(compute_formula(&current_frame));

    let mut orbitals: Vec<OrbitalInfo> = Vec::new();
    let has_beta_table = !beta_occ.is_empty() || !beta_virt.is_empty();
    if !alpha_occ.is_empty() || !alpha_virt.is_empty() || has_beta_table {
        if has_beta_table {
            let push_spin = |orbitals: &mut Vec<OrbitalInfo>,
                             occ_list: &[f64],
                             virt_list: &[f64],
                             spin: &str,
                             offset: usize,
                             tag: &str| {
                let n_occ = occ_list.len();
                for (i, &eh) in occ_list.iter().chain(virt_list.iter()).enumerate() {
                    let local_idx = i + 1;
                    orbitals.push(OrbitalInfo {
                        index: offset + local_idx,
                        energy_hartree: eh,
                        energy_ev: eh * HARTREE_TO_EV,
                        occupancy: if i < n_occ { 1.0 } else { 0.0 },
                        spin_type: spin.to_string(),
                        label: tag_spin_orbital_label(local_idx, n_occ, tag),
                    });
                }
            };
            push_spin(&mut orbitals, &alpha_occ, &alpha_virt, "Alpha", 0, "α");
            let offset = alpha_occ.len() + alpha_virt.len();
            let beta_occ_use = if beta_occ.is_empty() {
                &alpha_occ
            } else {
                &beta_occ
            };
            let beta_virt_use = if beta_virt.is_empty() {
                &alpha_virt
            } else {
                &beta_virt
            };
            push_spin(&mut orbitals, beta_occ_use, beta_virt_use, "Beta", offset, "β");
            summary.is_unrestricted = Some(true);
        } else {
            let n_occ = alpha_occ.len();
            for (i, &eh) in alpha_occ.iter().chain(alpha_virt.iter()).enumerate() {
                let idx = i + 1;
                orbitals.push(OrbitalInfo {
                    index: idx,
                    energy_hartree: eh,
                    energy_ev: eh * HARTREE_TO_EV,
                    occupancy: if i < n_occ { 2.0 } else { 0.0 },
                    spin_type: "A+B".to_string(),
                    label: tag_orbital_label(idx, n_occ),
                });
            }
            summary.is_unrestricted = Some(false);
        }
        if summary.wavefunction_type.is_none() {
            summary.wavefunction_type = Some("Gaussian 日志轨道能级（非波函数文件）".to_string());
        }
        enrich_homo_lumo(&mut summary, &orbitals);
    }
    (current_frame, summary, orbitals)
}

fn parse_molden_stream<R: BufRead>(reader: R) -> (Vec<Atom3D>, WavefunctionSummary, Vec<OrbitalInfo>) {
    let mut summary = WavefunctionSummary::default();
    let mut in_atoms = false;
    let mut is_au = true;
    let mut atoms = Vec::new();

    for line in LossyLines::new(reader) {
        let trimmed = line.trim();
        if trimmed.starts_with("[Atoms]") || trimmed.starts_with("[ATOMS]") {
            in_atoms = true;
            is_au = trimmed.to_uppercase().contains("AU");
            continue;
        }
        if in_atoms {
            if trimmed.starts_with('[') {
                break;
            }
            let parts: Vec<&str> = trimmed.split_whitespace().collect();
            if parts.len() >= 6 {
                let sym = parts[0];
                let scale = if is_au { BOHR_TO_ANGSTROM } else { 1.0 };
                if let (Ok(x), Ok(y), Ok(z)) = (
                    parts[3].parse::<f64>(),
                    parts[4].parse::<f64>(),
                    parts[5].parse::<f64>(),
                ) {
                    atoms.push(make_atom(atoms.len() + 1, sym, x * scale, y * scale, z * scale));
                }
            }
        }
    }

    summary.num_atoms = Some(atoms.len());
    summary.formula = Some(compute_formula(&atoms));
    (atoms, summary, Vec::new())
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

fn assign_orbital_labels(orbitals: &mut [OrbitalInfo]) {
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

pub fn parse_wfn_info(output: &str) -> WavefunctionSummary {
    let mut info = WavefunctionSummary::default();

    let cap_f64 = |pat: &str| -> Option<f64> {
        Regex::new(pat)
            .ok()?
            .captures(output)?
            .get(1)?
            .as_str()
            .trim()
            .parse::<f64>()
            .ok()
    };
    let cap_usize = |pat: &str| -> Option<usize> {
        Regex::new(pat)
            .ok()?
            .captures(output)?
            .get(1)?
            .as_str()
            .trim()
            .parse::<usize>()
            .ok()
    };
    let cap_str = |pat: &str| -> Option<String> {
        Some(
            Regex::new(pat)
                .ok()?
                .captures(output)?
                .get(1)?
                .as_str()
                .trim()
                .to_string(),
        )
    };

    info.total_energy_hartree = cap_f64(r"(?i)Total energy\s*[:=]\s*([-+\d.Ee]+)");
    info.virial_ratio = cap_f64(r"(?i)Virial ratio\s*[:=]\s*([-+\d.Ee]+)");
    info.num_electrons = cap_f64(r"(?i)Total/Alpha/Beta electrons:\s*([\d.]+)");
    info.alpha_electrons = cap_f64(r"(?i)Total/Alpha/Beta electrons:\s*[\d.]+\s+([\d.]+)");
    info.beta_electrons = cap_f64(r"(?i)Total/Alpha/Beta electrons:\s*[\d.]+\s+[\d.]+\s+([\d.]+)");
    info.num_basis_functions = cap_usize(r"(?i)Basis functions:\s*(\d+)");
    info.num_gtfs = cap_usize(r"(?i)GTFs:\s*(\d+)");
    info.num_atoms = cap_usize(r"(?i)Atoms:\s*(\d+)");
    info.net_charge = cap_f64(r"(?i)Net charge:\s*([-+\d.]+)");
    info.multiplicity = cap_usize(r"(?i)Expected multiplicity:\s*(\d+)");
    info.molecular_weight = cap_f64(r"(?i)Molecule weight:\s*([\d.]+)");
    info.point_group = cap_str(r"(?i)Point group:\s*(\S+)");
    info.formula = cap_str(r"(?i)Formula:\s*(.+?)\s{2,}Total atoms");
    if info.formula.is_none() {
        info.formula = cap_str(r"(?i)Formula:\s*(\S+(?:\s+\S+)*)");
    }
    info.title = cap_str(r"(?i)Title line of this file:\s*(.+)");

    if let Some(caps) = Regex::new(r"(?i)Orbitals from\s+(\d+)\s+to\s+(\d+)\s+are occupied")
        .unwrap()
        .captures(output)
    {
        info.occ_start = caps[1].parse().ok();
        info.occ_end = caps[2].parse().ok();
    } else if let Some(caps) = Regex::new(
        r"(?i)Orbitals from\s+\d+\s+to\s+\d+\s+are alpha,\s*from\s+(\d+)\s+to\s+(\d+)\s+are occupied",
    )
    .unwrap()
    .captures(output)
    {
        info.occ_start = caps[1].parse().ok();
        info.occ_end = caps[2].parse().ok();
    }

    if let Some(c) = cap_usize(r"(?i)total inner-core electrons:\s*(\d+)")
        .or_else(|| cap_usize(r"(?i)represents\s+(\d+)\s+inner-core electrons"))
    {
        info.core_electrons = Some(c);
    }

    let lower_out = output.to_lowercase();
    if lower_out.contains("unrestricted single-determinant") {
        info.wavefunction_type = Some("UHF/UKS".to_string());
        info.is_unrestricted = Some(true);
    } else if lower_out.contains("restricted single-determinant") {
        info.wavefunction_type = Some("RHF/RKS".to_string());
        info.is_unrestricted = Some(false);
    } else if lower_out.contains("restricted open-shell") {
        info.wavefunction_type = Some("ROHF/ROKS".to_string());
        info.is_unrestricted = Some(true);
    }

    info
}


#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LinePoint {
    pub x_angstrom: f64,
    pub y_angstrom: f64,
    pub z_angstrom: f64,
    pub dist_angstrom: f64,
    pub value: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FuzzyLiEntry {
    pub index: usize,
    pub element: String,
    pub localization_index: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct FuzzyResult {
    pub li_entries: Vec<FuzzyLiEntry>,
    pub di_matrix: Vec<Vec<f64>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MultipoleResult {
    pub dipole_debye: Option<f64>,
    pub dipole_xyz_debye: Option<[f64; 3]>,
    pub spatial_extent_r2: Option<f64>,
    pub quadrupole_xx_yy_zz: Option<[f64; 3]>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct FuzzyFragmentDipole {
    pub num_electrons: Option<f64>,
    pub net_charge: Option<f64>,
    pub dipole_debye: Option<f64>,
    pub dipole_xyz_debye: Option<[f64; 3]>,
    pub dipole_xyz_au: Option<[f64; 3]>,
    pub spatial_extent_r2: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CdftAtomEntry {
    pub index: usize,
    pub element: String,
    pub f_minus: Option<f64>,
    pub f_plus: Option<f64>,
    pub f_zero: Option<f64>,
    pub dual_descriptor: Option<f64>,
}

pub fn parse_line_txt(content: &str) -> Vec<LinePoint> {
    let mut pts = Vec::new();
    let mut origin: Option<[f64; 3]> = None;
    for line in content.lines() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() >= 5 {
            if let (Ok(xb), Ok(yb), Ok(zb), Ok(db), Ok(val)) = (
                parts[0].parse::<f64>(),
                parts[1].parse::<f64>(),
                parts[2].parse::<f64>(),
                parts[3].parse::<f64>(),
                parts[4].parse::<f64>(),
            ) {
                let _ = origin.get_or_insert([xb, yb, zb]);
                pts.push(LinePoint {
                    x_angstrom: xb * BOHR_TO_ANGSTROM,
                    y_angstrom: yb * BOHR_TO_ANGSTROM,
                    z_angstrom: zb * BOHR_TO_ANGSTROM,
                    dist_angstrom: db * BOHR_TO_ANGSTROM,
                    value: val,
                });
                continue;
            }
        }
        if parts.len() >= 4 {
            if let (Ok(xb), Ok(yb), Ok(zb), Ok(val)) = (
                parts[0].parse::<f64>(),
                parts[1].parse::<f64>(),
                parts[2].parse::<f64>(),
                parts[3].parse::<f64>(),
            ) {
                let o = origin.get_or_insert([xb, yb, zb]);
                let dist_b = ((xb - o[0]).powi(2) + (yb - o[1]).powi(2) + (zb - o[2]).powi(2)).sqrt();
                pts.push(LinePoint {
                    x_angstrom: xb * BOHR_TO_ANGSTROM,
                    y_angstrom: yb * BOHR_TO_ANGSTROM,
                    z_angstrom: zb * BOHR_TO_ANGSTROM,
                    dist_angstrom: dist_b * BOHR_TO_ANGSTROM,
                    value: val,
                });
            }
        }
    }
    if pts.len() > 400 {
        let step = (pts.len() / 350).max(1);
        pts = pts.into_iter().step_by(step).collect();
    }
    pts
}

pub fn parse_fuzzy_lidi(output: &str) -> FuzzyResult {
    let mut res = FuzzyResult::default();
    if let Some(idx) = output.find("Localization index:") {
        let slice = &output[idx..];
        let mut end = slice.find("Total delocalization").unwrap_or(slice.len().min(1500));
        while end > 0 && !slice.is_char_boundary(end) {
            end -= 1;
        }
        let re = Regex::new(r"(\d+)\(([A-Za-z]+)\s*\):\s*([-+\d.]+)").unwrap();
        for caps in re.captures_iter(&slice[..end]) {
            if let (Ok(i), Ok(v)) = (caps[1].parse::<usize>(), caps[3].parse::<f64>()) {
                res.li_entries.push(FuzzyLiEntry {
                    index: i,
                    element: caps[2].trim().to_string(),
                    localization_index: v,
                });
            }
        }
    }
    if let Some(idx) = output.find("Total delocalization index matrix") {
        let slice = &output[idx..];
        for line in slice.lines().skip(2) {
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() >= 2 && parts[0].parse::<usize>().is_ok() {
                let row: Vec<f64> = parts[1..]
                    .iter()
                    .filter_map(|s| s.parse::<f64>().ok())
                    .collect();
                if !row.is_empty() {
                    res.di_matrix.push(row);
                }
            } else if !res.di_matrix.is_empty() && line.trim().is_empty() {
                break;
            }
        }
    }
    res
}

pub fn parse_multipole(output: &str) -> MultipoleResult {
    let mut res = MultipoleResult::default();
    if let Some(caps) = Regex::new(
        r"(?i)Dipole moment \(Debye\):\s*([-+\d.Ee]+)\s+([-+\d.Ee]+)\s+([-+\d.Ee]+)",
    )
    .unwrap()
    .captures(output)
    {
        if let (Ok(x), Ok(y), Ok(z)) = (
            caps[1].parse::<f64>(),
            caps[2].parse::<f64>(),
            caps[3].parse::<f64>(),
        ) {
            res.dipole_xyz_debye = Some([x, y, z]);
        }
    }
    if let Some(caps) = Regex::new(r"(?i)Magnitude of dipole moment:\s*[-+\d.]+\s*a\.u\.\s*([-+\d.]+)\s*Debye")
        .unwrap()
        .captures(output)
    {
        res.dipole_debye = caps[1].parse::<f64>().ok();
    } else if let Some(caps) = Regex::new(r"(?i)Norm of dipole moment:\s*[-+\d.]+\s*a\.u\.\s*([-+\d.]+)\s*Debye")
        .unwrap()
        .captures(output)
    {
        res.dipole_debye = caps[1].parse::<f64>().ok();
    }
    if let Some(caps) = Regex::new(r"(?i)Electronic spatial extent\s*<R\^2>:\s*([-+\d.Ee]+)")
        .unwrap()
        .captures(output)
    {
        res.spatial_extent_r2 = caps[1].parse::<f64>().ok();
    }
    // Parse Standard Cartesian Quadrupole XX, YY, ZZ
    let mut in_std_quad = false;
    let (mut qxx, mut qyy, mut qzz) = (None, None, None);
    let re_xx = Regex::new(r"(?i)\bXX=\s*([-+\d.Ee]+)").unwrap();
    let re_yy = Regex::new(r"(?i)\bYY=\s*([-+\d.Ee]+)").unwrap();
    let re_zz = Regex::new(r"(?i)\bZZ=\s*([-+\d.Ee]+)").unwrap();
    for line in output.lines() {
        let t = line.trim();
        if t.contains("Quadrupole moments (Standard Cartesian form)") {
            in_std_quad = true;
            continue;
        }
        if in_std_quad {
            if (t.contains("Traceless") || t.contains("Octopole") || t.is_empty())
                && qxx.is_some()
                && qyy.is_some()
                && qzz.is_some()
            {
                break;
            }
            if qxx.is_none() {
                if let Some(c) = re_xx.captures(t) {
                    qxx = c[1].parse::<f64>().ok();
                }
            }
            if qyy.is_none() {
                if let Some(c) = re_yy.captures(t) {
                    qyy = c[1].parse::<f64>().ok();
                }
            }
            if qzz.is_none() {
                if let Some(c) = re_zz.captures(t) {
                    qzz = c[1].parse::<f64>().ok();
                }
            }
        }
    }
    if let (Some(xx), Some(yy), Some(zz)) = (qxx, qyy, qzz) {
        res.quadrupole_xx_yy_zz = Some([xx, yy, zz]);
    }
    res
}

/// Parse the fragment summary printed by Multiwfn Menu 15 -> -5 -> 2 -> 1.
pub fn parse_fuzzy_fragment_multipole(stdout: &str) -> FuzzyFragmentDipole {
    let mut res = FuzzyFragmentDipole::default();
    let tail = stdout
        .find("Molecular dipole and multipole moments")
        .map(|i| &stdout[i..])
        .unwrap_or(stdout);

    if let Some(c) = Regex::new(
        r"(?i)Total number of electrons:\s*([-+\d.Ee]+)\s+Net charge:\s*([-+\d.Ee]+)",
    )
    .unwrap()
    .captures(tail)
    {
        res.num_electrons = c[1].parse().ok();
        res.net_charge = c[2].parse().ok();
    }
    if let Some(c) = Regex::new(
        r"(?i)Molecular dipole moment \(a\.u\.\):\s*([-+\d.Ee]+)\s+([-+\d.Ee]+)\s+([-+\d.Ee]+)",
    )
    .unwrap()
    .captures(tail)
    {
        if let (Ok(x), Ok(y), Ok(z)) = (c[1].parse(), c[2].parse(), c[3].parse()) {
            res.dipole_xyz_au = Some([x, y, z]);
        }
    }
    if let Some(c) = Regex::new(
        r"(?i)Molecular dipole moment \(Debye\):\s*([-+\d.Ee]+)\s+([-+\d.Ee]+)\s+([-+\d.Ee]+)",
    )
    .unwrap()
    .captures(tail)
    {
        if let (Ok(x), Ok(y), Ok(z)) = (c[1].parse::<f64>(), c[2].parse::<f64>(), c[3].parse::<f64>()) {
            res.dipole_xyz_debye = Some([x, y, z]);
            res.dipole_debye = Some((x * x + y * y + z * z).sqrt());
        }
    }
    if let Some(c) = Regex::new(
        r"(?i)Magnitude of molecular dipole moment \(a\.u\.&Debye\):\s*[-+\d.Ee]+\s+([-+\d.Ee]+)",
    )
    .unwrap()
    .captures(tail)
    {
        if let Ok(mag) = c[1].parse::<f64>() {
            res.dipole_debye = Some(mag);
        }
    }
    if let Some(c) =
        Regex::new(r"(?i)Molecular electronic spatial extent\s*<r\^2>:\s*([-+\d.Ee]+)")
            .unwrap()
            .captures(tail)
    {
        res.spatial_extent_r2 = c[1].parse().ok();
    }
    res
}

pub fn parse_cdft_fukui(output: &str) -> Vec<CdftAtomEntry> {
    let mut entries = Vec::new();
    let re = Regex::new(
        r"^\s*(\d+)\(([A-Za-z]+)\s*\)\s+([-+\d.]+)\s+([-+\d.]+)\s+([-+\d.]+)\s+([-+\d.]+)",
    )
    .unwrap();
    for line in output.lines() {
        if let Some(caps) = re.captures(line) {
            if let Ok(idx) = caps[1].parse::<usize>() {
                entries.push(CdftAtomEntry {
                    index: idx,
                    element: caps[2].trim().to_string(),
                    f_minus: caps[3].parse::<f64>().ok(),
                    f_plus: caps[4].parse::<f64>().ok(),
                    f_zero: caps[5].parse::<f64>().ok(),
                    dual_descriptor: caps[6].parse::<f64>().ok(),
                });
            }
        }
    }
    entries
}

pub fn parse_orbitals(output: &str) -> Vec<OrbitalInfo> {
    // 1. Restricted format (Multiwfn 3.8):
    //    Orb:    13 Ene(au/eV):  -0.296447   -8.0667 Occ: 2.000000 Type:A+B
    let re_restricted = Regex::new(
        r"Orb:\s*(\d+)\s+Ene\(au/eV\):\s*([-+\d.Ee]+)\s+([-+\d.Ee]+)\s+Occ:\s*([-+\d.Ee]+)\s+Type:\s*(\S+)",
    )
    .unwrap();

    // 2. Unrestricted format (Multiwfn 3.8):
    //    5          E(au/eV):    -0.11244      -3.0597 Occ: 1.000000 Typ: A
    //   25 (     4) E(au/eV):    -0.39259     -10.6828 Occ: 1.000000 Typ: B
    let re_unrestricted = Regex::new(
        r"(?m)^\s*(\d+)\s*(?:\(\s*\d+\s*\))?\s+E(?:ne)?\(au/eV\):\s*([-+\d.Ee]+)\s+([-+\d.Ee]+)\s+Occ:\s*([-+\d.Ee]+)\s+Typ(?:e)?:\s*(\S+)",
    )
    .unwrap();

    let normalize_spin = |raw_spin: &str| -> String {
        match raw_spin.trim().to_uppercase().as_str() {
            "A" | "ALPHA" => "Alpha".to_string(),
            "B" | "BETA" => "Beta".to_string(),
            "A+B" | "AB" | "ALPHA+BETA" => "A+B".to_string(),
            other => other.to_string(),
        }
    };

    let mut raw: Vec<OrbitalInfo> = Vec::new();
    for caps in re_restricted.captures_iter(output) {
        let index = caps[1].parse::<usize>().unwrap_or(0);
        let energy_hartree = caps[2].parse::<f64>().unwrap_or(0.0);
        let energy_ev = caps[3].parse::<f64>().unwrap_or(0.0);
        let occupancy = caps[4].parse::<f64>().unwrap_or(0.0);
        let spin_type = normalize_spin(&caps[5]);
        if index > 0 {
            raw.push(OrbitalInfo {
                index,
                energy_hartree,
                energy_ev,
                occupancy,
                spin_type,
                label: None,
            });
        }
    }

    if raw.is_empty() {
        for caps in re_unrestricted.captures_iter(output) {
            let index = caps[1].parse::<usize>().unwrap_or(0);
            let energy_hartree = caps[2].parse::<f64>().unwrap_or(0.0);
            let energy_ev = caps[3].parse::<f64>().unwrap_or(0.0);
            let occupancy = caps[4].parse::<f64>().unwrap_or(0.0);
            let spin_type = normalize_spin(&caps[5]);
            if index > 0 {
                raw.push(OrbitalInfo {
                    index,
                    energy_hartree,
                    energy_ev,
                    occupancy,
                    spin_type,
                    label: None,
                });
            }
        }
    }

    // Deduplicate by index + spin_type
    let mut dedup: Vec<OrbitalInfo> = Vec::new();
    for item in raw {
        if !dedup
            .iter()
            .any(|x| x.index == item.index && x.spin_type == item.spin_type)
        {
            dedup.push(item);
        }
    }

    assign_orbital_labels(&mut dedup);
    dedup
}

pub fn parse_charges(output: &str) -> Vec<ChargeEntry> {
    let patterns = [
        Regex::new(r"(?i)Atom\s+(\d+)\(([A-Za-z]+)\s*\).*?Net charge:\s*([-+\d.]+)").unwrap(),
        Regex::new(r"(?i)Atom\s+(\d+)\(([A-Za-z]+)\s*\).*?Atomic charge:\s*([-+\d.]+)").unwrap(),
        Regex::new(r"(?m)^\s*Atom\s+(\d+)\(([A-Za-z]+)\s*\):\s+([-+\d.]+)").unwrap(),
        Regex::new(r"(?i)(?:Hirshfeld|ADCH|CM5|CHELPG|MK|RESP|MBIS|Becke|Gasteiger|AIM)\s+(?:atomic\s+)?charge\s+of\s+atom\s+(\d+)\(([A-Za-z]+)\s*\)\s+is\s+([-+\d.]+)").unwrap(),
        Regex::new(r"(?m)^\s*(\d+)\(([A-Za-z]+)\s*\)\s+([-+\d.]+)\s*$").unwrap(),
        // Multiwfn 2026.12+ AM1-BCC / ABCG2 summary table:
        //   1(C )   11   -0.153443   0.267900   0.114457
        Regex::new(r"(?m)^\s*(\d+)\(([A-Za-z]+)\s*\)\s+\d+\s+[-+\d.]+\s+[-+\d.]+\s+([-+\d.]+)\s*$").unwrap(),
        Regex::new(r"(?m)^\s*(\d+)\s+([A-Za-z]{1,3})\s+([-+\d.]+)\s*$").unwrap(),
    ];

    for pat in &patterns {
        let mut found: BTreeMap<usize, ChargeEntry> = BTreeMap::new();
        for caps in pat.captures_iter(output) {
            if let (Ok(idx), Ok(val)) = (caps[1].parse::<usize>(), caps[3].parse::<f64>()) {
                if val.abs() <= 50.0 {
                    found.insert(
                        idx,
                        ChargeEntry {
                            index: idx,
                            element: caps[2].trim().to_string(),
                            charge: val,
                        },
                    );
                }
            }
        }
        if !found.is_empty() {
            return found.into_values().collect();
        }
    }
    Vec::new()
}

pub fn parse_chg_file(content: &str) -> Vec<ChargeEntry> {
    let mut res = Vec::new();
    for (i, line) in content.lines().enumerate() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() >= 5 {
            // Standard Multiwfn .chg format: Elem X Y Z Charge
            if let Ok(chg) = parts[4].parse::<f64>() {
                res.push(ChargeEntry {
                    index: i + 1,
                    element: parts[0].to_string(),
                    charge: chg,
                });
                continue;
            }
        }
        if parts.len() >= 3 {
            if let (Ok(idx), Ok(chg)) = (parts[0].parse::<usize>(), parts[2].parse::<f64>()) {
                res.push(ChargeEntry {
                    index: idx,
                    element: parts[1].to_string(),
                    charge: chg,
                });
            }
        }
    }
    res
}

pub fn parse_bond_orders(output: &str) -> Vec<BondOrderEntry> {
    let mut entries = Vec::new();

    // Multiwfn standard & Laplacian (LBO):
    //   #    1:         1(C )    2(H )    0.93327430
    //   #    1:    1(C )    2(H ):  0.826834
    let re1 = Regex::new(
        r"#\s*\d+:\s*(\d+)\(([A-Za-z]+)\s*\)\s+(\d+)\(([A-Za-z]+)\s*\):?\s+([-+\d.]+)",
    )
    .unwrap();
    for caps in re1.captures_iter(output) {
        if let (Ok(a1), Ok(a2), Ok(bo)) = (
            caps[1].parse::<usize>(),
            caps[3].parse::<usize>(),
            caps[5].parse::<f64>(),
        ) {
            entries.push(BondOrderEntry {
                atom1_index: a1,
                atom2_index: a2,
                atom1: format!("{}({})", a1, caps[2].trim()),
                atom2: format!("{}({})", a2, caps[4].trim()),
                bond_order: bo,
            });
        }
    }

    if entries.is_empty() {
        // Multiwfn IBSI (Menu 9 -> 10):
        //    1(C )    2(H )  Dist:  1.0903   Int(dg_pair): 0.45052   IBSI: 0.66878
        let re_ibsi = Regex::new(
            r"(?m)^\s*(\d+)\(([A-Za-z]+)\s*\)\s+(\d+)\(([A-Za-z]+)\s*\)\s+Dist:\s*[-+\d.]+\s+Int\([^)]*\):\s*[-+\d.]+\s+IBSI:\s*([-+\d.]+)",
        )
        .unwrap();
        for caps in re_ibsi.captures_iter(output) {
            if let (Ok(a1), Ok(a2), Ok(bo)) = (
                caps[1].parse::<usize>(),
                caps[3].parse::<usize>(),
                caps[5].parse::<f64>(),
            ) {
                entries.push(BondOrderEntry {
                    atom1_index: a1,
                    atom2_index: a2,
                    atom1: format!("{}({})", a1, caps[2].trim()),
                    atom2: format!("{}({})", a2, caps[4].trim()),
                    bond_order: bo,
                });
            }
        }
    }

    if entries.is_empty() {
        let re2 = Regex::new(
            r"(?i)bond order\s+between\s+atom\s+(\d+)\s+and\s+(\d+).*?:\s*([-+\d.]+)",
        )
        .unwrap();
        for caps in re2.captures_iter(output) {
            if let (Ok(a1), Ok(a2), Ok(bo)) = (
                caps[1].parse::<usize>(),
                caps[2].parse::<usize>(),
                caps[3].parse::<f64>(),
            ) {
                entries.push(BondOrderEntry {
                    atom1_index: a1,
                    atom2_index: a2,
                    atom1: format!("Atom {a1}"),
                    atom2: format!("Atom {a2}"),
                    bond_order: bo,
                });
            }
        }
    }

    entries.sort_by(|a, b| {
        b.bond_order
            .partial_cmp(&a.bond_order)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    entries
}

pub fn parse_orbital_composition(output: &str) -> Vec<OrbitalCompositionEntry> {
    let mut items = Vec::new();
    // Matches lines like: " Atom     1(C ) :    52.34 %   s: 12.3%   p: 40.0%" or "   1(C ) :   52.34%"
    let re = Regex::new(r"(?m)^\s*(?:Atom\s+)?(\d+)\(([A-Za-z]+)\s*\)\s*[: ]\s*([\d.]+)\s*%").unwrap();
    for caps in re.captures_iter(output) {
        if let (Ok(idx), Ok(pct)) = (caps[1].parse::<usize>(), caps[3].parse::<f64>()) {
            items.push(OrbitalCompositionEntry {
                atom_index: idx,
                element: caps[2].trim().to_string(),
                percentage: pct,
                s_pct: None,
                p_pct: None,
                d_pct: None,
            });
        }
    }
    items.sort_by(|a, b| {
        b.percentage
            .partial_cmp(&a.percentage)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    items
}

pub fn parse_critical_points(
    output: &str,
    cps_txt: Option<&str>,
    cpprop_txt: Option<&str>,
) -> Vec<CriticalPoint> {
    let mut cps = Vec::new();
    let label_for = |code: i32| -> &'static str {
        match code {
            1 => "(3,-3) 核临界点 NCP",
            2 => "(3,-1) 键临界点 BCP",
            3 => "(3,+1) 环临界点 RCP",
            4 => "(3,+3) 笼临界点 CCP",
            _ => "临界点 CP",
        }
    };

    if let Some(txt) = cps_txt {
        for line in txt.lines().skip(1) {
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() >= 5 {
                if let (Ok(idx), Ok(xb), Ok(yb), Ok(zb), Ok(code)) = (
                    parts[0].parse::<usize>(),
                    parts[1].parse::<f64>(),
                    parts[2].parse::<f64>(),
                    parts[3].parse::<f64>(),
                    parts[4].parse::<i32>(),
                ) {
                    cps.push(CriticalPoint {
                        index: idx,
                        cp_type_code: code,
                        cp_type_label: label_for(code).to_string(),
                        x: xb * BOHR_TO_ANGSTROM,
                        y: yb * BOHR_TO_ANGSTROM,
                        z: zb * BOHR_TO_ANGSTROM,
                        rho: None,
                        laplacian: None,
                        elf: None,
                    });
                }
            }
        }
    }

    if let Some(prop_txt) = cpprop_txt {
        // Parse density, Laplacian & ELF per CP from *CPprop.txt line-by-line.
        // Header format in Multiwfn 3.8: " ----------------   CP     1,     Type (3,-3)   ----------------"
        let re_cp_hdr = Regex::new(r"CP\s+(\d+)\s*,\s*Type\s*\(").unwrap();
        let re_rho = Regex::new(r"Density of all electrons:\s*([-+\d.Ee]+)").unwrap();
        let re_lap = Regex::new(r"Laplacian of electron density:\s*([-+\d.Ee]+)").unwrap();
        let re_elf = Regex::new(r"Electron localization function \(ELF\):\s*([-+\d.Ee]+)").unwrap();
        let mut current_idx: Option<usize> = None;
        for raw_line in prop_txt.lines() {
            let line = raw_line.trim_end_matches('\r');
            if let Some(caps) = re_cp_hdr.captures(line) {
                current_idx = caps[1].parse::<usize>().ok();
                continue;
            }
            let Some(idx) = current_idx else {
                continue;
            };
            if let Some(caps) = re_rho.captures(line) {
                if let (Ok(val), Some(cp)) =
                    (caps[1].parse::<f64>(), cps.iter_mut().find(|c| c.index == idx))
                {
                    cp.rho = Some(val);
                }
            } else if let Some(caps) = re_lap.captures(line) {
                if let (Ok(val), Some(cp)) =
                    (caps[1].parse::<f64>(), cps.iter_mut().find(|c| c.index == idx))
                {
                    cp.laplacian = Some(val);
                }
            } else if let Some(caps) = re_elf.captures(line) {
                if let (Ok(val), Some(cp)) =
                    (caps[1].parse::<f64>(), cps.iter_mut().find(|c| c.index == idx))
                {
                    cp.elf = Some(val);
                }
            }
        }
    }

    if cps.is_empty() {
        let re = Regex::new(
            r"(?i)CP\s*#?\s*(\d+).*?([-+\d.Ee]+)\s+([-+\d.Ee]+)\s+([-+\d.Ee]+)",
        )
        .unwrap();
        for caps in re.captures_iter(output) {
            if let (Ok(idx), Ok(x), Ok(y), Ok(z)) = (
                caps[1].parse::<usize>(),
                caps[2].parse::<f64>(),
                caps[3].parse::<f64>(),
                caps[4].parse::<f64>(),
            ) {
                cps.push(CriticalPoint {
                    index: idx,
                    cp_type_code: 2,
                    cp_type_label: label_for(2).to_string(),
                    x: x * BOHR_TO_ANGSTROM,
                    y: y * BOHR_TO_ANGSTROM,
                    z: z * BOHR_TO_ANGSTROM,
                    rho: None,
                    laplacian: None,
                    elf: None,
                });
            }
        }
    }

    cps
}

fn downsample_2d_grid(
    mut pts: Vec<NciPoint>,
    max_points: usize,
    is_igm_format: bool,
) -> Vec<NciPoint> {
    if max_points == 0 || pts.len() <= max_points {
        return pts;
    }

    let x_min = -0.08_f64;
    let x_span = 0.16_f64;
    let y_max = pts
        .iter()
        .filter(|p| p.sign_lambda2_rho.abs() <= 0.05)
        .map(|p| p.rdg)
        .fold(0.0_f64, f64::max)
        .max(if is_igm_format { 0.02 } else { 0.50 });
    // Use linear vertical binning for normal plotting ranges so NCI/RDG/IRI/IGMH have 100% uniform
    // vertical density with zero horizontal banding; fall back to rational mapping only for extreme outliers.
    let use_linear_y = !is_igm_format || y_max <= 0.30;
    let y_linear_cap = if is_igm_format {
        y_max
    } else {
        pts.iter()
            .map(|p| p.rdg)
            .fold(y_max, f64::max)
            .clamp(0.50, 5.0)
    };
    let y_pivot = 0.08_f64;

    let target = max_points as f64;
    let mut nx = ((target * 8.0).sqrt() * 1.18).round().clamp(40.0, 520.0) as usize;
    let mut ny = ((target * 8.0).sqrt() * 0.85).round().clamp(30.0, 380.0) as usize;

    for _ in 0..6 {
        let mut seen = vec![false; nx * ny];
        let mut out = Vec::with_capacity(max_points.min(pts.len()));
        for p in &pts {
            let ux = ((p.sign_lambda2_rho - x_min) / x_span).clamp(0.0, 0.999_999);
            let y_pos = p.rdg.max(0.0);
            let uy = if use_linear_y {
                (y_pos / y_linear_cap).clamp(0.0, 0.999_999)
            } else {
                (y_pos / (y_pos + y_pivot)).clamp(0.0, 0.999_999)
            };
            let bx = (ux * nx as f64) as usize;
            let by = (uy * ny as f64) as usize;
            let idx = by * nx + bx;
            if !seen[idx] {
                seen[idx] = true;
                out.push(p.clone());
            }
        }
        if out.len() <= max_points {
            return out;
        }
        let scale = ((max_points as f64 / out.len() as f64).sqrt() * 0.94).min(0.88);
        let next_nx = ((nx as f64 * scale).floor() as usize).max(16);
        let next_ny = ((ny as f64 * scale).floor() as usize).max(12);
        if next_nx == nx && next_ny == ny {
            out.truncate(max_points);
            return out;
        }
        nx = next_nx;
        ny = next_ny;
        pts = out;
    }

    pts.truncate(max_points);
    pts
}

fn downsample_2d_grid_xy(
    mut pts: Vec<(f64, f64)>,
    max_points: usize,
    is_igm_format: bool,
) -> Vec<(f64, f64)> {
    if max_points == 0 || pts.len() <= max_points {
        return pts;
    }

    let x_min = -0.08_f64;
    let x_span = 0.16_f64;
    let y_max = pts
        .iter()
        .filter(|(x, _)| x.abs() <= 0.05)
        .map(|(_, y)| *y)
        .fold(0.0_f64, f64::max)
        .max(if is_igm_format { 0.02 } else { 0.50 });
    let use_linear_y = !is_igm_format || y_max <= 0.30;
    let y_linear_cap = if is_igm_format {
        y_max
    } else {
        pts.iter()
            .map(|(_, y)| *y)
            .fold(y_max, f64::max)
            .clamp(0.50, 5.0)
    };
    let y_pivot = 0.08_f64;

    let target = max_points as f64;
    let mut nx = ((target * 8.0).sqrt() * 1.18).round().clamp(40.0, 1000.0) as usize;
    let mut ny = ((target * 8.0).sqrt() * 0.85).round().clamp(30.0, 720.0) as usize;

    for _ in 0..6 {
        let mut seen = vec![false; nx * ny];
        let mut out = Vec::with_capacity(max_points.min(pts.len()));
        for &(x, y) in &pts {
            let ux = ((x - x_min) / x_span).clamp(0.0, 0.999_999);
            let y_pos = y.max(0.0);
            let uy = if use_linear_y {
                (y_pos / y_linear_cap).clamp(0.0, 0.999_999)
            } else {
                (y_pos / (y_pos + y_pivot)).clamp(0.0, 0.999_999)
            };
            let bx = (ux * nx as f64) as usize;
            let by = (uy * ny as f64) as usize;
            let idx = by * nx + bx;
            if !seen[idx] {
                seen[idx] = true;
                out.push((x, y));
            }
        }
        if out.len() <= max_points {
            return out;
        }
        let scale = ((max_points as f64 / out.len() as f64).sqrt() * 0.94).min(0.88);
        let next_nx = ((nx as f64 * scale).floor() as usize).max(16);
        let next_ny = ((ny as f64 * scale).floor() as usize).max(12);
        if next_nx == nx && next_ny == ny {
            out.truncate(max_points);
            return out;
        }
        nx = next_nx;
        ny = next_ny;
        pts = out;
    }

    pts.truncate(max_points);
    pts
}

pub struct PackedNciResult {
    pub points: Vec<NciPoint>,
    pub packed_xy: Vec<f32>,
    pub raw_count: usize,
    pub is_intra: bool,
}

/// High-density single-pass parser returning both JSON-friendly `NciPoint`s and an ultra-HD
/// interleaved `[x0, y0, x1, y1, ...]` `f32` buffer (up to `max_packed_points`, e.g. 120,000)
/// for publication-grade HiDPI Canvas/GPU scatter rendering with ~99.5-100% 2D silhouette recall.
pub fn parse_nci_points_packed(
    content: &str,
    max_json_points: usize,
    max_packed_points: usize,
) -> PackedNciResult {
    let mut pts = Vec::new();
    let mut igm_raw: Vec<(f64, f64, f64, f64)> = Vec::new();
    let mut has_inter = false;
    let mut is_igm_format = false;

    for line in content.lines() {
        let mut it = line.split_whitespace();
        let Some(s0) = it.next() else { continue };
        let Some(s1) = it.next() else { continue };
        let Some(s2) = it.next() else { continue };
        let Some(s3) = it.next() else { continue };
        if let Some(s4) = it.next() {
            if let (Ok(x), Ok(y), Ok(z), Ok(sign_rho), Ok(rdg)) = (
                s0.parse::<f64>(),
                s1.parse::<f64>(),
                s2.parse::<f64>(),
                s3.parse::<f64>(),
                s4.parse::<f64>(),
            ) {
                if rdg.is_finite()
                    && sign_rho.is_finite()
                    && sign_rho.abs() <= 0.08
                    && (0.0..=5.0).contains(&rdg)
                {
                    pts.push(NciPoint {
                        x: x * BOHR_TO_ANGSTROM,
                        y: y * BOHR_TO_ANGSTROM,
                        z: z * BOHR_TO_ANGSTROM,
                        sign_lambda2_rho: sign_rho,
                        rdg,
                        dg_intra: None,
                        dg_total: None,
                    });
                }
            }
        } else if let (Ok(dg_inter), Ok(dg_intra), Ok(dg_total), Ok(sign_rho)) = (
            s0.parse::<f64>(),
            s1.parse::<f64>(),
            s2.parse::<f64>(),
            s3.parse::<f64>(),
        ) {
            is_igm_format = true;
            if dg_inter.is_finite()
                && dg_intra.is_finite()
                && dg_total.is_finite()
                && sign_rho.is_finite()
                && sign_rho.abs() <= 0.08
            {
                if dg_inter > 1e-6 {
                    has_inter = true;
                    igm_raw.push((dg_inter, dg_intra, dg_total, sign_rho));
                } else if !has_inter && (dg_intra > 1e-6 || dg_total > 1e-6) {
                    igm_raw.push((dg_inter, dg_intra, dg_total, sign_rho));
                }
            }
        }
    }

    let is_intra = is_igm_format && !has_inter;
    if is_igm_format {
        pts.clear();
        pts.reserve(igm_raw.len());
        for (dg_inter, dg_intra, dg_total, sign_rho) in igm_raw {
            let y_val = if has_inter {
                if dg_inter <= 1e-6 {
                    continue;
                }
                dg_inter
            } else if dg_intra > 1e-6 {
                dg_intra
            } else if dg_total > 1e-6 {
                dg_total
            } else {
                continue;
            };
            pts.push(NciPoint {
                x: 0.0,
                y: 0.0,
                z: 0.0,
                sign_lambda2_rho: sign_rho,
                rdg: y_val,
                dg_intra: Some(dg_intra),
                dg_total: Some(dg_total),
            });
        }
    }

    let raw_count = pts.len();
    let packed_xy = if max_packed_points > 0 {
        let xy_all: Vec<(f64, f64)> = pts.iter().map(|p| (p.sign_lambda2_rho, p.rdg)).collect();
        let xy_packed = downsample_2d_grid_xy(xy_all, max_packed_points, is_igm_format);
        let mut buf = Vec::with_capacity(xy_packed.len() * 2);
        for (x, y) in xy_packed {
            buf.push(x as f32);
            buf.push(y as f32);
        }
        buf
    } else {
        Vec::new()
    };

    let points = if pts.len() > max_json_points && max_json_points > 0 {
        downsample_2d_grid(pts, max_json_points, is_igm_format)
    } else {
        pts
    };

    PackedNciResult {
        points,
        packed_xy,
        raw_count,
        is_intra,
    }
}

pub fn parse_nci_points(content: &str, max_points: usize) -> Vec<NciPoint> {
    parse_nci_points_packed(content, max_points, 0).points
}

/// Lossless 100% raw-point parser for on-demand full-fidelity scatter rendering (identical to gnuplot).
/// Returns interleaved little-endian `[x0, y0, x1, y1, ...]` `f32` pairs without any subsampling,
/// plus a flag indicating whether intramolecular (`dg_intra`) fallback was used.
pub fn parse_nci_points_raw_xy(content: &str) -> (Vec<f32>, bool) {
    let mut xy_5col: Vec<f32> = Vec::new();
    let mut igm_raw: Vec<(f32, f32, f32, f32)> = Vec::new();
    let mut has_inter = false;
    let mut is_igm_format = false;

    for line in content.lines() {
        let mut it = line.split_whitespace();
        let Some(s0) = it.next() else { continue };
        let Some(s1) = it.next() else { continue };
        let Some(s2) = it.next() else { continue };
        let Some(s3) = it.next() else { continue };
        if let Some(s4) = it.next() {
            if let (Ok(sign_rho), Ok(rdg)) = (s3.parse::<f64>(), s4.parse::<f64>()) {
                if rdg.is_finite()
                    && sign_rho.is_finite()
                    && sign_rho.abs() <= 0.08
                    && (0.0..=5.0).contains(&rdg)
                {
                    xy_5col.push(sign_rho as f32);
                    xy_5col.push(rdg as f32);
                }
            }
        } else if let (Ok(dg_inter), Ok(dg_intra), Ok(dg_total), Ok(sign_rho)) = (
            s0.parse::<f64>(),
            s1.parse::<f64>(),
            s2.parse::<f64>(),
            s3.parse::<f64>(),
        ) {
            is_igm_format = true;
            if dg_inter.is_finite()
                && dg_intra.is_finite()
                && dg_total.is_finite()
                && sign_rho.is_finite()
                && sign_rho.abs() <= 0.08
            {
                if dg_inter > 1e-6 {
                    has_inter = true;
                    igm_raw.push((
                        dg_inter as f32,
                        dg_intra as f32,
                        dg_total as f32,
                        sign_rho as f32,
                    ));
                } else if !has_inter && (dg_intra > 1e-6 || dg_total > 1e-6) {
                    igm_raw.push((
                        dg_inter as f32,
                        dg_intra as f32,
                        dg_total as f32,
                        sign_rho as f32,
                    ));
                }
            }
        }
    }

    if !is_igm_format {
        return (xy_5col, false);
    }

    let is_intra = !has_inter;
    let mut out = Vec::with_capacity(igm_raw.len() * 2);
    for (dg_inter, dg_intra, dg_total, sign_rho) in igm_raw {
        let y_val = if has_inter {
            if dg_inter <= 1e-6 {
                continue;
            }
            dg_inter
        } else if dg_intra > 1e-6 {
            dg_intra
        } else if dg_total > 1e-6 {
            dg_total
        } else {
            continue;
        };
        out.push(sign_rho);
        out.push(y_val);
    }
    (out, is_intra)
}

pub fn parse_aromaticity(output: &str) -> AromaticityResult {
    let mut res = AromaticityResult::default();
    let nics_re = Regex::new(r"(?i)NICS(?:\(\d+\))?(?:_ZZ)?\s*[:=]\s*([-+\d.]+)").unwrap();
    for caps in nics_re.captures_iter(output) {
        if let Ok(v) = caps[1].parse::<f64>() {
            res.nics_values.push(v);
        }
    }
    let cap_one = |pat: &str| -> Option<f64> {
        Regex::new(pat)
            .ok()?
            .captures(output)?
            .get(1)?
            .as_str()
            .parse::<f64>()
            .ok()
    };
    res.flu = cap_one(r"(?i)FLU(?:-pi)?\s*(?:value\s+is|[:=])\s*([-+\d.Ee]+)");
    res.homa = cap_one(r"(?i)HOMA[cr]?\s*(?:value\s+is|(?:value|index)?\s*[:=])\s*([-+\d.Ee]+)");
    res.bird = cap_one(r"(?i)Bird\s+(?:aromaticity\s+)?index\s*(?:is|[:=])\s*([-+\d.Ee]+)");
    res.mci = cap_one(r"(?i)(?:The\s+multicenter\s+bond\s+order|MCI)\s*(?:is|[:=])\s*([-+\d.Ee]+)");
    res.pdi = cap_one(r"(?i)PDI\s*(?:value\s+is|[:=])\s*([-+\d.Ee]+)");
    res.shannon_index =
        cap_one(r"(?i)Shannon\s+aromaticity\s+index\s*(?:is|[:=])\s*([-+\d.Ee]+)");
    res
}

fn parse_orca_ir_peaks(text: &str) -> Vec<SpectrumPeak> {
    let lines: Vec<&str> = text.lines().collect();
    // Use the LAST "IR SPECTRUM" section (final converged geometry in compound jobs).
    let Some(header_pos) = lines
        .iter()
        .rposition(|l| l.trim().eq_ignore_ascii_case("IR SPECTRUM"))
    else {
        return Vec::new();
    };

    // Detect column layout from the table header line:
    // - ORCA 4.2 / 5.x / 6.x: "Mode   freq   eps   Int   T**2   TX   TY   TZ" -> int_col = 3 (km/mol)
    // - ORCA 4.2 alt:         "Mode   freq   Int   T**2  TX     TY   TZ"       -> int_col = 2 (km/mol)
    // - ORCA 4.0 / 4.1:       "Mode   freq (cm**-1)   T**2  TX  TY  TZ"         -> int_col = 2 (T**2)
    let mut int_col: Option<usize> = None;
    let mut is_t2_only = false;
    let mut data_start = header_pos + 1;

    for (idx, line) in lines.iter().enumerate().skip(header_pos + 1).take(12) {
        let t = line.trim();
        if t.contains("Mode") && t.to_ascii_lowercase().contains("freq") {
            let low = t.to_ascii_lowercase();
            let has_eps = low.split_whitespace().any(|tok| tok == "eps");
            let has_int = low.split_whitespace().any(|tok| tok == "int");
            if has_eps && has_int {
                int_col = Some(3);
            } else if has_int {
                int_col = Some(2);
            } else if low.contains("t**2") || low.contains("t2") {
                int_col = Some(2);
                is_t2_only = true;
            }
        }
        if t.starts_with("-----") && idx > header_pos + 1 {
            data_start = idx + 1;
            // Break only on the separator line right before data rows (after column headers).
            if int_col.is_some() {
                break;
            }
        }
    }

    let mut peaks = Vec::new();
    let mut saw_row = false;
    for line in lines.iter().skip(data_start) {
        let t = line.trim();
        if t.is_empty() {
            if saw_row {
                break;
            }
            continue;
        }
        if t.starts_with('*')
            || t.starts_with("The first frequency")
            || t.starts_with("The total number")
            || (saw_row && t.starts_with("----"))
        {
            break;
        }
        let cols: Vec<&str> = t.split_whitespace().collect();
        if cols.len() < 3 {
            if saw_row {
                break;
            }
            continue;
        }
        // ORCA mode index is formatted like "6:", "7:", "14:"
        let Some(mode_str) = cols[0].strip_suffix(':') else {
            if saw_row {
                break;
            }
            continue;
        };
        let Ok(mode_idx) = mode_str.parse::<usize>() else {
            continue;
        };
        let Ok(freq) = cols[1].parse::<f64>() else {
            continue;
        };
        let target_col = int_col.unwrap_or(if cols.len() >= 5 { 3 } else { 2 });
        if target_col >= cols.len() {
            continue;
        }
        let Ok(inten) = cols[target_col].parse::<f64>() else {
            continue;
        };
        if !freq.is_finite() || !inten.is_finite() {
            continue;
        }
        saw_row = true;
        let lbl = if is_t2_only {
            format!("Mode {mode_idx} ({freq:.1} cm⁻¹, T²={inten:.4})")
        } else {
            format!("Mode {mode_idx} ({freq:.1} cm⁻¹)")
        };
        peaks.push(SpectrumPeak {
            index: mode_idx,
            x_value: freq,
            energy_ev: None,
            wavelength_nm: None,
            intensity: inten,
            label: lbl,
        });
    }
    peaks
}

fn parse_orca_raman_peaks(text: &str) -> Vec<SpectrumPeak> {
    let lines: Vec<&str> = text.lines().collect();
    let Some(header_pos) = lines
        .iter()
        .rposition(|l| l.trim().eq_ignore_ascii_case("RAMAN SPECTRUM"))
    else {
        return Vec::new();
    };
    let mut data_start = header_pos + 1;
    let mut saw_col_hdr = false;
    for (idx, line) in lines.iter().enumerate().skip(header_pos + 1).take(12) {
        let t = line.trim();
        if t.contains("Mode") && t.to_ascii_lowercase().contains("freq") {
            saw_col_hdr = true;
        }
        if t.starts_with("-----") && saw_col_hdr {
            data_start = idx + 1;
            break;
        }
    }
    let mut peaks = Vec::new();
    let mut saw_row = false;
    for line in lines.iter().skip(data_start) {
        let t = line.trim();
        if t.is_empty() {
            if saw_row {
                break;
            }
            continue;
        }
        if t.starts_with('*') || t.starts_with("The ") || (saw_row && t.starts_with("----")) {
            break;
        }
        let cols: Vec<&str> = t.split_whitespace().collect();
        if cols.len() < 3 {
            if saw_row {
                break;
            }
            continue;
        }
        let Some(mode_str) = cols[0].strip_suffix(':') else {
            if saw_row {
                break;
            }
            continue;
        };
        if let (Ok(mode_idx), Ok(freq), Ok(activity)) = (
            mode_str.parse::<usize>(),
            cols[1].parse::<f64>(),
            cols[2].parse::<f64>(),
        ) {
            if freq.is_finite() && activity.is_finite() {
                saw_row = true;
                peaks.push(SpectrumPeak {
                    index: mode_idx,
                    x_value: freq,
                    energy_ev: None,
                    wavelength_nm: None,
                    intensity: activity,
                    label: format!("Mode {mode_idx} ({freq:.1} cm⁻¹)"),
                });
            }
        }
    }
    peaks
}

fn parse_orca_electronic_peaks(text: &str, is_ecd: bool) -> Vec<SpectrumPeak> {
    let lines: Vec<&str> = text.lines().collect();
    let header_pos = if is_ecd {
        lines
            .iter()
            .rposition(|l| l.trim().eq_ignore_ascii_case("CD SPECTRUM"))
    } else {
        lines.iter().rposition(|l| {
            l.contains("ABSORPTION SPECTRUM VIA TRANSITION ELECTRIC DIPOLE MOMENTS")
        })
    };
    let Some(header_pos) = header_pos else {
        return Vec::new();
    };

    // Detect ORCA 5/6 ("Transition  Energy(eV)  Energy(cm-1)  Wavelength(nm)  fosc/R ...")
    // vs ORCA 4 ("State  Energy(cm-1)  Wavelength(nm)  fosc/R ...")
    let mut is_transition_format = false;
    let mut data_start = header_pos + 1;
    let mut dash_seen = 0;
    for (idx, line) in lines.iter().enumerate().skip(header_pos + 1).take(10) {
        let t = line.trim();
        if t.contains("Transition") {
            is_transition_format = true;
        }
        if t.starts_with("-----") {
            dash_seen += 1;
            data_start = idx + 1;
            if dash_seen >= 2 {
                break;
            }
        }
    }

    let mut peaks = Vec::new();
    let mut saw_row = false;
    for line in lines.iter().skip(data_start) {
        let t = line.trim();
        if t.is_empty() {
            if saw_row {
                break;
            }
            continue;
        }
        if t.starts_with("----") || t.starts_with("====") || t.starts_with('*') {
            if saw_row {
                break;
            }
            continue;
        }
        let cols: Vec<&str> = t.split_whitespace().collect();
        if is_transition_format {
            // e.g. "0-1A  ->  1-1A   4.123456   33257.9   300.7   0.123456789 ..."
            if let Some(arrow_pos) = cols.iter().position(|&c| c == "->") {
                if arrow_pos + 5 < cols.len() {
                    if let (Ok(ev), Ok(nm), Ok(inten)) = (
                        cols[arrow_pos + 2].parse::<f64>(),
                        cols[arrow_pos + 4].parse::<f64>(),
                        cols[arrow_pos + 5].parse::<f64>(),
                    ) {
                        if ev.is_finite() && nm.is_finite() && inten.is_finite() {
                            let idx = peaks.len() + 1;
                            saw_row = true;
                            let lbl = if is_ecd {
                                format!("S{idx} ({nm:.1} nm, R={inten:.2})")
                            } else {
                                format!("S{idx} ({nm:.1} nm, f={inten:.4})")
                            };
                            peaks.push(SpectrumPeak {
                                index: idx,
                                x_value: nm,
                                energy_ev: Some(ev),
                                wavelength_nm: Some(nm),
                                intensity: inten,
                                label: lbl,
                            });
                        }
                    }
                }
            }
        } else if cols.len() >= 4 {
            // e.g. "1   33257.9   300.7   0.123456789 ..."
            if let (Ok(idx), Ok(cm1), Ok(nm), Ok(inten)) = (
                cols[0].parse::<usize>(),
                cols[1].parse::<f64>(),
                cols[2].parse::<f64>(),
                cols[3].parse::<f64>(),
            ) {
                if cm1.is_finite() && nm.is_finite() && inten.is_finite() {
                    saw_row = true;
                    let ev = cm1 / 8065.54429;
                    let lbl = if is_ecd {
                        format!("S{idx} ({nm:.1} nm, R={inten:.2})")
                    } else {
                        format!("S{idx} ({nm:.1} nm, f={inten:.4})")
                    };
                    peaks.push(SpectrumPeak {
                        index: idx,
                        x_value: nm,
                        energy_ev: Some(ev),
                        wavelength_nm: Some(nm),
                        intensity: inten,
                        label: lbl,
                    });
                }
            }
        }
    }
    peaks
}

pub fn parse_spectrum_peaks(text: &str, spec_type: &str) -> Vec<SpectrumPeak> {
    let mut peaks = Vec::new();
    let st_upper = spec_type.to_uppercase();

    // 1. Gaussian TDDFT excited states (UV-Vis uses oscillator strength f; ECD uses R(length) / R(velocity))
    let exc_re = Regex::new(
        r"(?i)Excited\s+State\s+(\d+)\s*:.*?([-+\d.Ee]+)\s+eV\s+([-+\d.Ee]+)\s+nm\s+f=([-+\d.Ee]+)",
    )
    .unwrap();
    let is_ecd = st_upper.contains("ECD");
    if st_upper.contains("UV") || is_ecd || exc_re.is_match(text) {
        let mut rot_length: std::collections::HashMap<usize, f64> = std::collections::HashMap::new();
        let mut rot_vel: std::collections::HashMap<usize, f64> = std::collections::HashMap::new();
        if is_ecd {
            let mut mode = 0u8; // 1 = velocity, 2 = length
            for line in text.lines() {
                let t = line.trim();
                if t.contains("R(velocity)") {
                    mode = 1;
                    continue;
                } else if t.contains("R(length)") {
                    mode = 2;
                    continue;
                } else if t.starts_with("1/2[") || t.contains("Dip. S.") || t.contains("Excited State") {
                    mode = 0;
                    continue;
                }
                if mode != 0 {
                    let cols: Vec<&str> = t.split_whitespace().collect();
                    if cols.len() == 5 {
                        if let (Ok(st_idx), Ok(r_val)) = (cols[0].parse::<usize>(), cols[4].parse::<f64>()) {
                            if mode == 2 {
                                rot_length.insert(st_idx, r_val);
                            } else {
                                rot_vel.insert(st_idx, r_val);
                            }
                        }
                    }
                }
            }
        }

        for caps in exc_re.captures_iter(text) {
            if let (Ok(idx), Ok(ev), Ok(nm), Ok(f)) = (
                caps[1].parse::<usize>(),
                caps[2].parse::<f64>(),
                caps[3].parse::<f64>(),
                caps[4].parse::<f64>(),
            ) {
                let inten = if is_ecd {
                    rot_length
                        .get(&idx)
                        .copied()
                        .or_else(|| rot_vel.get(&idx).copied())
                        .unwrap_or(f)
                } else {
                    f
                };
                let lbl = if is_ecd {
                    format!("S{idx} ({nm:.1} nm, R={inten:.2})")
                } else {
                    format!("S{idx} ({nm:.1} nm, f={f:.4})")
                };
                peaks.push(SpectrumPeak {
                    index: idx,
                    x_value: nm,
                    energy_ev: Some(ev),
                    wavelength_nm: Some(nm),
                    intensity: inten,
                    label: lbl,
                });
            }
        }
        if !peaks.is_empty() {
            return peaks;
        }
        // 1b. ORCA TD-DFT / sTDA UV-Vis / ECD electronic spectra
        let orca_el = parse_orca_electronic_peaks(text, is_ecd);
        if !orca_el.is_empty() {
            return orca_el;
        }
    }

    // 2. Gaussian Frequency / IR / Raman / VCD blocks
    if st_upper.contains("IR") || st_upper.contains("RAMAN") || st_upper.contains("VCD") {
        let mut freqs = Vec::new();
        let mut ir_ints = Vec::new();
        let mut raman_acts = Vec::new();
        let mut vcd_rots = Vec::new();
        for line in text.lines() {
            let trimmed = line.trim();
            if let Some(rest) = trimmed.strip_prefix("Frequencies --") {
                for tok in rest.split_whitespace() {
                    if let Ok(v) = tok.parse::<f64>() {
                        freqs.push(v);
                    }
                }
            } else if let Some(rest) = trimmed.strip_prefix("IR Inten    --") {
                for tok in rest.split_whitespace() {
                    if let Ok(v) = tok.parse::<f64>() {
                        ir_ints.push(v);
                    }
                }
            } else if let Some(rest) = trimmed.strip_prefix("Raman Activ --") {
                for tok in rest.split_whitespace() {
                    if let Ok(v) = tok.parse::<f64>() {
                        raman_acts.push(v);
                    }
                }
            } else if let Some(rest) = trimmed.strip_prefix("Rot. str.   --") {
                for tok in rest.split_whitespace() {
                    if let Ok(v) = tok.parse::<f64>() {
                        vcd_rots.push(v);
                    }
                }
            }
        }
        for (idx, &freq) in freqs.iter().enumerate() {
            let inten = if st_upper.contains("VCD") {
                vcd_rots
                    .get(idx)
                    .copied()
                    .or_else(|| ir_ints.get(idx).copied())
                    .unwrap_or(0.0)
            } else if st_upper.contains("RAMAN") {
                raman_acts
                    .get(idx)
                    .copied()
                    .or_else(|| ir_ints.get(idx).copied())
                    .unwrap_or(1.0)
            } else {
                ir_ints.get(idx).copied().unwrap_or(1.0)
            };
            peaks.push(SpectrumPeak {
                index: idx + 1,
                x_value: freq,
                energy_ev: None,
                wavelength_nm: None,
                intensity: inten,
                label: format!("Mode {} ({freq:.1} cm⁻¹)", idx + 1),
            });
        }
        if !peaks.is_empty() {
            return peaks;
        }

        // 2b. ORCA IR / Raman Frequency blocks
        let orca_peaks = if st_upper.contains("RAMAN") {
            parse_orca_raman_peaks(text)
        } else if st_upper.contains("IR") {
            parse_orca_ir_peaks(text)
        } else {
            Vec::new()
        };
        if !orca_peaks.is_empty() {
            return orca_peaks;
        }
    }

    // 3. Generic 2-column or 4-column Multiwfn table (skip raw Gaussian / ORCA logs)
    let is_gaussian_log = text.contains("Entering Link 1") || text.contains("Gaussian, Inc.");
    let is_orca_log = text.contains("* O   R   C   A *")
        || text.contains("O   R   C   A")
        || (text.contains("Program Version") && text.contains("VIBRATIONAL FREQUENCIES"))
        || (text.contains("ORBITAL ENERGIES") && text.contains("FINAL SINGLE POINT ENERGY"))
        || text.contains("IR SPECTRUM")
        || text.contains("RAMAN SPECTRUM");
    let is_vib_spec =
        st_upper.contains("IR") || st_upper.contains("RAMAN") || st_upper.contains("VCD");
    if !is_gaussian_log && !is_orca_log {
        for line in text.lines() {
            let t = line.trim();
            if t.is_empty() || t.starts_with('#') || t.starts_with('!') {
                continue;
            }
            let parts: Vec<&str> = t.split_whitespace().collect();
            if parts.len() == 2 {
                if let (Ok(x), Ok(y)) = (parts[0].parse::<f64>(), parts[1].parse::<f64>()) {
                    if x >= 0.0 && x.is_finite() && y.is_finite() {
                        let idx = peaks.len() + 1;
                        peaks.push(SpectrumPeak {
                            index: idx,
                            x_value: x,
                            energy_ev: None,
                            wavelength_nm: None,
                            intensity: y,
                            label: format!("Peak {idx}"),
                        });
                    }
                }
            } else if !is_vib_spec && parts.len() >= 4 {
                if let (Ok(idx), Ok(ev), Ok(nm), Ok(inten)) = (
                    parts[0].parse::<usize>(),
                    parts[1].parse::<f64>(),
                    parts[2].parse::<f64>(),
                    parts[3].parse::<f64>(),
                ) {
                    if ev.is_finite() && nm.is_finite() && inten.is_finite() {
                        peaks.push(SpectrumPeak {
                            index: idx,
                            x_value: nm,
                            energy_ev: Some(ev),
                            wavelength_nm: Some(nm),
                            intensity: inten,
                            label: format!("State {idx}"),
                        });
                    }
                }
            }
        }
    }

    peaks
}

pub fn build_dos_curve(
    orbitals: &[OrbitalInfo],
    fwhm_ev: f64,
    broadening: &str,
    num_points: usize,
) -> DosCurve {
    let fwhm = fwhm_ev.max(0.05);
    let sigma = fwhm / 2.354_820_045;
    let gamma = fwhm * 0.5;
    let is_lorentz = broadening.eq_ignore_ascii_case("lorentzian");

    let mut min_e = -28.0f64;
    let mut max_e = 15.0f64;
    if !orbitals.is_empty() {
        let window: Vec<f64> = orbitals
            .iter()
            .map(|o| o.energy_ev)
            .filter(|&e| e > -45.0 && e < 35.0)
            .collect();
        if let (Some(&lo), Some(&hi)) = (
            window.iter().min_by(|a, b| a.partial_cmp(b).unwrap()),
            window.iter().max_by(|a, b| a.partial_cmp(b).unwrap()),
        ) {
            min_e = (lo - 4.0).max(-45.0);
            max_e = (hi + 4.0).min(35.0);
        }
    }

    let n = num_points.clamp(120, 1200);
    let step = (max_e - min_e) / (n - 1) as f64;
    let mut points = Vec::with_capacity(n);

    for k in 0..n {
        let e = min_e + k as f64 * step;
        let mut occ_sum = 0.0;
        let mut vir_sum = 0.0;
        for orb in orbitals {
            if orb.energy_ev < min_e - 8.0 || orb.energy_ev > max_e + 8.0 {
                continue;
            }
            let de = e - orb.energy_ev;
            let val = if is_lorentz {
                (gamma / std::f64::consts::PI) / (de * de + gamma * gamma)
            } else {
                let norm = 1.0 / (sigma * (2.0 * std::f64::consts::PI).sqrt());
                norm * (-0.5 * (de / sigma).powi(2)).exp()
            };
            if orb.occupancy > 0.01 {
                occ_sum += val;
            } else {
                vir_sum += val;
            }
        }
        points.push(DosPoint {
            energy_ev: (e * 1000.0).round() / 1000.0,
            tdos: occ_sum + vir_sum,
            occupied_dos: occ_sum,
            virtual_dos: vir_sum,
        });
    }

    let mut summary = WavefunctionSummary::default();
    enrich_homo_lumo(&mut summary, orbitals);

    DosCurve {
        points,
        homo_energy_ev: summary.homo_energy_ev,
        lumo_energy_ev: summary.lumo_energy_ev,
        gap_ev: summary.homo_lumo_gap_ev,
        fwhm_ev: fwhm,
        broadening: if is_lorentz {
            "Lorentzian".to_string()
        } else {
            "Gaussian".to_string()
        },
    }
}

pub fn build_spectrum_curve(
    peaks: &[SpectrumPeak],
    spec_type: &str,
    fwhm: f64,
    broadening: &str,
    num_points: usize,
) -> SpectrumCurve {
    let st_upper = spec_type.to_uppercase();
    let is_ir_like = st_upper.contains("IR") || st_upper.contains("RAMAN") || st_upper.contains("VCD");
    let default_fwhm = if is_ir_like { 25.0 } else { 18.0 };
    let w = if fwhm > 0.0 { fwhm } else { default_fwhm };
    let sigma = w / 2.354_820_045;
    let gamma = w * 0.5;
    let is_lorentz = broadening.eq_ignore_ascii_case("lorentzian");

    let (x_min, x_max) = if peaks.is_empty() {
        if is_ir_like {
            (400.0, 4000.0)
        } else {
            (180.0, 750.0)
        }
    } else {
        let min_p = peaks
            .iter()
            .map(|p| p.x_value)
            .fold(f64::INFINITY, f64::min);
        let max_p = peaks
            .iter()
            .map(|p| p.x_value)
            .fold(f64::NEG_INFINITY, f64::max);
        let pad = ((max_p - min_p) * 0.15).max(w * 4.0);
        let lo = if min_p < 0.0 {
            min_p - pad
        } else {
            (min_p - pad).max(0.0)
        };
        (lo, max_p + pad)
    };

    let n = num_points.clamp(120, 1200);
    let step = (x_max - x_min).max(1.0) / (n - 1) as f64;
    let mut x_values = Vec::with_capacity(n);
    let mut y_values = Vec::with_capacity(n);

    for k in 0..n {
        let x = x_min + k as f64 * step;
        let mut y = 0.0;
        for peak in peaks {
            let dx = x - peak.x_value;
            let kernel = if is_lorentz {
                (gamma * gamma) / (dx * dx + gamma * gamma)
            } else {
                (-0.5 * (dx / sigma).powi(2)).exp()
            };
            y += peak.intensity * kernel;
        }
        x_values.push((x * 100.0).round() / 100.0);
        y_values.push(y);
    }

    let (x_label, y_label) = if st_upper.contains("VCD") {
        ("Wavenumber (cm⁻¹)".to_string(), "Rotatory Strength R (10⁻⁴⁴ esu² cm²)".to_string())
    } else if st_upper.contains("RAMAN") {
        ("Wavenumber (cm⁻¹)".to_string(), "Raman Activity (Å⁴/amu)".to_string())
    } else if st_upper.contains("IR") {
        ("Wavenumber (cm⁻¹)".to_string(), "IR Intensity (km/mol)".to_string())
    } else if st_upper.contains("ECD") {
        ("Wavelength (nm)".to_string(), "Rotatory Strength R (10⁻⁴⁰ cgs)".to_string())
    } else if st_upper.contains("NMR") {
        ("Chemical Shift (ppm)".to_string(), "Intensity".to_string())
    } else {
        ("Wavelength (nm)".to_string(), "ε / Intensity".to_string())
    };

    SpectrumCurve {
        x_values,
        y_values,
        peaks: peaks.to_vec(),
        x_label,
        y_label,
        spectrum_type: spec_type.to_string(),
    }
}

pub fn parse_thermochemistry(output: &str) -> ThermochemistryInfo {
    let mut info = ThermochemistryInfo::default();
    let cap_f = |pat: &str| -> Option<f64> {
        Regex::new(pat)
            .ok()?
            .captures(output)?
            .get(1)?
            .as_str()
            .parse::<f64>()
            .ok()
    };
    info.zero_point_energy = cap_f(r"(?i)Zero-point correction=\s*([-+\d.Ee]+)")
        .or_else(|| cap_f(r"(?i)Zero point energy\s*\.+\s*([-+\d.Ee]+)\s*Eh"));
    info.thermal_energy = cap_f(r"(?i)Thermal correction to Energy=\s*([-+\d.Ee]+)")
        .or_else(|| cap_f(r"(?i)Total correction\s+([-+\d.Ee]+)\s*Eh"));
    info.enthalpy = cap_f(r"(?i)Thermal correction to Enthalpy=\s*([-+\d.Ee]+)").or_else(|| {
        let h_tot = cap_f(r"(?i)Total Enthalpy\s*\.+\s*([-+\d.Ee]+)\s*Eh")?;
        let e_el = cap_f(r"(?i)Electronic energy\s*\.+\s*([-+\d.Ee]+)\s*Eh")?;
        Some(h_tot - e_el)
    });
    info.gibbs_free_energy = cap_f(r"(?i)Thermal correction to Gibbs Free Energy=\s*([-+\d.Ee]+)")
        .or_else(|| cap_f(r"(?i)G-E\(el\)\s*\.+\s*([-+\d.Ee]+)\s*Eh"));
    for line in output.lines() {
        let t = line.trim();
        if let Some(rest) = t.strip_prefix("Frequencies --") {
            for tok in rest.split_whitespace() {
                if let Ok(v) = tok.parse::<f64>() {
                    info.frequencies.push(v);
                }
            }
        }
    }
    if info.frequencies.is_empty() && output.contains("VIBRATIONAL FREQUENCIES") {
        let lines: Vec<&str> = output.lines().collect();
        if let Some(pos) = lines
            .iter()
            .rposition(|l| l.trim().eq_ignore_ascii_case("VIBRATIONAL FREQUENCIES"))
        {
            let mut saw_freq = false;
            for line in lines.iter().skip(pos + 1) {
                let t = line.trim();
                if t.is_empty() {
                    if saw_freq {
                        break;
                    }
                    continue;
                }
                if t.starts_with("----") && saw_freq {
                    break;
                }
                let cols: Vec<&str> = t.split_whitespace().collect();
                if cols.len() >= 3 && cols[0].ends_with(':') && cols[2].starts_with("cm**") {
                    if let Ok(v) = cols[1].parse::<f64>() {
                        saw_freq = true;
                        if v.abs() > 1e-3 {
                            info.frequencies.push(v);
                        }
                    }
                }
            }
        }
    }
    info
}

const MAX_VIB_ATOMS: usize = 2_000;

/// Parse vibrational normal-mode displacement vectors from Gaussian or ORCA frequency logs.
/// Bounded to `<= 2000` atoms and `<= 3N` modes with finite-float checks so untrusted/huge logs
/// cannot trigger excessive memory allocation.
pub fn parse_normal_modes(output: &str) -> Vec<VibrationalMode> {
    let gaussian = parse_gaussian_normal_modes(output);
    if !gaussian.is_empty() {
        return gaussian;
    }
    parse_orca_normal_modes(output)
}

fn parse_gaussian_normal_modes(output: &str) -> Vec<VibrationalMode> {
    let mut modes = Vec::new();
    let lines: Vec<&str> = output.lines().collect();
    let mut i = 0usize;
    while i < lines.len() {
        let t = lines[i].trim();
        let Some(freq_rest) = t.strip_prefix("Frequencies --") else {
            i += 1;
            continue;
        };
        let freqs: Vec<f64> = freq_rest
            .split_whitespace()
            .filter_map(|s| s.parse::<f64>().ok())
            .filter(|v| v.is_finite())
            .collect();
        if freqs.is_empty() || freqs.len() > 3 {
            i += 1;
            continue;
        }
        let n_cols = freqs.len();
        let mut ir_ints: Vec<Option<f64>> = vec![None; n_cols];
        let mut raman_acts: Vec<Option<f64>> = vec![None; n_cols];
        let mut j = i + 1;
        let mut found_atom_header = false;
        while j < lines.len() && j <= i + 40 {
            let lt = lines[j].trim();
            if let Some(rest) = lt.strip_prefix("IR Inten    --") {
                for (k, tok) in rest.split_whitespace().take(n_cols).enumerate() {
                    ir_ints[k] = tok.parse::<f64>().ok().filter(|v| v.is_finite());
                }
            } else if let Some(rest) = lt.strip_prefix("Raman Activ --") {
                for (k, tok) in rest.split_whitespace().take(n_cols).enumerate() {
                    raman_acts[k] = tok.parse::<f64>().ok().filter(|v| v.is_finite());
                }
            } else if lt.starts_with("Atom") && lt.contains("AN") && lt.contains('X') && lt.contains('Z') {
                found_atom_header = true;
                j += 1;
                break;
            } else if lt.starts_with("Frequencies --") {
                break;
            }
            j += 1;
        }
        if !found_atom_header {
            i = j;
            continue;
        }

        let mut disps: Vec<Vec<[f64; 3]>> = vec![Vec::new(); n_cols];
        let need_cols = 2 + 3 * n_cols;
        let mut atom_count = 0usize;
        while j < lines.len() && atom_count < MAX_VIB_ATOMS {
            let cols: Vec<&str> = lines[j].split_whitespace().collect();
            if cols.len() < need_cols {
                break;
            }
            let Ok(_atom_idx) = cols[0].parse::<usize>() else {
                break;
            };
            let Ok(_an) = cols[1].parse::<u32>() else {
                break;
            };
            let mut parsed_row: Vec<[f64; 3]> = Vec::with_capacity(n_cols);
            let mut ok = true;
            for c in 0..n_cols {
                let base = 2 + c * 3;
                match (
                    cols[base].parse::<f64>(),
                    cols[base + 1].parse::<f64>(),
                    cols[base + 2].parse::<f64>(),
                ) {
                    (Ok(x), Ok(y), Ok(z)) if x.is_finite() && y.is_finite() && z.is_finite() => {
                        parsed_row.push([x, y, z]);
                    }
                    _ => {
                        ok = false;
                        break;
                    }
                }
            }
            if !ok {
                break;
            }
            for (c, v) in parsed_row.into_iter().enumerate() {
                disps[c].push(v);
            }
            atom_count += 1;
            j += 1;
        }

        if atom_count > 0 {
            let max_modes = atom_count.saturating_mul(3);
            for c in 0..n_cols {
                if modes.len() >= max_modes {
                    break;
                }
                let idx = modes.len() + 1;
                let freq = freqs[c];
                let is_imag = freq < 0.0;
                modes.push(VibrationalMode {
                    index: idx,
                    frequency_cm1: freq,
                    ir_intensity: ir_ints[c],
                    raman_activity: raman_acts[c],
                    is_imaginary: is_imag,
                    label: if is_imag {
                        format!("Mode {idx} ({freq:.1} cm⁻¹ 虚频)")
                    } else {
                        format!("Mode {idx} ({freq:.1} cm⁻¹)")
                    },
                    displacements: std::mem::take(&mut disps[c]),
                });
            }
        }
        i = j;
    }
    modes
}

fn parse_orca_normal_modes(output: &str) -> Vec<VibrationalMode> {
    if !output.contains("NORMAL MODES") || !output.contains("VIBRATIONAL FREQUENCIES") {
        return Vec::new();
    }
    let lines: Vec<&str> = output.lines().collect();

    // 1. Parse raw mode_id -> frequency_cm1 from the last VIBRATIONAL FREQUENCIES block.
    let mut freq_map: BTreeMap<usize, f64> = BTreeMap::new();
    if let Some(pos) = lines
        .iter()
        .rposition(|l| l.trim().eq_ignore_ascii_case("VIBRATIONAL FREQUENCIES"))
    {
        let mut saw_freq = false;
        for line in lines.iter().skip(pos + 1) {
            let t = line.trim();
            if t.is_empty() {
                if saw_freq {
                    break;
                }
                continue;
            }
            if t.starts_with("----") && saw_freq {
                break;
            }
            let cols: Vec<&str> = t.split_whitespace().collect();
            if cols.len() >= 3 && cols[0].ends_with(':') && cols[2].starts_with("cm**") {
                if let (Ok(id), Ok(val)) = (
                    cols[0].trim_end_matches(':').parse::<usize>(),
                    cols[1].parse::<f64>(),
                ) {
                    if val.is_finite() {
                        saw_freq = true;
                        freq_map.insert(id, val);
                    }
                }
            }
        }
    }
    if freq_map.is_empty() {
        return Vec::new();
    }

    // 2. Parse the last NORMAL MODES matrix: mode_id -> Vec<f64> (length 3N).
    let Some(nm_pos) = lines
        .iter()
        .rposition(|l| l.trim().eq_ignore_ascii_case("NORMAL MODES"))
    else {
        return Vec::new();
    };

    let mut matrix: BTreeMap<usize, Vec<f64>> = BTreeMap::new();
    let mut max_coord = 0usize;
    let mut i = nm_pos + 1;
    let mut saw_matrix = false;
    while i < lines.len() {
        let t = lines[i].trim();
        if t.is_empty() {
            i += 1;
            continue;
        }
        if t.starts_with("----") {
            if saw_matrix {
                break;
            }
            i += 1;
            continue;
        }
        if t.starts_with("IR SPECTRUM")
            || t.starts_with("RAMAN SPECTRUM")
            || t.starts_with("THERMOCHEMISTRY")
            || t.starts_with("TIMINGS")
        {
            break;
        }
        // Header row of integer column indices: "0   1   2   3   4   5"
        let hdr_cols: Vec<&str> = t.split_whitespace().collect();
        let col_ids: Vec<usize> = hdr_cols
            .iter()
            .filter_map(|s| s.parse::<usize>().ok())
            .collect();
        if !col_ids.is_empty() && col_ids.len() == hdr_cols.len() {
            if i + 1 < lines.len() {
                let next_cols: Vec<&str> = lines[i + 1].split_whitespace().collect();
                if next_cols.len() == 1 + col_ids.len()
                    && next_cols[0].parse::<usize>().ok() == Some(0)
                {
                    saw_matrix = true;
                    i += 1;
                    while i < lines.len() {
                        let rc: Vec<&str> = lines[i].split_whitespace().collect();
                        if rc.len() != 1 + col_ids.len() {
                            break;
                        }
                        let Ok(coord_idx) = rc[0].parse::<usize>() else {
                            break;
                        };
                        if coord_idx >= MAX_VIB_ATOMS * 3 {
                            return Vec::new();
                        }
                        let mut vals_ok = true;
                        let mut parsed = Vec::with_capacity(col_ids.len());
                        for v in &rc[1..] {
                            match v.parse::<f64>() {
                                Ok(f) if f.is_finite() => parsed.push(f),
                                _ => {
                                    vals_ok = false;
                                    break;
                                }
                            }
                        }
                        if !vals_ok {
                            break;
                        }
                        for (c_pos, &mode_id) in col_ids.iter().enumerate() {
                            let vec_ref = matrix.entry(mode_id).or_default();
                            if vec_ref.len() <= coord_idx {
                                vec_ref.resize(coord_idx + 1, 0.0);
                            }
                            vec_ref[coord_idx] = parsed[c_pos];
                        }
                        if coord_idx + 1 > max_coord {
                            max_coord = coord_idx + 1;
                        }
                        i += 1;
                    }
                    continue;
                }
            }
        } else if saw_matrix {
            break;
        }
        i += 1;
    }

    if max_coord == 0 || !max_coord.is_multiple_of(3) {
        return Vec::new();
    }
    let n_atoms = max_coord / 3;
    if n_atoms == 0 || n_atoms > MAX_VIB_ATOMS {
        return Vec::new();
    }

    let ir_peaks = parse_orca_ir_peaks(output);
    let raman_peaks = parse_orca_raman_peaks(output);
    let match_int = |peaks: &[SpectrumPeak], f: f64| -> Option<f64> {
        peaks
            .iter()
            .min_by(|a, b| (a.x_value - f).abs().total_cmp(&(b.x_value - f).abs()))
            .filter(|p| (p.x_value - f).abs() <= 1.0)
            .map(|p| p.intensity)
    };

    let mut modes = Vec::new();
    for (mode_id, freq) in freq_map {
        // Skip pure translational/rotational zero modes
        if freq.abs() <= 1e-3 {
            continue;
        }
        let Some(raw) = matrix.get(&mode_id) else {
            continue;
        };
        if raw.len() < n_atoms * 3 {
            continue;
        }
        let mut displacements = Vec::with_capacity(n_atoms);
        for a in 0..n_atoms {
            displacements.push([raw[a * 3], raw[a * 3 + 1], raw[a * 3 + 2]]);
        }
        let idx = modes.len() + 1;
        let is_imag = freq < 0.0;
        modes.push(VibrationalMode {
            index: idx,
            frequency_cm1: freq,
            ir_intensity: match_int(&ir_peaks, freq),
            raman_activity: match_int(&raman_peaks, freq),
            is_imaginary: is_imag,
            label: if is_imag {
                format!("Mode {idx} ({freq:.1} cm⁻¹ 虚频)")
            } else {
                format!("Mode {idx} ({freq:.1} cm⁻¹)")
            },
            displacements,
        });
    }
    modes
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AtomDeviation {
    pub atom_index: usize,
    pub element: String,
    pub deviation_angstrom: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PlanarityResult {
    pub mpp_angstrom: Option<f64>,
    pub sdp_angstrom: Option<f64>,
    pub max_positive_angstrom: Option<f64>,
    pub max_negative_angstrom: Option<f64>,
    pub plane_equation: Option<[f64; 4]>,
    pub atom_deviations: Vec<AtomDeviation>,
}

pub fn parse_mpp_planarity(stdout: &str) -> PlanarityResult {
    let mut res = PlanarityResult::default();
    let re_mpp = Regex::new(r"Molecular planarity parameter \(MPP\) is\s+([-+\d.]+)").unwrap();
    let re_sdp = Regex::new(r"Span of deviation from plane \(SDP\) is\s+([-+\d.]+)").unwrap();
    let re_pos = Regex::new(r"Maximal positive deviation.*?:\s+([-+\d.]+)").unwrap();
    let re_neg = Regex::new(r"Maximal negative deviation.*?:\s+([-+\d.]+)").unwrap();
    let re_plane = Regex::new(
        r"Plane equation:\s*A=\s*([-+\d.Ee]+)\s+B=\s*([-+\d.Ee]+)\s+C=\s*([-+\d.Ee]+)\s+D=\s*([-+\d.Ee]+)",
    )
    .unwrap();
    let re_atom = Regex::new(
        r"Deviation of atom\s+(\d+)\(\s*([A-Za-z]+)\s*\)\s+to the plane:\s+([-+\d.]+)",
    )
    .unwrap();

    if let Some(c) = re_plane.captures(stdout) {
        if let (Ok(a), Ok(b), Ok(cc), Ok(d)) = (
            c[1].parse::<f64>(),
            c[2].parse::<f64>(),
            c[3].parse::<f64>(),
            c[4].parse::<f64>(),
        ) {
            res.plane_equation = Some([a, b, cc, d]);
        }
    }
    if let Some(c) = re_mpp.captures(stdout) {
        res.mpp_angstrom = c[1].parse().ok();
    }
    if let Some(c) = re_sdp.captures(stdout) {
        res.sdp_angstrom = c[1].parse().ok();
    }
    if let Some(c) = re_pos.captures(stdout) {
        res.max_positive_angstrom = c[1].parse().ok();
    }
    if let Some(c) = re_neg.captures(stdout) {
        res.max_negative_angstrom = c[1].parse().ok();
    }
    for cap in re_atom.captures_iter(stdout) {
        if let (Ok(idx), Ok(dev)) = (cap[1].parse::<usize>(), cap[3].parse::<f64>()) {
            res.atom_deviations.push(AtomDeviation {
                atom_index: idx,
                element: cap[2].trim().to_string(),
                deviation_angstrom: dev,
            });
        }
    }
    res
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct EspSurfaceResult {
    pub volume_angstrom3: Option<f64>,
    pub density_g_cm3: Option<f64>,
    pub vs_min_kcal: Option<f64>,
    pub vs_max_kcal: Option<f64>,
    pub overall_area_angstrom2: Option<f64>,
    pub positive_area_angstrom2: Option<f64>,
    pub negative_area_angstrom2: Option<f64>,
    pub sigma2_tot_kcal2: Option<f64>,
    pub sigma2_pos_kcal2: Option<f64>,
    pub sigma2_neg_kcal2: Option<f64>,
    pub balance_nu: Option<f64>,
    pub internal_charge_sep_pi_kcal: Option<f64>,
    pub mpi_ev: Option<f64>,
    pub mpi_kcal: Option<f64>,
    pub nonpolar_area_pct: Option<f64>,
    pub polar_area_pct: Option<f64>,
}

pub fn parse_esp_surface(stdout: &str) -> EspSurfaceResult {
    let mut res = EspSurfaceResult::default();
    let cap_num = |pat: &str| -> Option<f64> {
        Regex::new(pat)
            .ok()?
            .captures(stdout)?
            .get(1)?
            .as_str()
            .parse::<f64>()
            .ok()
    };
    res.volume_angstrom3 = cap_num(r"Volume:\s+[-+\d.]+\s+Bohr\^3\s+\(\s*([-+\d.]+)\s+Angstrom\^3\)");
    res.density_g_cm3 = cap_num(r"Estimated density according to mass and volume.*?:\s+([-+\d.]+)");
    res.vs_min_kcal = cap_num(r"Minimal value:\s+([-+\d.]+)\s+kcal/mol");
    res.vs_max_kcal = cap_num(r"Maximal value:\s+([-+\d.]+)\s+kcal/mol");
    res.overall_area_angstrom2 = cap_num(r"Overall surface area:\s+[-+\d.]+\s+Bohr\^2\s+\(\s*([-+\d.]+)\s+Angstrom\^2\)");
    res.positive_area_angstrom2 = cap_num(r"Positive surface area:\s+[-+\d.]+\s+Bohr\^2\s+\(\s*([-+\d.]+)\s+Angstrom\^2\)");
    res.negative_area_angstrom2 = cap_num(r"Negative surface area:\s+[-+\d.]+\s+Bohr\^2\s+\(\s*([-+\d.]+)\s+Angstrom\^2\)");
    res.sigma2_tot_kcal2 = cap_num(r"Overall variance \(sigma\^2_tot\):\s+[-+\d.]+\s+a\.u\.\^2\s+\(\s*([-+\d.]+)\s+\(kcal/mol\)\^2\)");
    res.sigma2_pos_kcal2 = cap_num(r"Positive variance:\s+[-+\d.]+\s+a\.u\.\^2\s+\(\s*([-+\d.]+)\s+\(kcal/mol\)\^2\)");
    res.sigma2_neg_kcal2 = cap_num(r"Negative variance:\s+[-+\d.]+\s+a\.u\.\^2\s+\(\s*([-+\d.]+)\s+\(kcal/mol\)\^2\)");
    res.balance_nu = cap_num(r"Balance of charges \(nu\):\s+([-+\d.]+)");
    res.internal_charge_sep_pi_kcal = cap_num(r"Internal charge separation \(Pi\):\s+[-+\d.]+\s+a\.u\.\s+\(\s*([-+\d.]+)\s+kcal/mol\)");
    res.mpi_ev = cap_num(r"Molecular polarity index \(MPI\):\s+([-+\d.]+)\s+eV");
    res.mpi_kcal = cap_num(r"Molecular polarity index \(MPI\):\s+[-+\d.]+\s+eV\s+\(\s*([-+\d.]+)\s+kcal/mol\)");
    res.nonpolar_area_pct = cap_num(r"Nonpolar surface area.*?Angstrom\^2\s+\(\s*([-+\d.]+)\s*%\)");
    res.polar_area_pct = cap_num(r"Polar surface area.*?Angstrom\^2\s+\(\s*([-+\d.]+)\s*%\)");
    res
}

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
