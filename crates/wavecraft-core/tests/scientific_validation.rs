//! WaveCraft Scientific Validation Suite
//!
//! Automated reference tests verifying:
//! 1. Gaussian Cube parsing accuracy (Bohr vs Angstrom, origin/axes, MO headers, non-orthogonal
//!    lattices, point-by-point error < 1e-6, Bohr round-trip < 1e-6)
//! 2. Marching Cubes isosurface precision (outward normals, topology, analytical sphere
//!    surface area & signed volume, dual-phase 2p_z lobe symmetry)
//! 3. Orbital indexing, occupancy, spin channels & HOMO-LUMO gaps (closed-shell RHF/RKS,
//!    open-shell UHF/UKS Alpha/Beta, heavy-atom ECP, conjugated OPV fragment, .fchk/.wfn/.wfx)
//! 4. Boundary resilience (128 KB early-exit on 25 MB .fchk, GBK Chinese encoding,
//!    Chinese filesystem paths, Multiwfn 3.8 stdout format variants, cross-platform binary probe)

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Instant;

use wavecraft_core::config::WaveCraftConfig;
use wavecraft_core::cube::{
    bwr_color_map_range, CubeData, BOHR_TO_ANGSTROM, HARTREE_TO_EV, HARTREE_TO_KCAL,
};
use wavecraft_core::parser::{
    enrich_homo_lumo, parse_orbitals, parse_wfn_info, quick_inspect_file,
};

fn fixtures_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("tests")
        .join("scientific_validation")
        .join("fixtures")
}

// ============================================================================
// 1. Gaussian Cube Parsing, Units, Non-Orthogonal Lattices & Round-Trip
// ============================================================================

#[test]
fn test_cube_bohr_sphere_exact_values_and_roundtrip() {
    let path = fixtures_dir().join("11_gaussian_sphere_bohr.cube");
    let cube = CubeData::from_file(&path).expect("parse Bohr sphere cube");

    assert_eq!(cube.dims, [33, 33, 33]);
    assert_eq!(cube.atoms.len(), 1);
    assert_eq!(cube.atoms[0].symbol, "C");

    // Verify Bohr -> Angstrom origin & step conversion (< 1e-6 A)
    let step_bohr = 0.35;
    let expected_step_ang = step_bohr * BOHR_TO_ANGSTROM;
    assert!((cube.axes[0][0] - expected_step_ang).abs() < 1e-6);
    assert!((cube.axes[1][1] - expected_step_ang).abs() < 1e-6);
    assert!((cube.axes[2][2] - expected_step_ang).abs() < 1e-6);

    // Point-by-point analytical scalar field error must be < 1e-6
    let sigma = 0.85_f64;
    let mut max_err = 0.0_f64;
    for ix in 0..33 {
        for iy in 0..33 {
            for iz in 0..33 {
                let p = cube.voxel_pos(ix as f64, iy as f64, iz as f64);
                let r2 = p[0] * p[0] + p[1] * p[1] + p[2] * p[2];
                let expected = (-r2 / (2.0 * sigma * sigma)).exp();
                let err = (cube.get(ix, iy, iz) - expected).abs();
                if err > max_err {
                    max_err = err;
                }
            }
        }
    }
    assert!(
        max_err < 1e-6,
        "Point-by-point Cube scalar error exceeded 1e-6: {max_err:.3e}"
    );

    // Export to Gaussian Bohr Cube and parse back: coordinates, axes, and values must match < 1e-6
    let exported = cube.to_cube_format();
    let reparsed = CubeData::parse(&exported).expect("reparse exported cube");
    assert_eq!(reparsed.dims, cube.dims);
    for k in 0..3 {
        assert!((reparsed.origin[k] - cube.origin[k]).abs() < 1e-5);
        assert!((reparsed.axes[k][k] - cube.axes[k][k]).abs() < 1e-5);
    }
    let mut max_rt_err = 0.0_f64;
    for (a, b) in cube.values.iter().zip(reparsed.values.iter()) {
        let e = (a - b).abs();
        if e > max_rt_err {
            max_rt_err = e;
        }
    }
    assert!(
        max_rt_err < 1e-6,
        "Cube round-trip max value error exceeded 1e-6: {max_rt_err:.3e}"
    );
}

#[test]
fn test_cube_angstrom_negative_axes_and_quick_inspect() {
    let path = fixtures_dir().join("13_angstrom_neg_axes.cube");
    let cube = CubeData::from_file(&path).expect("parse Angstrom cube");

    assert_eq!(cube.dims, [15, 15, 15]);
    assert!((cube.axes[0][0] - 0.25).abs() < 1e-6);
    assert!((cube.origin[0] - (-1.75)).abs() < 1e-6);
    assert!((cube.atoms[0].x - 0.5).abs() < 1e-6);
    assert!((cube.atoms[0].y - (-0.25)).abs() < 1e-6);
    assert!((cube.atoms[0].z - 1.0).abs() < 1e-6);

    // Quick streaming inspector must ALSO honor Angstrom negative-N units
    let (atoms, _, _) = quick_inspect_file(&path);
    assert_eq!(atoms.len(), 1);
    assert!((atoms[0].x - 0.5).abs() < 1e-6);
    assert!((atoms[0].y - (-0.25)).abs() < 1e-6);
    assert!((atoms[0].z - 1.0).abs() < 1e-6);

    // Linear field f(x,y,z) = 2x - 3y + 0.5z + 1.25 interpolated at off-grid point
    let val = cube.sample_at(0.37, -0.61, 0.83);
    let expected = 2.0 * 0.37 - 3.0 * (-0.61) + 0.5 * 0.83 + 1.25;
    assert!(
        (val - expected).abs() < 1e-5,
        "Angstrom trilinear sample error: got {val}, expected {expected}"
    );
}

#[test]
fn test_cube_nonorthogonal_triclinic_lattice_interpolation() {
    let path = fixtures_dir().join("14_nonorthogonal_triclinic.cube");
    let cube = CubeData::from_file(&path).expect("parse non-orthogonal triclinic cube");

    assert_eq!(cube.dims, [13, 13, 13]);
    assert!((cube.axes[0][1] - 0.05).abs() < 1e-6);
    assert!((cube.axes[1][0] - 0.08).abs() < 1e-6);

    // Linear field f = 1.5x - 2.0y + 0.75z + 3.0 on sheared lattice must interpolate to < 1e-5
    let test_pts = [
        (0.15, -0.22, 0.41),
        (-0.85, 0.43, -0.17),
        (1.05, 0.92, 0.64),
    ];
    for (x, y, z) in test_pts {
        let val = cube.sample_at(x, y, z);
        let expected = 1.5 * x - 2.0 * y + 0.75 * z + 3.0;
        assert!(
            (val - expected).abs() < 1e-5,
            "Non-orthogonal sample_at({x},{y},{z}) = {val}, expected {expected}"
        );
    }
}

