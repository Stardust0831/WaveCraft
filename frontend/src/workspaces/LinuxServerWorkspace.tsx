import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUp,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Download,
  FileText,
  Folder,
  FolderOpen,
  HardDrive,
  Info,
  Loader2,
  Maximize2,
  Minimize2,
  Pencil,
  Play,
  RefreshCw,
  Save,
  Server,
  Settings2,
  Terminal,
  Trash2,
  Upload,
  UploadCloud,
  X,
  Zap,
} from 'lucide-react';
import { api } from '../api/client';
import { ExpandableConsole } from '../components/ExpandableConsole';
import { Tooltip } from '../components/Tooltip';
import { ResizableSplitPane } from '../components/ResizableSplitPane';
import { ResizablePanel } from '../components/ResizablePanel';
import type { MoleculeInspection, RemoteFileInfo, RemoteServerProfile } from '../types/quantum';

interface LinuxServerWorkspaceProps {
  inspection: MoleculeInspection | null;
  onSelectFile?: (path: string) => void;
}

type JobSoftware = 'gaussian' | 'multiwfn' | 'orca' | 'gromacs';
type SchedulerKind = 'slurm' | 'sge' | 'pbs' | 'none' | 'unknown';

interface QuickCmd {
  label: string;
  cmd: string;
}

