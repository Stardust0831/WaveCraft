import type { FormatCapabilities, MoleculeInspection } from '../types/quantum';

export interface AnalysisCapabilityItem {
  key: string;
  label: string;
  available: boolean;
  detail: string;
  hint?: string;
}

export interface CapabilitySummary {
  caps: FormatCapabilities;
  items: AnalysisCapabilityItem[];
}

export function deriveCapabilities(
  inspection: MoleculeInspection
): FormatCapabilities {
  if (inspection.capabilities) return inspection.capabilities;
  const s = inspection.summary;
  const ext = (inspection.extension || '').toLowerCase().replace(/^\./, '');
  const hasGeometry = inspection.atoms.length > 0 || (s.num_atoms || 0) > 0;
  const hasEnergy =
    s.total_energy_hartree !== undefined && s.total_energy_hartree !== null;
  const hasOrbitalEnergies = inspection.orbitals.length > 0;
  const hasHomoLumo =
    s.homo_energy_ev !== undefined &&
    s.homo_energy_ev !== null &&
    s.lumo_energy_ev !== undefined &&
    s.lumo_energy_ev !== null;
  const wfExts = ['fch', 'fchk', 'wfn', 'wfx', 'mwfn', 'molden'];
  const hasWavefunction = wfExts.includes(ext);
  const supported: string[] = [];
  if (hasGeometry) supported.push('三维分子结构预览');
  if (hasEnergy) supported.push('电子能量');
  if (hasOrbitalEnergies) supported.push('轨道能级 / TDOS / PDOS');
  if (hasHomoLumo) supported.push('HOMO-LUMO 能隙');
  if (hasWavefunction) {
    supported.push('HOMO/LUMO 轨道与 NTO 等值面');
    supported.push('原子电荷 (Hirshfeld/ADCH/CM5/RESP)');
    supported.push('键级 (Mayer/Wiberg/Fuzzy/IBSI)');
    supported.push('ESP 表面 / AIM 拓扑');
    supported.push('弱相互作用 (IGMH/RDG/NCI)');
  }
  return {
    source_extension: ext,
    format_family: ext ? `.${ext}` : '未知格式',
    converted_from: null,
    has_geometry: hasGeometry,
    has_energy: hasEnergy,
    has_wavefunction: hasWavefunction,
    has_orbital_energies: hasOrbitalEnergies,
    has_homo_lumo: hasHomoLumo,
    has_vibrational_frequencies: false,
    has_excited_states: false,
    has_thermochemistry: false,
    wavefunction_note: hasWavefunction
      ? '当前文件已识别为波函数文件，可执行基于波函数的分析。'
      : '当前文件不含可由 Multiwfn 读取的波函数系数，仅能使用已列出的分析。',
    supported_analyses: supported,
    limitations: hasWavefunction
      ? []
      : ['当前文件不含基函数与分子轨道系数，无法执行轨道等值面、电荷、键级、ESP、AIM、IGMH 等波函数分析。'],
    remediation: hasWavefunction
      ? []
      : ['请载入 .fchk/.fch/.wfn/.wfx/.mwfn/.molden(.input) 等包含完整波函数的文件；Gaussian 可执行 `formchk job.chk job.fchk`，ORCA 可执行 `orca_2mkl job -molden`。'],
  };
}