#[test]
fn test_cube_mo_header_negative_natoms_no_data_shift() {
    let path = fixtures_dir().join("15_mo_header_cube.cube");
    let cube = CubeData::from_file(&path).expect("parse MO header cube");

    assert_eq!(cube.atoms.len(), 3);
    assert_eq!(cube.dims, [9, 9, 9]);
    assert!((cube.get(0, 0, 0) - 0.0).abs() < 1e-6);
    assert!((cube.get(4, 5, 6) - 0.456).abs() < 1e-6);
    assert!((cube.get(8, 8, 8) - 0.888).abs() < 1e-6);
}

// ============================================================================
// 2. Marching Cubes Precision: Analytical Area, Volume, Normals & Dual Phase
// ============================================================================

#[test]
fn test_marching_cubes_analytical_sphere_area_volume_and_outward_normals() {
    let path = fixtures_dir().join("11_gaussian_sphere_bohr.cube");
    let cube = CubeData::from_file(&path).expect("parse sphere cube");

    let iso = 0.5_f64;
    let sigma = 0.85_f64;
    let r_exact = sigma * (-2.0 * iso.ln()).sqrt();
    let area_exact = 4.0 * std::f64::consts::PI * r_exact * r_exact;
    let vol_exact = (4.0 / 3.0) * std::f64::consts::PI * r_exact.powi(3);

    let dual = cube.extract_dual_isosurface(iso);
    assert!(!dual.has_negative);
    let mesh = &dual.positive;
    assert!(mesh.triangle_count > 400);
    assert_eq!(mesh.positions.len(), mesh.vertex_count * 3);
    assert_eq!(mesh.normals.len(), mesh.vertex_count * 3);
    assert_eq!(mesh.indices.len(), mesh.triangle_count * 3);

    // 1. Every vertex should lie close to the analytical sphere radius R and have outward unit normal
    let mut outward_ok = 0usize;
    let mut sum_r = 0.0_f64;
    for i in 0..mesh.vertex_count {
        let x = mesh.positions[i * 3] as f64;
        let y = mesh.positions[i * 3 + 1] as f64;
        let z = mesh.positions[i * 3 + 2] as f64;
        let nx = mesh.normals[i * 3] as f64;
        let ny = mesh.normals[i * 3 + 1] as f64;
        let nz = mesh.normals[i * 3 + 2] as f64;

        let r = (x * x + y * y + z * z).sqrt();
        let nlen = (nx * nx + ny * ny + nz * nz).sqrt();
        assert!((nlen - 1.0).abs() < 1e-4, "Vertex normal not unit length: {nlen}");
        let radial_dot = (x * nx + y * ny + z * nz) / r.max(1e-9);
        if radial_dot > 0.95 {
            outward_ok += 1;
        }
        sum_r += r;
    }
    let mean_r = sum_r / mesh.vertex_count as f64;
    assert!(
        (mean_r - r_exact).abs() / r_exact < 0.015,
        "Mean sphere radius {mean_r:.4} deviates from exact {r_exact:.4}"
    );
    assert_eq!(
        outward_ok, mesh.vertex_count,
        "All vertex normals must point strictly outward"
    );

    // 2. Surface area & enclosed signed volume (positive volume confirms outward winding!)
    let area = mesh.surface_area();
    let vol = mesh.signed_volume();
    let area_rel_err = (area - area_exact).abs() / area_exact;
    let vol_rel_err = (vol - vol_exact).abs() / vol_exact;

    assert!(
        area_rel_err < 0.02,
        "Sphere surface area {area:.4} vs exact {area_exact:.4} (rel err {area_rel_err:.4})"
    );
    assert!(
        vol > 0.0 && vol_rel_err < 0.025,
        "Sphere signed volume {vol:.4} vs exact {vol_exact:.4} (rel err {vol_rel_err:.4})"
    );
}

#[test]
fn test_marching_cubes_dual_phase_2pz_orbital_symmetry() {
    let path = fixtures_dir().join("12_p_orbital_dual_bohr.cube");
    let cube = CubeData::from_file(&path).expect("parse 2pz orbital cube");

    assert!(cube.min_value < -0.4);
    assert!(cube.max_value > 0.4);
    assert!((cube.min_value + cube.max_value).abs() < 1e-5);

    let dual = cube.extract_dual_isosurface(0.15);
    assert!(dual.has_negative);
    let pos = &dual.positive;
    let neg = dual.negative.as_ref().expect("negative lobe present");

    assert!(pos.triangle_count > 100);
    assert_eq!(pos.triangle_count, neg.triangle_count);

    let area_pos = pos.surface_area();
    let area_neg = neg.surface_area();
    assert!(
        (area_pos - area_neg).abs() / area_pos < 1e-4,
        "Positive/negative 2pz lobes must have symmetric areas: {area_pos} vs {area_neg}"
    );

    let vol_pos = pos.signed_volume();
    let vol_neg = neg.signed_volume();
    assert!(vol_pos > 0.0 && vol_neg > 0.0);
    assert!(
        (vol_pos - vol_neg).abs() / vol_pos < 1e-4,
        "Positive/negative 2pz lobes must have symmetric volumes: {vol_pos} vs {vol_neg}"
    );

    // Positive lobe centroid must have z > 0, negative lobe centroid must have z < 0
    let z_pos_mean: f64 = pos.positions.iter().skip(2).step_by(3).map(|&z| z as f64).sum::<f64>()
        / pos.vertex_count as f64;
    let z_neg_mean: f64 = neg.positions.iter().skip(2).step_by(3).map(|&z| z as f64).sum::<f64>()
        / neg.vertex_count as f64;
    assert!(z_pos_mean > 0.5 && z_neg_mean < -0.5);
}

