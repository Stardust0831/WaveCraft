use encoding_rs::GBK;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

pub const BOHR_TO_ANGSTROM: f64 = 0.529_177_210_903;
pub const HARTREE_TO_KCAL: f64 = 627.509_474_063_1;
pub const HARTREE_TO_EV: f64 = 27.211_386_245_988;
pub const MAX_CUBE_ATOMS: usize = 200_000;
pub const MAX_CUBE_VOXELS: usize = 32_000_000;
pub const MEMORY_RESERVE_MIN_BYTES: u64 = 2 * 1024 * 1024 * 1024; // 2 GiB

/// Snapshot of system memory headroom used to guard large volumetric grid operations.
/// Inspired by MatterViz's dynamic memory budget guard (https://github.com/Stardust0831/Multiwfn).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemoryBudgetInfo {
    pub available_bytes: Option<u64>,
    pub reserve_bytes: u64,
    pub usable_bytes: Option<u64>,
    pub max_cube_voxels: usize,
    pub safe_cube_voxels: usize,
}

/// Probe currently available physical memory without external dependencies.
pub fn available_system_memory_bytes() -> Option<u64> {
    #[cfg(target_os = "linux")]
    {
        let content = fs::read_to_string("/proc/meminfo").ok()?;
        for line in content.lines() {
            if let Some(rest) = line.strip_prefix("MemAvailable:") {
                let kb: u64 = rest.split_whitespace().next()?.parse().ok()?;
                return Some(kb.saturating_mul(1024));
            }
        }
        None
    }
    #[cfg(target_os = "windows")]
    {
        #[repr(C)]
        struct MemoryStatusEx {
            dw_length: u32,
            dw_memory_load: u32,
            ull_total_phys: u64,
            ull_avail_phys: u64,
            ull_total_page_file: u64,
            ull_avail_page_file: u64,
            ull_total_virtual: u64,
            ull_avail_virtual: u64,
            ull_avail_extended_virtual: u64,
        }
        extern "system" {
            fn GlobalMemoryStatusEx(lp_buffer: *mut MemoryStatusEx) -> i32;
        }
        let mut status = MemoryStatusEx {
            dw_length: std::mem::size_of::<MemoryStatusEx>() as u32,
            dw_memory_load: 0,
            ull_total_phys: 0,
            ull_avail_phys: 0,
            ull_total_page_file: 0,
            ull_avail_page_file: 0,
            ull_total_virtual: 0,
            ull_avail_virtual: 0,
            ull_avail_extended_virtual: 0,
        };
        // SAFETY: `status` is properly initialized with `dw_length` set to its exact struct size.
        let ok = unsafe { GlobalMemoryStatusEx(&mut status) };
        if ok != 0 && status.ull_avail_phys > 0 {
            Some(status.ull_avail_phys)
        } else {
            None
        }
    }
    #[cfg(target_os = "macos")]
    {
        extern "C" {
            fn sysctlbyname(
                name: *const core::ffi::c_char,
                oldp: *mut core::ffi::c_void,
                oldlenp: *mut usize,
                newp: *mut core::ffi::c_void,
                newlen: usize,
            ) -> core::ffi::c_int;
        }
        let mut total_bytes: u64 = 0;
        let mut size = std::mem::size_of::<u64>();
        let key = b"hw.memsize\0";
        // SAFETY: `key` is NUL-terminated ASCII, `oldp`/`oldlenp` point to initialized stack storage.
        let rc = unsafe {
            sysctlbyname(
                key.as_ptr() as *const core::ffi::c_char,
                (&mut total_bytes as *mut u64).cast(),
                &mut size,
                std::ptr::null_mut(),
                0,
            )
        };
        if rc == 0 && total_bytes > 0 {
            // Conservatively estimate 50% of physical RAM available when vm_statistics64 is not queried.
            Some(total_bytes / 2)
        } else {
            None
        }
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
    {
        None
    }
}

/// Compute the safe memory budget, reserving `max(2 GiB, 20% of available RAM)`.
pub fn current_memory_budget() -> MemoryBudgetInfo {
    let available = available_system_memory_bytes();
    let (reserve_bytes, usable_bytes, safe_cube_voxels) = match available {
        Some(avail) => {
            let reserve = MEMORY_RESERVE_MIN_BYTES.max(avail / 5);
            let usable = avail.saturating_sub(reserve);
            // Budget ~16 bytes/voxel (f32 grid + working buffer for marching cubes / coloring).
            let safe_voxels = (usable / 16).min(MAX_CUBE_VOXELS as u64) as usize;
            (reserve, Some(usable), safe_voxels)
        }
        None => (MEMORY_RESERVE_MIN_BYTES, None, MAX_CUBE_VOXELS),
    };
    MemoryBudgetInfo {
        available_bytes: available,
        reserve_bytes,
        usable_bytes,
        max_cube_voxels: MAX_CUBE_VOXELS,
        safe_cube_voxels,
    }
}

/// Fail-closed check ensuring a cube allocation fits inside both static limits and live RAM headroom.
pub fn check_cube_memory_budget(voxel_count: usize, atom_count: usize) -> Result<(), String> {
    if atom_count > MAX_CUBE_ATOMS {
        return Err(format!(
            "Cube 原子数 ({atom_count}) 超出安全上限 {MAX_CUBE_ATOMS}"
        ));
    }
    if voxel_count > MAX_CUBE_VOXELS {
        return Err(format!(
            "Cube 体素数 ({voxel_count}) 超出安全上限 {MAX_CUBE_VOXELS}"
        ));
    }
    let budget = current_memory_budget();
    if let Some(usable) = budget.usable_bytes {
        let est_bytes = (voxel_count as u64).saturating_mul(16);
        if est_bytes > usable {
            return Err(format!(
                "当前可用内存不足以安全载入该 Cube（预估需 {:.1} MB，保留系统缓冲后可用 {:.1} MB）。请改用较粗网格或关闭其他占内存程序。",
                est_bytes as f64 / (1024.0 * 1024.0),
                usable as f64 / (1024.0 * 1024.0)
            ));
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CubeAtom {
    pub index: usize,
    pub atomic_number: u8,
    pub symbol: String,
    pub charge: f64,
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CubeMetadata {
    pub title: String,
    pub comment: String,
    pub dimensions: [usize; 3],
    pub origin_angstrom: [f64; 3],
    pub step_angstrom: [[f64; 3]; 3],
    pub bounds_angstrom: [[f64; 2]; 3],
    pub min_value: f64,
    pub max_value: f64,
    pub atom_count: usize,
    pub voxel_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectedAtom2D {
    pub index: usize,
    pub symbol: String,
    pub u: f64,
    pub v: f64,
    pub dist_to_plane: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Slice2DData {
    pub plane: String,
    pub slice_index: usize,
    pub max_index: usize,
    pub slice_coord_angstrom: f64,
    pub width: usize,
    pub height: usize,
    pub extent: [f64; 4], // [u_min, u_max, v_min, v_max]
    pub u_label: String,
    pub v_label: String,
    pub values: Vec<f32>,
    pub slice_min: f64,
    pub slice_max: f64,
    pub global_min: f64,
    pub global_max: f64,
    pub projected_atoms: Vec<ProjectedAtom2D>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IsosurfaceMesh {
    pub positions: Vec<f32>,
    pub normals: Vec<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub colors: Option<Vec<f32>>,
    /// Raw mapped field values in the color cube's physical units.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scalars: Option<Vec<f32>>,
    pub indices: Vec<u32>,
    pub vertex_count: usize,
    pub triangle_count: usize,
}

impl IsosurfaceMesh {
    /// Total surface area of the triangle mesh in Å² (assuming positions are in Å).
    pub fn surface_area(&self) -> f64 {
        let mut area = 0.0f64;
        let (tris, _) = self.indices.as_chunks::<3>();
        for tri in tris {
            let i0 = (tri[0] as usize) * 3;
            let i1 = (tri[1] as usize) * 3;
            let i2 = (tri[2] as usize) * 3;
            if i2 + 2 >= self.positions.len() {
                continue;
            }
            let ax = (self.positions[i1] - self.positions[i0]) as f64;
            let ay = (self.positions[i1 + 1] - self.positions[i0 + 1]) as f64;
            let az = (self.positions[i1 + 2] - self.positions[i0 + 2]) as f64;
            let bx = (self.positions[i2] - self.positions[i0]) as f64;
            let by = (self.positions[i2 + 1] - self.positions[i0 + 1]) as f64;
            let bz = (self.positions[i2 + 2] - self.positions[i0 + 2]) as f64;
            let cx = ay * bz - az * by;
            let cy = az * bx - ax * bz;
            let cz = ax * by - ay * bx;
            area += 0.5 * (cx * cx + cy * cy + cz * cz).sqrt();
        }
        area
    }

    /// Enclosed signed volume of a closed triangle mesh in Å³ via the divergence theorem.
    pub fn signed_volume(&self) -> f64 {
        let mut vol6 = 0.0f64;
        let (tris, _) = self.indices.as_chunks::<3>();
        for tri in tris {
            let i0 = (tri[0] as usize) * 3;
            let i1 = (tri[1] as usize) * 3;
            let i2 = (tri[2] as usize) * 3;
            if i2 + 2 >= self.positions.len() {
                continue;
            }
            let x0 = self.positions[i0] as f64;
            let y0 = self.positions[i0 + 1] as f64;
            let z0 = self.positions[i0 + 2] as f64;
            let x1 = self.positions[i1] as f64;
            let y1 = self.positions[i1 + 1] as f64;
            let z1 = self.positions[i1 + 2] as f64;
            let x2 = self.positions[i2] as f64;
            let y2 = self.positions[i2 + 1] as f64;
            let z2 = self.positions[i2 + 2] as f64;
            let cx = y1 * z2 - z1 * y2;
            let cy = z1 * x2 - x1 * z2;
            let cz = x1 * y2 - y1 * x2;
            vol6 += x0 * cx + y0 * cy + z0 * cz;
        }
        vol6 / 6.0
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DualIsosurfaceResult {
    pub isovalue: f64,
    pub has_negative: bool,
    pub positive: IsosurfaceMesh,
    pub negative: Option<IsosurfaceMesh>,
    pub metadata: CubeMetadata,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color_scale: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color_range: Option<[f64; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub surface_value_range: Option<[f64; 2]>,
}

/// WCISO001: 8-byte magic, little-endian u32 UTF-8 JSON length, JSON, zero padding
/// to a multiple of four bytes, then positive and (if present) negative lobes.
/// Each lobe stores little-endian positions and normals (3V f32 each), indices
/// (3T u32), optional scalars (V f32), and optional sRGB colors (3V f32).
pub fn encode_dual_isosurface_binary(
    surface: &DualIsosurfaceResult,
    include_colors: bool,
) -> Vec<u8> {
    let has_colors =
        |m: &IsosurfaceMesh| m.colors.is_some() && (include_colors || m.scalars.is_none());
    let describe = |m: &IsosurfaceMesh| {
        serde_json::json!({
            "vertex_count": m.vertex_count,
            "triangle_count": m.triangle_count,
            "has_scalars": m.scalars.is_some(),
            "has_colors": has_colors(m),
        })
    };
    let header = serde_json::json!({
        "isovalue": surface.isovalue,
        "metadata": surface.metadata,
        "color_scale": surface.color_scale,
        "surface_value_range": surface.surface_value_range,
        "color_range": surface.color_range,
        "positive": describe(&surface.positive),
        "negative": surface.negative.as_ref().map(describe),
    })
    .to_string();
    let mut bytes = Vec::new();
    bytes.extend_from_slice(b"WCISO001");
    bytes.extend_from_slice(&(header.len() as u32).to_le_bytes());
    bytes.extend_from_slice(header.as_bytes());
    bytes.resize(bytes.len().next_multiple_of(4), 0);
    for mesh in std::iter::once(&surface.positive).chain(&surface.negative) {
        let colors = mesh.colors.as_ref().filter(|_| has_colors(mesh));
        bytes.reserve(
            4 * (mesh.positions.len()
                + mesh.normals.len()
                + mesh.indices.len()
                + mesh.scalars.as_ref().map_or(0, Vec::len)
                + colors.map_or(0, Vec::len)),
        );
        for &x in mesh.positions.iter().chain(&mesh.normals) {
            bytes.extend_from_slice(&x.to_le_bytes());
        }
        for &i in &mesh.indices {
            bytes.extend_from_slice(&i.to_le_bytes());
        }
        for &x in mesh.scalars.iter().chain(colors).flatten() {
            bytes.extend_from_slice(&x.to_le_bytes());
        }
    }
    bytes
}

#[derive(Debug, Clone)]
pub struct CubeData {
    pub title: String,
    pub comment: String,
    pub dims: [usize; 3],
    pub origin: [f64; 3],     // Angstrom
    pub axes: [[f64; 3]; 3],  // Angstrom per step
    pub atoms: Vec<CubeAtom>, // Coordinates in Angstrom
    pub values: Vec<f64>,     // Row-major (ix, iy, iz) where iz is fastest (f64 precision)
    pub min_value: f64,
    pub max_value: f64,
}

/// Parse a `#RRGGBB` or `RRGGBB` hex string into linear `[0.0..1.0; 3]` RGB.
pub fn parse_hex_rgb(hex: &str) -> Option<[f32; 3]> {
    let s = hex.trim().strip_prefix('#').unwrap_or(hex.trim());
    if s.len() != 6 {
        return None;
    }
    let r = u8::from_str_radix(&s[0..2], 16).ok()?;
    let g = u8::from_str_radix(&s[2..4], 16).ok()?;
    let b = u8::from_str_radix(&s[4..6], 16).ok()?;
    Some([r as f32 / 255.0, g as f32 / 255.0, b as f32 / 255.0])
}

/// Generic 3-stop piecewise-linear colormap over `[min_val, max_val]`.
pub fn three_stop_color_map(
    val: f64,
    min_val: f64,
    max_val: f64,
    stops: [[f32; 3]; 3],
) -> [f32; 3] {
    let span = (max_val - min_val).max(1e-9);
    let t = ((val - min_val) / span).clamp(0.0, 1.0) as f32;
    let (c0, c1, u) = if t < 0.5 {
        (stops[0], stops[1], t * 2.0)
    } else {
        (stops[1], stops[2], (t - 0.5) * 2.0)
    };
    [
        c0[0] * (1.0 - u) + c1[0] * u,
        c0[1] * (1.0 - u) + c1[1] * u,
        c0[2] * (1.0 - u) + c1[2] * u,
    ]
}

/// VMD-standard Blue-Green-Red (BGR) colormap for `sign(lambda2)rho` (IGMH / RDG / NCI).
/// Matches Multiwfn's official `IGM_inter.vmd` (`color scale method BGR`, `scaleminmax -0.05 0.05`):
/// Blue `(0.0, 0.0, 1.0)` at `<= min_val` -> Green `(0.0, 1.0, 0.0)` at midpoint -> Red `(1.0, 0.0, 0.0)` at `>= max_val`.
pub fn bgr_color_map_range(val: f64, min_val: f64, max_val: f64) -> [f32; 3] {
    three_stop_color_map(
        val,
        min_val,
        max_val,
        [[0.0, 0.0, 1.0], [0.0, 1.0, 0.0], [1.0, 0.0, 0.0]],
    )
}

pub fn bgr_color_map(val: f64) -> [f32; 3] {
    // Default VMD IGMH/RDG symmetric range [-0.05, +0.05] a.u.
    bgr_color_map_range(val, -0.05, 0.05)
}

/// VMD-standard Blue-White-Red (BWR) colormap for Electrostatic Potential (ESP) in a.u.
/// Blue (0.10, 0.10, 1.00) = negative ESP / electron-rich (<= min_au)
/// White (1.00, 1.00, 1.00) = midpoint
/// Red (1.00, 0.10, 0.10) = positive ESP / electron-deficient (>= max_au)
pub fn bwr_color_map_range(val_au: f64, min_au: f64, max_au: f64) -> [f32; 3] {
    let span = (max_au - min_au).max(1e-9);
    let t = ((val_au - min_au) / span).clamp(0.0, 1.0) as f32;
    if t < 0.5 {
        let u = t * 2.0; // 0.0 -> Blue, 1.0 -> White
        let r = 0.10 * (1.0 - u) + 1.00 * u;
        let g = 0.10 * (1.0 - u) + 1.00 * u;
        let b = 1.00;
        [r, g, b]
    } else {
        let u = (t - 0.5) * 2.0; // 0.0 -> White, 1.0 -> Red
        let r = 1.00;
        let g = 1.00 * (1.0 - u) + 0.10 * u;
        let b = 1.00 * (1.0 - u) + 0.10 * u;
        [r, g, b]
    }
}

pub fn bwr_color_map(val_au: f64) -> [f32; 3] {
    // Default symmetric ESP range [-0.04, +0.04] a.u. (~[-25.1, +25.1] kcal/mol)
    bwr_color_map_range(val_au, -0.04, 0.04)
}

/// Invert a 3x3 matrix whose columns are the lattice step vectors `axes[0]`, `axes[1]`, `axes[2]`.
fn invert_3x3_cols(axes: &[[f64; 3]; 3]) -> Option<[[f64; 3]; 3]> {
    let m00 = axes[0][0];
    let m01 = axes[1][0];
    let m02 = axes[2][0];
    let m10 = axes[0][1];
    let m11 = axes[1][1];
    let m12 = axes[2][1];
    let m20 = axes[0][2];
    let m21 = axes[1][2];
    let m22 = axes[2][2];

    let c00 = m11 * m22 - m12 * m21;
    let c01 = -(m10 * m22 - m12 * m20);
    let c02 = m10 * m21 - m11 * m20;

    let c10 = -(m01 * m22 - m02 * m21);
    let c11 = m00 * m22 - m02 * m20;
    let c12 = -(m00 * m21 - m01 * m20);

    let c20 = m01 * m12 - m02 * m11;
    let c21 = -(m00 * m12 - m02 * m10);
    let c22 = m00 * m11 - m01 * m10;

    let det = m00 * c00 + m01 * c01 + m02 * c02;
    if det.abs() < 1e-18 {
        return None;
    }
    let inv_det = 1.0 / det;
    // Adjugate (transpose of cofactor matrix) / det, stored row-major
    Some([
        [c00 * inv_det, c10 * inv_det, c20 * inv_det],
        [c01 * inv_det, c11 * inv_det, c21 * inv_det],
        [c02 * inv_det, c12 * inv_det, c22 * inv_det],
    ])
}

fn parse_cube_float(tok: &str) -> Option<f64> {
    if let Ok(v) = tok.parse::<f64>() {
        return Some(v);
    }
    if tok.contains('D') || tok.contains('d') {
        return tok.replace(['D', 'd'], "e").parse::<f64>().ok();
    }
    None
}

fn finite_or(val: f64, fallback: f64) -> f64 {
    if val.is_finite() {
        val
    } else {
        fallback
    }
}

impl CubeData {
    pub fn from_file(path: impl AsRef<Path>) -> Result<Self, String> {
        let p = path.as_ref();
        let meta = fs::metadata(p).map_err(|e| format!("无法访问 Cube 文件: {e}"))?;
        if !meta.is_file() {
            return Err("指定的 Cube 路径不是普通文件".to_string());
        }
        if meta.len() > 1024 * 1024 * 1024 {
            return Err("Cube 文件体积超过 1 GB 内存解析上限".to_string());
        }
        let bytes = fs::read(p).map_err(|e| format!("无法读取 Cube 文件: {e}"))?;
        if let Ok(utf8_str) = std::str::from_utf8(&bytes) {
            Self::parse(utf8_str)
        } else {
            let (cow, _, _) = GBK.decode(&bytes);
            Self::parse(&cow)
        }
    }

    pub fn parse(content: &str) -> Result<Self, String> {
        let mut lines = content.lines();
        let title = lines.next().unwrap_or("").trim().to_string();
        let comment = lines.next().unwrap_or("").trim().to_string();

        let line3 = lines.next().ok_or("Cube 文件第 3 行缺失")?;
        let p3: Vec<&str> = line3.split_whitespace().collect();
        if p3.len() < 4 {
            return Err("Cube 文件头原子行格式无效".to_string());
        }
        let natoms_raw: i64 = p3[0].parse().map_err(|_| "Cube 原子数无效")?;
        let has_mo_header = natoms_raw < 0;
        let natoms_u64 = natoms_raw.unsigned_abs();
        if natoms_u64 > MAX_CUBE_ATOMS as u64 {
            return Err(format!(
                "Cube 原子数 ({natoms_u64}) 超过安全上限 ({MAX_CUBE_ATOMS})"
            ));
        }
        let natoms = natoms_u64 as usize;

        let mut origin_raw = [
            finite_or(parse_cube_float(p3[1]).unwrap_or(0.0), 0.0),
            finite_or(parse_cube_float(p3[2]).unwrap_or(0.0), 0.0),
            finite_or(parse_cube_float(p3[3]).unwrap_or(0.0), 0.0),
        ];

        let mut dims = [0usize; 3];
        let mut axes = [[0.0f64; 3]; 3];
        let mut origin_in_angstrom = false;

        for i in 0..3 {
            let line = lines.next().ok_or("Cube 文件网格轴行缺失")?;
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() < 4 {
                return Err("Cube 网格轴定义无效".to_string());
            }
            let n_raw: i64 = parts[0].parse().map_err(|_| "Cube 网格维数无效")?;
            let axis_in_angstrom = n_raw < 0;
            if i == 0 && axis_in_angstrom {
                origin_in_angstrom = true;
            }
            let dim_u64 = n_raw.unsigned_abs();
            let dim_usize = usize::try_from(dim_u64).map_err(|_| "Cube 网格维数溢出")?;
            dims[i] = dim_usize;
            let axis_scale = if axis_in_angstrom {
                1.0
            } else {
                BOHR_TO_ANGSTROM
            };
            axes[i] = [
                finite_or(parse_cube_float(parts[1]).unwrap_or(0.0) * axis_scale, 0.0),
                finite_or(parse_cube_float(parts[2]).unwrap_or(0.0) * axis_scale, 0.0),
                finite_or(parse_cube_float(parts[3]).unwrap_or(0.0) * axis_scale, 0.0),
            ];
        }

        let expected = dims[0]
            .checked_mul(dims[1])
            .and_then(|xy| xy.checked_mul(dims[2]))
            .ok_or("Cube 网格总维数整数溢出")?;
        if expected == 0 {
            return Err("Cube 网格尺寸不能为 0".to_string());
        }
        check_cube_memory_budget(expected, natoms)?;

        let origin_scale = if origin_in_angstrom {
            1.0
        } else {
            BOHR_TO_ANGSTROM
        };
        for v in &mut origin_raw {
            *v = finite_or(*v * origin_scale, 0.0);
        }

        let mut atoms = Vec::with_capacity(natoms.min(4096));
        for idx in 0..natoms {
            let line = lines.next().ok_or("Cube 文件原子坐标行不足")?;
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() < 5 {
                continue;
            }
            let z: u8 = parts[0].parse::<i64>().unwrap_or(0).clamp(0, 118) as u8;
            let charge: f64 = finite_or(parse_cube_float(parts[1]).unwrap_or(z as f64), z as f64);
            let x = finite_or(parse_cube_float(parts[2]).unwrap_or(0.0) * origin_scale, 0.0);
            let y = finite_or(parse_cube_float(parts[3]).unwrap_or(0.0) * origin_scale, 0.0);
            let z_coord = finite_or(parse_cube_float(parts[4]).unwrap_or(0.0) * origin_scale, 0.0);
            atoms.push(CubeAtom {
                index: idx + 1,
                atomic_number: z,
                symbol: crate::parser::atomic_symbol(z).to_string(),
                charge,
                x,
                y,
                z: z_coord,
            });
        }

        let mut token_iter = lines.flat_map(|line| line.split_whitespace());
        if has_mo_header {
            if let Some(first_tok) = token_iter.next() {
                if let Ok(nmo) = first_tok.parse::<usize>() {
                    for _ in 0..nmo.min(100_000) {
                        if token_iter.next().is_none() {
                            break;
                        }
                    }
                }
            }
        }

        let mut values = Vec::with_capacity(expected.min(1_048_576));
        let mut min_val = f64::INFINITY;
        let mut max_val = f64::NEG_INFINITY;

        for tok in token_iter {
            if values.len() >= expected {
                break;
            }
            if let Some(raw_v) = parse_cube_float(tok) {
                let v = finite_or(raw_v, 0.0);
                if v < min_val {
                    min_val = v;
                }
                if v > max_val {
                    max_val = v;
                }
                values.push(v);
            }
        }

        if values.len() < expected {
            if expected > values.len() && 0.0 < min_val {
                min_val = 0.0;
            }
            if expected > values.len() && 0.0 > max_val {
                max_val = 0.0;
            }
            values.resize(expected, 0.0);
        }
        if !min_val.is_finite() || !max_val.is_finite() {
            min_val = 0.0;
            max_val = 0.0;
        }

        Ok(Self {
            title,
            comment,
            dims,
            origin: origin_raw,
            axes,
            atoms,
            values,
            min_value: min_val,
            max_value: max_val,
        })
    }

    #[inline]
    pub fn get(&self, ix: usize, iy: usize, iz: usize) -> f64 {
        let ny = self.dims[1];
        let nz = self.dims[2];
        self.values[(ix * ny + iy) * nz + iz]
    }

    /// Export standard Gaussian Cube format (coordinates & lattice vectors in Bohr, positive N).
    pub fn to_cube_format(&self) -> String {
        let inv_bohr = 1.0 / BOHR_TO_ANGSTROM;
        let mut out = String::new();
        out.push_str(&format!(
            "{}\n",
            if self.title.is_empty() {
                "WaveCraft Cube Export"
            } else {
                &self.title
            }
        ));
        out.push_str(&format!(
            "{}\n",
            if self.comment.is_empty() {
                "Generated by WaveCraft Core"
            } else {
                &self.comment
            }
        ));
        out.push_str(&format!(
            "{:5} {:12.6} {:12.6} {:12.6}\n",
            self.atoms.len(),
            self.origin[0] * inv_bohr,
            self.origin[1] * inv_bohr,
            self.origin[2] * inv_bohr
        ));
        for axis in 0..3 {
            out.push_str(&format!(
                "{:5} {:12.6} {:12.6} {:12.6}\n",
                self.dims[axis],
                self.axes[axis][0] * inv_bohr,
                self.axes[axis][1] * inv_bohr,
                self.axes[axis][2] * inv_bohr
            ));
        }
        for a in &self.atoms {
            out.push_str(&format!(
                "{:5} {:12.6} {:12.6} {:12.6} {:12.6}\n",
                a.atomic_number,
                a.charge,
                a.x * inv_bohr,
                a.y * inv_bohr,
                a.z * inv_bohr
            ));
        }
        let mut count = 0;
        for val in &self.values {
            out.push_str(&format!(" {:15.7E}", val));
            count += 1;
            if count % 6 == 0 {
                out.push('\n');
            }
        }
        if count % 6 != 0 {
            out.push('\n');
        }
        out
    }

    #[inline]
    pub fn voxel_pos(&self, ix: f64, iy: f64, iz: f64) -> [f64; 3] {
        [
            self.origin[0] + ix * self.axes[0][0] + iy * self.axes[1][0] + iz * self.axes[2][0],
            self.origin[1] + ix * self.axes[0][1] + iy * self.axes[1][1] + iz * self.axes[2][1],
            self.origin[2] + ix * self.axes[0][2] + iy * self.axes[1][2] + iz * self.axes[2][2],
        ]
    }

    pub fn metadata(&self) -> CubeMetadata {
        let p0 = self.voxel_pos(0.0, 0.0, 0.0);
        let p1 = self.voxel_pos(
            (self.dims[0].saturating_sub(1)) as f64,
            (self.dims[1].saturating_sub(1)) as f64,
            (self.dims[2].saturating_sub(1)) as f64,
        );
        CubeMetadata {
            title: self.title.clone(),
            comment: self.comment.clone(),
            dimensions: self.dims,
            origin_angstrom: self.origin,
            step_angstrom: self.axes,
            bounds_angstrom: [
                [p0[0].min(p1[0]), p0[0].max(p1[0])],
                [p0[1].min(p1[1]), p0[1].max(p1[1])],
                [p0[2].min(p1[2]), p0[2].max(p1[2])],
            ],
            min_value: self.min_value,
            max_value: self.max_value,
            atom_count: self.atoms.len(),
            voxel_count: self.values.len(),
        }
    }

    pub fn extract_slice(&self, plane: &str, index: Option<usize>) -> Slice2DData {
        let [nx, ny, nz] = self.dims;
        let p0 = self.voxel_pos(0.0, 0.0, 0.0);
        let p_max = self.voxel_pos(
            (nx.saturating_sub(1)) as f64,
            (ny.saturating_sub(1)) as f64,
            (nz.saturating_sub(1)) as f64,
        );

        let plane_lower = plane.to_lowercase();
        let (width, height, max_idx, slice_idx, slice_coord, extent, u_label, v_label, values) =
            match plane_lower.as_str() {
                "xz" => {
                    let max_i = ny.saturating_sub(1);
                    let iy = index.unwrap_or(ny / 2).min(max_i);
                    let mut vals = Vec::with_capacity(nx * nz);
                    for iz in 0..nz {
                        for ix in 0..nx {
                            vals.push(self.get(ix, iy, iz) as f32);
                        }
                    }
                    let coord = self.voxel_pos(0.0, iy as f64, 0.0)[1];
                    (
                        nx,
                        nz,
                        max_i,
                        iy,
                        coord,
                        [p0[0], p_max[0], p0[2], p_max[2]],
                        "X (Å)".to_string(),
                        "Z (Å)".to_string(),
                        vals,
                    )
                }
                "yz" => {
                    let max_i = nx.saturating_sub(1);
                    let ix = index.unwrap_or(nx / 2).min(max_i);
                    let mut vals = Vec::with_capacity(ny * nz);
                    for iz in 0..nz {
                        for iy in 0..ny {
                            vals.push(self.get(ix, iy, iz) as f32);
                        }
                    }
                    let coord = self.voxel_pos(ix as f64, 0.0, 0.0)[0];
                    (
                        ny,
                        nz,
                        max_i,
                        ix,
                        coord,
                        [p0[1], p_max[1], p0[2], p_max[2]],
                        "Y (Å)".to_string(),
                        "Z (Å)".to_string(),
                        vals,
                    )
                }
                _ => {
                    let max_i = nz.saturating_sub(1);
                    let iz = index.unwrap_or(nz / 2).min(max_i);
                    let mut vals = Vec::with_capacity(nx * ny);
                    for iy in 0..ny {
                        for ix in 0..nx {
                            vals.push(self.get(ix, iy, iz) as f32);
                        }
                    }
                    let coord = self.voxel_pos(0.0, 0.0, iz as f64)[2];
                    (
                        nx,
                        ny,
                        max_i,
                        iz,
                        coord,
                        [p0[0], p_max[0], p0[1], p_max[1]],
                        "X (Å)".to_string(),
                        "Y (Å)".to_string(),
                        vals,
                    )
                }
            };

        let mut slice_min = f64::INFINITY;
        let mut slice_max = f64::NEG_INFINITY;
        for &v in &values {
            let vf = v as f64;
            if vf < slice_min {
                slice_min = vf;
            }
            if vf > slice_max {
                slice_max = vf;
            }
        }
        if !slice_min.is_finite() {
            slice_min = 0.0;
            slice_max = 0.0;
        }

        let projected_atoms = self
            .atoms
            .iter()
            .map(|a| {
                let (u, v, dist) = match plane_lower.as_str() {
                    "xz" => (a.x, a.z, (a.y - slice_coord).abs()),
                    "yz" => (a.y, a.z, (a.x - slice_coord).abs()),
                    _ => (a.x, a.y, (a.z - slice_coord).abs()),
                };
                ProjectedAtom2D {
                    index: a.index,
                    symbol: a.symbol.clone(),
                    u,
                    v,
                    dist_to_plane: dist,
                }
            })
            .collect();

        Slice2DData {
            plane: if plane_lower == "xz" || plane_lower == "yz" {
                plane_lower
            } else {
                "xy".to_string()
            },
            slice_index: slice_idx,
            max_index: max_idx,
            slice_coord_angstrom: slice_coord,
            width,
            height,
            extent,
            u_label,
            v_label,
            values,
            slice_min,
            slice_max,
            global_min: self.min_value,
            global_max: self.max_value,
            projected_atoms,
        }
    }

    /// Trilinear interpolation supporting arbitrary orthogonal and non-orthogonal 3x3 lattice vectors.
    pub fn sample_at(&self, x: f64, y: f64, z: f64) -> f64 {
        self.sample_at_with_inv(x, y, z, invert_3x3_cols(&self.axes).as_ref())
    }

    fn sample_at_with_inv(&self, x: f64, y: f64, z: f64, inv: Option<&[[f64; 3]; 3]>) -> f64 {
        let dx = x - self.origin[0];
        let dy = y - self.origin[1];
        let dz = z - self.origin[2];

        let Some(inv) = inv else {
            return 0.0;
        };

        let gx_raw = inv[0][0] * dx + inv[0][1] * dy + inv[0][2] * dz;
        let gy_raw = inv[1][0] * dx + inv[1][1] * dy + inv[1][2] * dz;
        let gz_raw = inv[2][0] * dx + inv[2][1] * dy + inv[2][2] * dz;

        let gx = gx_raw.clamp(0.0, (self.dims[0].saturating_sub(1)) as f64);
        let gy = gy_raw.clamp(0.0, (self.dims[1].saturating_sub(1)) as f64);
        let gz = gz_raw.clamp(0.0, (self.dims[2].saturating_sub(1)) as f64);

        let x0 = (gx.floor() as usize).min(self.dims[0] - 1);
        let x1 = (x0 + 1).min(self.dims[0] - 1);
        let fx = gx - x0 as f64;

        let y0 = (gy.floor() as usize).min(self.dims[1] - 1);
        let y1 = (y0 + 1).min(self.dims[1] - 1);
        let fy = gy - y0 as f64;

        let z0 = (gz.floor() as usize).min(self.dims[2] - 1);
        let z1 = (z0 + 1).min(self.dims[2] - 1);
        let fz = gz - z0 as f64;

        let c000 = self.get(x0, y0, z0);
        let c100 = self.get(x1, y0, z0);
        let c010 = self.get(x0, y1, z0);
        let c110 = self.get(x1, y1, z0);
        let c001 = self.get(x0, y0, z1);
        let c101 = self.get(x1, y0, z1);
        let c011 = self.get(x0, y1, z1);
        let c111 = self.get(x1, y1, z1);

        let c00 = c000 * (1.0 - fx) + c100 * fx;
        let c10 = c010 * (1.0 - fx) + c110 * fx;
        let c01 = c001 * (1.0 - fx) + c101 * fx;
        let c11 = c011 * (1.0 - fx) + c111 * fx;

        let c0 = c00 * (1.0 - fy) + c10 * fy;
        let c1 = c01 * (1.0 - fy) + c11 * fy;

        c0 * (1.0 - fz) + c1 * fz
    }

    pub fn extract_dual_isosurface(&self, isovalue: f64) -> DualIsosurfaceResult {
        self.extract_mapped_isosurface_with_range(isovalue, None, "dual", None)
    }

    pub fn extract_mapped_isosurface(
        &self,
        isovalue: f64,
        color_cube: Option<&CubeData>,
        color_mode: &str,
    ) -> DualIsosurfaceResult {
        self.extract_mapped_isosurface_with_range(isovalue, color_cube, color_mode, None)
    }

    pub fn extract_mapped_isosurface_with_range(
        &self,
        isovalue: f64,
        color_cube: Option<&CubeData>,
        color_mode: &str,
        custom_range: Option<[f64; 2]>,
    ) -> DualIsosurfaceResult {
        self.extract_mapped_isosurface_with_palette(
            isovalue,
            color_cube,
            color_mode,
            custom_range,
            None,
        )
    }

    pub fn extract_mapped_isosurface_with_palette(
        &self,
        isovalue: f64,
        color_cube: Option<&CubeData>,
        color_mode: &str,
        custom_range: Option<[f64; 2]>,
        custom_stops: Option<[[f32; 3]; 3]>,
    ) -> DualIsosurfaceResult {
        let iso = if isovalue.is_finite() {
            isovalue.abs().max(1e-6)
        } else {
            0.03
        };
        let explicit_range = if color_cube.is_some() {
            custom_range.filter(|r| r[0].is_finite() && r[1].is_finite() && r[1] > r[0])
        } else {
            None
        };

        let (positive, surface_value_range, applied_range) = self.marching_cubes_with_stats(
            iso,
            false,
            color_cube,
            Some(color_mode),
            explicit_range,
            custom_stops,
        );
        let has_negative = color_cube.is_none() && self.min_value <= -iso;
        let negative = if has_negative {
            let (neg_mesh, _, _) =
                self.marching_cubes_with_stats(iso, true, None, None, None, None);
            if neg_mesh.triangle_count > 0 {
                Some(neg_mesh)
            } else {
                None
            }
        } else {
            None
        };

        let scale_str = if color_cube.is_some() {
            if color_mode.eq_ignore_ascii_case("bwr") {
                Some("bwr".to_string())
            } else {
                Some("bgr".to_string())
            }
        } else {
            None
        };

        DualIsosurfaceResult {
            isovalue: iso,
            has_negative: negative.is_some(),
            positive,
            negative,
            metadata: self.metadata(),
            color_scale: scale_str,
            color_range: applied_range,
            surface_value_range,
        }
    }

    /// Outward physical Cartesian normal direction (-nabla f in Angstrom coordinates).
    /// Accounts for anisotropic step sizes, negative axis directions, and non-orthogonal lattices via A^{-T}.
    fn gradient_at(&self, ix: usize, iy: usize, iz: usize, inv_axes: Option<&[[f64; 3]; 3]>) -> [f64; 3] {
        let [nx, ny, nz] = self.dims;
        let df_di = if ix > 0 && ix + 1 < nx {
            (self.get(ix + 1, iy, iz) - self.get(ix - 1, iy, iz)) * 0.5
        } else if ix + 1 < nx {
            self.get(ix + 1, iy, iz) - self.get(ix, iy, iz)
        } else if ix > 0 {
            self.get(ix, iy, iz) - self.get(ix - 1, iy, iz)
        } else {
            0.0
        };
        let df_dj = if iy > 0 && iy + 1 < ny {
            (self.get(ix, iy + 1, iz) - self.get(ix, iy - 1, iz)) * 0.5
        } else if iy + 1 < ny {
            self.get(ix, iy + 1, iz) - self.get(ix, iy, iz)
        } else if iy > 0 {
            self.get(ix, iy, iz) - self.get(ix, iy - 1, iz)
        } else {
            0.0
        };
        let df_dk = if iz > 0 && iz + 1 < nz {
            (self.get(ix, iy, iz + 1) - self.get(ix, iy, iz - 1)) * 0.5
        } else if iz + 1 < nz {
            self.get(ix, iy, iz + 1) - self.get(ix, iy, iz)
        } else if iz > 0 {
            self.get(ix, iy, iz) - self.get(ix, iy, iz - 1)
        } else {
            0.0
        };

        if let Some(inv) = inv_axes {
            // grad_cart = A^{-T} * grad_grid
            let gx = inv[0][0] * df_di + inv[1][0] * df_dj + inv[2][0] * df_dk;
            let gy = inv[0][1] * df_di + inv[1][1] * df_dj + inv[2][1] * df_dk;
            let gz = inv[0][2] * df_di + inv[1][2] * df_dj + inv[2][2] * df_dk;
            [-gx, -gy, -gz]
        } else {
            [-df_di, -df_dj, -df_dk]
        }
    }

    fn marching_cubes_with_stats(
        &self,
        isovalue: f64,
        negate: bool,
        color_cube: Option<&CubeData>,
        color_mode: Option<&str>,
        color_range: Option<[f64; 2]>,
        custom_stops: Option<[[f32; 3]; 3]>,
    ) -> (IsosurfaceMesh, Option<[f64; 2]>, Option<[f64; 2]>) {
        let [nx, ny, nz] = self.dims;
        if nx < 2 || ny < 2 || nz < 2 {
            return (
                IsosurfaceMesh {
                    positions: Vec::new(),
                    normals: Vec::new(),
                    colors: None,
                    scalars: color_cube.map(|_| Vec::new()),
                    indices: Vec::new(),
                    vertex_count: 0,
                    triangle_count: 0,
                },
                None,
                color_range,
            );
        }

        // Stride down large grids (> 160 on any axis) for ultra-responsive WebGL meshes
        let max_dim = nx.max(ny).max(nz);
        let stride = if max_dim > 160 { 2usize } else { 1usize };
        let inv_axes = invert_3x3_cols(&self.axes);

        let mut positions: Vec<f32> = Vec::new();
        let mut normals: Vec<f32> = Vec::new();
        let color_inv = color_cube.and_then(|cc| invert_3x3_cols(&cc.axes));
        let mut sampled_vals = Vec::new();
        let mut indices: Vec<u32> = Vec::new();
        let mut surf_min = f64::INFINITY;
        let mut surf_max = f64::NEG_INFINITY;

        // Corner offsets in (ix, iy, iz) following Paul Bourke convention
        const CORNER_OFFSETS: [[usize; 3]; 8] = [
            [0, 0, 0],
            [1, 0, 0],
            [1, 1, 0],
            [0, 1, 0],
            [0, 0, 1],
            [1, 0, 1],
            [1, 1, 1],
            [0, 1, 1],
        ];

        const EDGE_CONN: [[usize; 2]; 12] = [
            [0, 1],
            [1, 2],
            [2, 3],
            [3, 0],
            [4, 5],
            [5, 6],
            [6, 7],
            [7, 4],
            [0, 4],
            [1, 5],
            [2, 6],
            [3, 7],
        ];

        let sign = if negate { -1.0f64 } else { 1.0f64 };

        // Cache an edge at its lower endpoint, keyed by axis. Only Y/Z edges
        // on the far face survive into the next X slab.
        const UNUSED: [u32; 3] = [u32::MAX; 3];
        let cells = [nx, ny, nz].map(|n| (n - 1) / stride);
        let width = cells[2] + 1;
        let mut near = vec![UNUSED; (cells[1] + 1) * width];
        let mut far = near.clone();
        const BLOCK: usize = 8;
        let mut active = Vec::new();
        for x in 0..cells[0] {
            std::mem::swap(&mut near, &mut far);
            far.fill(UNUSED);
            if x % BLOCK == 0 {
                // Include the far grid plane on every axis. Equality belongs
                // to the high side, just as in the cube index below.
                active.clear();
                for y in (0..cells[1]).step_by(BLOCK) {
                    for z in (0..cells[2]).step_by(BLOCK) {
                        let end_y = (y + BLOCK).min(cells[1]);
                        let end_z = (z + BLOCK).min(cells[2]);
                        let below = |i, j, k| {
                            self.get(i * stride, j * stride, k * stride) * sign < isovalue
                        };
                        let first = below(x, y, z);
                        let crosses = (x..=(x + BLOCK).min(cells[0])).any(|i| {
                            (y..=end_y).any(|j| (z..=end_z).any(|k| below(i, j, k) != first))
                        });
                        if crosses {
                            active.push((y..end_y, z..end_z));
                        }
                    }
                }
            }
            let ix = x * stride;
            for (ys, zs) in &active {
                for y in ys.clone() {
                    let iy = y * stride;
                    for z in zs.clone() {
                        let iz = z * stride;
                        let mut vals = [0.0f64; 8];
                        let mut cube_index = 0usize;

                        for c in 0..8 {
                            let gx = ix + CORNER_OFFSETS[c][0] * stride;
                            let gy = iy + CORNER_OFFSETS[c][1] * stride;
                            let gz = iz + CORNER_OFFSETS[c][2] * stride;
                            let v = self.get(gx, gy, gz) * sign;
                            vals[c] = v;
                            if v < isovalue {
                                cube_index |= 1 << c;
                            }
                        }

                        let edges = EDGE_TABLE[cube_index];
                        if edges == 0 {
                            continue;
                        }

                        let mut vertex = [0u32; 12];
                        for (e, &[a, b]) in EDGE_CONN.iter().enumerate() {
                            if edges & (1 << e) == 0 {
                                continue;
                            }
                            let p = CORNER_OFFSETS[a];
                            let q = CORNER_OFFSETS[b];
                            let axis = if p[0] != q[0] {
                                0
                            } else if p[1] != q[1] {
                                1
                            } else {
                                2
                            };
                            let slab = if p[0].min(q[0]) == 0 {
                                &mut near
                            } else {
                                &mut far
                            };
                            let key = (y + p[1].min(q[1])) * width + z + p[2].min(q[2]);
                            let id = &mut slab[key][axis];
                            if *id == u32::MAX {
                                *id = (positions.len() / 3) as u32;
                                let delta = vals[b] - vals[a];
                                let mu = if delta.abs() < 1e-12 {
                                    0.5
                                } else {
                                    ((isovalue - vals[a]) / delta).clamp(0.0, 1.0)
                                };
                                let endpoint = |[i, j, k]: [usize; 3]| {
                                    let (i, j, k) =
                                        (ix + i * stride, iy + j * stride, iz + k * stride);
                                    (
                                        self.voxel_pos(i as f64, j as f64, k as f64),
                                        self.gradient_at(i, j, k, inv_axes.as_ref()),
                                    )
                                };
                                let (pa, ga) = endpoint(p);
                                let (pb, gb) = endpoint(q);
                                let pos = [0, 1, 2].map(|k| pa[k] + mu * (pb[k] - pa[k]));
                                let n = [0, 1, 2].map(|k| sign * (ga[k] + mu * (gb[k] - ga[k])));
                                let len = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
                                positions.extend(pos.map(|v| v as f32));
                                normals.extend(if len > 1e-12 {
                                    n.map(|v| (v / len) as f32)
                                } else {
                                    [0., 0., 1.]
                                });
                                if let Some(cc) = color_cube {
                                    let val = cc.sample_at_with_inv(
                                        pos[0],
                                        pos[1],
                                        pos[2],
                                        color_inv.as_ref(),
                                    );
                                    if val.is_finite() {
                                        surf_min = surf_min.min(val);
                                        surf_max = surf_max.max(val);
                                        sampled_vals.push(val as f32);
                                    } else {
                                        sampled_vals.push(0.0);
                                    }
                                }
                            }
                            vertex[e] = *id;
                        }

                        let tri_row = &TRI_TABLE[cube_index];
                        let mut t = 0;
                        while t + 2 < 16 && tri_row[t] != -1 {
                            let e0 = vertex[tri_row[t] as usize];
                            let mut e1 = vertex[tri_row[t + 1] as usize];
                            let mut e2 = vertex[tri_row[t + 2] as usize];
                            // Wind the emitted triangle to match its outward gradient normals.
                            let [v0, v1, v2] = [e0, e1, e2]
                                .map(|i| [0, 1, 2].map(|k| positions[3 * i as usize + k] as f64));
                            let ab = [v1[0] - v0[0], v1[1] - v0[1], v1[2] - v0[2]];
                            let ac = [v2[0] - v0[0], v2[1] - v0[1], v2[2] - v0[2]];
                            let face_n = [
                                ab[1] * ac[2] - ab[2] * ac[1],
                                ab[2] * ac[0] - ab[0] * ac[2],
                                ab[0] * ac[1] - ab[1] * ac[0],
                            ];
                            let avg_n = [0, 1, 2].map(|k| {
                                (normals[3 * e0 as usize + k]
                                    + normals[3 * e1 as usize + k]
                                    + normals[3 * e2 as usize + k])
                                    as f64
                            });
                            let dot =
                                face_n[0] * avg_n[0] + face_n[1] * avg_n[1] + face_n[2] * avg_n[2];
                            if dot < 0.0 {
                                std::mem::swap(&mut e1, &mut e2);
                            }

                            indices.extend([e0, e1, e2]);
                            t += 3;
                        }
                    }
                }
            }
        }

        let vertex_count = positions.len() / 3;
        let triangle_count = indices.len() / 3;

        let surface_value_range =
            if color_cube.is_some() && surf_min.is_finite() && surf_max.is_finite() {
                Some([surf_min, surf_max])
            } else {
                None
            };

        let applied_range = if color_cube.is_some() {
            if let Some([lo, hi]) =
                color_range.filter(|r| r[0].is_finite() && r[1].is_finite() && r[1] > r[0])
            {
                Some([lo, hi])
            } else if color_mode.is_some_and(|m| m.eq_ignore_ascii_case("bwr")) {
                if let Some([smin, smax]) = surface_value_range {
                    if (smax - smin) > 1e-9 {
                        Some([smin, smax])
                    } else {
                        Some([smin - 0.01, smax + 0.01])
                    }
                } else {
                    Some([-0.04, 0.04])
                }
            } else {
                Some([-0.05, 0.05])
            }
        } else {
            None
        };

        let colors = if color_cube.is_some() {
            let is_bwr = color_mode.is_some_and(|m| m.eq_ignore_ascii_case("bwr"));
            let bounds =
                applied_range.unwrap_or(if is_bwr { [-0.04, 0.04] } else { [-0.05, 0.05] });
            let mut rgb_buf = Vec::with_capacity(sampled_vals.len() * 3);
            for &sample in &sampled_vals {
                let val = f64::from(sample);
                let rgb = if let Some(stops) = custom_stops {
                    three_stop_color_map(val, bounds[0], bounds[1], stops)
                } else if is_bwr {
                    bwr_color_map_range(val, bounds[0], bounds[1])
                } else {
                    bgr_color_map_range(val, bounds[0], bounds[1])
                };
                rgb_buf.extend_from_slice(&rgb);
            }
            Some(rgb_buf)
        } else {
            None
        };

        (
            IsosurfaceMesh {
                positions,
                normals,
                colors,
                scalars: color_cube.map(|_| sampled_vals),
                indices,
                vertex_count,
                triangle_count,
            },
            surface_value_range,
            applied_range,
        )
    }
}

#[rustfmt::skip]
const EDGE_TABLE: [u16; 256] = [
    0x0, 0x109, 0x203, 0x30a, 0x406, 0x50f, 0x605, 0x70c,
    0x80c, 0x905, 0xa0f, 0xb06, 0xc0a, 0xd03, 0xe09, 0xf00,
    0x190, 0x99, 0x393, 0x29a, 0x596, 0x49f, 0x795, 0x69c,
    0x99c, 0x895, 0xb9f, 0xa96, 0xd9a, 0xc93, 0xf99, 0xe90,
    0x230, 0x339, 0x33, 0x13a, 0x636, 0x73f, 0x435, 0x53c,
    0xa3c, 0xb35, 0x83f, 0x936, 0xe3a, 0xf33, 0xc39, 0xd30,
    0x3a0, 0x2a9, 0x1a3, 0xaa, 0x7a6, 0x6af, 0x5a5, 0x4ac,
    0xbac, 0xaa5, 0x9af, 0x8a6, 0xfaa, 0xea3, 0xda9, 0xca0,
    0x460, 0x569, 0x663, 0x76a, 0x66, 0x16f, 0x265, 0x36c,
    0xc6c, 0xd65, 0xe6f, 0xf66, 0x86a, 0x963, 0xa69, 0xb60,
    0x5f0, 0x4f9, 0x7f3, 0x6fa, 0x1f6, 0xff, 0x3f5, 0x2fc,
    0xdfc, 0xcf5, 0xfff, 0xef6, 0x9fa, 0x8f3, 0xbf9, 0xaf0,
    0x650, 0x759, 0x453, 0x55a, 0x256, 0x35f, 0x55, 0x15c,
    0xe5c, 0xf55, 0xc5f, 0xd56, 0xa5a, 0xb53, 0x859, 0x950,
    0x7c0, 0x6c9, 0x5c3, 0x4ca, 0x3c6, 0x2cf, 0x1c5, 0xcc,
    0xfcc, 0xec5, 0xdcf, 0xcc6, 0xbca, 0xac3, 0x9c9, 0x8c0,
    0x8c0, 0x9c9, 0xac3, 0xbca, 0xcc6, 0xdcf, 0xec5, 0xfcc,
    0xcc, 0x1c5, 0x2cf, 0x3c6, 0x4ca, 0x5c3, 0x6c9, 0x7c0,
    0x950, 0x859, 0xb53, 0xa5a, 0xd56, 0xc5f, 0xf55, 0xe5c,
    0x15c, 0x55, 0x35f, 0x256, 0x55a, 0x453, 0x759, 0x650,
    0xaf0, 0xbf9, 0x8f3, 0x9fa, 0xef6, 0xfff, 0xcf5, 0xdfc,
    0x2fc, 0x3f5, 0xff, 0x1f6, 0x6fa, 0x7f3, 0x4f9, 0x5f0,
    0xb60, 0xa69, 0x963, 0x86a, 0xf66, 0xe6f, 0xd65, 0xc6c,
    0x36c, 0x265, 0x16f, 0x66, 0x76a, 0x663, 0x569, 0x460,
    0xca0, 0xda9, 0xea3, 0xfaa, 0x8a6, 0x9af, 0xaa5, 0xbac,
    0x4ac, 0x5a5, 0x6af, 0x7a6, 0xaa, 0x1a3, 0x2a9, 0x3a0,
    0xd30, 0xc39, 0xf33, 0xe3a, 0x936, 0x83f, 0xb35, 0xa3c,
    0x53c, 0x435, 0x73f, 0x636, 0x13a, 0x33, 0x339, 0x230,
    0xe90, 0xf99, 0xc93, 0xd9a, 0xa96, 0xb9f, 0x895, 0x99c,
    0x69c, 0x795, 0x49f, 0x596, 0x29a, 0x393, 0x99, 0x190,
    0xf00, 0xe09, 0xd03, 0xc0a, 0xb06, 0xa0f, 0x905, 0x80c,
    0x70c, 0x605, 0x50f, 0x406, 0x30a, 0x203, 0x109, 0x0,
];

#[rustfmt::skip]
const TRI_TABLE: [[i8; 16]; 256] = [
    [-1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [0, 8, 3, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [0, 1, 9, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [1, 8, 3, 9, 8, 1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [1, 2, 10, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [0, 8, 3, 1, 2, 10, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [9, 2, 10, 0, 2, 9, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [2, 8, 3, 2, 10, 8, 10, 9, 8, -1, -1, -1, -1, -1, -1, -1],
    [3, 11, 2, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [0, 11, 2, 8, 11, 0, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [1, 9, 0, 2, 3, 11, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [1, 11, 2, 1, 9, 11, 9, 8, 11, -1, -1, -1, -1, -1, -1, -1],
    [3, 10, 1, 11, 10, 3, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [0, 10, 1, 0, 8, 10, 8, 11, 10, -1, -1, -1, -1, -1, -1, -1],
    [3, 9, 0, 3, 11, 9, 11, 10, 9, -1, -1, -1, -1, -1, -1, -1],
    [9, 8, 10, 10, 8, 11, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [4, 7, 8, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [4, 3, 0, 7, 3, 4, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [0, 1, 9, 8, 4, 7, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [4, 1, 9, 4, 7, 1, 7, 3, 1, -1, -1, -1, -1, -1, -1, -1],
    [1, 2, 10, 8, 4, 7, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [3, 4, 7, 3, 0, 4, 1, 2, 10, -1, -1, -1, -1, -1, -1, -1],
    [9, 2, 10, 9, 0, 2, 8, 4, 7, -1, -1, -1, -1, -1, -1, -1],
    [2, 10, 9, 2, 9, 7, 2, 7, 3, 7, 9, 4, -1, -1, -1, -1],
    [8, 4, 7, 3, 11, 2, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [11, 4, 7, 11, 2, 4, 2, 0, 4, -1, -1, -1, -1, -1, -1, -1],
    [9, 0, 1, 8, 4, 7, 2, 3, 11, -1, -1, -1, -1, -1, -1, -1],
    [4, 7, 11, 9, 4, 11, 9, 11, 2, 9, 2, 1, -1, -1, -1, -1],
    [3, 10, 1, 3, 11, 10, 7, 8, 4, -1, -1, -1, -1, -1, -1, -1],
    [1, 11, 10, 1, 4, 11, 1, 0, 4, 7, 11, 4, -1, -1, -1, -1],
    [4, 7, 8, 9, 0, 11, 9, 11, 10, 11, 0, 3, -1, -1, -1, -1],
    [4, 7, 11, 4, 11, 9, 9, 11, 10, -1, -1, -1, -1, -1, -1, -1],
    [9, 5, 4, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [9, 5, 4, 0, 8, 3, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [0, 5, 4, 1, 5, 0, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [8, 5, 4, 8, 3, 5, 3, 1, 5, -1, -1, -1, -1, -1, -1, -1],
    [1, 2, 10, 9, 5, 4, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [3, 0, 8, 1, 2, 10, 4, 9, 5, -1, -1, -1, -1, -1, -1, -1],
    [5, 2, 10, 5, 4, 2, 4, 0, 2, -1, -1, -1, -1, -1, -1, -1],
    [2, 10, 5, 3, 2, 5, 3, 5, 4, 3, 4, 8, -1, -1, -1, -1],
    [9, 5, 4, 2, 3, 11, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [0, 11, 2, 0, 8, 11, 4, 9, 5, -1, -1, -1, -1, -1, -1, -1],
    [0, 5, 4, 0, 1, 5, 2, 3, 11, -1, -1, -1, -1, -1, -1, -1],
    [2, 1, 5, 2, 5, 8, 2, 8, 11, 4, 8, 5, -1, -1, -1, -1],
    [10, 3, 11, 10, 1, 3, 9, 5, 4, -1, -1, -1, -1, -1, -1, -1],
    [4, 9, 5, 0, 8, 1, 8, 10, 1, 8, 11, 10, -1, -1, -1, -1],
    [5, 4, 0, 5, 0, 11, 5, 11, 10, 11, 0, 3, -1, -1, -1, -1],
    [5, 4, 8, 5, 8, 10, 10, 8, 11, -1, -1, -1, -1, -1, -1, -1],
    [9, 7, 8, 5, 7, 9, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [9, 3, 0, 9, 5, 3, 5, 7, 3, -1, -1, -1, -1, -1, -1, -1],
    [0, 7, 8, 0, 1, 7, 1, 5, 7, -1, -1, -1, -1, -1, -1, -1],
    [1, 5, 3, 3, 5, 7, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [9, 7, 8, 9, 5, 7, 10, 1, 2, -1, -1, -1, -1, -1, -1, -1],
    [10, 1, 2, 9, 5, 0, 5, 3, 0, 5, 7, 3, -1, -1, -1, -1],
    [8, 0, 2, 8, 2, 5, 8, 5, 7, 10, 5, 2, -1, -1, -1, -1],
    [2, 10, 5, 2, 5, 3, 3, 5, 7, -1, -1, -1, -1, -1, -1, -1],
    [7, 9, 5, 7, 8, 9, 3, 11, 2, -1, -1, -1, -1, -1, -1, -1],
    [9, 5, 7, 9, 7, 2, 9, 2, 0, 2, 7, 11, -1, -1, -1, -1],
    [2, 3, 11, 0, 1, 8, 1, 7, 8, 1, 5, 7, -1, -1, -1, -1],
    [11, 2, 1, 11, 1, 7, 7, 1, 5, -1, -1, -1, -1, -1, -1, -1],
    [9, 5, 8, 8, 5, 7, 10, 1, 3, 10, 3, 11, -1, -1, -1, -1],
    [5, 7, 0, 5, 0, 9, 7, 11, 0, 1, 0, 10, 11, 10, 0, -1],
    [11, 10, 0, 11, 0, 3, 10, 5, 0, 8, 0, 7, 5, 7, 0, -1],
    [11, 10, 5, 7, 11, 5, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [10, 6, 5, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [0, 8, 3, 5, 10, 6, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [9, 0, 1, 5, 10, 6, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [1, 8, 3, 1, 9, 8, 5, 10, 6, -1, -1, -1, -1, -1, -1, -1],
    [1, 6, 5, 2, 6, 1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [1, 6, 5, 1, 2, 6, 3, 0, 8, -1, -1, -1, -1, -1, -1, -1],
    [9, 6, 5, 9, 0, 6, 0, 2, 6, -1, -1, -1, -1, -1, -1, -1],
    [5, 9, 8, 5, 8, 2, 5, 2, 6, 3, 2, 8, -1, -1, -1, -1],
    [2, 3, 11, 10, 6, 5, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [11, 0, 8, 11, 2, 0, 10, 6, 5, -1, -1, -1, -1, -1, -1, -1],
    [0, 1, 9, 2, 3, 11, 5, 10, 6, -1, -1, -1, -1, -1, -1, -1],
    [5, 10, 6, 1, 9, 2, 9, 11, 2, 9, 8, 11, -1, -1, -1, -1],
    [6, 3, 11, 6, 5, 3, 5, 1, 3, -1, -1, -1, -1, -1, -1, -1],
    [0, 8, 11, 0, 11, 5, 0, 5, 1, 5, 11, 6, -1, -1, -1, -1],
    [3, 11, 6, 0, 3, 6, 0, 6, 5, 0, 5, 9, -1, -1, -1, -1],
    [6, 5, 9, 6, 9, 11, 11, 9, 8, -1, -1, -1, -1, -1, -1, -1],
    [5, 10, 6, 4, 7, 8, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [4, 3, 0, 4, 7, 3, 6, 5, 10, -1, -1, -1, -1, -1, -1, -1],
    [1, 9, 0, 5, 10, 6, 8, 4, 7, -1, -1, -1, -1, -1, -1, -1],
    [10, 6, 5, 1, 9, 7, 1, 7, 3, 7, 9, 4, -1, -1, -1, -1],
    [6, 1, 2, 6, 5, 1, 4, 7, 8, -1, -1, -1, -1, -1, -1, -1],
    [1, 2, 5, 5, 2, 6, 3, 0, 4, 3, 4, 7, -1, -1, -1, -1],
    [8, 4, 7, 9, 0, 5, 0, 6, 5, 0, 2, 6, -1, -1, -1, -1],
    [7, 3, 9, 7, 9, 4, 3, 2, 9, 5, 9, 6, 2, 6, 9, -1],
    [3, 11, 2, 7, 8, 4, 10, 6, 5, -1, -1, -1, -1, -1, -1, -1],
    [5, 10, 6, 4, 7, 2, 4, 2, 0, 2, 7, 11, -1, -1, -1, -1],
    [0, 1, 9, 4, 7, 8, 2, 3, 11, 5, 10, 6, -1, -1, -1, -1],
    [9, 2, 1, 9, 11, 2, 9, 4, 11, 7, 11, 4, 5, 10, 6, -1],
    [8, 4, 7, 3, 11, 5, 3, 5, 1, 5, 11, 6, -1, -1, -1, -1],
    [5, 1, 11, 5, 11, 6, 1, 0, 11, 7, 11, 4, 0, 4, 11, -1],
    [0, 5, 9, 0, 6, 5, 0, 3, 6, 11, 6, 3, 8, 4, 7, -1],
    [6, 5, 9, 6, 9, 11, 4, 7, 9, 7, 11, 9, -1, -1, -1, -1],
    [10, 4, 9, 6, 4, 10, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [4, 10, 6, 4, 9, 10, 0, 8, 3, -1, -1, -1, -1, -1, -1, -1],
    [10, 0, 1, 10, 6, 0, 6, 4, 0, -1, -1, -1, -1, -1, -1, -1],
    [8, 3, 1, 8, 1, 6, 8, 6, 4, 6, 1, 10, -1, -1, -1, -1],
    [1, 4, 9, 1, 2, 4, 2, 6, 4, -1, -1, -1, -1, -1, -1, -1],
    [3, 0, 8, 1, 2, 9, 2, 4, 9, 2, 6, 4, -1, -1, -1, -1],
    [0, 2, 4, 4, 2, 6, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [8, 3, 2, 8, 2, 4, 4, 2, 6, -1, -1, -1, -1, -1, -1, -1],
    [10, 4, 9, 10, 6, 4, 11, 2, 3, -1, -1, -1, -1, -1, -1, -1],
    [0, 8, 2, 2, 8, 11, 4, 9, 10, 4, 10, 6, -1, -1, -1, -1],
    [3, 11, 2, 0, 1, 6, 0, 6, 4, 6, 1, 10, -1, -1, -1, -1],
    [6, 4, 1, 6, 1, 10, 4, 8, 1, 2, 1, 11, 8, 11, 1, -1],
    [9, 6, 4, 9, 3, 6, 9, 1, 3, 11, 6, 3, -1, -1, -1, -1],
    [8, 11, 1, 8, 1, 0, 11, 6, 1, 9, 1, 4, 6, 4, 1, -1],
    [3, 11, 6, 3, 6, 0, 0, 6, 4, -1, -1, -1, -1, -1, -1, -1],
    [6, 4, 8, 11, 6, 8, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [7, 10, 6, 7, 8, 10, 8, 9, 10, -1, -1, -1, -1, -1, -1, -1],
    [0, 7, 3, 0, 10, 7, 0, 9, 10, 6, 7, 10, -1, -1, -1, -1],
    [10, 6, 7, 1, 10, 7, 1, 7, 8, 1, 8, 0, -1, -1, -1, -1],
    [10, 6, 7, 10, 7, 1, 1, 7, 3, -1, -1, -1, -1, -1, -1, -1],
    [1, 2, 6, 1, 6, 8, 1, 8, 9, 8, 6, 7, -1, -1, -1, -1],
    [2, 6, 9, 2, 9, 1, 6, 7, 9, 0, 9, 3, 7, 3, 9, -1],
    [7, 8, 0, 7, 0, 6, 6, 0, 2, -1, -1, -1, -1, -1, -1, -1],
    [7, 3, 2, 6, 7, 2, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [2, 3, 11, 10, 6, 8, 10, 8, 9, 8, 6, 7, -1, -1, -1, -1],
    [2, 0, 7, 2, 7, 11, 0, 9, 7, 6, 7, 10, 9, 10, 7, -1],
    [1, 8, 0, 1, 7, 8, 1, 10, 7, 6, 7, 10, 2, 3, 11, -1],
    [11, 2, 1, 11, 1, 7, 10, 6, 1, 6, 7, 1, -1, -1, -1, -1],
    [8, 9, 6, 8, 6, 7, 9, 1, 6, 11, 6, 3, 1, 3, 6, -1],
    [0, 9, 1, 11, 6, 7, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [7, 8, 0, 7, 0, 6, 3, 11, 0, 11, 6, 0, -1, -1, -1, -1],
    [7, 11, 6, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [7, 6, 11, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [3, 0, 8, 11, 7, 6, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [0, 1, 9, 11, 7, 6, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [8, 1, 9, 8, 3, 1, 11, 7, 6, -1, -1, -1, -1, -1, -1, -1],
    [10, 1, 2, 6, 11, 7, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [1, 2, 10, 3, 0, 8, 6, 11, 7, -1, -1, -1, -1, -1, -1, -1],
    [2, 9, 0, 2, 10, 9, 6, 11, 7, -1, -1, -1, -1, -1, -1, -1],
    [6, 11, 7, 2, 10, 3, 10, 8, 3, 10, 9, 8, -1, -1, -1, -1],
    [7, 2, 3, 6, 2, 7, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [7, 0, 8, 7, 6, 0, 6, 2, 0, -1, -1, -1, -1, -1, -1, -1],
    [2, 7, 6, 2, 3, 7, 0, 1, 9, -1, -1, -1, -1, -1, -1, -1],
    [1, 6, 2, 1, 8, 6, 1, 9, 8, 8, 7, 6, -1, -1, -1, -1],
    [10, 7, 6, 10, 1, 7, 1, 3, 7, -1, -1, -1, -1, -1, -1, -1],
    [10, 7, 6, 1, 7, 10, 1, 8, 7, 1, 0, 8, -1, -1, -1, -1],
    [0, 3, 7, 0, 7, 10, 0, 10, 9, 6, 10, 7, -1, -1, -1, -1],
    [7, 6, 10, 7, 10, 8, 8, 10, 9, -1, -1, -1, -1, -1, -1, -1],
    [6, 8, 4, 11, 8, 6, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [3, 6, 11, 3, 0, 6, 0, 4, 6, -1, -1, -1, -1, -1, -1, -1],
    [8, 6, 11, 8, 4, 6, 9, 0, 1, -1, -1, -1, -1, -1, -1, -1],
    [9, 4, 6, 9, 6, 3, 9, 3, 1, 11, 3, 6, -1, -1, -1, -1],
    [6, 8, 4, 6, 11, 8, 2, 10, 1, -1, -1, -1, -1, -1, -1, -1],
    [1, 2, 10, 3, 0, 11, 0, 6, 11, 0, 4, 6, -1, -1, -1, -1],
    [4, 11, 8, 4, 6, 11, 0, 2, 9, 2, 10, 9, -1, -1, -1, -1],
    [10, 9, 3, 10, 3, 2, 9, 4, 3, 11, 3, 6, 4, 6, 3, -1],
    [8, 2, 3, 8, 4, 2, 4, 6, 2, -1, -1, -1, -1, -1, -1, -1],
    [0, 4, 2, 4, 6, 2, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [1, 9, 0, 2, 3, 4, 2, 4, 6, 4, 3, 8, -1, -1, -1, -1],
    [1, 9, 4, 1, 4, 2, 2, 4, 6, -1, -1, -1, -1, -1, -1, -1],
    [8, 1, 3, 8, 6, 1, 8, 4, 6, 6, 10, 1, -1, -1, -1, -1],
    [10, 1, 0, 10, 0, 6, 6, 0, 4, -1, -1, -1, -1, -1, -1, -1],
    [4, 6, 3, 4, 3, 8, 6, 10, 3, 0, 3, 9, 10, 9, 3, -1],
    [10, 9, 4, 6, 10, 4, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [4, 9, 5, 7, 6, 11, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [0, 8, 3, 4, 9, 5, 11, 7, 6, -1, -1, -1, -1, -1, -1, -1],
    [5, 0, 1, 5, 4, 0, 7, 6, 11, -1, -1, -1, -1, -1, -1, -1],
    [11, 7, 6, 8, 3, 4, 3, 5, 4, 3, 1, 5, -1, -1, -1, -1],
    [9, 5, 4, 10, 1, 2, 7, 6, 11, -1, -1, -1, -1, -1, -1, -1],
    [6, 11, 7, 1, 2, 10, 0, 8, 3, 4, 9, 5, -1, -1, -1, -1],
    [7, 6, 11, 5, 4, 10, 4, 2, 10, 4, 0, 2, -1, -1, -1, -1],
    [3, 4, 8, 3, 5, 4, 3, 2, 5, 10, 5, 2, 11, 7, 6, -1],
    [7, 2, 3, 7, 6, 2, 5, 4, 9, -1, -1, -1, -1, -1, -1, -1],
    [9, 5, 4, 0, 8, 6, 0, 6, 2, 6, 8, 7, -1, -1, -1, -1],
    [3, 6, 2, 3, 7, 6, 1, 5, 0, 5, 4, 0, -1, -1, -1, -1],
    [6, 2, 8, 6, 8, 7, 2, 1, 8, 4, 8, 5, 1, 5, 8, -1],
    [9, 5, 4, 10, 1, 6, 1, 7, 6, 1, 3, 7, -1, -1, -1, -1],
    [1, 6, 10, 1, 7, 6, 1, 0, 7, 8, 7, 0, 9, 5, 4, -1],
    [4, 0, 10, 4, 10, 5, 0, 3, 10, 6, 10, 7, 3, 7, 10, -1],
    [7, 6, 10, 7, 10, 8, 5, 4, 10, 4, 8, 10, -1, -1, -1, -1],
    [6, 9, 5, 6, 11, 9, 11, 8, 9, -1, -1, -1, -1, -1, -1, -1],
    [3, 6, 11, 0, 6, 3, 0, 5, 6, 0, 9, 5, -1, -1, -1, -1],
    [0, 11, 8, 0, 5, 11, 0, 1, 5, 5, 6, 11, -1, -1, -1, -1],
    [6, 11, 3, 6, 3, 5, 5, 3, 1, -1, -1, -1, -1, -1, -1, -1],
    [1, 2, 10, 9, 5, 11, 9, 11, 8, 11, 5, 6, -1, -1, -1, -1],
    [0, 11, 3, 0, 6, 11, 0, 9, 6, 5, 6, 9, 1, 2, 10, -1],
    [11, 8, 5, 11, 5, 6, 8, 0, 5, 10, 5, 2, 0, 2, 5, -1],
    [6, 11, 3, 6, 3, 5, 2, 10, 3, 10, 5, 3, -1, -1, -1, -1],
    [5, 8, 9, 5, 2, 8, 5, 6, 2, 3, 8, 2, -1, -1, -1, -1],
    [9, 5, 6, 9, 6, 0, 0, 6, 2, -1, -1, -1, -1, -1, -1, -1],
    [1, 5, 8, 1, 8, 0, 5, 6, 8, 3, 8, 2, 6, 2, 8, -1],
    [1, 5, 6, 2, 1, 6, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [1, 3, 6, 1, 6, 10, 3, 8, 6, 5, 6, 9, 8, 9, 6, -1],
    [10, 1, 0, 10, 0, 6, 9, 5, 0, 5, 6, 0, -1, -1, -1, -1],
    [0, 3, 8, 5, 6, 10, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [10, 5, 6, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [11, 5, 10, 7, 5, 11, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [11, 5, 10, 11, 7, 5, 8, 3, 0, -1, -1, -1, -1, -1, -1, -1],
    [5, 11, 7, 5, 10, 11, 1, 9, 0, -1, -1, -1, -1, -1, -1, -1],
    [10, 7, 5, 10, 11, 7, 9, 8, 1, 8, 3, 1, -1, -1, -1, -1],
    [11, 1, 2, 11, 7, 1, 7, 5, 1, -1, -1, -1, -1, -1, -1, -1],
    [0, 8, 3, 1, 2, 7, 1, 7, 5, 7, 2, 11, -1, -1, -1, -1],
    [9, 7, 5, 9, 2, 7, 9, 0, 2, 2, 11, 7, -1, -1, -1, -1],
    [7, 5, 2, 7, 2, 11, 5, 9, 2, 3, 2, 8, 9, 8, 2, -1],
    [2, 5, 10, 2, 3, 5, 3, 7, 5, -1, -1, -1, -1, -1, -1, -1],
    [8, 2, 0, 8, 5, 2, 8, 7, 5, 10, 2, 5, -1, -1, -1, -1],
    [9, 0, 1, 5, 10, 3, 5, 3, 7, 3, 10, 2, -1, -1, -1, -1],
    [9, 8, 2, 9, 2, 1, 8, 7, 2, 10, 2, 5, 7, 5, 2, -1],
    [1, 3, 5, 3, 7, 5, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [0, 8, 7, 0, 7, 1, 1, 7, 5, -1, -1, -1, -1, -1, -1, -1],
    [9, 0, 3, 9, 3, 5, 5, 3, 7, -1, -1, -1, -1, -1, -1, -1],
    [9, 8, 7, 5, 9, 7, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [5, 8, 4, 5, 10, 8, 10, 11, 8, -1, -1, -1, -1, -1, -1, -1],
    [5, 0, 4, 5, 11, 0, 5, 10, 11, 11, 3, 0, -1, -1, -1, -1],
    [0, 1, 9, 8, 4, 10, 8, 10, 11, 10, 4, 5, -1, -1, -1, -1],
    [10, 11, 4, 10, 4, 5, 11, 3, 4, 9, 4, 1, 3, 1, 4, -1],
    [2, 5, 1, 2, 8, 5, 2, 11, 8, 4, 5, 8, -1, -1, -1, -1],
    [0, 4, 11, 0, 11, 3, 4, 5, 11, 2, 11, 1, 5, 1, 11, -1],
    [0, 2, 5, 0, 5, 9, 2, 11, 5, 4, 5, 8, 11, 8, 5, -1],
    [9, 4, 5, 2, 11, 3, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [2, 5, 10, 3, 5, 2, 3, 4, 5, 3, 8, 4, -1, -1, -1, -1],
    [5, 10, 2, 5, 2, 4, 4, 2, 0, -1, -1, -1, -1, -1, -1, -1],
    [3, 10, 2, 3, 5, 10, 3, 8, 5, 4, 5, 8, 0, 1, 9, -1],
    [5, 10, 2, 5, 2, 4, 1, 9, 2, 9, 4, 2, -1, -1, -1, -1],
    [8, 4, 5, 8, 5, 3, 3, 5, 1, -1, -1, -1, -1, -1, -1, -1],
    [0, 4, 5, 1, 0, 5, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [8, 4, 5, 8, 5, 3, 9, 0, 5, 0, 3, 5, -1, -1, -1, -1],
    [9, 4, 5, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [4, 11, 7, 4, 9, 11, 9, 10, 11, -1, -1, -1, -1, -1, -1, -1],
    [0, 8, 3, 4, 9, 7, 9, 11, 7, 9, 10, 11, -1, -1, -1, -1],
    [1, 10, 11, 1, 11, 4, 1, 4, 0, 7, 4, 11, -1, -1, -1, -1],
    [3, 1, 4, 3, 4, 8, 1, 10, 4, 7, 4, 11, 10, 11, 4, -1],
    [4, 11, 7, 9, 11, 4, 9, 2, 11, 9, 1, 2, -1, -1, -1, -1],
    [9, 7, 4, 9, 11, 7, 9, 1, 11, 2, 11, 1, 0, 8, 3, -1],
    [11, 7, 4, 11, 4, 2, 2, 4, 0, -1, -1, -1, -1, -1, -1, -1],
    [11, 7, 4, 11, 4, 2, 8, 3, 4, 3, 2, 4, -1, -1, -1, -1],
    [2, 9, 10, 2, 7, 9, 2, 3, 7, 7, 4, 9, -1, -1, -1, -1],
    [9, 10, 7, 9, 7, 4, 10, 2, 7, 8, 7, 0, 2, 0, 7, -1],
    [3, 7, 10, 3, 10, 2, 7, 4, 10, 1, 10, 0, 4, 0, 10, -1],
    [1, 10, 2, 8, 7, 4, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [4, 9, 1, 4, 1, 7, 7, 1, 3, -1, -1, -1, -1, -1, -1, -1],
    [4, 9, 1, 4, 1, 7, 0, 8, 1, 8, 7, 1, -1, -1, -1, -1],
    [4, 0, 3, 7, 4, 3, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [4, 8, 7, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [9, 10, 8, 10, 11, 8, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [3, 0, 9, 3, 9, 11, 11, 9, 10, -1, -1, -1, -1, -1, -1, -1],
    [0, 1, 10, 0, 10, 8, 8, 10, 11, -1, -1, -1, -1, -1, -1, -1],
    [3, 1, 10, 11, 3, 10, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [1, 2, 11, 1, 11, 9, 9, 11, 8, -1, -1, -1, -1, -1, -1, -1],
    [3, 0, 9, 3, 9, 11, 1, 2, 9, 2, 11, 9, -1, -1, -1, -1],
    [0, 2, 11, 8, 0, 11, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [3, 2, 11, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [2, 3, 8, 2, 8, 10, 10, 8, 9, -1, -1, -1, -1, -1, -1, -1],
    [9, 10, 2, 0, 9, 2, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [2, 3, 8, 2, 8, 10, 0, 1, 8, 1, 10, 8, -1, -1, -1, -1],
    [1, 10, 2, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [1, 3, 8, 9, 1, 8, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [0, 9, 1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [0, 3, 8, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    [-1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1],
];

#[cfg(test)]
mod tests {
    use super::*;

    fn sphere() -> CubeData {
        let values = (0..35usize.pow(3))
            .map(|i| {
                let [x, y, z] = [i / 1225, i / 35 % 35, i % 35].map(|v| v as f64 - 17.);
                110. - x * x - y * y - z * z
            })
            .collect();
        CubeData {
            title: "球".into(),
            comment: String::new(),
            atoms: vec![],
            dims: [35; 3],
            origin: [0.; 3],
            axes: [[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]],
            values,
            min_value: -757.,
            max_value: 110.,
        }
    }

    #[test]
    fn shared_edges_preserve_unindexed_geometry() {
        let mesh = sphere().extract_dual_isosurface(0.5).positive;
        // Reference measurements from the unindexed extractor on this grid.
        assert_eq!(mesh.indices.len(), 12552);
        assert!((mesh.surface_area() / 1370.7869220380987 - 1.).abs() < 1e-6);
        assert!((mesh.signed_volume() / 4766.910815222425 - 1.).abs() < 1e-6);
        assert!(mesh
            .indices
            .iter()
            .all(|&i| (i as usize) < mesh.vertex_count));
        assert!((5.9..6.).contains(&(mesh.indices.len() as f64 / mesh.vertex_count as f64)));
        for (p, n) in mesh
            .positions
            .as_chunks::<3>()
            .0
            .iter()
            .zip(mesh.normals.as_chunks::<3>().0)
        {
            assert!((0..3).map(|i| (p[i] - 17.) * n[i]).sum::<f32>() > 0.);
        }
    }

    #[test]
    fn binary_lobes_round_trip() {
        let cube = sphere();
        let dual = cube.extract_dual_isosurface(0.5);
        assert!(dual.has_negative);
        let empty = cube.extract_dual_isosurface(1000.);
        assert_eq!(empty.positive.vertex_count, 0);
        let mapped = cube.extract_mapped_isosurface(0.5, Some(&cube), "bwr");
        assert!(mapped
            .positive
            .scalars
            .as_ref()
            .unwrap()
            .iter()
            .all(|&v| v == 0.5));
        for (surface, rgb) in [
            (&empty, false),
            (&dual, false),
            (&mapped, false),
            (&mapped, true),
        ] {
            let bytes = encode_dual_isosurface_binary(surface, rgb);
            assert_eq!(&bytes[..8], b"WCISO001");
            let end = 12 + u32::from_le_bytes(bytes[8..12].try_into().unwrap()) as usize;
            let header: serde_json::Value = serde_json::from_slice(&bytes[12..end]).unwrap();
            assert_eq!(header["isovalue"], surface.isovalue);
            assert_eq!(header["negative"].is_null(), !surface.has_negative);
            let (chunks, rem) = bytes[end.next_multiple_of(4)..].as_chunks::<4>();
            assert!(rem.is_empty());
            let mut words = chunks.iter();
            for (key, mesh) in [
                ("positive", Some(&surface.positive)),
                ("negative", surface.negative.as_ref()),
            ] {
                let Some(mesh) = mesh else { continue };
                let h = &header[key];
                assert_eq!(h["vertex_count"], mesh.vertex_count);
                assert_eq!(h["triangle_count"], mesh.triangle_count);
                assert_eq!(h["has_scalars"], mesh.scalars.is_some());
                assert_eq!(h["has_colors"], rgb && mesh.colors.is_some());
                let expected = mesh
                    .positions
                    .iter()
                    .chain(&mesh.normals)
                    .map(|v| v.to_bits())
                    .chain(mesh.indices.iter().copied())
                    .chain(mesh.scalars.iter().flatten().map(|v| v.to_bits()))
                    .chain(
                        mesh.colors
                            .iter()
                            .filter(|_| rgb)
                            .flatten()
                            .map(|v| v.to_bits()),
                    );
                for word in expected {
                    assert_eq!(*words.next().unwrap(), word.to_le_bytes());
                }
            }
            assert_eq!(words.len(), 0);
        }
    }

    #[test]
    fn test_cube_parse_slice_and_marching_cubes() {
        let mut cube_str = String::from(
            "Test Cube\nSynthetic radial scalar field\n\
             1 -2.0 -2.0 -2.0\n\
             5 1.0 0.0 0.0\n\
             5 0.0 1.0 0.0\n\
             5 0.0 0.0 1.0\n\
             6 6.0 0.0 0.0 0.0\n",
        );
        for ix in 0..5 {
            for iy in 0..5 {
                for iz in 0..5 {
                    let dx = (ix as f64) - 2.0;
                    let dy = (iy as f64) - 2.0;
                    let dz = (iz as f64) - 2.0;
                    let r2 = dx * dx + dy * dy + dz * dz;
                    // Positive peak at center, negative rim to exercise dual isosurface
                    let val = (-0.5 * r2).exp() - 0.15;
                    cube_str.push_str(&format!("{val:.6} "));
                }
                cube_str.push('\n');
            }
        }

        let cube = CubeData::parse(&cube_str).expect("Cube parse should succeed");
        assert_eq!(cube.dims, [5, 5, 5]);
        assert_eq!(cube.atoms.len(), 1);
        assert_eq!(cube.atoms[0].symbol, "C");

        let slice = cube.extract_slice("xy", Some(2));
        assert_eq!(slice.width, 5);
        assert_eq!(slice.height, 5);
        assert_eq!(slice.values.len(), 25);
        assert!(slice.slice_max > 0.5);

        let dual = cube.extract_dual_isosurface(0.1);
        assert!(dual.positive.triangle_count > 0);
        assert_eq!(dual.positive.positions.len(), dual.positive.vertex_count * 3);
        assert_eq!(dual.positive.normals.len(), dual.positive.vertex_count * 3);
        assert!(dual.has_negative);
        assert!(dual.negative.as_ref().unwrap().triangle_count > 0);
    }

    #[test]
    fn test_cation_esp_auto_surface_range_avoids_solid_red() {
        // Synthetic electron density sphere + strictly positive cation ESP (+0.08 to +0.22 a.u.)
        let make_cube = |f: &dyn Fn(f64, f64, f64) -> f64| -> CubeData {
            let mut s = String::from(
                "Cation Test\nSynthetic field\n\
                 1 -2.0 -2.0 -2.0\n\
                 7 0.666667 0.0 0.0\n\
                 7 0.0 0.666667 0.0\n\
                 7 0.0 0.0 0.666667\n\
                 7 7.0 0.0 0.0 0.0\n",
            );
            for ix in 0..7 {
                for iy in 0..7 {
                    for iz in 0..7 {
                        let x = -2.0 + (ix as f64) * 0.666667;
                        let y = -2.0 + (iy as f64) * 0.666667;
                        let z = -2.0 + (iz as f64) * 0.666667;
                        s.push_str(&format!("{:.6} ", f(x, y, z)));
                    }
                    s.push('\n');
                }
            }
            CubeData::parse(&s).unwrap()
        };

        let density = make_cube(&|x, y, z| (-0.5 * (x * x + y * y + z * z)).exp());
        // Strictly positive ESP gradient along x (+0.08 at x=-2 to +0.22 at x=+2)
        let cation_esp = make_cube(&|x, _y, _z| 0.15 + 0.035 * x);

        let res = density.extract_mapped_isosurface_with_range(0.25, Some(&cation_esp), "bwr", None);
        assert!(res.positive.triangle_count > 0);
        let surf = res.surface_value_range.expect("surface_value_range should be populated");
        let applied = res.color_range.expect("color_range should be populated");
        assert!(surf[0] > 0.08 && surf[1] < 0.22 && surf[1] > surf[0] + 0.05);
        assert!((applied[0] - surf[0]).abs() < 1e-12);
        assert!((applied[1] - surf[1]).abs() < 1e-12);

        let colors = res.positive.colors.as_ref().expect("vertex colors present");
        let mut has_blue = false;
        let mut has_red = false;
        for rgb in colors.as_chunks::<3>().0 {
            if rgb[2] > rgb[0] + 0.2 {
                has_blue = true;
            }
            if rgb[0] > rgb[2] + 0.2 {
                has_red = true;
            }
        }
        assert!(has_blue && has_red, "Cation ESP auto-range should span blue to red, not solid red");
    }

    #[test]
    fn test_vmd_bgr_default_range_and_custom_stops() {
        // VMD IGM_inter.vmd default: [-0.05, 0.05], pure Blue -> Green -> Red
        assert_eq!(bgr_color_map(-0.05), [0.0, 0.0, 1.0]);
        assert_eq!(bgr_color_map(0.0), [0.0, 1.0, 0.0]);
        assert_eq!(bgr_color_map(0.05), [1.0, 0.0, 0.0]);
        // Custom 3-stop hex parsing & interpolation
        let lo = parse_hex_rgb("#112233").unwrap();
        let mid = parse_hex_rgb("#ffffff").unwrap();
        let hi = parse_hex_rgb("#ff0000").unwrap();
        assert_eq!(three_stop_color_map(-1.0, -1.0, 1.0, [lo, mid, hi]), lo);
        assert_eq!(three_stop_color_map(0.0, -1.0, 1.0, [lo, mid, hi]), mid);
        assert_eq!(three_stop_color_map(1.0, -1.0, 1.0, [lo, mid, hi]), hi);
    }
}
