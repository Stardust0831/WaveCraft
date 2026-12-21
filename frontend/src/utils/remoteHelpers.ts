import type { RemoteServerProfile } from '../types/quantum';

export type JobSoftware = 'gaussian' | 'multiwfn' | 'orca' | 'gromacs';
export type SchedulerKind = 'slurm' | 'sge' | 'pbs' | 'none' | 'unknown';

export interface QuickCmd {
  label: string;
  cmd: string;
}

export const EMPTY_SERVER: RemoteServerProfile = {
  id: 'unconfigured',
  name: '未检测到预置集群 (点击「+ 新增 SSH 节点」或配置 ~/.ssh/config)',
  host: '',
  port: 22,
  username: '',
  password: '',
  key_path: '',
  remote_work_dir: '~',
  remote_multiwfn_path: '',
  is_wsl: false,
};

export const HISTORY_KEY = 'wavecraft_linux_term_history_v1';

export const LOADABLE_EXTS = new Set([
  '.fchk', '.fch', '.wfn', '.wfx', '.mwfn', '.molden', '.gbw', '.xyz', '.mol2', '.pdb',
]);

export const EDITABLE_EXTS = new Set([
  '.gjf', '.com', '.inp', '.sh', '.bash', '.txt', '.log', '.out', '.xyz', '.py', '.job',
  '.slurm', '.sge', '.pbs', '.in', '.md', '.pml', '.dat', '.c', '.h', '.fch',
]);

export const extLower = (name: string): string => {
  const base = name.replace(/\\/g, '/').split('/').pop() || name;
  const i = base.lastIndexOf('.');
  return i >= 0 ? base.slice(i).toLowerCase() : '';
};

export const baseName = (p: string): string =>
  p.replace(/\\/g, '/').split('/').filter(Boolean).pop() || p;

export const joinRemotePath = (dir: string, name: string): string => {
  if (!dir || dir === '~') return `~/${name}`;
  return `${dir.replace(/\/+$/, '')}/${name}`;
};

export const shQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

export const shDirArg = (target: string): string => {
  const t = (target || '').trim();
  if (!t || t === '~') return '"$HOME"';
  if (t.startsWith('~/')) {
    const rest = t.slice(2).replace(/\/+$/, '');
    return rest ? `"$HOME"/${shQuote(rest)}` : '"$HOME"';
  }
  return shQuote(t);
};

export const resolveDirTarget = (target: string, cwd: string, home: string): string => {
  let raw = (target || '').trim();
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
    raw = raw.slice(1, -1);
  }
  if (!raw || raw === '~') return home || '~';
  if (raw.startsWith('~/')) return `${(home || '~').replace(/\/+$/, '')}/${raw.slice(2)}`;
  if (raw.startsWith('/')) return raw;
  const base = cwd && cwd !== '~' ? cwd : home || '~';
  return `${base.replace(/\/+$/, '')}/${raw}`;
};

export const isJobInputCompatible = (software: JobSoftware, fileName: string): boolean => {
  const ext = extLower(fileName);
  if (software === 'gaussian') return ['.gjf', '.com', '.gau'].includes(ext);
  if (software === 'orca') return ext === '.inp';
  if (software === 'multiwfn') {
    return ['.fchk', '.fch', '.wfn', '.wfx', '.mwfn', '.molden', '.gbw', '.chg'].includes(ext);
  }
  if (software === 'gromacs') return ext === '.tpr' || ext === '.edr' || ext === '';
  return true;
};

export const jobInputRule = (software: JobSoftware): string => {
  if (software === 'gaussian') return 'Gaussian 16 输入文件（.gjf / .com / .gau）';
  if (software === 'orca') return 'ORCA 输入文件（.inp）';
  if (software === 'multiwfn') {
    return 'Multiwfn 波函数文件（.fchk / .fch / .wfn / .wfx / .mwfn / .molden / .gbw）';
  }
  return 'GROMACS 运行拓扑（.tpr / .edr 前缀）';
};

export const normalizeScheduler = (raw?: string | null): SchedulerKind => {
  const v = (raw || '').toLowerCase();
  if (v === 'slurm' || v === 'sge' || v === 'pbs') return v;
  if (v === 'none') return 'none';
  return 'unknown';
};