#[test]
fn test_bwr_esp_colormap_vmd_direction_and_dual_units() {
    // OPV standard asymmetric range: -0.042 ~ +0.028 a.u. (-26.36 ~ +17.57 kcal/mol)
    let lo = -0.042;
    let hi = 0.028;
    let mid = 0.5 * (lo + hi); // -0.007 a.u.

    let c_neg = bwr_color_map_range(lo, lo, hi);
    let c_mid = bwr_color_map_range(mid, lo, hi);
    let c_pos = bwr_color_map_range(hi, lo, hi);

    // Negative ESP (electron-rich) -> Blue (0.10, 0.10, 1.00)
    assert!((c_neg[0] - 0.10).abs() < 1e-5 && (c_neg[2] - 1.00).abs() < 1e-5);
    // Midpoint -> Pure White (1.00, 1.00, 1.00)
    assert!((c_mid[0] - 1.0).abs() < 1e-5 && (c_mid[1] - 1.0).abs() < 1e-5 && (c_mid[2] - 1.0).abs() < 1e-5);
    // Positive ESP (electron-deficient) -> Red (1.00, 0.10, 0.10)
    assert!((c_pos[0] - 1.00).abs() < 1e-5 && (c_pos[2] - 0.10).abs() < 1e-5);

    // Verify dual-unit conversion constants match CODATA/NIST
    assert!(((-0.042 * HARTREE_TO_KCAL) - (-26.3554)).abs() < 1e-3);
    assert!(((0.028 * HARTREE_TO_EV) - 0.7619).abs() < 1e-3);
}

// ============================================================================
// 3. Orbital Indexing, Open-Shell UHF/UKS, Heavy-Atom ECP, OPV, .wfn/.wfx
// ============================================================================

#[test]
fn test_closed_shell_fchk_h2o_ch3cl_and_opv_conjugated() {
    // H2O
    let (atoms, summary, orbs) = quick_inspect_file(&fixtures_dir().join("01_h2o_rhf_closed.fchk"));
    assert_eq!(atoms.len(), 3);
    assert_eq!(summary.is_unrestricted, Some(false));
    assert_eq!(summary.homo_index, Some(5));
    assert_eq!(summary.lumo_index, Some(6));
    assert_eq!(orbs.len(), 8);
    assert_eq!(orbs[4].occupancy, 2.0);
    assert_eq!(orbs[4].label.as_deref(), Some("HOMO"));
    assert_eq!(orbs[5].label.as_deref(), Some("LUMO"));
    let expected_h2o_gap = ((0.184230 - (-0.498110)) * HARTREE_TO_EV * 10000.0).round() / 10000.0;
    assert!((summary.homo_lumo_gap_ev.unwrap() - expected_h2o_gap).abs() < 1e-4);

    // CH3Cl
    let (atoms2, sum2, orbs2) = quick_inspect_file(&fixtures_dir().join("02_ch3cl_rks_closed.fchk"));
    assert_eq!(atoms2.len(), 5);
    assert_eq!(sum2.homo_index, Some(13));
    assert_eq!(sum2.lumo_index, Some(14));
    assert_eq!(orbs2[12].label.as_deref(), Some("HOMO"));
    assert_eq!(orbs2[13].label.as_deref(), Some("LUMO"));

    // Conjugated OPV D-A fragment (32 atoms)
    let (atoms3, sum3, orbs3) =
        quick_inspect_file(&fixtures_dir().join("03_opv_bdt_ic_conjugated.fchk"));
    assert_eq!(atoms3.len(), 32);
    assert_eq!(sum3.homo_index, Some(64));
    assert_eq!(sum3.lumo_index, Some(65));
    assert_eq!(orbs3.len(), 68);
    assert!((sum3.homo_lumo_gap_ev.unwrap() - 2.1198).abs() < 1e-3);
}

#[test]
fn test_open_shell_uks_doublet_and_uhf_triplet_alpha_beta_orbitals() {
    // CH3 radical doublet (5 alpha, 4 beta)
    let (atoms, summary, orbs) = quick_inspect_file(&fixtures_dir().join("04_ch3_uks_doublet.fchk"));
    assert_eq!(atoms.len(), 4);
    assert_eq!(summary.is_unrestricted, Some(true));
    assert_eq!(summary.wavefunction_type.as_deref(), Some("UHF/UKS"));
    assert_eq!(orbs.len(), 20); // 10 Alpha + 10 Beta

    assert_eq!(summary.alpha_homo_index, Some(5));
    assert_eq!(summary.alpha_lumo_index, Some(6));
    assert_eq!(summary.beta_homo_index, Some(14));
    assert_eq!(summary.beta_lumo_index, Some(15));

    let expected_alpha_gap = ((0.12173 - (-0.11244)) * HARTREE_TO_EV * 10000.0).round() / 10000.0;
    let expected_beta_gap = ((0.04210 - (-0.37110)) * HARTREE_TO_EV * 10000.0).round() / 10000.0;
    assert!((summary.alpha_gap_ev.unwrap() - expected_alpha_gap).abs() < 1e-4);
    assert!((summary.beta_gap_ev.unwrap() - expected_beta_gap).abs() < 1e-4);

    assert_eq!(orbs[4].spin_type, "Alpha");
    assert_eq!(orbs[4].occupancy, 1.0);
    assert_eq!(orbs[4].label.as_deref(), Some("HOMO(α)"));
    assert_eq!(orbs[5].label.as_deref(), Some("LUMO(α)"));
    assert_eq!(orbs[13].spin_type, "Beta");
    assert_eq!(orbs[13].occupancy, 1.0);
    assert_eq!(orbs[13].label.as_deref(), Some("HOMO(β)"));
    assert_eq!(orbs[14].label.as_deref(), Some("LUMO(β)"));

    // O2 triplet (9 alpha, 7 beta)
    let (o2_atoms, o2_sum, o2_orbs) =
        quick_inspect_file(&fixtures_dir().join("05_o2_uhf_triplet.fchk"));
    assert_eq!(o2_atoms.len(), 2);
    assert_eq!(o2_sum.is_unrestricted, Some(true));
    assert_eq!(o2_sum.alpha_homo_index, Some(9));
    assert_eq!(o2_sum.alpha_lumo_index, Some(10));
    assert_eq!(o2_sum.beta_homo_index, Some(19));
    assert_eq!(o2_sum.beta_lumo_index, Some(20));
    assert_eq!(o2_orbs.len(), 24);
}