function buildHint(
  caps: FormatCapabilities,
  kind:
    | 'geometry'
    | 'energy'
    | 'orbital_levels'
    | 'wavefunction'
    | 'vibrational'
    | 'excited'
    | 'thermo'
): string {
  const ext = caps.source_extension;
  const remediation = caps.remediation || [];
  const pick = (needle: string) => remediation.find((r) => r.includes(needle));
  switch (kind) {
    case 'geometry':
      return '当前文件未解析出原子坐标，无法进行结构预览。请确认文件未损坏，或载入包含几何坐标的 .xyz / .fchk / .log 文件。';
    case 'energy':
      return '当前文件未解析到电子能量（例如日志尚未完成 SCF 或文件仅含坐标）。请确认计算已完成并载入完整输出文件。';
    case 'orbital_levels':
      if (ext === 'log' || ext === 'out') {
        return '当前日志中未匹配到打印的轨道本征值（Alpha/Beta occ./virt. eigenvalues），因此无法显示 HOMO-LUMO 或能级 DOS。可在 Gaussian 输入中加入 `pop=full` 重新计算，或载入波函数文件（.fchk/.wfn/.molden）。';
      }
      if (!caps.has_wavefunction) {
        return (
          pick('formchk') ||
          '当前文件不含分子轨道信息。请载入波函数文件（.fchk/.wfn/.molden），Gaussian 可用 `formchk job.chk job.fchk` 生成。'
        );
      }
      return '已识别为波函数文件，但未解析出轨道能量。请确认 Multiwfn 已连接（首页「Multiwfn 核心配置」）后重新载入该文件。';
    case 'wavefunction':
      if (ext === 'log' || ext === 'out') {
        return (
          pick('Gaussian') ||
          '文本日志不含基函数与 MO 系数，无法计算轨道等值面、ESP、AIM、原子电荷、键级与 IGMH。请用 `formchk job.chk job.fchk` 生成 .fchk（ORCA 用 `orca_2mkl job -molden`）后载入。'
        );
      }
      if (ext === 'xyz' || ext === 'pdb' || ext === 'mol' || ext === 'cml') {
        return (
          pick('单点') ||
          '仅含原子坐标，不含电子结构/波函数。请先做单点计算并保存 .fchk 或 .molden.input 后载入。'
        );
      }
      if (ext === 'gjf' || ext === 'com') {
        return (
          pick('运行') ||
          '这是 Gaussian 输入文件，尚未运行计算。请运行该任务并保存 .chk，再用 `formchk job.chk job.fchk` 转换后载入。'
        );
      }
      if (ext === 'chk') {
        return (
          pick('formchkpath') ||
          '无法将 .chk 自动转换为 .fchk。请确认本机已安装 Gaussian 且 formchk 在 PATH 中，或在 Multiwfn settings.ini 配置 formchkpath=。'
        );
      }
      if (ext === 'gbw' || ext === 'json') {
        return (
          pick('orca_2mkl') ||
          '无法将 ORCA 波函数转换/解析为 Molden。请确认 orca_2mkl / orca_2json 在 PATH 中，或在 Multiwfn settings.ini 配置 orca_2mklpath=。'
        );
      }
      if (ext === 'cub' || ext === 'cube') {
        return 'cube 文件只含三维格点数据，不含基函数与 MO 系数。请载入生成该 cube 的原始波函数文件（.fchk/.molden/.wfn）。';
      }
      return '当前文件不包含完整波函数（基组与 MO 系数）。请载入 .fchk/.fch/.wfn/.wfx/.mwfn/.molden(.input) 后重试。';
    case 'vibrational':
      return pick('freq') || '未检测到振动频率数据（Frequencies / VIBRATIONAL FREQUENCIES）。请在 Gaussian 输入中加入 `freq`（ORCA 使用 `! Freq`）并载入其输出 .log/.out。';
    case 'excited':
      return pick('td') || '未检测到 TD-DFT 激发态数据。请运行含 `td`（Gaussian）或 `%tddft`（ORCA）的任务并载入其输出 .log/.out。';
    case 'thermo':
      return '未检测到热化学数据（ZPE / 热校正 / Gibbs 自由能）。请运行含 `freq` 的谐振频率任务并载入完整输出日志。';
  }
}