const EMPTY_SERVER: RemoteServerProfile = {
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

const HISTORY_KEY = 'wavecraft_linux_term_history_v1';
const LOADABLE_EXTS = new Set([
  '.fchk', '.fch', '.wfn', '.wfx', '.mwfn', '.molden', '.gbw', '.xyz', '.mol2', '.pdb',
]);
const EDITABLE_EXTS = new Set([
  '.gjf', '.com', '.inp', '.sh', '.bash', '.txt', '.log', '.out', '.xyz', '.py', '.job',
  '.slurm', '.sge', '.pbs', '.in', '.md', '.pml', '.dat', '.c', '.h', '.fch',
]);

const extLower = (name: string): string => {
  const base = name.replace(/\\/g, '/').split('/').pop() || name;
  const i = base.lastIndexOf('.');
  return i >= 0 ? base.slice(i).toLowerCase() : '';
};

const baseName = (p: string): string => p.replace(/\\/g, '/').split('/').filter(Boolean).pop() || p;

const joinRemotePath = (dir: string, name: string): string => {
  if (!dir || dir === '~') return `~/${name}`;
  return `${dir.replace(/\/+$/, '')}/${name}`;
};

const shQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

const shDirArg = (target: string): string => {
  const t = (target || '').trim();
  if (!t || t === '~') return '"$HOME"';
  if (t.startsWith('~/')) {
    const rest = t.slice(2).replace(/\/+$/, '');
    return rest ? `"$HOME"/${shQuote(rest)}` : '"$HOME"';
  }
  return shQuote(t);
};

const resolveDirTarget = (target: string, cwd: string, home: string): string => {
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

const isJobInputCompatible = (software: JobSoftware, fileName: string): boolean => {
  const ext = extLower(fileName);
  if (software === 'gaussian') return ['.gjf', '.com', '.gau'].includes(ext);
  if (software === 'orca') return ext === '.inp';
  if (software === 'multiwfn') {
    return ['.fchk', '.fch', '.wfn', '.wfx', '.mwfn', '.molden', '.gbw', '.chg'].includes(ext);
  }
  if (software === 'gromacs') return ext === '.tpr' || ext === '.edr' || ext === '';
  return true;
};

const jobInputRule = (software: JobSoftware): string => {
  if (software === 'gaussian') return 'Gaussian 16 输入文件（.gjf / .com / .gau）';
  if (software === 'orca') return 'ORCA 输入文件（.inp）';
  if (software === 'multiwfn') return 'Multiwfn 波函数文件（.fchk / .fch / .wfn / .wfx / .mwfn / .molden / .gbw）';
  return 'GROMACS 运行拓扑（.tpr / .edr 前缀）';
};

const normalizeScheduler = (raw?: string | null): SchedulerKind => {
  const v = (raw || '').toLowerCase();
  if (v === 'slurm' || v === 'sge' || v === 'pbs') return v;
  if (v === 'none') return 'none';
  return 'unknown';
};

export const LinuxServerWorkspace: React.FC<LinuxServerWorkspaceProps> = ({
  inspection,
  onSelectFile,
}) => {
  // Server Profiles (populated deterministically from disk config + ~/.ssh/config + wsl -l -q)
  const [servers, setServers] = useState<RemoteServerProfile[]>([]);
  const [selectedServerId, setSelectedServerId] = useState<string>('');
  const [showConfig, setShowConfig] = useState(false);

  // Active Server Config
  const activeServer =
    servers.find((s) => s.id === selectedServerId) || servers[0] || EMPTY_SERVER;

  // Connection & System Status
  const [testing, setTesting] = useState(false);
  const [connected, setConnected] = useState<boolean | null>(null);
  const [statusMsg, setStatusMsg] = useState<string>('');
  const [remoteUname, setRemoteUname] = useState<string>('');
  const [remoteCpu, setRemoteCpu] = useState<string>('');
  const [remoteHome, setRemoteHome] = useState<string>('');
  const [remoteMultiwfnFound, setRemoteMultiwfnFound] = useState<string | null>(null);
  const [detectedScheduler, setDetectedScheduler] = useState<SchedulerKind>('unknown');

  // Remote File Browser
  const [currentRemoteDir, setCurrentRemoteDir] = useState<string>('~');
  const [filterPattern, setFilterPattern] = useState<string>('*.fchk');
  const [remoteFiles, setRemoteFiles] = useState<RemoteFileInfo[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [fetchingFile, setFetchingFile] = useState<string | null>(null);
  const [fetchNotice, setFetchNotice] = useState<string | null>(null);
  const [uploadingLocal, setUploadingLocal] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement>(null);

  // Remote SFTP Text Editor
  const [editorPath, setEditorPath] = useState<string | null>(null);
  const [editorContent, setEditorContent] = useState<string>('');
  const [editorOriginal, setEditorOriginal] = useState<string>('');
  const [editorLoading, setEditorLoading] = useState(false);
  const [editorSaving, setEditorSaving] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);

  // Remote Terminal & Shell Execution (persistent cwd + history)
  const [shellCmd, setShellCmd] = useState<string>('');
  const [runningCmd, setRunningCmd] = useState(false);
  const [cmdStdout, setCmdStdout] = useState<string>('');
  const [cmdExitCode, setCmdExitCode] = useState<number | null>(null);
  const [cmdHistory, setCmdHistory] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(HISTORY_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      if (Array.isArray(parsed)) {
        return parsed.filter((x): x is string => typeof x === 'string').slice(-100);
      }
    } catch {
      // ignore
    }
    return [];
  });
  const [historyCursor, setHistoryCursor] = useState<number | null>(null);
  const historyDraftRef = useRef<string>('');
  const prevDirRef = useRef<string>('');

  // Remote Multiwfn Execution & Customizable Timeouts
  const [remoteTargetFile, setRemoteTargetFile] = useState<string>('');
  const [remoteCommands, setRemoteCommands] = useState<string>('0\n1\nq');
  const [runningMultiwfn, setRunningMultiwfn] = useState(false);
  const [multiwfnStdout, setMultiwfnStdout] = useState<string>('');
  const [multiwfnExitCode, setMultiwfnExitCode] = useState<number | null>(null);
  const [multiwfnCreatedFiles, setMultiwfnCreatedFiles] = useState<Array<{ name: string; path: string; size: number }>>([]);
  const [probeTimeoutSecs, setProbeTimeoutSecs] = useState<number>(18);
  const [cmdTimeoutSecs, setCmdTimeoutSecs] = useState<number>(60);
  const [remoteMwfnTimeoutSecs, setRemoteMwfnTimeoutSecs] = useState<number>(0);

  // HPC Copilot Profile & Read-Only Probe / Guardrailed Job Generator (editable thresholds)
  const [hpcProfiles, setHpcProfiles] = useState<Array<{
    id: string;
    name: string;
    transport: string;
    scheduler: string;
    ssh_host: string;
    portal_url: string;
    allowed_workdir: string;
    default_partition: string;
    exclude_nodes: string;
    max_cpus_safe: number | null;
    max_mem_gb_safe: number | null;
    scratch_mode: string;
    scratch_root: string;
    remote_multiwfn_path?: string;
  }>>([]);
  const [selectedHpcId, setSelectedHpcId] = useState<string>('');
  const [probingHpc, setProbingHpc] = useState(false);
  const [hpcProbeOut, setHpcProbeOut] = useState<string>('');
  const [detectedMultiwfnPaths, setDetectedMultiwfnPaths] = useState<string[]>([]);
  const [copiedScript, setCopiedScript] = useState(false);
  const [jobSoftware, setJobSoftware] = useState<JobSoftware>('gaussian');
  const [jobSchedulerOverride, setJobSchedulerOverride] = useState<'auto' | 'slurm' | 'sge' | 'pbs'>('auto');
  const [jobPartition, setJobPartition] = useState<string>('');
  const [jobExcludeNodes, setJobExcludeNodes] = useState<string>('');
  const [jobScratchRoot, setJobScratchRoot] = useState<string>('/tmp');
  const [jobCpus, setJobCpus] = useState<number>(8);
  const [jobMemGb, setJobMemGb] = useState<number>(16);
  const [jobMaxCpusSafe, setJobMaxCpusSafe] = useState<string>('');
  const [jobMaxMemSafe, setJobMaxMemSafe] = useState<string>('');
  const [jobG16MemRatio, setJobG16MemRatio] = useState<number>(0.82);
  const [jobKmpStacksize, setJobKmpStacksize] = useState<string>('200000000');
  const [jobScriptPreview, setJobScriptPreview] = useState<string>('');
  const [jobWarnings, setJobWarnings] = useState<string[]>([]);
  const [jobInputFile, setJobInputFile] = useState<string>('job.gjf');
  const [gjfRoute, setGjfRoute] = useState<string>('#p B3LYP/6-31G(d) opt freq');
  const [gjfCharge, setGjfCharge] = useState<string>('0');
  const [gjfMultiplicity, setGjfMultiplicity] = useState<string>('1');
  const [generatedGjf, setGeneratedGjf] = useState<string>('');
  const [uploadingJobInput, setUploadingJobInput] = useState(false);
  const [inputUploadNotice, setInputUploadNotice] = useState<string>('');

  // Layout Flexibility & Fullscreen state
  const [sftpListHeight, setSftpListHeight] = useState<number | null>(null);
  const [sftpMaximized, setSftpMaximized] = useState<boolean>(false);
  const [isDraggingSftp, setIsDraggingSftp] = useState<boolean>(false);
  const sftpStartYRef = useRef(0);
  const sftpStartHRef = useRef(0);
  const sftpListRef = useRef<HTMLDivElement>(null);

  const activeHpcProfile = hpcProfiles.find((p) => p.id === selectedHpcId) || null;

  const baseConn = {
    host: activeServer.host,
    port: activeServer.port,
    username: activeServer.username,
    password: activeServer.password || undefined,
    key_path: activeServer.key_path || undefined,
    is_wsl: activeServer.is_wsl,
    distro: activeServer.distro,
  };

  const effectiveRemoteDir =
    currentRemoteDir && currentRemoteDir !== '~'
      ? currentRemoteDir
      : remoteHome || currentRemoteDir || '~';

  const shortenDir = (dir: string): string => {
    if (remoteHome && (dir === remoteHome || dir.startsWith(remoteHome + '/'))) {
      return '~' + dir.slice(remoteHome.length);
    }
    return dir || '~';
  };

  const promptPrefix = (): string => {
    const user = activeServer.username || (activeServer.is_wsl ? activeServer.distro || 'wsl' : 'user');
    const host = activeServer.is_wsl ? activeServer.distro || 'wsl' : activeServer.host || 'remote';
    return `${user}@${host}:${shortenDir(effectiveRemoteDir)}$ `;
  };

  const jobInputCompatible = isJobInputCompatible(jobSoftware, jobInputFile);

  const kernelOptions = useMemo(() => {
    const set = new Set<string>();
    for (const p of detectedMultiwfnPaths) if (p) set.add(p);
    if (activeServer.remote_multiwfn_path) set.add(activeServer.remote_multiwfn_path);
    return Array.from(set);
  }, [detectedMultiwfnPaths, activeServer.remote_multiwfn_path]);

  const effectiveKernel =
    activeServer.remote_multiwfn_path || detectedMultiwfnPaths[0] || 'Multiwfn_noGUI';

  const quickCommands: QuickCmd[] = useMemo(() => {
    const common: QuickCmd[] = [
      { label: 'pwd (当前目录)', cmd: 'pwd' },
      { label: 'ls -lh (文件)', cmd: 'ls -lh' },
      { label: 'df -h (磁盘)', cmd: 'df -h' },
      { label: 'nvidia-smi (显卡)', cmd: 'nvidia-smi' },
    ];
    if (detectedScheduler === 'slurm') {
      return [
        { label: 'squeue (我的作业)', cmd: 'squeue -u $USER' },
        { label: 'sinfo (节点概览)', cmd: 'sinfo' },
        { label: 'sinfo -N (节点明细)', cmd: 'sinfo -N -o "%N %t %C %m"' },
        { label: 'sacct (历史作业)', cmd: 'sacct -u $USER --format=JobID,JobName,State,Elapsed -n | tail -n 20' },
        ...common,
      ];
    }
    if (detectedScheduler === 'sge') {
      return [
        { label: 'qa (SGE 队列)', cmd: 'qa' },
        { label: 'pestat (SGE 节点)', cmd: 'pestat' },
        { label: 'qstat (我的作业)', cmd: 'qstat' },
        { label: 'qhost (主机状态)', cmd: 'qhost' },
        ...common,
      ];
    }
    if (detectedScheduler === 'pbs') {
      return [
        { label: 'qstat (我的作业)', cmd: 'qstat -u $USER' },
        { label: 'qstat -Q (队列)', cmd: 'qstat -Q' },
        { label: 'pbsnodes (节点)', cmd: 'pbsnodes -a | head -n 40' },
        ...common,
      ];
    }
    return common;
  }, [detectedScheduler]);

  // Sync job input defaults when loaded molecule or target software changes
  useEffect(() => {
    if (inspection) {
      setJobInputFile(inspection.file_name);
      const s = inspection.summary || {};
      setGjfCharge(String(s.net_charge ?? 0));
      setGjfMultiplicity(String(s.multiplicity ?? 1));
    } else {
      setJobInputFile(
        jobSoftware === 'multiwfn'
          ? 'job.fchk'
          : jobSoftware === 'orca'
          ? 'job.inp'
          : jobSoftware === 'gromacs'
          ? 'job.tpr'
          : 'job.gjf'
      );
    }
    setGeneratedGjf('');
    setJobWarnings([]);
    setInputUploadNotice('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inspection?.file_path, jobSoftware]);

  useEffect(() => {
    if (!activeHpcProfile) return;
    if (activeHpcProfile.default_partition) setJobPartition(activeHpcProfile.default_partition);
    if (activeHpcProfile.exclude_nodes) setJobExcludeNodes(activeHpcProfile.exclude_nodes);
    if (activeHpcProfile.scratch_root) setJobScratchRoot(activeHpcProfile.scratch_root);
    setJobMaxCpusSafe(activeHpcProfile.max_cpus_safe ? String(activeHpcProfile.max_cpus_safe) : '');
    setJobMaxMemSafe(activeHpcProfile.max_mem_gb_safe ? String(activeHpcProfile.max_mem_gb_safe) : '');
  }, [selectedHpcId]);

  const saveCmdHistory = (entry: string) => {
    if (!entry) return;
    setCmdHistory((prev) => {
      if (prev[prev.length - 1] === entry) return prev;
      const next = [...prev, entry].slice(-100);
      try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const startDragSftp = (e: React.MouseEvent) => {
    e.preventDefault();
    setIsDraggingSftp(true);
    sftpStartYRef.current = e.clientY;
    sftpStartHRef.current =
      sftpListRef.current?.getBoundingClientRect().height || sftpListHeight || 360;

    const onMouseMove = (ev: MouseEvent) => {
      const delta = ev.clientY - sftpStartYRef.current;
      const nextH = Math.max(140, Math.min(1200, Math.round(sftpStartHRef.current + delta)));
      setSftpListHeight(nextH);
    };

    const onMouseUp = () => {
      setIsDraggingSftp(false);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  };

  // Unified real discovery on mount
  useEffect(() => {
    Promise.all([
      api.getRemoteConfig().catch(() => ({ servers: [] })),
      api.getHpcProfiles().catch(() => null),
    ]).then(([cfgRes, hpcRes]) => {
      const merged: RemoteServerProfile[] = [];
      const seenIds = new Set<string>();

      for (const s of cfgRes?.servers || []) {
        if (s?.id && !seenIds.has(s.id)) {
          seenIds.add(s.id);
          merged.push(s);
        }
      }

      if (hpcRes?.ok && Array.isArray(hpcRes.profiles)) {
        setHpcProfiles(hpcRes.profiles);
        if (hpcRes.profiles.length > 0) {
          const firstSsh = hpcRes.profiles.find((p) => p.transport === 'ssh');
          setSelectedHpcId((firstSsh || hpcRes.profiles[0]).id);
        }
        for (const p of hpcRes.profiles) {
          if (p.transport === 'ssh' && p.ssh_host && !seenIds.has(p.id)) {
            seenIds.add(p.id);
            merged.push({
              id: p.id,
              name: p.name,
              host: p.ssh_host,
              port: 22,
              username: p.username || '',
              password: '',
              key_path: '',
              remote_work_dir: p.allowed_workdir || '~',
              remote_multiwfn_path: p.remote_multiwfn_path || '',
              is_wsl: false,
            });
          }
        }
      }

      const detectedDistros: string[] = Array.isArray((hpcRes as any)?.wsl_distros)
        ? (hpcRes as any).wsl_distros
        : [];
      for (const distro of detectedDistros) {
        const wslId = `wsl-${distro.toLowerCase()}`;
        if (!seenIds.has(wslId)) {
          seenIds.add(wslId);
          merged.push({
            id: wslId,
            name: `本地 WSL2 ${distro}`,
            host: 'wsl',
            port: 0,
            username: '',
            password: '',
            key_path: '',
            remote_work_dir: '~',
            remote_multiwfn_path: '',
            is_wsl: true,
            distro,
          });
        }
      }

      setServers(merged);
      if (merged.length > 0) {
        setSelectedServerId(merged[0].id);
        setCurrentRemoteDir(merged[0].remote_work_dir || '~');
        if (merged[0].remote_multiwfn_path) {
          setDetectedMultiwfnPaths([merged[0].remote_multiwfn_path]);
          setRemoteMultiwfnFound(merged[0].remote_multiwfn_path);
        }
      }
    });
  }, []);

  const handleAddCustomSshNode = () => {
    const id = `custom-${Date.now().toString(36)}`;
    const node: RemoteServerProfile = {
      id,
      name: '新建 SSH 计算节点',
      host: '',
      port: 22,
      username: '',
      password: '',
      key_path: '',
      remote_work_dir: '~',
      remote_multiwfn_path: '',
      is_wsl: false,
    };
    setServers((prev) => [node, ...prev]);
    setSelectedServerId(id);
    setShowConfig(true);
    setConnected(null);
  };

  const updateActiveServer = (partial: Partial<RemoteServerProfile>) => {
    setServers((prev) => {
      const exists = prev.some((s) => s.id === selectedServerId);
      if (!exists) {
        return [{ ...EMPTY_SERVER, id: selectedServerId || 'custom-1', ...partial }];
      }
      return prev.map((s) => (s.id === selectedServerId ? { ...s, ...partial } : s));
    });
  };

  const saveConfiguration = async () => {
    try {
      await api.saveRemoteConfig({ servers });
      setStatusMsg('远程配置保存成功！');
      setTimeout(() => setStatusMsg(''), 3000);
    } catch (e: any) {
      alert(`保存失败: ${e.message}`);
    }
  };

  const refreshRemoteFiles = async (dirToRead = currentRemoteDir, patternOverride?: string) => {
    const dir =
      dirToRead && dirToRead !== '~' ? dirToRead : remoteHome || dirToRead || '~';
    setLoadingFiles(true);
    try {
      const res = await api.listRemoteFiles({
        ...baseConn,
        remote_dir: dir,
        pattern: patternOverride ?? filterPattern,
      });

      if (res.ok) {
        setRemoteFiles(res.files || []);
        setCurrentRemoteDir(res.current_dir || dir);
        if (connected === null) setConnected(true);
      }
    } catch (e: any) {
      console.warn('获取远程文件列表失败:', e);
    } finally {
      setLoadingFiles(false);
    }
  };

  // Test Connection + probe Multiwfn kernels & scheduler
  const testConnection = async () => {
    setTesting(true);
    setConnected(null);
    setStatusMsg(activeServer.is_wsl ? '正在连接本地 WSL2 实例...' : '正在通过 SSH 探测远程 Linux 节点...');
    try {
      const res = await api.testRemoteServer({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        password: activeServer.password || undefined,
        key_path: activeServer.key_path || undefined,
        is_wsl: activeServer.is_wsl,
        distro: activeServer.distro,
      });

      if (res.ok) {
        setConnected(true);
        setStatusMsg(res.message);
        setRemoteUname(res.uname || 'Linux');
        setRemoteCpu(res.cpu_model || (res.cpu_cores ? `${res.cpu_cores} 核心` : 'Linux 节点'));
        const detected =
          Array.isArray(res.detected_multiwfn_paths) && res.detected_multiwfn_paths.length > 0
            ? res.detected_multiwfn_paths
            : res.remote_multiwfn_path
            ? [res.remote_multiwfn_path]
            : [];
        setDetectedMultiwfnPaths(detected);
        setRemoteMultiwfnFound(detected[0] || null);
        setDetectedScheduler(normalizeScheduler(res.scheduler));
        if (res.remote_home) setRemoteHome(res.remote_home);
        if (detected.length > 0) {
          updateActiveServer({ remote_multiwfn_path: detected[0] });
        }
        const dirToList =
          (!currentRemoteDir || currentRemoteDir === '~' || currentRemoteDir === '/home') &&
          res.remote_home
            ? res.remote_home
            : currentRemoteDir;
        if (dirToList !== currentRemoteDir) {
          setCurrentRemoteDir(dirToList);
        }
        const matchedProfile = hpcProfiles.find((p) => p.ssh_host === activeServer.host);
        if (matchedProfile) setSelectedHpcId(matchedProfile.id);
        refreshRemoteFiles(dirToList);
      } else {
        setConnected(false);
        setStatusMsg(res.error || '连接被拒绝');
      }
    } catch (e: any) {
      setConnected(false);
      setStatusMsg(`连接异常: ${e.message}`);
    } finally {
      setTesting(false);
    }
  };

  const handleHpcReadonlyProbe = async () => {
    if (activeHpcProfile && activeHpcProfile.transport === 'web-cdp') {
      setHpcProbeOut(
        `[提示] 「${activeHpcProfile.name}」为纯 Web 门户超算（通道 web-cdp，无直连 22 端口 SSH）。\n请在上方下拉框切换为 SSH 直连集群（例如 ~/.ssh/config 发现的节点）执行探空，或直接使用右侧安全作业脚本生成器生成脚本复制到 Web 门户提交。`
      );
      return;
    }
    setProbingHpc(true);
    setHpcProbeOut('');
    try {
      const payload =
        activeHpcProfile && activeHpcProfile.transport === 'ssh' && activeHpcProfile.ssh_host
          ? { ssh_host: activeHpcProfile.ssh_host, scheduler: activeHpcProfile.scheduler, timeout: probeTimeoutSecs }
          : {
              ...baseConn,
              scheduler: 'auto',
              timeout: probeTimeoutSecs,
            };
      const res = await api.probeHpcCluster(payload);
      const probedSched = normalizeScheduler(res.scheduler);
      if (probedSched === 'slurm' || probedSched === 'sge' || probedSched === 'pbs') {
        setJobSchedulerOverride(probedSched);
        setDetectedScheduler(probedSched);
      }
      if (res.nodes && res.nodes.length > 0 && !jobPartition) {
        const firstPart = res.nodes[0].partition;
        if (firstPart) setJobPartition(firstPart);
      }
      const probeMwfn = (res.detected_multiwfn_paths || []).filter(Boolean);
      if (probeMwfn.length > 0) {
        setDetectedMultiwfnPaths((prev) => Array.from(new Set([...prev, ...probeMwfn])));
        if (!activeServer.remote_multiwfn_path) {
          updateActiveServer({ remote_multiwfn_path: probeMwfn[0] });
        }
        setRemoteMultiwfnFound((prev) => prev || probeMwfn[0]);
      }
      const swLines = Object.entries(res.software || {})
        .map(([k, v]) => `  - ${k}: ${v}`)
        .join('\n');
      setHpcProbeOut(
        `[只读探针] 通道: ${res.transport} | 调度器: ${res.scheduler}\n主机: ${res.host_info}\n\n--- 节点与资源 ---\n${res.nodes_raw || '(无输出)'}\n\n--- 个人队列 ---\n${res.queue_raw || '(当前无排队/运行作业)'}\n\n--- 已探测计算软件 ---\n${swLines || '(未在 PATH 检测到常用计算软件)'}`
      );
    } catch (e: any) {
      setHpcProbeOut(`❌ 只读探针失败: ${e.message || '请检查 SSH 免密配置或 WSL 状态'}`);
    } finally {
      setProbingHpc(false);
    }
  };

  // Fetch Remote File to Local (& optionally load into WaveCraft)
  const handleFetchAndLoad = async (remotePath: string, autoLoad = true) => {
    setFetchingFile(remotePath);
    setFetchNotice(`正在从服务器拉取 ${remotePath}...`);
    try {
      const res = await api.fetchRemoteFile({
        ...baseConn,
        remote_path: remotePath,
      });

      if (res.ok) {
        if (autoLoad && onSelectFile && res.local_path) {
          setFetchNotice(`${res.message} · 正在载入 WaveCraft 视口...`);
          onSelectFile(res.local_path);
        } else {
          setFetchNotice(`${res.message} · 本地路径: ${res.local_path}`);
        }
      } else {
        setFetchNotice(`拉取失败: ${res.error}`);
      }
    } catch (e: any) {
      setFetchNotice(`拉取失败: ${e.message}`);
    } finally {
      setFetchingFile(null);
    }
  };

  // Upload local file to remote working directory
  const uploadLocalToRemote = async (
    localPath: string,
    remoteName: string | undefined,
    fallbackLabel: string
  ) => {
    if (!activeServer.host && !activeServer.is_wsl) {
      setFetchNotice('请先添加/选择服务器并填写连接配置');
      return null;
    }
    const label = remoteName || baseName(localPath);
    setUploadingLocal(true);
    setFetchNotice(`正在上传 ${label} 到 ${effectiveRemoteDir}...`);
    try {
      const res = await api.uploadRemoteFile({
        ...baseConn,
        local_path: localPath,
        remote_dir: effectiveRemoteDir || '~',
        remote_name: remoteName,
      });
      setFetchNotice(res.message || fallbackLabel);
      refreshRemoteFiles(effectiveRemoteDir);
      return res;
    } catch (e: any) {
      setFetchNotice(`上传失败: ${e.message}`);
      return null;
    } finally {
      setUploadingLocal(false);
    }
  };

  const handleUploadCurrentFile = async () => {
    if (!inspection?.file_path) {
      setFetchNotice('当前没有载入本地分子/波函数文件');
      return;
    }
    await uploadLocalToRemote(inspection.file_path, inspection.file_name, '上传完成');
  };

  const handleUploadLocalPicker = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    try {
      setFetchNotice(`正在缓存本地文件 ${file.name}...`);
      const up = await api.uploadFile(file);
      await uploadLocalToRemote(up.file_path, file.name, '上传完成');
    } catch (e: any) {
      setFetchNotice(`上传失败: ${e.message}`);
    }
  };

  const handleQuickUploadAndTarget = async () => {
    if (!inspection?.file_path) {
      setFetchNotice('当前没有载入本地波函数文件');
      return;
    }
    const res = await uploadLocalToRemote(inspection.file_path, inspection.file_name, '上传完成');
    if (res?.remote_path) {
      setRemoteTargetFile(res.remote_path);
    }
  };

  // Remote SFTP editor
  const editorDirty = editorPath !== null && editorContent !== editorOriginal;

  const openRemoteEditor = async (remotePath: string) => {
    setEditorPath(remotePath);
    setEditorContent('');
    setEditorOriginal('');
    setEditorError(null);
    setEditorLoading(true);
    try {
      const res = await api.readRemoteFile({ ...baseConn, remote_path: remotePath });
      setEditorContent(res.content || '');
      setEditorOriginal(res.content || '');
    } catch (e: any) {
      setEditorError(e.message || '读取远程文件失败');
    } finally {
      setEditorLoading(false);
    }
  };

  const closeRemoteEditor = () => {
    if (editorDirty && !window.confirm('编辑器有未保存的修改，确定关闭？')) return;
    setEditorPath(null);
    setEditorContent('');
    setEditorOriginal('');
    setEditorError(null);
  };

  const saveRemoteEditor = async () => {
    if (!editorPath) return;
    setEditorSaving(true);
    setEditorError(null);
    try {
      const res = await api.writeRemoteFile({
        ...baseConn,
        remote_path: editorPath,
        content: editorContent,
      });
      setEditorOriginal(editorContent);
      setFetchNotice(`✅ ${res.message || `已保存 ${editorPath}`}`);
      refreshRemoteFiles(effectiveRemoteDir);
    } catch (e: any) {
      setEditorError(`保存失败: ${e.message}`);
    } finally {
      setEditorSaving(false);
    }
  };

  // Run Remote Shell Command (interactive-ish: cd/pwd, history, clear)
  const runShellCommand = async (cmdToRun = shellCmd) => {
    const raw = cmdToRun.trim();
    if (!raw) return;
    saveCmdHistory(raw);
    setHistoryCursor(null);
    const prompt = promptPrefix();
    const cwd = effectiveRemoteDir;
    const home = remoteHome || '~';
    const append = (block: string) => setCmdStdout((prev) => (prev ? `${prev}\n${block}` : block));

    if (raw === 'clear' || raw === 'cls' || raw === 'clear;') {
      setCmdStdout('');
      setCmdExitCode(null);
      setShellCmd('');
      return;
    }
    if (raw === 'pwd') {
      append(`${prompt}${raw}\n${cwd}`);
      setCmdExitCode(0);
      setShellCmd('');
      return;
    }
    if (raw === 'history') {
      const list = cmdHistory.map((c, i) => `${String(i + 1).padStart(4)}  ${c}`).join('\n');
      append(`${prompt}${raw}\n${list || '(暂无历史命令)'}`);
      setCmdExitCode(0);
      setShellCmd('');
      return;
    }

    const cdMatch = raw.match(/^cd(?:\s+(.+))?$/);
    if (cdMatch) {
      let arg = (cdMatch[1] || '~').trim();
      if (arg === '-') {
        arg = prevDirRef.current || home;
      }
      const target = resolveDirTarget(arg, cwd, home);
      setRunningCmd(true);
      try {
        const res = await api.execRemoteCmd({
          ...baseConn,
          command: `cd -- ${shDirArg(target)} && pwd -P`,
          work_dir: cwd,
          exec_timeout: Math.min(cmdTimeoutSecs, 20),
        });
        if (res.exit_code === 0 && (res.stdout || '').trim()) {
          const lines = (res.stdout || '').trim().split(/\r?\n/);
          const newDir = lines[lines.length - 1].trim();
          prevDirRef.current = cwd;
          setCurrentRemoteDir(newDir);
          refreshRemoteFiles(newDir);
          append(`${prompt}${raw}`);
          setCmdExitCode(0);
          setShellCmd('');
        } else {
          const msg = ((res.stderr || res.stdout) || '').trim() || `无法进入目录: ${target}`;
          append(`${prompt}${raw}\n${msg}\n[exit code ${res.exit_code}]`);
          setCmdExitCode(res.exit_code);
          setShellCmd('');
        }
      } catch (e: any) {
        append(`${prompt}${raw}\n执行错误: ${e.message}\n[exit code -1]`);
        setCmdExitCode(-1);
      } finally {
        setRunningCmd(false);
      }
      return;
    }

    setRunningCmd(true);
    try {
      const res = await api.execRemoteCmd({
        ...baseConn,
        command: raw,
        work_dir: cwd,
        exec_timeout: cmdTimeoutSecs,
      });
      const out = (res.stdout || '').trimEnd();
      const err = (res.stderr || '').trimEnd();
      const body = [out, err ? (out ? `\n[stderr]\n${err}` : err) : ''].filter(Boolean).join('') || '命令执行完成（无输出）';
      const exitTag = res.exit_code === 0 ? '' : `\n[exit code ${res.exit_code}]`;
      append(`${prompt}${raw}\n${body}${exitTag}`);
      setCmdExitCode(res.exit_code);
      setShellCmd('');
    } catch (e: any) {
      append(`${prompt}${raw}\n执行错误: ${e.message}\n[exit code -1]`);
      setCmdExitCode(-1);
    } finally {
      setRunningCmd(false);
    }
  };

  // Run Remote Multiwfn & pull back newly created outputs
  const runRemoteMultiwfn = async () => {
    if (!remoteTargetFile.trim()) {
      alert('请先在左侧选择或输入远程波函数文件路径');
      return;
    }
    setRunningMultiwfn(true);
    setMultiwfnCreatedFiles([]);
    setMultiwfnExitCode(null);
    try {
      const cmds = remoteCommands.split(/\r?\n/).map((s) => s.trimEnd());
      const res = await api.execRemoteMultiwfn({
        ...baseConn,
        remote_file: remoteTargetFile.trim(),
        commands: cmds,
        multiwfn_bin: effectiveKernel,
        work_dir: effectiveRemoteDir,
        exec_timeout: remoteMwfnTimeoutSecs,
      });
      setMultiwfnExitCode(typeof res.exit_code === 'number' ? res.exit_code : null);
      setMultiwfnStdout(res.stdout || res.stderr || 'Multiwfn 执行完成');
      const created = res.created_files || [];
      if (created.length > 0) {
        setMultiwfnCreatedFiles(created);
        refreshRemoteFiles(effectiveRemoteDir);
        const firstLoadable = created.find((f) => LOADABLE_EXTS.has(extLower(f.name)));
        if (firstLoadable) {
          handleFetchAndLoad(firstLoadable.path, true);
        } else {
          setFetchNotice(`远程 Multiwfn 新生成 ${created.length} 个文件，可在右侧结果列表一键拉取`);
        }
      }
    } catch (e: any) {
      setMultiwfnStdout(`远程 Multiwfn 执行异常: ${e.message}`);
    } finally {
      setRunningMultiwfn(false);
    }
  };

  // Generate Gaussian .gjf from currently loaded molecule geometry
  const handleGenerateGjf = () => {
    if (!inspection || !inspection.atoms || inspection.atoms.length === 0) {
      alert('当前未载入分子坐标，无法生成 .gjf 输入文件。请先在「波函数中心」载入 .fchk / .log 等文件。');
      return;
    }
    const currentStem = (jobInputFile || inspection.file_name).replace(/\.[^.]+$/, '') || 'job';
    const stem = jobInputFile.toLowerCase().endsWith('.gjf') ? currentStem : inspection.file_name.replace(/\.[^.]+$/, '');
    const charge = Number.isFinite(parseInt(gjfCharge, 10)) ? parseInt(gjfCharge, 10) : 0;
    const multRaw = parseInt(gjfMultiplicity, 10);
    const mult = Number.isFinite(multRaw) && multRaw >= 1 ? multRaw : 1;
    const route = gjfRoute.trim() || '#p B3LYP/6-31G(d) opt freq';
    const lines = [
      `%chk=${stem}.chk`,
      `%nprocshared=${jobCpus}`,
      `%mem=${jobMemGb}GB`,
      route,
      '',
      `Generated by WaveCraft from ${inspection.file_name}`,
      '',
      `${charge} ${mult}`,
      ...inspection.atoms.map(
        (a) => `${a.symbol.padEnd(2)} ${a.x.toFixed(6)} ${a.y.toFixed(6)} ${a.z.toFixed(6)}`
      ),
      '',
      '',
    ];
    setGeneratedGjf(lines.join('\n'));
    setJobInputFile(`${stem}.gjf`);
    setInputUploadNotice(`已由当前分子（${inspection.atoms.length} 原子）生成 ${stem}.gjf，可点击「上传输入文件到远程」`);
    setJobWarnings([]);
  };

  const handleUploadJobInput = async () => {
    setInputUploadNotice('');
    setUploadingJobInput(true);
    try {
      if (jobSoftware === 'gaussian' && generatedGjf) {
        const remotePath = joinRemotePath(effectiveRemoteDir || '~', jobInputFile.trim() || 'job.gjf');
        const res = await api.writeRemoteFile({
          ...baseConn,
          remote_path: remotePath,
          content: generatedGjf,
        });
        setInputUploadNotice(`✅ 已上传生成的 Gaussian 输入文件到 ${res.remote_path} (${res.bytes_written} bytes)`);
        refreshRemoteFiles(effectiveRemoteDir);
      } else if (inspection?.file_path) {
        const res = await api.uploadRemoteFile({
          ...baseConn,
          local_path: inspection.file_path,
          remote_dir: effectiveRemoteDir || '~',
          remote_name: jobInputFile.trim() || inspection.file_name,
        });
        setInputUploadNotice(`✅ ${res.message || '输入文件已上传到远程'}`);
        refreshRemoteFiles(effectiveRemoteDir);
      } else {
        setInputUploadNotice('当前没有载入本地文件，请先在「波函数中心」载入或手动在 SFTP 编辑器中创建输入文件');
      }
    } catch (e: any) {
      setInputUploadNotice(`上传失败: ${e.message}`);
    } finally {
      setUploadingJobInput(false);
    }
  };

  const handleGenerateHpcScript = async () => {
    try {
      const effSched: 'slurm' | 'sge' | 'pbs' =
        jobSchedulerOverride !== 'auto'
          ? jobSchedulerOverride
          : detectedScheduler === 'slurm' || detectedScheduler === 'sge' || detectedScheduler === 'pbs'
          ? detectedScheduler
          : activeHpcProfile?.scheduler === 'sge' ||
            activeHpcProfile?.scheduler === 'pbs' ||
            activeHpcProfile?.scheduler === 'slurm'
          ? (activeHpcProfile.scheduler as 'slurm' | 'sge' | 'pbs')
          : 'slurm';
      const maxCpusNum = parseInt(jobMaxCpusSafe, 10);
      const maxMemNum = parseInt(jobMaxMemSafe, 10);
      const inputFile = jobInputFile.trim() || 'job.gjf';
      const res = await api.generateHpcJobScript({
        software: jobSoftware,
        scheduler: effSched,
        job_name: inputFile.replace(/\.[^.]+$/, '') || 'wavecraft_job',
        input_file: inputFile,
        cpus: jobCpus,
        mem_gb: jobMemGb,
        partition: jobPartition.trim(),
        exclude_nodes: jobExcludeNodes.trim(),
        allowed_workdir: activeHpcProfile?.allowed_workdir || '',
        max_cpus_safe: Number.isFinite(maxCpusNum) && maxCpusNum > 0 ? maxCpusNum : null,
        max_mem_gb_safe: Number.isFinite(maxMemNum) && maxMemNum > 0 ? maxMemNum : null,
        scratch_mode: activeHpcProfile?.scratch_mode || 'tmp',
        scratch_root: jobScratchRoot.trim() || '/tmp',
        g16_mem_ratio: jobG16MemRatio,
        kmp_stacksize: jobKmpStacksize.trim() || '200000000',
        remote_multiwfn_path: effectiveKernel || 'Multiwfn_noGUI',
      });
      setJobScriptPreview(res.script);
      setJobWarnings(res.warnings || []);
    } catch (e: any) {
      setJobScriptPreview(`# 生成失败: ${e.message}`);
      setJobWarnings([`脚本生成失败: ${e.message}`]);
    }
  };

  const navUpDir = () => {
    const dir = effectiveRemoteDir;
    const parts = dir.replace(/\\/g, '/').split('/').filter(Boolean);
    if (parts.length <= 1) {
      refreshRemoteFiles('/');
    } else {
      parts.pop();
      refreshRemoteFiles('/' + parts.join('/'));
    }
  };

  return (
    <div className="space-y-4">
      {/* Top Banner: Connection Status & Server Profile Picker */}
      <div className="glass-panel rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 bg-gradient-to-r from-slate-950 via-cyan-950/20 to-slate-950 border-cyan-500/20">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-cyan-400 to-blue-600 flex items-center justify-center text-slate-950 font-bold shadow-lg shadow-cyan-500/25">
            <Server className="w-6 h-6 text-white" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm font-bold text-slate-100">
                Linux 智算中心 · 远程集群与超算交互通道
              </h2>
              {connected === true && (
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-mono text-emerald-300 flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  已连接至 {activeServer.is_wsl ? activeServer.distro || 'WSL2' : activeServer.host}
                </span>
              )}
              {connected === false && (
                <span className="px-2 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/30 text-[10px] font-mono text-rose-300 flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-rose-400" />
                  未连接 / 连接失败
                </span>
              )}
              {connected === true && detectedScheduler !== 'unknown' && (
                <span
                  className={`px-2 py-0.5 rounded-full border text-[10px] font-mono ${
                    detectedScheduler === 'none'
                      ? 'bg-slate-800/70 border-slate-600/60 text-slate-300'
                      : 'bg-sky-500/15 border-sky-400/40 text-sky-200'
                  }`}
                  title="连接时自动探测的作业调度器"
                >
                  调度器: {detectedScheduler === 'none' ? '未检测到' : detectedScheduler.toUpperCase()}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400 mt-0.5 flex items-center gap-2 flex-wrap">
              <span>打通本地 WaveCraft 与 Linux 超算集群</span>
              <span className="text-slate-600">|</span>
              <span className="font-mono text-cyan-300 font-semibold">
                {activeServer.is_wsl
                  ? `WSL2:${activeServer.distro || 'Ubuntu'}`
                  : `${activeServer.username}@${activeServer.host}:${activeServer.port}`}
              </span>
              {remoteUname && (
                <>
                  <span className="text-slate-600">|</span>
                  <span className="text-slate-400 font-mono">
                    {remoteUname.split(' ')[0]} {remoteUname.split(' ')[2] || ''}
                  </span>
                </>
              )}
              {remoteMultiwfnFound && (
                <>
                  <span className="text-slate-600">|</span>
                  <span className="text-emerald-400 font-mono">Multiwfn: {remoteMultiwfnFound}</span>
                </>
              )}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <select
            value={selectedServerId}
            onChange={(e) => {
              const id = e.target.value;
              setSelectedServerId(id);
              const found = servers.find((s) => s.id === id);
              if (found?.remote_work_dir) setCurrentRemoteDir(found.remote_work_dir);
              setConnected(null);
              setStatusMsg('');
              setDetectedScheduler('unknown');
              setDetectedMultiwfnPaths(found?.remote_multiwfn_path ? [found.remote_multiwfn_path] : []);
              setRemoteMultiwfnFound(found?.remote_multiwfn_path || null);
              setRemoteHome('');
              setMultiwfnCreatedFiles([]);
              setHpcProbeOut('');
            }}
            className="bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-cyan-200 font-mono"
            title="切换已保存的服务器或自动发现的 ~/.ssh/config 集群别名"
          >
            {servers.length === 0 ? (
              <option value="">(未检测到节点 · 点击添加或配置 ~/.ssh/config)</option>
            ) : (
              servers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))
            )}
          </select>

          <button
            type="button"
            onClick={handleAddCustomSshNode}
            className="px-2.5 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs text-slate-200 cursor-pointer"
            title="手动添加一个 SSH 计算节点"
          >
            + 新增 SSH 节点
          </button>

          <button
            disabled={testing}
            onClick={testConnection}
            className="px-3 py-1.5 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:brightness-110 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition shadow-lg shadow-cyan-500/20"
          >
            {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Zap className="w-3.5 h-3.5" />}
            <span>{testing ? '探测中...' : '测试并连接服务器'}</span>
          </button>

          <button
            onClick={() => setShowConfig((v) => !v)}
            className={`px-3 py-1.5 rounded-xl border text-xs font-medium transition cursor-pointer flex items-center gap-1.5 ${
              showConfig
                ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                : 'bg-slate-900 border-slate-800 text-slate-300 hover:text-white'
            }`}
          >
            <Settings2 className="w-3.5 h-3.5" />
            <span>配置与凭证</span>
          </button>
        </div>
      </div>

      {statusMsg && (
        <div
          className={`p-2.5 rounded-xl text-xs flex items-center gap-2 ${
            connected
              ? 'bg-emerald-500/10 border border-emerald-500/30 text-emerald-200'
              : 'bg-slate-900 border border-slate-800 text-slate-300'
          }`}
        >
          <AlertCircle className="w-4 h-4 text-cyan-400 shrink-0" />
          <span>{statusMsg}</span>
        </div>
      )}

      {/* Expandable Configuration Drawer */}
      {showConfig && (
        <div className="glass-panel rounded-2xl p-4 space-y-4 border border-cyan-500/30 bg-slate-950/90">
          <div className="flex items-center gap-2 pb-2 border-b border-slate-800 flex-wrap">
            <span className="text-xs font-medium text-slate-400">连接模式:</span>
            <button
              onClick={() => updateActiveServer({ is_wsl: true, host: 'wsl' })}
              className={`px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer transition ${
                activeServer.is_wsl
                  ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-400/40 shadow-sm'
                  : 'bg-slate-900 text-slate-400 border border-slate-800 hover:text-slate-200'
              }`}
            >
              本地 WSL2 原生极速 (免 SSH 服务)
            </button>
            <button
              onClick={() =>
                updateActiveServer({ is_wsl: false, host: activeServer.host === 'wsl' ? '' : activeServer.host })
              }
              className={`px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer transition ${
                !activeServer.is_wsl
                  ? 'bg-sky-500/20 text-sky-300 border border-sky-400/40 shadow-sm'
                  : 'bg-slate-900 text-slate-400 border border-slate-800 hover:text-slate-200'
              }`}
            >
              远程 SSH / 超算集群
            </button>
            {activeServer.is_wsl && (
              <span className="text-[11px] text-emerald-400 ml-auto font-mono bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-500/20">
                ✓ 原生支持 \\wsl$\{activeServer.distro || 'Ubuntu'} 极速文件流
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div>
              <label className="text-[11px] font-semibold text-slate-400 block mb-1">服务器名称 (备注)</label>
              <input
                value={activeServer.name}
                onChange={(e) => updateActiveServer({ name: e.target.value })}
                className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-1.5 text-xs text-slate-200"
                placeholder="校级超算节点 / 本地 WSL2"
              />
            </div>

            <div>
              <label className="text-[11px] font-semibold text-slate-400 block mb-1">
                {activeServer.is_wsl ? 'WSL 分发版名称 (Distro)' : '主机 IP / 域名或 SSH 别名 (Host)'}
              </label>
              <input
                value={activeServer.is_wsl ? activeServer.distro || 'Ubuntu' : activeServer.host}
                onChange={(e) =>
                  activeServer.is_wsl
                    ? updateActiveServer({ distro: e.target.value, host: 'wsl' })
                    : updateActiveServer({ host: e.target.value })
                }
                className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-1.5 text-xs font-mono text-slate-200"
                placeholder={
                  activeServer.is_wsl ? '填写 wsl -l -q 查到的发行版名' : '填写 IP / 域名 或 ~/.ssh/config 别名'
                }
              />
            </div>

            <div>
              <label className="text-[11px] font-semibold text-slate-400 block mb-1">
                {activeServer.is_wsl ? '端口 (WSL 内部免配)' : '端口 (Port)'}
              </label>
              <input
                type="number"
                disabled={activeServer.is_wsl}
                value={activeServer.port}
                onChange={(e) => updateActiveServer({ port: Number(e.target.value) || 22 })}
                className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-1.5 text-xs font-mono text-slate-200 disabled:opacity-40"
                placeholder="22"
              />
            </div>

            <div>
              <label className="text-[11px] font-semibold text-slate-400 block mb-1">用户名 (Username)</label>
              <input
                value={activeServer.username}
                onChange={(e) => updateActiveServer({ username: e.target.value })}
                className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-1.5 text-xs font-mono text-slate-200"
                placeholder="ubuntu 或 calc"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="text-[11px] font-semibold text-slate-400 block mb-1">
                SSH 密码 (留空则使用密钥)
              </label>
              <input
                type="password"
                value={activeServer.password || ''}
                onChange={(e) => updateActiveServer({ password: e.target.value })}
                className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-1.5 text-xs font-mono text-slate-200"
                placeholder="••••••••"
              />
            </div>

            <div>
              <label className="text-[11px] font-semibold text-slate-400 block mb-1">
                私钥文件路径 (SSH Key Path)
              </label>
              <input
                value={activeServer.key_path || ''}
                onChange={(e) => updateActiveServer({ key_path: e.target.value })}
                className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-1.5 text-xs font-mono text-slate-200"
                placeholder="~/.ssh/id_rsa"
              />
            </div>

            <div>
              <label className="text-[11px] font-semibold text-slate-400 block mb-1">
                远程 Multiwfn 路径 (连接时自动探测，可手动切换)
              </label>
              <input
                value={activeServer.remote_multiwfn_path || ''}
                onChange={(e) => updateActiveServer({ remote_multiwfn_path: e.target.value })}
                className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-1.5 text-xs font-mono text-slate-200"
                placeholder="连接时自动检测或手动填写可执行路径"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2 border-t border-slate-800/80">
            <div>
              <label className="text-[11px] font-semibold text-slate-400 block mb-1">
                只读探针超时阈值 (s)
              </label>
              <input
                type="number"
                min={5}
                max={120}
                value={probeTimeoutSecs}
                onChange={(e) => setProbeTimeoutSecs(Math.max(5, Number(e.target.value) || 18))}
                className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-1.5 text-xs font-mono text-slate-200"
              />
            </div>
            <div>
              <label className="text-[11px] font-semibold text-slate-400 block mb-1">
                远程终端指令超时 (s)
              </label>
              <input
                type="number"
                min={10}
                max={1800}
                value={cmdTimeoutSecs}
                onChange={(e) => setCmdTimeoutSecs(Math.max(10, Number(e.target.value) || 60))}
                className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-1.5 text-xs font-mono text-slate-200"
              />
            </div>
            <div>
              <label className="text-[11px] font-semibold text-slate-400 block mb-1">
                远程 Multiwfn 卸载超时 (s，0=无限制)
              </label>
              <input
                type="number"
                min={0}
                value={remoteMwfnTimeoutSecs}
                onChange={(e) => setRemoteMwfnTimeoutSecs(Math.max(0, Math.floor(Number(e.target.value) || 0)))}
                placeholder="0 = 无限制"
                className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-1.5 text-xs font-mono text-slate-200"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              onClick={saveConfiguration}
              className="px-4 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
            >
              <Save className="w-3.5 h-3.5 text-cyan-400" />
              <span>保存配置到本地</span>
            </button>
          </div>
        </div>
      )}

      {/* Proportions & Layout Controls */}
      <div className="flex items-center justify-between flex-wrap gap-2 px-1">
        <div className="flex items-center gap-1.5 text-xs text-slate-400">
          <Terminal className="w-3.5 h-3.5 text-cyan-400" />
          <span>双栏等高自适应 · 支持拖拽分栏宽度、SFTP 列表高度、面板全屏与上下拖拽控制台</span>
        </div>
        <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
          <span>当前目录:</span>
          <span className="font-mono text-cyan-300">{shortenDir(effectiveRemoteDir)}</span>
        </div>
      </div>

      {/* Main Responsive Two-Column Layout with ResizableSplitPane */}
      <ResizableSplitPane
        storageKey="linux_bridge"
        defaultSplit={44}
        leftClassName="lg:self-stretch"
        left={
          <div
            className={`${
              sftpMaximized
                ? 'fixed inset-4 z-[9999] rounded-2xl bg-[#070b12] border border-cyan-500/50 shadow-2xl p-6 flex flex-col gap-3'
                : 'glass-panel rounded-2xl p-4 gap-3 flex flex-col h-full min-h-[460px]'
            }`}
          >
            <div className="flex items-center justify-between flex-wrap gap-2">
              <h3 className="text-xs font-bold text-slate-200 uppercase tracking-wider flex items-center gap-1.5">
                <FolderOpen className="w-3.5 h-3.5 text-cyan-400" />
                <span>远程文件系统 · SFTP 编辑 / 上传 / 拉取</span>
              </h3>

              <div className="flex items-center gap-1">
                <input
                  ref={uploadInputRef}
                  type="file"
                  className="hidden"
                  onChange={handleUploadLocalPicker}
                />
                <button
                  type="button"
                  disabled={!inspection?.file_path || uploadingLocal}
                  onClick={handleUploadCurrentFile}
                  className="px-2 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/40 text-[11px] font-semibold text-emerald-200 disabled:opacity-40 flex items-center gap-1 cursor-pointer transition"
                  title={
                    inspection?.file_path
                      ? `上传当前载入文件 ${inspection.file_name} 到 ${shortenDir(effectiveRemoteDir)}`
                      : '请先在波函数中心载入本地文件'
                  }
                >
                  {uploadingLocal ? <Loader2 className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />}
                  <span>上传当前</span>
                </button>
                <button
                  type="button"
                  disabled={uploadingLocal}
                  onClick={() => uploadInputRef.current?.click()}
                  className="px-2 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-200 disabled:opacity-40 flex items-center gap-1 cursor-pointer transition"
                  title="从本机选择任意文件上传到当前远程目录"
                >
                  <UploadCloud className="w-3 h-3 text-cyan-300" />
                  <span>上传本地…</span>
                </button>
                <button
                  disabled={loadingFiles}
                  onClick={() => refreshRemoteFiles(effectiveRemoteDir)}
                  className="text-[11px] text-cyan-400 hover:text-cyan-300 flex items-center gap-1 cursor-pointer px-1.5"
                >
                  <RefreshCw className={`w-3 h-3 ${loadingFiles ? 'animate-spin' : ''}`} />
                  <span>刷新</span>
                </button>

                <Tooltip content={sftpMaximized ? '还原窗口' : '全屏最大化文件浏览器'}>
                  <button
                    onClick={() => setSftpMaximized(!sftpMaximized)}
                    className="p-1 rounded-lg bg-slate-900 border border-slate-800 hover:border-cyan-500/40 text-slate-400 hover:text-cyan-300 cursor-pointer transition"
                  >
                    {sftpMaximized ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                  </button>
                </Tooltip>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center gap-1.5">
                <button
                  onClick={navUpDir}
                  className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-800 hover:border-slate-700 text-xs text-slate-300 cursor-pointer"
                  title="返回上一级目录"
                >
                  &larr; 上级
                </button>
                <input
                  value={currentRemoteDir}
                  onChange={(e) => setCurrentRemoteDir(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && refreshRemoteFiles(currentRemoteDir)}
                  className="flex-1 bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1 text-xs font-mono text-slate-200"
                  placeholder="~/jobs"
                />
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[11px] text-slate-400">过滤格式:</span>
                {(['*.fchk', '*.gjf', '*.log', '*.sh', '*'] as const).map((pat) => (
                  <button
                    key={pat}
                    onClick={() => {
                      setFilterPattern(pat);
                      refreshRemoteFiles(currentRemoteDir, pat);
                    }}
                    className={`px-2 py-0.5 rounded text-[10px] font-mono cursor-pointer transition ${
                      filterPattern === pat
                        ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-400/50'
                        : 'bg-slate-900 text-slate-400 border border-slate-800 hover:text-slate-200'
                    }`}
                  >
                    {pat}
                  </button>
                ))}
                <span className="text-[10px] text-slate-500 ml-auto hidden sm:inline">
                  点击文件填入远程目标 · 点 ✎ 在线编辑 / 保存
                </span>
              </div>
            </div>

            {fetchNotice && (
              <div className="p-2 rounded-xl bg-cyan-500/10 border border-cyan-500/30 text-[11px] text-cyan-200 break-all">
                {fetchNotice}
              </div>
            )}

            <div
              ref={sftpListRef}
              style={!sftpMaximized && sftpListHeight !== null ? { height: `${sftpListHeight}px` } : undefined}
              className={`w-full overflow-y-auto rounded-xl border border-slate-800 bg-slate-950/60 divide-y divide-slate-800/60 ${
                sftpMaximized
                  ? 'flex-1 min-h-0'
                  : sftpListHeight !== null
                  ? 'flex-none'
                  : 'flex-1 min-h-[160px]'
              }`}
            >
              {remoteFiles.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center p-8 text-center text-xs text-slate-500">
                  <HardDrive className="w-8 h-8 text-slate-700 mb-2" />
                  <p>该目录下暂无匹配文件，或尚未连接到服务器</p>
                  <p className="text-[10px] text-slate-600 mt-1">
                    点击上方「测试并连接服务器」加载文件树，或用「上传当前 / 上传本地…」传输文件
                  </p>
                </div>
              ) : (
                remoteFiles.map((file) => {
                  const editable = !file.is_dir && EDITABLE_EXTS.has(extLower(file.name));
                  const loadable = !file.is_dir && LOADABLE_EXTS.has(extLower(file.name));
                  const selected = remoteTargetFile === file.path;
                  return (
                    <div
                      key={file.path}
                      className={`p-2.5 flex items-center justify-between gap-2 transition group text-xs ${
                        selected ? 'bg-cyan-500/10' : 'hover:bg-slate-900/60'
                      }`}
                    >
                      <div
                        className="flex items-center gap-2 min-w-0 cursor-pointer flex-1"
                        title={file.path}
                        onClick={() => {
                          if (file.is_dir) {
                            refreshRemoteFiles(file.path);
                          } else {
                            setRemoteTargetFile(file.path);
                          }
                        }}
                      >
                        {file.is_dir ? (
                          <Folder className="w-4 h-4 text-amber-400 shrink-0" />
                        ) : file.is_quantum_file ? (
                          <HardDrive className="w-4 h-4 text-cyan-400 shrink-0" />
                        ) : (
                          <FileText className="w-4 h-4 text-slate-500 shrink-0" />
                        )}
                        <div className="min-w-0">
                          <p
                            className={`font-mono truncate transition-colors ${
                              selected ? 'text-cyan-200 font-semibold' : 'text-slate-200 group-hover:text-cyan-300'
                            }`}
                          >
                            {file.name}
                          </p>
                          <p className="text-[10px] text-slate-500 font-mono">
                            {file.is_dir
                              ? '目录'
                              : `${(file.size / 1024 / 1024).toFixed(2)} MB · ${(file.ext || '—').replace('.', '').toUpperCase() || 'FILE'}`}
                          </p>
                        </div>
                      </div>

                      {!file.is_dir && (
                        <div className="flex items-center gap-1 shrink-0">
                          {editable && (
                            <button
                              onClick={() => openRemoteEditor(file.path)}
                              className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] text-slate-200 flex items-center gap-1 cursor-pointer transition"
                              title="在线编辑远程文本文件（.gjf / .sh / .log 等），保存后直接写回服务器"
                            >
                              <Pencil className="w-3 h-3 text-amber-300" />
                              <span>编辑</span>
                            </button>
                          )}
                          <button
                            disabled={fetchingFile === file.path}
                            onClick={() => handleFetchAndLoad(file.path, loadable)}
                            className="px-2 py-1 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/40 text-[11px] font-semibold text-cyan-200 flex items-center gap-1 transition cursor-pointer disabled:opacity-50"
                            title={
                              loadable
                                ? '下载到本地并立即在 WaveCraft 中载入 3D 分子视口'
                                : '下载到本地缓存目录（可在本地编辑器查看）'
                            }
                          >
                            {fetchingFile === file.path ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Download className="w-3 h-3 text-cyan-300" />
                            )}
                            <span>{loadable ? '拉取并载入' : '拉取'}</span>
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {!sftpMaximized && (
              <div
                onMouseDown={startDragSftp}
                onDoubleClick={() => setSftpListHeight(null)}
                className={`w-full h-2.5 flex items-center justify-center cursor-row-resize rounded-md transition select-none group shrink-0 ${
                  isDraggingSftp ? 'bg-cyan-500/40' : 'hover:bg-cyan-500/20'
                }`}
                title="按住上下拖拽自由调节文件列表高度（双击恢复自适应等高填充）"
              >
                <div className="w-12 h-1 rounded-full bg-slate-700 group-hover:bg-cyan-400 transition" />
              </div>
            )}
          </div>
        }
        right={
          <div className="space-y-4">
            {/* Scheduler-Aware Remote Shell Terminal */}
            <div className="glass-panel rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <h3 className="text-xs font-bold text-slate-200 uppercase tracking-wider flex items-center gap-1.5">
                  <Terminal className="w-3.5 h-3.5 text-cyan-400" />
                  <span>
                    远程交互式终端
                    {detectedScheduler === 'slurm'
                      ? ' (Slurm)'
                      : detectedScheduler === 'sge'
                      ? ' (SGE)'
                      : detectedScheduler === 'pbs'
                      ? ' (PBS)'
                      : detectedScheduler === 'none'
                      ? ' (无作业调度器)'
                      : ' (连接后自动识别调度器)'}
                  </span>
                </h3>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {runningCmd && (
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-200 border border-cyan-400/40 flex items-center gap-1">
                      <Loader2 className="w-2.5 h-2.5 animate-spin" />
                      执行中...
                    </span>
                  )}
                  {cmdExitCode !== null && (
                    <span
                      className={`text-[10px] font-mono px-2 py-0.5 rounded-full ${
                        cmdExitCode === 0
                          ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                          : 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                      }`}
                    >
                      退出状态码: {cmdExitCode}
                    </span>
                  )}
                </div>
              </div>

              {/* Scheduler-matched Quick Commands */}
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[11px] text-slate-400">
                  {detectedScheduler === 'slurm'
                    ? 'Slurm 快速指令:'
                    : detectedScheduler === 'sge'
                    ? 'SGE 快速指令:'
                    : detectedScheduler === 'pbs'
                    ? 'PBS 快速指令:'
                    : '通用快速指令:'}
                </span>
                {quickCommands.map((item) => (
                  <button
                    key={item.label}
                    onClick={() => {
                      setShellCmd(item.cmd);
                      runShellCommand(item.cmd);
                    }}
                    className="px-2 py-0.5 rounded-lg bg-slate-900 border border-slate-800 hover:border-cyan-500/40 text-[11px] font-mono text-slate-300 hover:text-cyan-200 transition cursor-pointer"
                    title={item.cmd}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              {connected === true && detectedScheduler === 'unknown' && (
                <p className="text-[11px] text-amber-300/90">
                  尚未识别调度器类型：点击上方「测试并连接服务器」或下方「只读节点探空」会自动探测 Slurm / SGE / PBS。
                </p>
              )}

              {/* Terminal Input (auto-growing & scrollable textarea) */}
              <div className="flex items-end gap-2">
                <div className="flex-1 min-w-0 bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-1.5 flex items-start gap-1.5 focus-within:border-cyan-500/60">
                  <span
                    className="text-cyan-400 font-mono text-[11px] max-w-[38%] truncate shrink-0 select-none pt-0.5"
                    title={promptPrefix()}
                  >
                    {promptPrefix()}
                  </span>
                  <textarea
                    rows={1}
                    value={shellCmd}
                    onChange={(e) => {
                      setShellCmd(e.target.value);
                      setHistoryCursor(null);
                      const el = e.currentTarget;
                      el.style.height = 'auto';
                      el.style.height = `${Math.min(128, Math.max(24, el.scrollHeight))}px`;
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        const cmdToRun = shellCmd;
                        e.currentTarget.style.height = '24px';
                        runShellCommand(cmdToRun);
                      } else if (e.key === 'ArrowUp' && !shellCmd.includes('\n')) {
                        e.preventDefault();
                        if (cmdHistory.length === 0) return;
                        if (historyCursor === null) {
                          historyDraftRef.current = shellCmd;
                          const idx = cmdHistory.length - 1;
                          setHistoryCursor(idx);
                          setShellCmd(cmdHistory[idx]);
                        } else if (historyCursor > 0) {
                          const idx = historyCursor - 1;
                          setHistoryCursor(idx);
                          setShellCmd(cmdHistory[idx]);
                        }
                      } else if (e.key === 'ArrowDown' && !shellCmd.includes('\n')) {
                        e.preventDefault();
                        if (historyCursor === null) return;
                        if (historyCursor < cmdHistory.length - 1) {
                          const idx = historyCursor + 1;
                          setHistoryCursor(idx);
                          setShellCmd(cmdHistory[idx]);
                        } else {
                          setHistoryCursor(null);
                          setShellCmd(historyDraftRef.current);
                        }
                      } else if (e.key === 'l' && e.ctrlKey) {
                        e.preventDefault();
                        setCmdStdout('');
                        setCmdExitCode(null);
                      } else if (e.key === 'c' && e.ctrlKey && runningCmd) {
                        e.preventDefault();
                        setCmdStdout(
                          (prev) =>
                            `${prev ? prev + '\n' : ''}^C [提示] 已记录中断请求；当前远程同步调用仍在执行，若需强制终止可在新终端执行 kill / pkill 对应进程。`
                        );
                      }
                    }}
                    className="flex-1 min-w-0 bg-transparent py-0.5 text-xs font-mono text-slate-100 placeholder-slate-600 focus:outline-none resize-none overflow-y-auto max-h-32 leading-relaxed"
                    placeholder="输入命令，如: ll · cd .. · pwd · Enter 执行 / Shift+Enter 换行 / ↑↓ 历史"
                  />
                </div>
                <button
                  disabled={runningCmd}
                  onClick={() => runShellCommand(shellCmd)}
                  className="px-3.5 py-2 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/40 text-cyan-200 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50 shrink-0"
                >
                  {runningCmd ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                  <span>执行</span>
                </button>
                <button
                  disabled={!runningCmd}
                  onClick={() => {
                    setCmdStdout(
                      (prev) =>
                        `${prev ? prev + '\n' : ''}^C [提示] 已向本地显示层发送中断提示；若远程命令仍在运行，请用新指令 kill/pkill 清理。`
                    );
                  }}
                  className="px-2.5 py-2 rounded-xl bg-slate-900 hover:bg-rose-500/20 border border-slate-700 hover:border-rose-400/50 text-slate-300 hover:text-rose-200 text-xs flex items-center gap-1 cursor-pointer disabled:opacity-30 shrink-0"
                  title="中断当前等待（远程 SSH 同步命令可能仍在执行）"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>中断</span>
                </button>
              </div>

              <div className="flex items-center gap-2 text-[10px] text-slate-500 flex-wrap">
                <span className="flex items-center gap-1">
                  <ArrowUp className="w-3 h-3" /> ↑ / ↓ 浏览历史命令
                </span>
                <span>·</span>
                <span>支持内置 cd / pwd / history / clear（Ctrl+L 清屏）</span>
                <span>·</span>
                <span>已自动加载 ~/.bashrc 与 ll / la / l 别名</span>
              </div>

              <ExpandableConsole
                title="交互终端会话流"
                content={cmdStdout}
                placeholder={`${promptPrefix()}# 在此输入命令并与远程 Shell 会话式交互；支持 cd 切换 cwd、↑↓ 历史、Ctrl+L 清屏、Ctrl+C 中断提示...`}
                initialHeight={240}
                onClear={() => {
                  setCmdStdout('');
                  setCmdExitCode(null);
                }}
              />
            </div>

            {/* Remote Multiwfn Execution Engine */}
            <div className="glass-panel rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <h3 className="text-xs font-bold text-slate-200 uppercase tracking-wider flex items-center gap-1.5">
                  <Cpu className="w-3.5 h-3.5 text-blue-400" />
                  <span>远程 Multiwfn 算力卸载引擎 (远程内核可选 · 输出自动回传)</span>
                </h3>
                <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
                  <span className="text-slate-400">远程计算内核:</span>
                  <select
                    value={effectiveKernel}
                    onChange={(e) => updateActiveServer({ remote_multiwfn_path: e.target.value })}
                    className="bg-slate-950 border border-emerald-500/40 rounded-lg px-2 py-1 text-[11px] font-mono text-emerald-200 max-w-[260px]"
                    title="选择或查看远程 Multiwfn 可执行内核（连接/探测后自动填充）"
                  >
                    {kernelOptions.length > 0 && (
                      <optgroup label={`已探测/已配置 (${kernelOptions.length})`}>
                        {kernelOptions.map((p) => (
                          <option key={p} value={p}>
                            {p}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    <optgroup label="PATH 回退命令">
                      <option value="Multiwfn_noGUI">Multiwfn_noGUI (PATH 查找)</option>
                      <option value="Multiwfn">Multiwfn (PATH 查找)</option>
                    </optgroup>
                  </select>
                  <input
                    value={activeServer.remote_multiwfn_path || ''}
                    onChange={(e) => updateActiveServer({ remote_multiwfn_path: e.target.value })}
                    placeholder="或手动填写绝对路径"
                    className="w-44 bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 text-[11px] font-mono text-cyan-200"
                    title="当前使用的远程 Multiwfn 可执行文件路径，支持直接编辑或点击右侧重新探测"
                  />
                  <button
                    type="button"
                    disabled={testing}
                    onClick={testConnection}
                    className="px-2 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 hover:text-sky-200 cursor-pointer transition"
                    title="重新探测远程服务器上的 Multiwfn / Multiwfn_noGUI 路径"
                  >
                    {testing ? '探测中...' : '探测内核'}
                  </button>
                </div>
              </div>

              {/* Remote kernel status notice */}
              {testing ? (
                <div className="text-[11px] px-2.5 py-1.5 rounded-lg bg-sky-500/10 border border-sky-400/30 text-sky-200 flex items-center gap-1.5">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  正在扫描远程服务器上的 Multiwfn_noGUI / Multiwfn 与作业调度器...
                </div>
              ) : detectedMultiwfnPaths.length > 0 ? (
                <div className="text-[11px] px-2.5 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-200 flex items-center gap-1.5 flex-wrap">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    已探测到 {detectedMultiwfnPaths.length} 个远程 Multiwfn 内核，可在下拉框切换；当前远程执行将调用：
                  </span>
                  <code className="font-mono text-emerald-100 bg-slate-950/60 px-1.5 py-0.5 rounded">
                    {effectiveKernel}
                  </code>
                  {!connected && <span className="text-amber-300">（尚未连接，执行前请先「测试并连接服务器」）</span>}
                </div>
              ) : connected ? (
                <div className="text-[11px] px-2.5 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-200 flex items-start gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>
                    未在远程 PATH 或常见目录发现 Multiwfn_noGUI / Multiwfn。当前会回退调用
                    <code className="font-mono mx-1">{effectiveKernel}</code>
                    ，如提示 command not found：请点击「探测内核」重扫，或在左侧 SFTP 上传 Multiwfn 可执行文件后在此填写其绝对路径（例如
                    <code className="font-mono mx-1">~/Multiwfn_3.8_dev_bin_Linux_noGUI/Multiwfn_noGUI</code>）。
                  </span>
                </div>
              ) : (
                <div className="text-[11px] px-2.5 py-1.5 rounded-lg bg-slate-900/70 border border-slate-700/70 text-slate-300 flex items-start gap-1.5">
                  <Info className="w-3.5 h-3.5 shrink-0 mt-0.5 text-cyan-300" />
                  <span>
                    尚未连接服务器：点击右上「测试并连接服务器」（或此处「探测内核」）会自动探测远程 Multiwfn
                    可执行路径并填入上方下拉框；也可以手动填写绝对路径。远程 Multiwfn 与本地 WaveCraft
                    使用同一个内核程序，计算完成后会自动把新生成的波函数/输出文件拉回本地用于 3D 与图表可视化。
                  </span>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-start">
                <div className="md:col-span-5 space-y-2">
                  <div>
                    <label className="text-[11px] font-semibold text-slate-400 block mb-1">
                      远程目标文件 (在左侧点击或手动填入)
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        value={remoteTargetFile}
                        onChange={(e) => setRemoteTargetFile(e.target.value)}
                        className="flex-1 min-w-0 bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs font-mono text-slate-200"
                        placeholder="点击左侧文件名自动填入，或输入远端波函数路径"
                      />
                      <button
                        type="button"
                        disabled={!inspection?.file_path || uploadingLocal}
                        onClick={handleQuickUploadAndTarget}
                        className="px-2 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/40 text-[11px] text-emerald-200 disabled:opacity-40 flex items-center gap-1 cursor-pointer shrink-0"
                        title="将当前载入的本地波函数上传到远程当前目录，并自动填入为下方目标文件"
                      >
                        <Upload className="w-3 h-3" />
                        <span>上传当前</span>
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="text-[11px] font-semibold text-slate-400 block mb-1">
                      Multiwfn 输入命令序列 (每行一条；执行内核: {effectiveKernel})
                    </label>
                    <textarea
                      rows={4}
                      value={remoteCommands}
                      onChange={(e) => setRemoteCommands(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2 text-xs font-mono text-cyan-300 focus:outline-none focus:border-blue-500/60"
                      placeholder="0&#10;1&#10;q"
                    />
                  </div>

                  <button
                    disabled={runningMultiwfn || !remoteTargetFile.trim()}
                    onClick={runRemoteMultiwfn}
                    className="w-full py-2 rounded-xl bg-gradient-to-r from-blue-500 to-indigo-600 text-white font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 transition shadow-lg shadow-blue-500/20"
                  >
                    {runningMultiwfn ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Play className="w-3.5 h-3.5" />
                    )}
                    <span>在远程节点执行 Multiwfn 并回传新文件</span>
                  </button>
                  <p className="text-[10px] text-slate-500 leading-snug">
                    提示：常用输出如 cube / fchk 会写入当前远程目录 {shortenDir(effectiveRemoteDir)}；执行结束后自动探测新增文件，并自动拉取第一个可载入的波函数文件到本地 WaveCraft。
                  </p>
                </div>

                <div className="md:col-span-7 min-w-0">
                  <ExpandableConsole
                    title="远程 Multiwfn 标准输出流"
                    content={multiwfnStdout}
                    placeholder="远程 Multiwfn 执行输出将实时显示于此；退出码也会在完成后显示..."
                    initialHeight={248}
                    onClear={() => {
                      setMultiwfnStdout('');
                      setMultiwfnExitCode(null);
                    }}
                    headerBadge={
                      multiwfnExitCode !== null ? (
                        <span
                          className={`text-[10px] font-mono px-1.5 py-0.5 rounded-full ${
                            multiwfnExitCode === 0
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                              : 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                          }`}
                        >
                          exit {multiwfnExitCode}
                        </span>
                      ) : undefined
                    }
                  />
                </div>
              </div>

              {/* Newly created remote outputs with one-click pull-back */}
              {multiwfnCreatedFiles.length > 0 && (
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-2.5 space-y-1.5">
                  <div className="text-[11px] font-semibold text-emerald-200 flex items-center justify-between gap-2 flex-wrap">
                    <span className="flex items-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      远程 Multiwfn 新生成 {multiwfnCreatedFiles.length} 个文件（可一键拉回本地可视化）
                    </span>
                    <span className="text-[10px] font-mono text-slate-400">
                      目录: {shortenDir(effectiveRemoteDir)}
                    </span>
                  </div>
                  <div className="space-y-1">
                    {multiwfnCreatedFiles.map((f) => {
                      const loadable = LOADABLE_EXTS.has(extLower(f.name));
                      return (
                        <div
                          key={f.path}
                          className="flex items-center justify-between gap-2 flex-wrap text-[11px] font-mono bg-slate-950/50 border border-slate-800/80 rounded-lg px-2 py-1"
                        >
                          <span className="text-slate-200 truncate" title={f.path}>
                            {f.name}{' '}
                            <span className="text-slate-500">
                              ({f.size > 1024 * 1024 ? `${(f.size / 1024 / 1024).toFixed(2)} MB` : `${(f.size / 1024).toFixed(1)} KB`})
                            </span>
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => setRemoteTargetFile(f.path)}
                              className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 hover:text-cyan-200 cursor-pointer"
                              title="将该文件设为下一次远程 Multiwfn 的输入文件"
                            >
                              设为输入
                            </button>
                            {loadable && (
                              <button
                                type="button"
                                disabled={fetchingFile === f.path}
                                onClick={() => handleFetchAndLoad(f.path, true)}
                                className="px-2 py-0.5 rounded bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/40 text-cyan-200 disabled:opacity-50 flex items-center gap-1 cursor-pointer"
                              >
                                {fetchingFile === f.path ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <Download className="w-3 h-3" />
                                )}
                                <span>拉取并可视化</span>
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={fetchingFile === f.path}
                              onClick={() => handleFetchAndLoad(f.path, false)}
                              className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 disabled:opacity-50 cursor-pointer"
                            >
                              仅拉取
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        }
      />
      {/* HPC Copilot Integration Panel: Zero-Hardcoding External Profiles, Read-Only Probe & Guardrailed Job Generator */}
      <div className="glass-panel rounded-2xl p-4 border border-emerald-500/25 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
          <div className="flex items-center gap-2">
            <Server className="w-4 h-4 text-emerald-400" />
            <span className="text-xs font-bold text-slate-100">
              超算集群只读探针与安全作业脚本引擎 (自动发现 ~/.ssh/config · 100% 只读探空 · 安全护栏 · 输入类型校验)
            </span>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {hpcProfiles.length > 0 ? (
              <select
                value={selectedHpcId}
                onChange={(e) => setSelectedHpcId(e.target.value)}
                className="bg-slate-900 border border-emerald-500/40 rounded-lg px-2 py-1 text-xs text-emerald-200 font-mono"
              >
                {hpcProfiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.transport} / {p.scheduler})
                  </option>
                ))}
              </select>
            ) : (
              <span className="text-[11px] text-slate-400">
                未检测到 SSH 别名或外部 Profile（将对上方手动配置的节点执行只读探测）
              </span>
            )}
            <button
              disabled={probingHpc || activeHpcProfile?.transport === 'web-cdp'}
              onClick={handleHpcReadonlyProbe}
              title={
                activeHpcProfile?.transport === 'web-cdp'
                  ? '该配置为纯 Web 门户集群 (web-cdp)，无法直连 22 端口 SSH；请切换为 SSH 集群或在右侧生成作业脚本'
                  : '100% 只读探测集群节点空闲与个人作业队列（不修改任何文件或任务）'
              }
              className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {probingHpc ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              <span>{activeHpcProfile?.transport === 'web-cdp' ? 'Web 门户无直连 SSH' : '100% 只读节点探空'}</span>
            </button>
          </div>
        </div>

        {activeHpcProfile && (
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-300 font-mono">
              通道: {activeHpcProfile.transport}
            </span>
            <span className="px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-300 font-mono">
              调度器: {activeHpcProfile.scheduler}
            </span>
            {detectedScheduler !== 'unknown' && (
              <span className="px-2 py-0.5 rounded bg-sky-500/15 border border-sky-400/40 text-sky-200 font-mono">
                已探测: {detectedScheduler === 'none' ? '无作业调度器' : detectedScheduler.toUpperCase()}
              </span>
            )}
            {activeHpcProfile.max_cpus_safe && (
              <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-amber-200 font-mono">
                安全核数上限: {activeHpcProfile.max_cpus_safe}
              </span>
            )}
            {activeHpcProfile.max_mem_gb_safe && (
              <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-amber-200 font-mono">
                安全内存上限: {activeHpcProfile.max_mem_gb_safe} GB
              </span>
            )}
            {activeHpcProfile.exclude_nodes && (
              <span className="px-2 py-0.5 rounded bg-rose-500/15 border border-rose-500/40 text-rose-200 font-mono">
                排除节点: {activeHpcProfile.exclude_nodes}
              </span>
            )}
            {activeHpcProfile.transport === 'web-cdp' && (
              <span className="text-cyan-300">
                提示: 仅支持浏览器 Web 门户的超算集群（KKVIEW/Open OnDemand），可直接复制右侧生成的安全脚本粘贴至网页终端提交。
              </span>
            )}
          </div>
        )}

        <ResizableSplitPane
          storageKey="hpc_probe_and_script"
          defaultSplit={46}
          showPresets={false}
          left={
            <ExpandableConsole
              title="只读集群探针输出 (自动识别 Slurm / SGE / PBS 节点与队列)"
              content={hpcProbeOut}
              placeholder="点击右上角「100% 只读节点探空」即可无副作用探测节点空位、个人作业队列与可用量化软件..."
              initialHeight={300}
              onClear={() => setHpcProbeOut('')}
            />
          }
          right={
            <ResizablePanel
              storageKey="hpc_job_script_preview"
              defaultHeight={390}
              minHeight={240}
              header={
                <div className="flex flex-wrap items-center justify-between gap-2 w-full">
                  <span className="text-xs font-semibold text-cyan-300">
                    安全护栏作业脚本预览 (零写盘 · 阈值可改 · 输入类型自动校验)
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <select
                      value={jobSoftware}
                      onChange={(e) => setJobSoftware(e.target.value as JobSoftware)}
                      className="bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 text-slate-200"
                    >
                      <option value="gaussian">Gaussian 16</option>
                      <option value="multiwfn">Multiwfn_noGUI</option>
                      <option value="orca">ORCA</option>
                      <option value="gromacs">GROMACS</option>
                    </select>
                    <select
                      value={jobSchedulerOverride}
                      onChange={(e) => setJobSchedulerOverride(e.target.value as any)}
                      className="bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 text-slate-200 font-mono"
                      title="调度器类型 (连接/探针自动识别，可手动覆盖)"
                    >
                      <option value="auto">
                        调度器: 自动 (
                        {detectedScheduler === 'slurm' || detectedScheduler === 'sge' || detectedScheduler === 'pbs'
                          ? detectedScheduler.toUpperCase()
                          : '探测后识别'}
                        )
                      </option>
                      <option value="slurm">Slurm</option>
                      <option value="sge">SGE</option>
                      <option value="pbs">PBS</option>
                    </select>
                    <input
                      type="number"
                      min={1}
                      max={512}
                      value={jobCpus}
                      onChange={(e) => setJobCpus(Number(e.target.value) || 8)}
                      className="w-14 bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 text-slate-200 font-mono"
                      title="请求 CPU 核数"
                    />
                    <span className="text-[10px] text-slate-400">核</span>
                    <input
                      type="number"
                      min={1}
                      max={2048}
                      value={jobMemGb}
                      onChange={(e) => setJobMemGb(Number(e.target.value) || 16)}
                      className="w-14 bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 text-slate-200 font-mono"
                      title="请求内存 GB"
                    />
                    <span className="text-[10px] text-slate-400">GB</span>
                    <button
                      onClick={handleGenerateHpcScript}
                      className="px-2.5 py-0.5 rounded bg-cyan-600 hover:bg-cyan-500 text-white font-semibold cursor-pointer"
                    >
                      生成脚本
                    </button>
                    <button
                      type="button"
                      disabled={!jobScriptPreview}
                      onClick={() => {
                        if (!jobScriptPreview) return;
                        navigator.clipboard.writeText(jobScriptPreview);
                        setCopiedScript(true);
                        setTimeout(() => setCopiedScript(false), 1800);
                      }}
                      className="px-2.5 py-0.5 rounded bg-emerald-600/80 hover:bg-emerald-500 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer transition"
                      title="直接复制生成的安全作业脚本"
                    >
                      {copiedScript ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedScript ? '已复制' : '复制脚本'}</span>
                    </button>
                  </div>
                </div>
              }
              bodyClassName="p-3 flex flex-col gap-2"
            >
              {/* Loaded file -> job input mapping + editable input filename */}
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] shrink-0">
                <span className="text-slate-400">当前载入文件:</span>
                <span
                  className="font-mono text-slate-200 bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 max-w-[180px] truncate"
                  title={inspection?.file_path || '未载入'}
                >
                  {inspection ? inspection.file_name : '(未载入)'}
                </span>
                <span className="text-slate-500">→</span>
                <span className="text-slate-400">作业输入文件:</span>
                <input
                  value={jobInputFile}
                  onChange={(e) => setJobInputFile(e.target.value)}
                  placeholder={
                    jobSoftware === 'multiwfn'
                      ? 'job.fchk'
                      : jobSoftware === 'orca'
                      ? 'job.inp'
                      : jobSoftware === 'gromacs'
                      ? 'job.tpr'
                      : 'job.gjf'
                  }
                  className={`w-52 bg-slate-900 border rounded px-2 py-0.5 font-mono focus:outline-none ${
                    jobInputCompatible
                      ? 'border-slate-700 text-slate-100 focus:border-cyan-500/60'
                      : 'border-rose-500/60 text-rose-200 focus:border-rose-400'
                  }`}
                  title="作业脚本实际传入计算软件的输入文件名（可手动修改为远端已有文件名）"
                />
                <span
                  className={`px-1.5 py-0.5 rounded border font-mono text-[10px] ${
                    jobInputCompatible
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                      : 'bg-rose-500/10 border-rose-500/40 text-rose-300'
                  }`}
                >
                  {jobInputCompatible ? '✓ 类型匹配' : '✗ 类型不匹配'}
                </span>
                <button
                  type="button"
                  disabled={uploadingJobInput || !inspection?.file_path}
                  onClick={handleUploadJobInput}
                  className="px-2 py-0.5 rounded bg-emerald-600/80 hover:bg-emerald-500 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer transition"
                  title="把作业输入文件上传到远程当前目录（Gaussian 已生成 .gjf 时上传生成的文本，否则上传当前载入文件并重命名为上面的文件名）"
                >
                  {uploadingJobInput ? <Loader2 className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />}
                  <span>上传输入文件到远程</span>
                </button>
              </div>

              {/* Input type mismatch alert + Gaussian .gjf generator */}
              {!jobInputCompatible && (
                <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-2.5 space-y-2 shrink-0">
                  <div className="text-[11px] text-amber-200 flex items-start gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-300 shrink-0 mt-0.5" />
                    <span className="leading-relaxed">
                      <b>输入文件类型不匹配：</b>
                      {jobSoftware === 'gaussian'
                        ? 'Gaussian 16'
                        : jobSoftware === 'orca'
                        ? 'ORCA'
                        : jobSoftware === 'multiwfn'
                        ? 'Multiwfn'
                        : 'GROMACS'}{' '}
                      需要 {jobInputRule(jobSoftware)}，但当前作业输入文件为{' '}
                      <code className="font-mono text-rose-200">{jobInputFile || '(空)'}</code>
                      {inspection ? `（来自当前载入的 ${inspection.file_name}）` : '（尚未载入本地文件）'}。
                      {jobSoftware === 'gaussian' &&
                        ' .fchk/.log 等波函数或日志文件不能直接作为 g16 输入，请先由当前分子结构生成 .gjf 输入文件，或手动改成远端已有 .gjf 文件名。'}
                      {jobSoftware === 'multiwfn' &&
                        ' 请改填远程已有的 .fchk/.wfn/.wfx 等波函数文件名，或先上传当前波函数文件。'}
                    </span>
                  </div>

                  {jobSoftware === 'gaussian' && (
                    <div className="grid grid-cols-1 md:grid-cols-12 gap-1.5 items-center text-[11px]">
                      <input
                        value={gjfRoute}
                        onChange={(e) => setGjfRoute(e.target.value)}
                        placeholder="#p B3LYP/6-31G(d) opt freq"
                        className="md:col-span-6 bg-slate-950 border border-slate-700 rounded px-2 py-1 font-mono text-slate-100"
                        title="Gaussian 路由卡（默认仅作示例，可自由改为实际泛函/基组/任务关键词）"
                      />
                      <input
                        value={gjfCharge}
                        onChange={(e) => setGjfCharge(e.target.value)}
                        className="md:col-span-1 bg-slate-950 border border-slate-700 rounded px-2 py-1 font-mono text-slate-100"
                        title="分子总电荷（默认来自当前波函数摘要，可手动修改）"
                      />
                      <input
                        value={gjfMultiplicity}
                        onChange={(e) => setGjfMultiplicity(e.target.value)}
                        className="md:col-span-1 bg-slate-950 border border-slate-700 rounded px-2 py-1 font-mono text-slate-100"
                        title="自旋多重度（默认来自当前波函数摘要，可手动修改）"
                      />
                      <button
                        type="button"
                        disabled={!inspection?.atoms?.length}
                        onClick={handleGenerateGjf}
                        className="md:col-span-4 px-2 py-1 rounded bg-cyan-600 hover:bg-cyan-500 disabled:opacity-40 text-white font-semibold inline-flex items-center justify-center gap-1 cursor-pointer transition"
                        title="用当前载入分子的三维坐标生成合法的 Gaussian 16 .gjf 输入文本供上传/脚本使用"
                      >
                        <FileText className="w-3 h-3" />
                        <span>由当前分子结构生成 .gjf</span>
                      </button>
                    </div>
                  )}
                  {jobSoftware === 'gaussian' && !inspection?.atoms?.length && (
                    <p className="text-[10px] text-amber-200/80">
                      当前未载入分子坐标：请先在「波函数中心」打开一个 .fchk / .log / .xyz 文件，再点击生成 .gjf。
                    </p>
                  )}
                  {jobSoftware !== 'gaussian' && (
                    <p className="text-[10px] text-amber-200/80">
                      可将上方「作业输入文件」改为 {jobInputRule(jobSoftware)} 中的文件名（例如 {jobSoftware === 'multiwfn' ? 'job.fchk' : jobSoftware === 'orca' ? 'job.inp' : 'job.tpr'}），并点击「上传输入文件到远程」传至当前远端目录。
                    </p>
                  )}
                </div>
              )}

              {generatedGjf && (
                <div className="rounded-xl border border-cyan-500/30 bg-slate-950/60 p-2 space-y-1 shrink-0">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-cyan-200 font-semibold flex items-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                      已生成 Gaussian 输入（{jobInputFile}，共 {inspection?.atoms?.length || 0} 个原子坐标）
                    </span>
                    <span className="text-[10px] text-slate-500">
                      点击上方「上传输入文件到远程」可写入远程当前目录，再生成脚本提交
                    </span>
                  </div>
                  <pre className="max-h-28 overflow-auto text-[10px] font-mono text-slate-300 bg-slate-950 border border-slate-800 rounded p-2 whitespace-pre-wrap select-text">
                    {generatedGjf}
                  </pre>
                </div>
              )}

              {inputUploadNotice && (
                <div
                  className={`text-[11px] px-2 py-1 rounded border shrink-0 ${
                    inputUploadNotice.startsWith('✅')
                      ? 'text-emerald-200 bg-emerald-500/10 border-emerald-500/30'
                      : inputUploadNotice.includes('失败')
                      ? 'text-rose-200 bg-rose-500/10 border-rose-500/30'
                      : 'text-cyan-200 bg-cyan-500/10 border-cyan-500/30'
                  }`}
                >
                  {inputUploadNotice}
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[11px] font-mono shrink-0">
                <input
                  value={jobPartition}
                  onChange={(e) => setJobPartition(e.target.value)}
                  placeholder="队列/分区 (如 all.q)"
                  className="bg-slate-900 border border-slate-700 rounded px-2 py-0.5 text-slate-200"
                  title="目标队列或分区 (可手动填写/修改)"
                />
                <input
                  value={jobScratchRoot}
                  onChange={(e) => setJobScratchRoot(e.target.value)}
                  placeholder="暂存路径 (/tmp)"
                  className="bg-slate-900 border border-slate-700 rounded px-2 py-0.5 text-slate-200"
                  title="计算节点高速暂存根目录 (默认 /tmp)"
                />
                <input
                  value={jobExcludeNodes}
                  onChange={(e) => setJobExcludeNodes(e.target.value)}
                  placeholder="排除节点 (可选)"
                  className="bg-slate-900 border border-slate-700 rounded px-2 py-0.5 text-slate-200"
                  title="需要排除的节点名列表"
                />
                <input
                  value={jobMaxCpusSafe}
                  onChange={(e) => setJobMaxCpusSafe(e.target.value)}
                  placeholder="安全核上限 (可选)"
                  className="bg-slate-900 border border-slate-700 rounded px-2 py-0.5 text-slate-200"
                  title="MAX_CPUS_SAFE 上限，超出自动钳制；留空则不限"
                />
                <input
                  value={jobMaxMemSafe}
                  onChange={(e) => setJobMaxMemSafe(e.target.value)}
                  placeholder="安全内存上限 GB (可选)"
                  className="bg-slate-900 border border-slate-700 rounded px-2 py-0.5 text-slate-200"
                  title="MAX_MEM_GB_SAFE 上限，超出自动钳制；留空则不限"
                />
                <input
                  type="number"
                  min={0.3}
                  max={0.95}
                  step={0.02}
                  value={jobG16MemRatio}
                  onChange={(e) => setJobG16MemRatio(Number(e.target.value) || 0.82)}
                  className="bg-slate-900 border border-slate-700 rounded px-2 py-0.5 text-slate-200"
                  title="Gaussian %mem 占物理内存安全比例 (默认 0.82)"
                />
                <input
                  value={jobKmpStacksize}
                  onChange={(e) => setJobKmpStacksize(e.target.value)}
                  placeholder="KMP_STACKSIZE"
                  className="bg-slate-900 border border-slate-700 rounded px-2 py-0.5 text-slate-200"
                  title="Multiwfn/OpenMP 线程栈大小 (默认 200000000)"
                />
                <div
                  className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-slate-400 truncate"
                  title={`远程 Multiwfn 内核: ${effectiveKernel}`}
                >
                  内核: {baseName(effectiveKernel)}
                </div>
              </div>

              {jobWarnings.length > 0 && (
                <div className="text-[11px] text-amber-200 bg-amber-500/10 border border-amber-500/40 rounded px-2.5 py-1.5 shrink-0 space-y-1">
                  <div className="flex items-center gap-1.5 font-semibold text-amber-300">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    <span>脚本生成警告 ({jobWarnings.length})</span>
                  </div>
                  {jobWarnings.map((w, i) => (
                    <div key={i} className="leading-snug pl-5">
                      • {w}
                    </div>
                  ))}
                </div>
              )}

              <pre className="flex-1 min-h-0 text-[11px] font-mono text-slate-300 bg-slate-950 border border-slate-800 rounded-lg p-2.5 overflow-auto whitespace-pre-wrap select-text">
                {jobScriptPreview ||
                  '# 点击「生成脚本」按 Profile 安全红线自动生成带 /tmp 暂存与 trap 回收的作业脚本...\n# 脚本中的输入文件名取自上方「作业输入文件」，若类型不匹配会在此前给出警告。'}
              </pre>
            </ResizablePanel>
          }
        />
      </div>

      {/* Remote SFTP Text Editor Modal */}
      {editorPath !== null && (
        <div className="fixed inset-0 z-[9998] bg-black/65 backdrop-blur-sm flex items-center justify-center p-3 md:p-6">
          <div className="w-full h-full max-w-[1600px] glass-panel rounded-2xl border border-cyan-500/50 shadow-2xl flex flex-col overflow-hidden">
            <div className="shrink-0 px-4 py-2.5 border-b border-slate-800 flex items-center justify-between gap-2 flex-wrap bg-slate-950/50">
              <div className="flex items-center gap-2 min-w-0">
                <Pencil className="w-4 h-4 text-amber-300 shrink-0" />
                <span className="text-xs font-bold text-slate-100">远程 SFTP 在线编辑器</span>
                <code
                  className="text-[11px] font-mono text-cyan-200 bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 truncate max-w-[46vw]"
                  title={editorPath}
                >
                  {editorPath}
                </code>
                {editorDirty && (
                  <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-400/40 text-[10px] text-amber-200 font-mono">
                    未保存修改
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={editorLoading || editorSaving}
                  onClick={() => navigator.clipboard.writeText(editorContent)}
                  className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 hover:border-slate-500 text-xs text-slate-200 flex items-center gap-1 cursor-pointer disabled:opacity-40"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>复制</span>
                </button>
                <button
                  type="button"
                  disabled={editorLoading || editorSaving || !editorDirty}
                  onClick={saveRemoteEditor}
                  className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer transition"
                  title="写回远程服务器 (Ctrl+S)"
                >
                  {editorSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                  <span>{editorSaving ? '保存中...' : '保存到远程'}</span>
                </button>
                <button
                  type="button"
                  onClick={closeRemoteEditor}
                  className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 hover:border-rose-400/60 text-xs text-slate-200 hover:text-rose-200 flex items-center gap-1 cursor-pointer transition"
                  title="关闭 (Esc)"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>关闭</span>
                </button>
              </div>
            </div>
            <div className="flex-1 min-h-0 flex flex-col p-3 gap-2">
              {editorError && (
                <div className="shrink-0 text-[11px] px-2.5 py-1.5 rounded-lg bg-rose-500/10 border border-rose-500/40 text-rose-200 flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{editorError}</span>
                </div>
              )}
              {editorLoading ? (
                <div className="flex-1 flex items-center justify-center text-xs text-slate-400 gap-2">
                  <Loader2 className="w-4 h-4 animate-spin text-cyan-400" />
                  正在从远程读取 {baseName(editorPath)} ...
                </div>
              ) : (
                <textarea
                  autoFocus
                  spellCheck={false}
                  value={editorContent}
                  onChange={(e) => setEditorContent(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                      e.preventDefault();
                      if (editorDirty && !editorSaving) saveRemoteEditor();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      closeRemoteEditor();
                    }
                  }}
                  className="flex-1 min-h-0 w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs font-mono leading-relaxed text-slate-100 focus:outline-none focus:border-cyan-500/60 resize-none"
                  placeholder="远程文件内容..."
                />
              )}
              <div className="shrink-0 flex items-center justify-between text-[10px] text-slate-500 flex-wrap gap-1">
                <span>支持直接编辑 .gjf / .sh / .log / .inp / .txt 等文本文件；Ctrl+S 保存到远程，Esc 关闭。</span>
                <span className="font-mono">
                  {editorContent.length} 字符 · {editorContent.split(/\r?\n/).length} 行
                </span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