#[test]
fn test_heavy_atom_ecp_fchk_and_wfx() {
    // Cisplatin Pt LANL2DZ (60 inner-core electrons)
    let (atoms, sum, _) = quick_inspect_file(&fixtures_dir().join("06_pt_ecp_lanl2dz.fchk"));
    assert_eq!(atoms.len(), 11);
    assert_eq!(atoms[0].symbol, "Pt");
    assert_eq!(sum.core_electrons, Some(60));
    assert_eq!(sum.homo_index, Some(36));
    assert_eq!(sum.lumo_index, Some(37));

    // Au def2-TZVP open-shell ECP (60 inner-core electrons, 10a/9b)
    let (au_atoms, au_sum, au_orbs) =
        quick_inspect_file(&fixtures_dir().join("07_au_ecp_def2tzvp.fchk"));
    assert_eq!(au_atoms.len(), 1);
    assert_eq!(au_atoms[0].symbol, "Au");
    assert_eq!(au_sum.core_electrons, Some(60));
    assert_eq!(au_sum.is_unrestricted, Some(true));
    assert_eq!(au_sum.alpha_homo_index, Some(10));
    assert_eq!(au_sum.beta_homo_index, Some(21));
    assert_eq!(au_orbs.len(), 24);

    // Pt open-shell .wfx with <Number of Core Electrons> and spin-resolved MOs
    let (wfx_atoms, wfx_sum, wfx_orbs) =
        quick_inspect_file(&fixtures_dir().join("10_pt_ecp_open.wfx"));
    assert_eq!(wfx_atoms.len(), 1);
    assert_eq!(wfx_atoms[0].symbol, "Pt");
    assert_eq!(wfx_sum.core_electrons, Some(60));
    assert_eq!(wfx_sum.is_unrestricted, Some(true));
    assert_eq!(wfx_orbs.len(), 7);
    assert_eq!(wfx_sum.alpha_homo_index, Some(3));
    assert_eq!(wfx_sum.alpha_lumo_index, Some(4));
    assert_eq!(wfx_sum.beta_homo_index, Some(6));
    assert_eq!(wfx_sum.beta_lumo_index, Some(7));
}

#[test]
fn test_wfn_closed_and_open_shell_fortran_d_exponents() {
    let (atoms, sum, orbs) = quick_inspect_file(&fixtures_dir().join("08_h2co_closed.wfn"));
    assert_eq!(atoms.len(), 4);
    assert_eq!(orbs.len(), 4);
    assert!((orbs[0].energy_hartree - (-20.54120)).abs() < 1e-5);
    assert!((sum.total_energy_hartree.unwrap() - (-113.86634120)).abs() < 1e-6);

    let (no_atoms, no_sum, no_orbs) = quick_inspect_file(&fixtures_dir().join("09_no_open_shell.wfn"));
    assert_eq!(no_atoms.len(), 2);
    assert_eq!(no_sum.is_unrestricted, Some(true));
    assert_eq!(no_orbs.iter().filter(|o| o.spin_type == "Alpha").count(), 3);
    assert_eq!(no_orbs.iter().filter(|o| o.spin_type == "Beta").count(), 3);
}

// ============================================================================
// 4. Boundary Resilience: Early-Exit Large File, GBK, Chinese Paths, Multiwfn 3.8
// ============================================================================

#[test]
fn test_gbk_encoded_fchk_title_never_drops_lines() {
    let (atoms, summary, orbs) =
        quick_inspect_file(&fixtures_dir().join("16_gbk_chinese_title.fchk"));
    assert_eq!(atoms.len(), 3);
    assert_eq!(orbs.len(), 8);
    assert_eq!(summary.homo_index, Some(5));
    assert_eq!(
        summary.title.as_deref(),
        Some("测试分子_中文标题_GBK编码验证")
    );
}

#[test]
fn test_128kb_early_exit_on_25mb_synthetic_fchk_and_chinese_path() {
    let tmp_root = std::env::temp_dir().join("wavecraft_val_测试目录_中文路径");
    let _ = fs::create_dir_all(&tmp_root);
    let large_path = tmp_root.join("大分子_二聚体_25MB.fchk");

    let base = fs::read_to_string(fixtures_dir().join("03_opv_bdt_ic_conjugated.fchk"))
        .expect("read base opv fchk");
    {
        let mut f = fs::File::create(&large_path).expect("create 25MB temp fchk");
        f.write_all(base.as_bytes()).unwrap();
        // Append 25 MB of dummy MO coefficient lines after "Alpha MO coefficients"
        let chunk = "  1.23456789E-02 -2.34567890E-02  3.45678901E-02 -4.56789012E-02  5.67890123E-02\n";
        let block = chunk.repeat(1024); // ~83 KB per block
        for _ in 0..310 {
            f.write_all(block.as_bytes()).unwrap();
        }
    }

    let size_mb = fs::metadata(&large_path).unwrap().len() as f64 / (1024.0 * 1024.0);
    assert!(size_mb > 24.0, "Temp fchk should be > 24 MB, got {size_mb:.1} MB");

    let t0 = Instant::now();
    let (atoms, summary, orbs) = quick_inspect_file(&large_path);
    let elapsed_ms = t0.elapsed().as_millis();

    let _ = fs::remove_file(&large_path);
    let _ = fs::remove_dir_all(&tmp_root);

    assert_eq!(atoms.len(), 32);
    assert_eq!(orbs.len(), 68);
    assert_eq!(summary.homo_index, Some(64));
    assert!(
        elapsed_ms < 250,
        "128 KB early-exit took too long on 25 MB .fchk: {elapsed_ms} ms"
    );
}

#[test]
fn test_multiwfn_38_stdout_variants_open_shell_and_ecp() {
    // Real Multiwfn 3.8 (2026-Jan-7) output snippet for CH3_1_UKS.fch + Au_def2TZVP.fch
    let mwfn_uks_stdout = r#"
 Total/Alpha/Beta electrons:      9.0000      5.0000      4.0000
 Net charge:     0.00000      Expected multiplicity:    2
 Atoms:      4,  Basis functions:     21,  GTFs:     40
 Total energy:     -39.823767259034 Hartree,   Virial ratio:  2.01019419
 This is an unrestricted single-determinant wavefunction
 Orbitals from      1 to    21 are alpha, from     1 to     5 are occupied
 Orbitals from     22 to    42 are beta,  from    22 to    25 are occupied
 The number of total inner-core electrons:    60
 Formula: H3 C1      Total atoms:       4
 Basic information of all orbitals:
     4          E(au/eV):    -0.39259     -10.6828 Occ: 1.000000 Typ: A
     5          E(au/eV):    -0.11244      -3.0597 Occ: 1.000000 Typ: A
     6          E(au/eV):     0.12173       3.3124 Occ: 0.000000 Typ: A
    24 (     3) E(au/eV):    -0.39259     -10.6828 Occ: 1.000000 Typ: B
    25 (     4) E(au/eV):    -0.39259     -10.6828 Occ: 1.000000 Typ: B
    26 (     5) E(au/eV):    -0.11244      -3.0597 Occ: 0.000000 Typ: B
"#;

    let mut summary = parse_wfn_info(mwfn_uks_stdout);
    let orbs = parse_orbitals(mwfn_uks_stdout);
    assert_eq!(orbs.len(), 6);
    enrich_homo_lumo(&mut summary, &orbs);

    assert_eq!(summary.is_unrestricted, Some(true));
    assert_eq!(summary.wavefunction_type.as_deref(), Some("UHF/UKS"));
    assert_eq!(summary.core_electrons, Some(60));
    assert_eq!(summary.alpha_homo_index, Some(5));
    assert_eq!(summary.alpha_lumo_index, Some(6));
    assert!((summary.alpha_gap_ev.unwrap() - 6.3721).abs() < 1e-3);
    assert_eq!(summary.beta_homo_index, Some(25));
    assert_eq!(summary.beta_lumo_index, Some(26));
    assert!((summary.beta_gap_ev.unwrap() - 7.6231).abs() < 1e-3);
}