export function buildCapabilitySummary(
  inspection: MoleculeInspection | null
): CapabilitySummary | null {
  if (!inspection) return null;
  const caps = deriveCapabilities(inspection);
  const wfOk = caps.has_wavefunction;
  const items: AnalysisCapabilityItem[] = [
    {
      key: 'structure',
      label: '三维结构预览',
      available: caps.has_geometry && inspection.atoms.length > 0,
      detail: caps.has_geometry
        ? `${inspection.atoms.length} 个原子 · ${inspection.bonds.length} 条键`
        : '未解析出几何坐标',
      hint: buildHint(caps, 'geometry'),
    },
    {
      key: 'planarity',
      label: '几何平面性 (MPP/SDP)',
      available: caps.has_geometry,
      detail: '仅需原子坐标，可用于共轭骨架扭曲检查',
      hint: buildHint(caps, 'geometry'),
    },
    {
      key: 'energy',
      label: '电子能量',
      available: caps.has_energy,
      detail: caps.has_energy ? '已解析 SCF/总能量' : '未解析到电子能量',
      hint: buildHint(caps, 'energy'),
    },
    {
      key: 'orbital_levels',
      label: '轨道能级 / DOS',
      available: caps.has_orbital_energies,
      detail: caps.has_orbital_energies
        ? `已解析 ${inspection.orbitals.length} 条轨道能级`
        : '未解析出轨道本征值',
      hint: buildHint(caps, 'orbital_levels'),
    },
    {
      key: 'homo_lumo',
      label: 'HOMO-LUMO 能隙',
      available: caps.has_homo_lumo,
      detail:
        caps.has_homo_lumo && inspection.summary.homo_lumo_gap_ev != null
          ? `能隙 ${inspection.summary.homo_lumo_gap_ev.toFixed(3)} eV`
          : '未获得 HOMO/LUMO 能量',
      hint: buildHint(caps, 'orbital_levels'),
    },
    {
      key: 'orbital_surface',
      label: 'HOMO/LUMO 轨道等值面',
      available: wfOk,
      detail: wfOk ? '含完整基组与 MO 系数' : '需要完整波函数文件',
      hint: buildHint(caps, 'wavefunction'),
    },
    {
      key: 'charges',
      label: '原子电荷 (Hirshfeld/ADCH/CM5/RESP)',
      available: wfOk,
      detail: wfOk ? '可运行 Multiwfn 电荷分析' : '需要完整波函数文件',
      hint: buildHint(caps, 'wavefunction'),
    },
    {
      key: 'bonds',
      label: '键级 (Mayer/Wiberg/Fuzzy/IBSI)',
      available: wfOk,
      detail: wfOk ? '可运行键级分析并联动 3D' : '需要完整波函数文件',
      hint: buildHint(caps, 'wavefunction'),
    },
    {
      key: 'realspace',
      label: '实空间等值面 / 切片 / ESP 映射',
      available: wfOk,
      detail: wfOk ? '可生成轨道/ESP/密度等值面与切片' : '需要完整波函数文件',
      hint: buildHint(caps, 'wavefunction'),
    },
    {
      key: 'weak',
      label: '弱相互作用 (IGMH/RDG/NCI)',
      available: wfOk,
      detail: wfOk ? '可计算 δg / sign(λ₂)ρ 等值面与散点' : '需要完整波函数文件',
      hint: buildHint(caps, 'wavefunction'),
    },
    {
      key: 'advanced',
      label: 'AIM 拓扑 / 芳香性 / CDFT 等高级波函数分析',
      available: wfOk,
      detail: wfOk ? '由 Multiwfn 高级菜单与工作区提供' : '需要完整波函数文件',
      hint: buildHint(caps, 'wavefunction'),
    },
    {
      key: 'spectrum_ir',
      label: 'IR / Raman / VCD 振动光谱',
      available: caps.has_vibrational_frequencies,
      detail: caps.has_vibrational_frequencies
        ? '日志含频率/强度数据，可展宽绘图'
        : '未检测到振动频率数据',
      hint: buildHint(caps, 'vibrational'),
    },
    {
      key: 'spectrum_electronic',
      label: 'UV-Vis / ECD 电子光谱',
      available: caps.has_excited_states,
      detail: caps.has_excited_states
        ? '日志含激发态/振子强度数据，可展宽绘图'
        : '未检测到 TD-DFT 激发态数据',
      hint: buildHint(caps, 'excited'),
    },
    {
      key: 'thermo',
      label: '热化学 (ZPE / G / H / S)',
      available: caps.has_thermochemistry,
      detail: caps.has_thermochemistry
        ? '日志含热化学修正信息'
        : '未检测到热化学数据',
      hint: buildHint(caps, 'thermo'),
    },
  ];
  return { caps, items };
}

export function getUnavailableItems(
  inspection: MoleculeInspection | null,
  needs: string[]
): { summary: CapabilitySummary; unavailable: AnalysisCapabilityItem[] } | null {
  const summary = buildCapabilitySummary(inspection);
  if (!summary) return null;
  const unavailable = needs
    .map((key) => summary.items.find((it) => it.key === key))
    .filter((it): it is AnalysisCapabilityItem => !!it && !it.available);
  return { summary, unavailable };
}