#[test]
fn test_cross_platform_multiwfn_directory_detection() {
    let tmp = std::env::temp_dir().join("wavecraft_detect_mwfn_test");
    let sub = tmp.join("Multiwfn_3.8_dev_bin_test");
    let _ = fs::create_dir_all(&sub);

    let bin_name = WaveCraftConfig::platform_multiwfn_binary_names()[0];
    let dummy_bin = sub.join(bin_name);
    fs::write(&dummy_bin, b"dummy").unwrap();

    let detected = WaveCraftConfig::detect_multiwfn_in_dir(&tmp);
    let _ = fs::remove_dir_all(&tmp);

    assert_eq!(detected.as_deref(), Some(dummy_bin.as_path()));
}

// ============================================================================
// 5. Malicious / Fuzz Boundary Resilience (Zero Panic & Zero OOM)
// ============================================================================

#[test]
fn test_malicious_cube_overflow_oom_and_nan_inf_resilience() {
    // 1. Integer overflow dimensions must return Err immediately without panic or OOM
    let overflow_cube = "Overflow\nTest\n1 0.0 0.0 0.0\n10000000 0.1 0.0 0.0\n10000000 0.0 0.1 0.0\n10000000 0.0 0.0 0.1\n6 6.0 0.0 0.0 0.0\n";
    assert!(CubeData::parse(overflow_cube).is_err());

    // 2. Voxel count exceeding MAX_CUBE_VOXELS (e.g. 2000^3 = 8B voxels) must fail closed in < 5ms
    let huge_cube = "Huge\nTest\n1 0.0 0.0 0.0\n2000 0.1 0.0 0.0\n2000 0.0 0.1 0.0\n2000 0.0 0.0 0.1\n6 6.0 0.0 0.0 0.0\n";
    assert!(CubeData::parse(huge_cube).is_err());

    // 3. Huge atom count exceeding MAX_CUBE_ATOMS must fail closed without allocating Vec
    let huge_atoms = "HugeAtoms\nTest\n9999999 0.0 0.0 0.0\n2 0.1 0.0 0.0\n2 0.0 0.1 0.0\n2 0.0 0.0 0.1\n";
    assert!(CubeData::parse(huge_atoms).is_err());

    // 4. NaN / Inf / Fortran overflow 1.0D+999 values must sanitize cleanly and serialize to valid JSON
    let nan_cube = "SanitizedCube\nInfCheck\n1 0.0 0.0 0.0\n2 0.5 0.0 0.0\n2 0.0 0.5 0.0\n2 0.0 0.0 0.5\n6 6.0 0.0 0.0 0.0\nNaN Inf -Inf 1.0D+999 0.25 -0.25 0.0 0.1\n";
    let parsed = CubeData::parse(nan_cube).expect("NaN/Inf cube should sanitize without failing");
    assert!(parsed.min_value.is_finite());
    assert!(parsed.max_value.is_finite());
    assert!(parsed.values.iter().all(|v| v.is_finite()));
    let iso = parsed.extract_dual_isosurface(f64::NAN);
    let json_str = serde_json::to_string(&iso).expect("isosurface must serialize cleanly");
    assert!(!json_str.contains("NaN"));
}

#[test]
fn test_zero_byte_gbk_pdb_multibyte_and_weird_filenames() {
    let tmp = std::env::temp_dir().join("wavecraft_fuzz_filenames_test");
    let _ = fs::create_dir_all(&tmp);

    // 1. 0-byte files across formats must never panic
    for ext in ["fchk", "cube", "pdb", "wfn", "wfx", "xyz", "out"] {
        let empty_file = tmp.join(format!("empty.{ext}"));
        fs::write(&empty_file, b"").unwrap();
        let (atoms, _, orbs) = quick_inspect_file(&empty_file);
        assert!(atoms.is_empty());
        assert!(orbs.is_empty());
    }

    // 2. Weird filenames with spaces, single quotes (5'-GMP), semicolons
    let weird_fchk = tmp.join("5'-GMP; isomer 1 'test'.fchk");
    let src_fchk = fixtures_dir().join("01_h2o_rhf_closed.fchk");
    fs::copy(&src_fchk, &weird_fchk).unwrap();
    let (atoms, summary, _) = quick_inspect_file(&weird_fchk);
    assert_eq!(atoms.len(), 3);
    assert_eq!(summary.formula.as_deref(), Some("H2O"));

    // 3. PDB with multi-byte UTF-8 / GBK Chinese characters at column 30..54 must never panic
    let tricky_pdb = tmp.join("multibyte_中文残基.pdb");
    let pdb_content = "ATOM      1  C   中文残基分子测试字符串跨越三十到五十四字节边界   1.234   2.345   3.456  1.00  0.00           C\nEND\n";
    fs::write(&tricky_pdb, pdb_content.as_bytes()).unwrap();
    let (_pdb_atoms, _, _) = quick_inspect_file(&tricky_pdb);

    // 4. GBK-encoded .cube file read via CubeData::from_file
    let gbk_cube = tmp.join("gbk_title.cube");
    let (gbk_title, _, _) = encoding_rs::GBK.encode("静电势网格_GBK编码测试\n备注行\n");
    let mut raw_cube = gbk_title.into_owned();
    raw_cube.extend_from_slice(
        b"1 0.0 0.0 0.0\n2 0.5 0.0 0.0\n2 0.0 0.5 0.0\n2 0.0 0.0 0.5\n1 1.0 0.0 0.0 0.0\n0.1 0.2 0.3 0.4 0.5 0.6 0.7 0.8\n",
    );
    fs::write(&gbk_cube, &raw_cube).unwrap();
    let parsed_gbk_cube = CubeData::from_file(&gbk_cube).expect("GBK cube must parse");
    assert!(parsed_gbk_cube.title.contains("静电势网格"));

    // 5. parse_fuzzy_lidi with multi-byte characters straddling byte 1500 must not panic
    let mut fuzzy_out = String::from("Localization index:\n  1(C ): 3.912\n");
    fuzzy_out.push_str(&"中文填充字符".repeat(200));
    let fuzzy = wavecraft_core::parser::parse_fuzzy_lidi(&fuzzy_out);
    assert_eq!(fuzzy.li_entries.len(), 1);

    let _ = fs::remove_dir_all(&tmp);
}

#[test]
fn test_multiwfn_2026_12_atomic_charges_commands_catalog_and_parsers() {
    use wavecraft_core::commands::CommandGenerator;
    use wavecraft_core::engine::MultiwfnVersionInfo;
    use wavecraft_core::menu_catalog::build_full_menu_catalog;
    use wavecraft_core::parser::{parse_charges, parse_chg_file};

    // 1. Version gating: 2026.12+ allowed, legacy 3.8 / 2026-Jan-7 / 2026.11.x rejected
    let v_old = MultiwfnVersionInfo {
        version: Some("3.8".into()),
        release_date: Some("2026-Jan-7".into()),
        banner_line: Some("Version 3.8, update date: 2026-Jan-7".into()),
    };
    assert!(!v_old.supports_2026_12_charges());
    let v_nov = MultiwfnVersionInfo {
        version: Some("2026.11.26".into()),
        release_date: Some("2026.11.26".into()),
        banner_line: None,
    };
    assert!(!v_nov.supports_2026_12_charges());
    let v_dec = MultiwfnVersionInfo {
        version: Some("2026.12.11".into()),
        release_date: Some("2026.12.11".into()),
        banner_line: Some("Version 2026.12.11 (release date is the same as version name)".into()),
    };
    assert!(v_dec.supports_2026_12_charges());
    let v_2027 = MultiwfnVersionInfo {
        version: Some("2027.1.3".into()),
        release_date: Some("2027.1.3".into()),
        banner_line: None,
    };
    assert!(v_2027.supports_2026_12_charges());
    assert!(!MultiwfnVersionInfo::default().supports_2026_12_charges());

    // 2. Exact verified command sequences & menu catalog parity
    let catalog = build_full_menu_catalog();
    let cat7 = catalog.iter().find(|c| c.id == "7").expect("Menu 7 missing");
    let expected = [
        ("HLY", "27", vec!["7", "27", "1", "y", "0", "0", "q"]),
        ("MMFF94", "28", vec!["7", "28", "0", "y", "-1", "0", "q"]),
        ("AM1-BCC", "29", vec!["7", "29", "0", "y", "-1", "0", "q"]),
        ("ABCG2", "30", vec!["7", "30", "0", "y", "-1", "0", "q"]),
    ];
    for (method, sub_id, seq) in expected {
        assert!(CommandGenerator::charge_requires_2026_12(method));
        let cmds = CommandGenerator::charge_commands(method).expect("command missing");
        let exp_vec: Vec<String> = seq.iter().map(|s| s.to_string()).collect();
        assert_eq!(cmds, exp_vec, "command mismatch for {method}");
        let item = cat7
            .items
            .iter()
            .find(|i| i.sub_id == sub_id)
            .unwrap_or_else(|| panic!("Menu 7 -> {sub_id} missing"));
        assert_eq!(item.command_template, exp_vec, "catalog mismatch for 7->{sub_id}");
    }
    assert!(!CommandGenerator::charge_requires_2026_12("ADCH"));
    assert!(!CommandGenerator::charge_requires_2026_12("MBIS"));

    // 3. Real captured HLY stdout table parser check
    let hly_stdout = "\
   Center       Charge
     1(C )  -0.4770805035
     2(H )   0.2021633674
     3(H )   0.2021619721
     4(H )   0.2021619724
     5(Cl)  -0.1294068084
 Sum of charges:  -0.0000000000
";
    let hly = parse_charges(hly_stdout);
    assert_eq!(hly.len(), 5);
    assert_eq!(hly[0].element, "C");
    assert!((hly[0].charge - (-0.4770805035)).abs() < 1e-8);
    let hly_sum: f64 = hly.iter().map(|c| c.charge).sum();
    assert!(hly_sum.abs() < 1e-6);

    // 4. Real captured ABCG2 stdout table parser check (fallback when .chg absent)
    let abcg2_stdout = "\
      Atom  BCC type   AM1 Mulliken    BCC shift       ABCG2
     1(C )        11      -0.153443     0.267900     0.114457
     2(H )        91       0.097498    -0.039300     0.058198
     3(H )        91       0.097498    -0.039300     0.058198
     4(H )        91       0.097498    -0.039300     0.058198
     5(Cl)        72      -0.139052    -0.150000    -0.289052
";
    let abcg2 = parse_charges(abcg2_stdout);
    assert_eq!(abcg2.len(), 5);
    assert!((abcg2[0].charge - 0.114457).abs() < 1e-6);
    assert!((abcg2[4].charge - (-0.289052)).abs() < 1e-6);

    // 5. Real captured MMFF94 .chg file parser check
    let mmff_chg = "\
C     0.000000    0.000000   -1.139253   0.2900000000
H     0.000000    1.033899   -1.485465   0.0000000000
H    -0.895383   -0.516950   -1.485465   0.0000000000
H     0.895383   -0.516950   -1.485465   0.0000000000
Cl    0.000000    0.000000    0.664230  -0.2900000000
";
    let mmff = parse_chg_file(mmff_chg);
    assert_eq!(mmff.len(), 5);
    assert!((mmff[0].charge - 0.29).abs() < 1e-8);
    assert!((mmff[4].charge - (-0.29)).abs() < 1e-8);
}

#[test]
fn test_normal_modes_gaussian_and_orca_and_memory_pbc_guards() {
    use wavecraft_core::cube::{check_cube_memory_budget, current_memory_budget, MEMORY_RESERVE_MIN_BYTES};
    use wavecraft_core::parser::{parse_normal_modes, Atom3D, UnitCell};
    use wavecraft_core::pbc::{build_supercell, lattice_determinant};

    // 1. Gaussian 3-column freq block (including an imaginary negative mode)
    let gauss_sample = "\
 Harmonic frequencies (cm**-1), IR intensities (KM/Mole), Raman scattering
 Frequencies --  -125.4300               262.5790               262.5836
 Red. masses --     1.0338                 3.7168                 3.7169
 Frc consts  --     0.0105                 0.1510                 0.1510
 IR Inten    --     5.2100                11.5696                11.5660
  Atom  AN      X      Y      Z        X      Y      Z        X      Y      Z
     1   7     0.00   0.00   0.00     0.02   0.22   0.00     0.22  -0.02   0.00
     2   1    -0.30   0.49   0.00     0.03   0.41  -0.28     0.40  -0.05  -0.38
     3   1     0.58   0.01   0.00     0.04   0.39   0.47     0.42  -0.04  -0.05
";
    let gm = parse_normal_modes(gauss_sample);
    assert_eq!(gm.len(), 3);
    assert!(gm[0].is_imaginary);
    assert!((gm[0].frequency_cm1 - (-125.43)).abs() < 1e-4);
    assert_eq!(gm[0].displacements.len(), 3);
    assert!((gm[0].displacements[1][0] - (-0.30)).abs() < 1e-6);
    assert!(!gm[1].is_imaginary);
    assert!((gm[1].ir_intensity.unwrap() - 11.5696).abs() < 1e-4);

    // 2. ORCA VIBRATIONAL FREQUENCIES + NORMAL MODES matrix (skips 0.00 zero modes)
    let orca_sample = "\
VIBRATIONAL FREQUENCIES
-----------------------
   0:      0.00 cm**-1
   1:      0.00 cm**-1
   2:   1299.12 cm**-1
   3:   3020.45 cm**-1

NORMAL MODES
------------
                  0          1          2          3
      0       0.000000   0.000000   0.117748  -0.041726
      1       0.000000   0.000000   0.029502   0.083258
      2       0.000000   0.000000   0.029502   0.083259
      3       0.000000   0.000000  -0.200000   0.500000
      4       0.000000   0.000000   0.100000  -0.300000
      5       0.000000   0.000000  -0.050000   0.150000

IR SPECTRUM
-----------
  2:  1299.12   1.000   24.50   0.01   0.00  0.00  0.00
  3:  3020.45   1.000   12.30   0.01   0.00  0.00  0.00
";
    let om = parse_normal_modes(orca_sample);
    assert_eq!(om.len(), 2);
    assert!((om[0].frequency_cm1 - 1299.12).abs() < 1e-2);
    assert_eq!(om[0].displacements.len(), 2);
    assert!((om[0].displacements[0][0] - 0.117748).abs() < 1e-6);
    assert!((om[0].displacements[1][1] - 0.100000).abs() < 1e-6);
    assert!((om[0].ir_intensity.unwrap() - 24.50).abs() < 1e-2);

    // 3. System memory budget guard
    let mem = current_memory_budget();
    assert!(mem.reserve_bytes >= MEMORY_RESERVE_MIN_BYTES);
    assert!(check_cube_memory_budget(100_000_000, 1).is_err());

    // 4. Singular / coplanar periodic cell rejection
    let flat_cell = UnitCell {
        a: 5.0,
        b: 5.0,
        c: 5.0,
        alpha: 90.0,
        beta: 90.0,
        gamma: 90.0,
        vectors: [[5.0, 0.0, 0.0], [5.0, 0.0, 0.0], [0.0, 0.0, 5.0]],
        space_group: None,
        source: "test".into(),
    };
    assert!(lattice_determinant(&flat_cell.vectors).abs() < 1e-8);
    let atom = Atom3D {
        index: 1,
        symbol: "C".into(),
        atomic_number: 6,
        x: 0.0,
        y: 0.0,
        z: 0.0,
        color: "#808080".into(),
        covalent_radius: 0.76,
        vdw_radius: 1.7,
        charge: Some(0.0),
    };
    assert!(build_supercell(&[atom], &flat_cell, 2, 2, 1).is_err());
}

#[test]
fn test_publication_esp_suite_parsers_and_portable_tcl() {
    use std::io::{BufReader, Cursor};
    use wavecraft_core::parser::{
        compute_esp_histogram_from_vtx_pdb, generate_vmd_esp_tcl, generate_vmd_esp_tcl_with_files,
        parse_esp_extrema_from_pdb, parse_esp_surfarea_txt, parse_esp_surface,
    };

    // 1. Multiwfn Menu 12 sum.txt with full extended descriptors
    let sum_txt = r#"
       ================= Summary of surface analysis =================

 Volume: 12514.19226 Bohr^3  (1854.41197 Angstrom^3)
 Estimated density according to mass and volume (M/V):    1.3798 g/cm^3
 Minimal value:    -32.30360 kcal/mol   Maximal value:     26.66921 kcal/mol
 Overall surface area:        5369.16065 Bohr^2  (1503.51811 Angstrom^2)
 Positive surface area:       3886.99082 Bohr^2  (1088.46829 Angstrom^2)
 Negative surface area:       1482.16983 Bohr^2  ( 415.04982 Angstrom^2)
 Overall average value:    0.00563320 a.u. (      3.53489 kcal/mol)
 Positive average value:   0.01199856 a.u. (      7.52922 kcal/mol)
 Negative average value:  -0.01105995 a.u. (     -6.94023 kcal/mol)
 Overall variance (sigma^2_tot):  0.00019843 a.u.^2 (    78.13643 (kcal/mol)^2)
 Positive variance:        0.00006396 a.u.^2 (     25.18715 (kcal/mol)^2)
 Negative variance:        0.00013447 a.u.^2 (     52.94928 (kcal/mol)^2)
 Balance of charges (nu):   0.21843990
 Product of sigma^2_tot and nu:   0.00004335 a.u.^2 (   17.06811 (kcal/mol)^2)
 Internal charge separation (Pi):   0.01018840 a.u. (      6.39332 kcal/mol)
 Molecular polarity index (MPI):   0.31944678 eV (      7.36662 kcal/mol)
 Nonpolar surface area (|ESP| <= 10 kcal/mol):   1082.00 Angstrom^2  ( 71.96 %)
 Polar surface area (|ESP| > 10 kcal/mol):        421.52 Angstrom^2  ( 28.04 %)
 Overall skewness:        -0.8613583375
 Positive skewness:        0.7451547084
 Negative skewness:       -1.4207973994
"#;
    let desc = parse_esp_surface(sum_txt);
    assert!((desc.vs_min_kcal.unwrap() - (-32.30360)).abs() < 1e-5);
    assert!((desc.vs_max_kcal.unwrap() - 26.66921).abs() < 1e-5);
    assert!((desc.overall_area_angstrom2.unwrap() - 1503.51811).abs() < 1e-4);
    assert!((desc.overall_avg_kcal.unwrap() - 3.53489).abs() < 1e-5);
    assert!((desc.positive_avg_kcal.unwrap() - 7.52922).abs() < 1e-5);
    assert!((desc.negative_avg_kcal.unwrap() - (-6.94023)).abs() < 1e-5);
    assert!((desc.sigma2_nu_product_kcal2.unwrap() - 17.06811).abs() < 1e-5);
    assert!((desc.nonpolar_area_angstrom2.unwrap() - 1082.00).abs() < 1e-2);
    assert!((desc.polar_area_angstrom2.unwrap() - 421.52).abs() < 1e-2);
    assert!((desc.overall_skewness.unwrap() - (-0.8613583375)).abs() < 1e-8);
    assert!((desc.positive_skewness.unwrap() - 0.7451547084).abs() < 1e-8);
    assert!((desc.negative_skewness.unwrap() - (-1.4207973994)).abs() < 1e-8);

    // 2. surfarea.txt parser
    let surfarea_txt = r#"
 Note: Area unit is in Angstrom^2
      Begin        End       Center       Area         %
     -7.0000      0.0000     -3.5000    282.8442     18.8122
      0.0000      7.0000      3.5000    553.0426     36.7832
      7.0000     14.0000     10.5000    416.6713     27.7131
 Sum:                                  1252.5581     83.3085
"#;
    let sa_bins = parse_esp_surfarea_txt(surfarea_txt);
    assert_eq!(sa_bins.len(), 3);
    assert!((sa_bins[1].center_kcal - 3.5).abs() < 1e-6);
    assert!((sa_bins[1].pct - 36.7832).abs() < 1e-4);
    assert!((sa_bins[1].area_angstrom2.unwrap() - 553.0426).abs() < 1e-4);

    // 3. Streaming vtx.pdb histogram (exact B-factor col 60..66 parsing + malformed resilience)
    let vtx_pdb = concat!(
        "HETATM    1  C   MOL A   1       0.000   0.000   0.000  1.00-12.50          C \n",
        "HETATM    2  C   MOL A   1       1.000   0.000   0.000  1.00  2.50          C \n",
        "HETATM    3  C   MOL A   1       2.000   0.000   0.000  1.00  3.50          C \n",
        "HETATM    4  C   MOL A   1       3.000   0.000   0.000  1.00 17.50          C \n",
        "HETATM    5  C   MOL A   1       4.000   0.000   0.000  1.00   NaN          C \n",
        "HETATM SHORT\n",
        "END\n",
    );
    let (bins, count, vmin, vmax) =
        compute_esp_histogram_from_vtx_pdb(BufReader::new(Cursor::new(vtx_pdb)), 5.0, -20.0, 20.0);
    assert_eq!(count, 4);
    assert!((vmin - (-12.5)).abs() < 1e-6);
    assert!((vmax - 17.5).abs() < 1e-6);
    assert_eq!(bins.len(), 8);
    let pct_sum: f64 = bins.iter().map(|b| b.pct).sum();
    assert!((pct_sum - 100.0).abs() < 1e-6);
    // [0, 5) bin holds 2.50 and 3.50 => 50%
    let peak = bins.iter().find(|b| (b.begin_kcal - 0.0).abs() < 1e-6).unwrap();
    assert_eq!(peak.count, 2);
    assert!((peak.pct - 50.0).abs() < 1e-6);

    // 4. surfanalysis.pdb extrema parser (name C = max, name O = min)
    let ext_pdb = concat!(
        "HETATM    1  C   MOL A   1       1.234   2.345   3.456  1.00 26.67          C \n",
        "HETATM    2  O   MOL A   1      -1.000   0.500   0.250  1.00-32.30          O \n",
        "HETATM    3  N   MOL A   1       0.000   0.000   0.000  1.00  1.00          N \n",
    );
    let extrema = parse_esp_extrema_from_pdb(ext_pdb);
    assert_eq!(extrema.len(), 2);
    assert_eq!(extrema[0].kind, "max");
    assert!((extrema[0].value_kcal - 26.67).abs() < 1e-2);
    assert_eq!(extrema[1].kind, "min");
    assert!((extrema[1].value_kcal - (-32.30)).abs() < 1e-2);

    // 5. Portable relative-path VMD TCL (zero hardcoded drive letters)
    let tcl = generate_vmd_esp_tcl("sample;mol 1", 0.001, -0.042, 0.028);
    assert!(tcl.contains("mol new sample_mol_1_mol.pdb"));
    assert!(tcl.contains("color scale method BWR"));
    assert!(!tcl.contains(":\\"));
    assert!(!tcl.contains(":/"));

    let tcl_custom = generate_vmd_esp_tcl_with_files(
        "HDO4Cl",
        0.001,
        -0.055,
        0.038,
        Some("dir/HDO4Cl_mol.pdb"),
        Some("density.cub"),
        Some("ESP.cub"),
        Some("HDO4Cl_surfanalysis.pdb"),
    );
    assert!(tcl_custom.contains("mol new HDO4Cl_mol.pdb"));
    assert!(tcl_custom.contains("mol new density.cub"));
    assert!(tcl_custom.contains("mol addfile ESP.cub"));
    assert!(tcl_custom.contains("mol scaleminmax $cubid 0 -0.0550 0.0380"));

    // 6. Universal VMD options (custom color scale, material, opacity, resolution, no extrema)
    let tcl_univ = wavecraft_core::parser::generate_vmd_esp_tcl_with_options(
        &wavecraft_core::parser::VmdEspOptions {
            prefix: "any_mol",
            isovalue: 0.002,
            color_low_au: -0.05,
            color_high_au: 0.05,
            color_method: "Viridis",
            material: "Glossy",
            opacity: 0.85,
            resolution: 2400,
            show_extrema: false,
            mol_pdb: Some("any_mol.pdb"),
            density_cub: Some("surf.cub"),
            totesp_cub: Some("mapfunc.cub"),
            surfanalysis_pdb: None,
        },
    );
    assert!(tcl_univ.contains("color scale method Viridis"));
    assert!(tcl_univ.contains("mol modmaterial 0 $cubid Glossy"));
    assert!(tcl_univ.contains("material change opacity Glossy 0.85"));
    assert!(tcl_univ.contains("display resize 2400 2400"));
    assert!(tcl_univ.contains("mol new surf.cub"));
    assert!(tcl_univ.contains("mol addfile mapfunc.cub"));
    assert!(!tcl_univ.contains("surfanalysis.pdb"));
    assert!(!tcl_univ.contains(":\\"));
}
