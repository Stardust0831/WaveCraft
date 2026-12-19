import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  Bot,
  Brain,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  Download,
  Eye,
  FileText,
  FolderCheck,
  Image as ImageIcon,
  Layers,
  Loader2,
  Maximize2,
  Minimize2,
  Play,
  RefreshCw,
  Send,
  Settings2,
  ShieldAlert,
  Sliders,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
  User,
  X,
  Zap,
} from 'lucide-react';
import { api } from '../api/client';
import { Tooltip } from '../components/Tooltip';
import { ResizablePanel } from '../components/ResizablePanel';
import { MarkdownViewer } from '../components/MarkdownViewer';
import { ExportReportModal } from '../components/ExportReportModal';
import type { CliBridgeTestResult, MoleculeInspection } from '../types/quantum';

interface CliSetupGuide {
  title: string;
  summary: string;
  commands: string[];
  notes: string[];
  warning?: string;
}

const CLI_SETUP_GUIDES: Record<string, CliSetupGuide> = {
  codex: {
    title: 'OpenAI Codex CLI 配置步骤',
    summary: '复用已登录的 ChatGPT/Codex 官方 CLI，非交互执行研究提示词。',
    commands: [
      'npm install -g @openai/codex',
      'codex login',
      'codex exec --skip-git-repo-check "Reply OK only"',
    ],
    notes: [
      '先在本机终端完成 codex login，并确认上面的 exec 命令可以正常返回。',
      'WaveCraft 以参数数组直接启动 codex，不经过 cmd.exe /C；为非交互模式自动附加 --skip-git-repo-check。',
      '若安装/升级后新开终端可用但这里仍提示未找到，请重启 WaveCraft 刷新 PATH。',
    ],
  },
  claude: {
    title: 'Anthropic Claude Code CLI 配置步骤',
    summary: '复用本机已登录的 Claude Code CLI（Pro/Max 订阅或 API Key）。',
    commands: [
      'npm install -g @anthropic-ai/claude-code',
      'claude',
      'claude -p "Reply OK only"',
    ],
    notes: [
      '首次运行 claude 完成官方账号登录（也可设置 ANTHROPIC_API_KEY）。',
      '确认 claude -p "ping" 在终端可正常输出后，再回到 WaveCraft 点击「测试桥接」。',
      '如遇登录态失效，重新执行 claude 完成认证。',
    ],
  },
  gemini: {
    title: 'Google Gemini CLI 配置步骤',
    summary: '官方 Gemini CLI 在本机以非交互 -p 模式调用。',
    commands: [
      'npm install -g @google/gemini-cli',
      'gemini',
      'gemini -p "Reply OK only"',
    ],
    notes: [
      'WaveCraft 已自动注入 GEMINI_CLI_TRUST_WORKSPACE=true，避免非交互模式因目录未信任直接退出（exit 55）。',
      '企业版 Gemini Code Assist 账号需设置 GOOGLE_CLOUD_PROJECT 或 GOOGLE_CLOUD_PROJECT_ID 并完成企业登录。',
      '个人 Google 账号已无法继续使用每题免 Key OAuth 通道（见下方提示），建议优先改用 Codex / Claude / Ollama / Prompt 接力。',
    ],
    warning:
      'Google 已停止 Gemini CLI 对个人 Google 账号（Gemini Code Assist for individuals）的免 Key OAuth 通道，CLI 会提示 “This client is no longer supported for Gemini Code Assist for individuals… migrate to the Antigravity” 并以非零码退出。这不是 WaveCraft 配置错误：请改用 OpenAI Codex CLI、Claude Code CLI、本地 Ollama、OpenAI 兼容 API 或 Prompt 接力。',
  },
  local_browser_gemini: {
    title: 'local-browser-mcp 桥接配置步骤',
    summary: '通过本地浏览器 MCP 复用已登录的网页版 Gemini。',
    commands: [
      'npm install -g local-browser-mcp',
      '# 确保本机 Chrome / Edge 已登录 Gemini 网页版并允许 CDP 调试',
    ],
    notes: [
      '首次使用请先在系统终端按项目说明完成浏览器授权与登录。',
      '若子进程占用输出管道，桥接在 CLI 退出后有短暂等待保护；超时或取消时会终止整个进程树。',
      '若持续失败，可改用更稳定的 Codex / Ollama / Prompt 接力模式。',
    ],
  },
};

interface AiAgentWorkspaceProps {
  inspection: MoleculeInspection | null;
}

interface ModelItem {
  id: string;
  display_name?: string;
  context_length?: number;
  max_completion_tokens?: number;
  supports_images?: boolean;
  supports_thinking?: boolean;
  recommended?: boolean;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  steps?: Array<{ type: string; title: string; detail: string }>;
  images?: Array<{ name: string; dataUrl: string }>;
  actionsExecuted?: string[];
  timestamp: string;
}

// Dynamic models list is populated strictly from real detected backends (Ollama / OpenAI-compatible /v1/models / server env) or user input — zero hardcoded fake models.

export const AiAgentWorkspace: React.FC<AiAgentWorkspaceProps> = ({ inspection }) => {
  // OpenAI-compatible LLM configuration (populated by user or backend env vars)
  const [providerMode, setProviderMode] = useState<'prompt_handoff' | 'cli_bridge' | 'openai_api'>('prompt_handoff');
  const [cliProvider, setCliProvider] = useState<'gemini' | 'codex' | 'claude' | 'local_browser_gemini'>('codex');
  const [bridgesInfo, setBridgesInfo] = useState<Array<{
    id: string;
    mode: string;
    name: string;
    available: boolean;
    installed?: boolean;
    bin_path?: string;
    models?: string[];
    base_url?: string;
    risk_level: string;
    description: string;
    setup_hint: string;
  }>>([]);
  const [sobkoKbInfo, setSobkoKbInfo] = useState<{ detected: boolean; path?: string | null }>({ detected: false });
  const [lastReadyPrompt, setLastReadyPrompt] = useState<string>('');
  const [pasteModalOpen, setPasteModalOpen] = useState(false);
  const [pastedReply, setPastedReply] = useState('');

  const [apiUrl, setApiUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState('');
  const [modelsList, setModelsList] = useState<ModelItem[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [showConfig, setShowConfig] = useState(false);

  // Advanced & Customizable Agent Thresholds (defaults provided, all 100% user-editable)
  const [reasoningEnabled, setReasoningEnabled] = useState(true);
  const [reasoningEffort, setReasoningEffort] = useState<'low' | 'medium' | 'high'>('medium');
  const [maxTokens, setMaxTokens] = useState<number>(8192);
  const [temperature, setTemperature] = useState<number>(0.3);
  const [agentGridQuality, setAgentGridQuality] = useState<string>('Coarse');
  const [agentFragmentAtoms, setAgentFragmentAtoms] = useState<string>('');
  const [multiwfnTimeoutSecs, setMultiwfnTimeoutSecs] = useState<number>(0);
  const [llmTimeoutSecs, setLlmTimeoutSecs] = useState<number>(120);
  const [cliTimeoutSecs, setCliTimeoutSecs] = useState<number>(120);
  const [sobkoChunksPath, setSobkoChunksPath] = useState<string>('');
  const [attachedImages, setAttachedImages] = useState<Array<{ name: string; dataUrl: string }>>([]);

  // Fullscreen / Window Maximization state
  const [isMaximized, setIsMaximized] = useState(false);

  // Custom Export Modal State
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [exportContent, setExportContent] = useState<string>('');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const promptTextareaRef = useRef<HTMLTextAreaElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const activeCliSetup = CLI_SETUP_GUIDES[cliProvider];

  const activeBadgeText = useMemo(() => {
    if (providerMode === 'prompt_handoff') return 'Prompt 接力 · 免API';
    if (providerMode === 'cli_bridge') {
      const b = bridgesInfo.find((x) => x.id === cliProvider);
      return b?.available ? `CLI: ${cliProvider}` : `CLI: ${cliProvider} (未检测到)`;
    }
    return model || '未选择模型 (请同步或输入)';
  }, [providerMode, cliProvider, bridgesInfo, model]);

  // Initial greeting (honestly reflects detected Sobko KB / bridges state)
  const initialGreeting: ChatMessage = useMemo(() => {
    const fileName = inspection?.file_name || '未加载分子';
    const kbText = sobkoKbInfo.detected && sobkoKbInfo.path
      ? `已检测到本地 Sobko 文献知识库 (\`${sobkoKbInfo.path}\`)`
      : '已启用本地内置量化分析准则与 Multiwfn 工具链（未检测到外部 Sobko JSONL 索引，可在右上角设置面板指定路径）';
    return {
      id: 'greeting',
      role: 'assistant',
      content: `### 🔬 欢迎使用 WaveCraft 智能计算化学 Agent

我是您的量子化学分析助手。当前${kbText}。

- **当前分子**: \`${fileName}\` (${inspection?.atoms.length || 0} 原子 · ${inspection?.bonds.length || 0} 键)
- **分析能力**: 弱相互作用 (IGMH/RDG) 拓扑量化、前线轨道 (HOMO/LUMO) 跃迁能隙、原子电荷 (CM5/ADCH/Hirshfeld) 计算与分析报告生成。
- **软件指令联动**: 您可以在对话中直接吩咐我执行软件操作，例如：
  - \`“切换到空间填充模式”\` 或 \`“换成球棍模型”\`
  - \`“开启原子序号”\` 或 \`“显示元素符号”\`
  - \`“复位 3D 视角”\`、\`“切换侧视”\`、\`“切换俯视”\`
  - \`“运行 Multiwfn 计算电荷”\`

请输入您的分析需求或直接点击下方的快捷命令：`,
      timestamp: new Date().toLocaleTimeString(),
    };
  }, [inspection?.file_name, inspection?.atoms.length, inspection?.bonds.length, sobkoKbInfo]);

  // Conversational message history
  const [messages, setMessages] = useState<ChatMessage[]>([initialGreeting]);
  const [inputPrompt, setInputPrompt] = useState<string>('');

  // Auto-expand the composer textarea as the user types (up to ~42vh), then scroll internally.
  useEffect(() => {
    const el = promptTextareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const maxH = Math.max(220, Math.min(480, Math.round(window.innerHeight * 0.42)));
    const nextH = Math.min(Math.max(el.scrollHeight, 54), maxH);
    el.style.height = `${nextH}px`;
    el.style.overflowY = el.scrollHeight > maxH ? 'auto' : 'hidden';
  }, [inputPrompt]);
  const [running, setRunning] = useState(false);
  const [elapsedSecs, setElapsedSecs] = useState(0);
  const [actionToast, setActionToast] = useState<string | null>(null);
  const [bridgeTestBusy, setBridgeTestBusy] = useState(false);
  const [bridgeTestResult, setBridgeTestResult] = useState<CliBridgeTestResult | null>(null);
  const [bridgeTestError, setBridgeTestError] = useState<string | null>(null);
  const [guideOpen, setGuideOpen] = useState(true);

  // Auto-scroll messages
  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, running]);

  // Elapsed wait timer while an agent request is in flight (shows timeout budget & recovery hint).
  useEffect(() => {
    if (!running) return;
    setElapsedSecs(0);
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSecs(Math.floor((Date.now() - startedAt) / 1000));
    }, 500);
    return () => window.clearInterval(timer);
  }, [running]);

  // Changing CLI provider clears stale bridge-test output so users never read another CLI's result.
  useEffect(() => {
    setBridgeTestResult(null);
    setBridgeTestError(null);
  }, [cliProvider]);

  const copyCommandText = async (text: string, label = '命令') => {
    try {
      await navigator.clipboard.writeText(text);
      setActionToast(`✅ 已复制${label}`);
      setTimeout(() => setActionToast(null), 2200);
    } catch {
      setActionToast('复制失败：浏览器剪贴板不可用，请手动选择命令复制');
      setTimeout(() => setActionToast(null), 2800);
    }
  };

  const handleTestCliBridge = async () => {
    if (bridgeTestBusy) return;
    setBridgeTestBusy(true);
    setBridgeTestError(null);
    try {
      const timeout = Math.min(Math.max(cliTimeoutSecs, 15), 90);
      const res = await api.testAgentBridge({
        provider: cliProvider,
        timeout_secs: timeout,
      });
      setBridgeTestResult(res);
    } catch (e: any) {
      setBridgeTestError(
        e?.message || '测试官方 CLI 桥接失败：无法连接 WaveCraft 本地后端，请确认服务仍在运行。'
      );
    } finally {
      setBridgeTestBusy(false);
    }
  };

  // Auto-probe zero-key local bridges (Official CLIs, Ollama, Server Env, Sobko KB) from actual disk/env
  useEffect(() => {
    api.fetchAgentBridges()
      .then((res) => {
        if (res?.sobko_kb) {
          setSobkoKbInfo(res.sobko_kb);
          if (res.sobko_kb.path) setSobkoChunksPath(res.sobko_kb.path);
        }
        if (res?.server_llm?.configured) {
          if (!apiUrl && res.server_llm.base_url) setApiUrl(res.server_llm.base_url);
          if (!model && res.server_llm.model) setModel(res.server_llm.model);
        }
        if (res?.providers) {
          setBridgesInfo(res.providers);
          // Prefer Codex / Claude / local-browser over Gemini CLI, whose personal-account
          // OAuth channel has been deprecated upstream.
          const cliPreference = ['codex', 'claude', 'local_browser_gemini', 'gemini'];
          const readyCli =
            cliPreference
              .map((id) => res.providers.find((p) => p.id === id))
              .find((p) => p && p.mode === 'cli_bridge' && p.available) ||
            res.providers.find((p) => p.mode === 'cli_bridge' && p.available);
          if (readyCli) {
            setCliProvider(readyCli.id as 'gemini' | 'codex' | 'claude' | 'local_browser_gemini');
          }
          const ollama = res.providers.find((p) => p.id === 'ollama_local');
          if (ollama?.available && ollama.models && ollama.models.length > 0) {
            setModelsList(ollama.models.map((id) => ({ id, display_name: id })));
          }
        }
      })
      .catch(() => {});
  }, []);

  // Handle ESC for fullscreen exit
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isMaximized) {
        setIsMaximized(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isMaximized]);

  // Dispatch 3D Actions and return executed action names
  const dispatch3DAction = (action: string, value?: any, label?: string): string => {
    window.dispatchEvent(
      new CustomEvent('wavecraft-3d-action', {
        detail: { action, value },
      })
    );
    const text = label || `执行: ${action}`;
    setActionToast(text);
    setTimeout(() => setActionToast(null), 3000);
    return text;
  };

  // Natural Language Command Detection and Auto-Dispatch
  const detectAndExecuteCommands = (text: string): string[] => {
    const executed: string[] = [];
    const lower = text.toLowerCase();

    // 1. Render Style Commands
    if (lower.includes('空间填充') || lower.includes('cpk') || lower.includes('spacefill') || lower.includes('范德华球')) {
      dispatch3DAction('setStyle', 'spacefill', '🎨 3D 视口已切换为空间填充 (CPK) 模式');
      executed.push('🎨 切换空间填充模式');
    } else if (lower.includes('球棍') || lower.includes('ball-stick') || lower.includes('ball and stick')) {
      dispatch3DAction('setStyle', 'ball-stick', '🔬 3D 视口已切换为球棍模型');
      executed.push('🔬 切换球棍模型');
    } else if (lower.includes('线框') || lower.includes('wireframe')) {
      dispatch3DAction('setStyle', 'wireframe', '📐 3D 视口已切换为线框模式');
      executed.push('📐 切换线框模型');
    }

    // 2. Atom Index & Symbol Commands
    if (lower.includes('开启序号') || lower.includes('显示序号') || lower.includes('开启原子序号') || lower.includes('显示原子序号') || lower.includes('标出序号')) {
      dispatch3DAction('setShowIndices', true, '🏷️ 已开启 3D 原子序号显示');
      executed.push('🏷️ 开启原子序号');
    } else if (lower.includes('关闭序号') || lower.includes('隐藏序号') || lower.includes('关闭原子序号') || lower.includes('隐藏原子序号')) {
      dispatch3DAction('setShowIndices', false, '🏷️ 已关闭 3D 原子序号显示');
      executed.push('🏷️ 关闭原子序号');
    }

    if (lower.includes('开启符号') || lower.includes('显示符号') || lower.includes('开启元素符号') || lower.includes('显示元素符号') || lower.includes('标出元素')) {
      dispatch3DAction('setShowSymbols', true, '⚛️ 已开启 3D 元素符号显示');
      executed.push('⚛️ 开启元素符号');
    } else if (lower.includes('关闭符号') || lower.includes('隐藏符号') || lower.includes('关闭元素符号') || lower.includes('隐藏元素符号')) {
      dispatch3DAction('setShowSymbols', false, '⚛️ 已关闭 3D 元素符号显示');
      executed.push('⚛️ 关闭元素符号');
    }

    // 3. Camera Controls
    if (lower.includes('复位视角') || lower.includes('重置视角') || lower.includes('正视') || lower.includes('居中视角') || lower.includes('复位相机')) {
      dispatch3DAction('resetCamera', null, '🔄 3D 视口已复位至默认等角视角');
      executed.push('🔄 3D 视角复位');
    } else if (lower.includes('侧视') || lower.includes('侧面视角') || lower.includes('side view')) {
      dispatch3DAction('setCameraPreset', 'side', '🔭 3D 视口已切换为侧视角度 (观察 π-π 堆积层)');
      executed.push('🔭 切换侧视');
    } else if (lower.includes('俯视') || lower.includes('顶视') || lower.includes('top view')) {
      dispatch3DAction('setCameraPreset', 'top', '🔭 3D 视口已切换为俯视角度');
      executed.push('🔭 切换俯视');
    }

    // 4. Trackball Tumbling Mode
    if (lower.includes('自由翻转') || lower.includes('360度翻转') || lower.includes('上下翻转') || lower.includes('轨迹球')) {
      dispatch3DAction('setRotationMode', 'free', '🌐 已启用 360° 无约束分子轨迹球自由翻转');
      executed.push('🌐 360° 自由翻转');
    }

    return executed;
  };

  // Fetch Available Models from /v1/models
  const handleFetchModels = async () => {
    setLoadingModels(true);
    try {
      const res = await api.fetchAgentModels({ api_url: apiUrl, api_key: apiKey });
      if (res?.data && Array.isArray(res.data) && res.data.length > 0) {
        setModelsList(res.data);
        if (!res.data.some((m) => m.id === model)) {
          setModel(res.data[0].id);
        }
        setActionToast(`✅ 已从服务器同步 ${res.data.length} 个真实可用模型`);
        setTimeout(() => setActionToast(null), 3000);
      } else {
        setActionToast('⚠️ 上游接口未返回模型列表，可直接在输入框手动填写模型 ID');
        setTimeout(() => setActionToast(null), 3000);
      }
    } catch (e: any) {
      setActionToast(`❌ 同步模型失败: ${e?.message || '请检查 API 地址与密钥'}`);
      setTimeout(() => setActionToast(null), 3500);
    } finally {
      setLoadingModels(false);
    }
  };

  // Capture Current 3D Canvas / Plot Image
  const handleCaptureCanvas = () => {
    try {
      const canvases = Array.from(document.querySelectorAll('canvas'));
      if (canvases.length === 0) {
        alert('未在当前界面检测到活动的 3D 分子视口画布，请先在结构或弱相互作用模块渲染分子');
        return;
      }
      canvases.sort((a, b) => b.width * b.height - a.width * a.height);
      const targetCanvas = canvases[0];
      const dataUrl = targetCanvas.toDataURL('image/png');
      const timestamp = new Date().toLocaleTimeString();
      setAttachedImages((prev) => [
        ...prev,
        {
          name: `3D分子等值面快照_${timestamp}.png`,
          dataUrl,
        },
      ]);
      setActionToast('📸 成功捕获 3D 分子视口高清快照');
      setTimeout(() => setActionToast(null), 2500);
    } catch (e: any) {
      alert(`截取 3D 画布失败: ${e.message}`);
    }
  };

  // Upload Local Image File
  const handleUploadImage = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          setAttachedImages((prev) => [
            ...prev,
            {
              name: file.name,
              dataUrl: reader.result as string,
            },
          ]);
        }
      };
      reader.readAsDataURL(file);
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const removeAttachedImage = (idx: number) => {
    setAttachedImages((prev) => prev.filter((_, i) => i !== idx));
  };

  // Send message to AI Agent
  const handleSendMessage = async (textToSend?: string) => {
    if (running) return;
    const query = (textToSend ?? inputPrompt).trim();
    if (!query && attachedImages.length === 0) return;

    // Detect user-specified direct 3D commands first
    const clientActions = detectAndExecuteCommands(query);

    const userMsgId = `user-${Date.now()}`;
    const userMsg: ChatMessage = {
      id: userMsgId,
      role: 'user',
      content: query || '请分析附加的图像',
      images: [...attachedImages],
      actionsExecuted: clientActions.length > 0 ? clientActions : undefined,
      timestamp: new Date().toLocaleTimeString(),
    };

    setMessages((prev) => [...prev, userMsg]);
    setInputPrompt('');
    const curImages = [...attachedImages];
    setAttachedImages([]);
    setRunning(true);
    setElapsedSecs(0);

    try {
      const res = await api.agentChat({
        prompt: query,
        file_path: inspection?.file_path,
        api_url: apiUrl,
        api_key: apiKey,
        model,
        reasoning_effort: reasoningEnabled ? reasoningEffort : 'none',
        max_tokens: maxTokens,
        temperature,
        grid_quality: agentGridQuality,
        fragment_atoms: agentFragmentAtoms.trim() || undefined,
        multiwfn_timeout_secs: multiwfnTimeoutSecs,
        llm_timeout_secs: llmTimeoutSecs,
        cli_timeout_secs: cliTimeoutSecs,
        sobko_chunks_path: sobkoChunksPath.trim() || undefined,
        images: curImages.map((img) => img.dataUrl),
        provider_mode: providerMode,
        cli_provider: providerMode === 'cli_bridge' ? cliProvider : undefined,
      });

      if (res.ready_prompt) {
        setLastReadyPrompt(res.ready_prompt);
      }

      const assistantContent = res.report_markdown || res.answer || '分析完成。';
      // Detect if assistant recommended or executed software commands
      const assistantActions = detectAndExecuteCommands(assistantContent);

      const assistantMsg: ChatMessage = {
        id: `assistant-${Date.now()}`,
        role: 'assistant',
        content: assistantContent,
        steps: res.steps || [],
        actionsExecuted: assistantActions.length > 0 ? assistantActions : undefined,
        timestamp: new Date().toLocaleTimeString(),
      };

      setMessages((prev) => [...prev, assistantMsg]);
    } catch (e: any) {
      const baseMsg =
        e.message || '调用模型超时或网络连接失败，请检查模型 API 地址与密钥。';
      const modeHint =
        providerMode === 'cli_bridge'
          ? `\n\n**排查建议：** 点击上方「测试桥接」查看具体退出码与 stderr；若为 ${cliProvider} 个人账号/目录信任/登录态问题，可切换为 Codex / Claude / Ollama / Prompt 接力。CLI 超时上限当前为 ${cliTimeoutSecs}s（展开设置可调）。`
          : providerMode === 'openai_api'
            ? `\n\n**排查建议：** 检查 API 地址、Key 与模型 ID；本地 Ollama 请确认已运行 \`ollama serve\`。也可切换到 Prompt 接力（免 API Key）。`
            : '\n\n**排查建议：** 请确认本机 Multiwfn 已连接；可稍后重试或切换其他连接引擎。';
      const errorMsg: ChatMessage = {
        id: `error-${Date.now()}`,
        role: 'assistant',
        content: `❌ **Agent 执行遇到异常**: ${baseMsg}${modeHint}`,
        steps: [
          {
            type: 'error',
            title: '调用失败',
            detail: baseMsg,
          },
        ],
        timestamp: new Date().toLocaleTimeString(),
      };
      setMessages((prev) => [...prev, errorMsg]);
    } finally {
      setRunning(false);
    }
  };

  const handleOpenExportModal = (content: string) => {
    setExportContent(content);
    setExportModalOpen(true);
  };

  const handleClearMessages = () => {
    if (confirm('确定要清空当前对话记录吗？')) {
      setMessages([initialGreeting]);
    }
  };

  return (
    <div
      className={`transition-all duration-300 flex flex-col ${
        isMaximized
          ? 'fixed inset-0 z-[9999] p-6 bg-[#070b12]'
          : 'space-y-3'
      }`}
    >
      {/* Action Toast Alert */}
      {actionToast && (
        <div className="fixed top-16 right-6 z-[99999] px-4 py-2 rounded-xl bg-cyan-500/20 border border-cyan-400/60 shadow-xl text-cyan-200 text-xs font-semibold flex items-center gap-2 animate-in fade-in slide-in-from-top-4 duration-200">
          <Zap className="w-4 h-4 text-cyan-400" />
          <span>{actionToast}</span>
        </div>
      )}

      {/* Top Bar: Model Settings & Fullscreen Toggle */}
      <div className="glass-panel rounded-2xl p-3 flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <div className="p-1.5 rounded-xl bg-gradient-to-tr from-cyan-500/20 to-blue-500/20 border border-cyan-500/30 text-cyan-400">
            <Bot className="w-4 h-4" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-slate-100">WaveCraft 智能化学 Agent</span>
              <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 font-mono">
                {activeBadgeText}
              </span>
            </div>
            <p className="text-[10px] text-slate-400">
              Multiwfn 工具链 · 环境自动探测 · 所有阈值均支持自定义
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {/* Quick Editable Model Input + Datalist (populated only from detected/fetched models) */}
          {providerMode === 'openai_api' && (
            <>
              <input
                list="wavecraft-agent-models"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="输入或选择模型 ID"
                className="w-44 bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-xs text-slate-200 font-mono focus:outline-none focus:border-cyan-500/60"
                title="可手动输入任意模型 ID，或在右侧设置中点击同步真实接口模型列表"
              />
              <datalist id="wavecraft-agent-models">
                {modelsList.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.display_name || m.id}
                  </option>
                ))}
              </datalist>
            </>
          )}

          {/* Reasoning Effort Toggle */}
          <div className="hidden sm:flex items-center gap-1 bg-slate-900 border border-slate-800 rounded-lg p-0.5">
            <button
              onClick={() => setReasoningEnabled(!reasoningEnabled)}
              className={`px-2 py-0.5 rounded text-[10px] font-semibold transition cursor-pointer flex items-center gap-1 ${
                reasoningEnabled
                  ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/40'
                  : 'text-slate-500 hover:text-slate-300'
              }`}
            >
              <Brain className="w-3 h-3" />
              <span>{reasoningEnabled ? '思考中' : '思考关'}</span>
            </button>
            {reasoningEnabled && (
              <select
                value={reasoningEffort}
                onChange={(e) => setReasoningEffort(e.target.value as any)}
                className="bg-transparent text-[10px] text-slate-300 font-mono px-1 border-none focus:outline-none"
              >
                <option value="low">轻度</option>
                <option value="medium">中度</option>
                <option value="high">深度</option>
              </select>
            )}
          </div>

          {/* Config Settings Toggle */}
          <Tooltip content="配置大模型 API 地址、密钥与上下文 Token">
            <button
              onClick={() => setShowConfig(!showConfig)}
              className={`p-1.5 rounded-lg border text-xs transition cursor-pointer ${
                showConfig
                  ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                  : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              <Settings2 className="w-3.5 h-3.5" />
            </button>
          </Tooltip>

          {/* Clear Messages */}
          <Tooltip content="清空当前对话记录">
            <button
              onClick={handleClearMessages}
              className="p-1.5 rounded-lg bg-slate-900 border border-slate-800 hover:border-rose-500/40 text-slate-400 hover:text-rose-300 text-xs transition cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </Tooltip>

          {/* Fullscreen Maximize Toggle */}
          <Tooltip content={isMaximized ? '还原常规窗口 (Esc)' : '全屏最大化对话窗口'}>
            <button
              onClick={() => setIsMaximized(!isMaximized)}
              className={`p-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1 transition cursor-pointer ${
                isMaximized
                  ? 'bg-cyan-500/30 border-cyan-400 text-cyan-100 shadow-lg shadow-cyan-500/20'
                  : 'bg-slate-900 border-slate-800 text-slate-300 hover:text-cyan-300 hover:border-cyan-500/40'
              }`}
            >
              {isMaximized ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
              <span className="hidden md:inline">{isMaximized ? '还原' : '全屏'}</span>
            </button>
          </Tooltip>
        </div>
      </div>

      {/* Zero-Key Low-Risk Bridge Selector Bar */}
      <div className="glass-panel rounded-2xl p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs border border-emerald-500/20">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-semibold text-emerald-300 px-1.5">连接引擎:</span>
            <button
              onClick={() => {
                setProviderMode('prompt_handoff');
                setShowConfig(false);
              }}
              className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition cursor-pointer ${
                providerMode === 'prompt_handoff'
                  ? 'bg-emerald-500/20 border-emerald-400/60 text-emerald-200'
                  : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              🛡️ Prompt 接力 (DeepSeek/ChatGPT/Gemini · 免API)
            </button>
          <button
            onClick={() => {
              setProviderMode('cli_bridge');
              setShowConfig(false);
            }}
            className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition cursor-pointer ${
              providerMode === 'cli_bridge'
                ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200'
                : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            ⚡ 官方 CLI 桥接 (免 Key)
          </button>
          <button
            onClick={() => {
              const ollama = bridgesInfo.find((b) => b.id === 'ollama_local');
              const detectedUrl = (ollama?.base_url || 'http://127.0.0.1:11434/v1').replace('0.0.0.0', '127.0.0.1');
              setProviderMode('openai_api');
              setApiUrl(detectedUrl);
              setApiKey('ollama');
              if (ollama?.models && ollama.models.length > 0) {
                setModelsList(ollama.models.map((id) => ({ id, display_name: id })));
                setModel(ollama.models[0]);
                setShowConfig(false);
              } else {
                setShowConfig(true);
              }
            }}
            className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition cursor-pointer ${
              providerMode === 'openai_api' && apiUrl.includes('11434')
                ? 'bg-violet-500/20 border-violet-400/60 text-violet-200'
                : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
            }`}
            title={(() => {
              const ol = bridgesInfo.find((b) => b.id === 'ollama_local');
              return ol?.available
                ? `已检测到本机 Ollama (${ol.models?.length || 0} 个模型)`
                : '未检测到运行中的本机 Ollama，点击可自定义地址或先运行 ollama serve';
            })()}
          >
            🏠 本地 Ollama {(() => {
              const ol = bridgesInfo.find((b) => b.id === 'ollama_local');
              return ol?.available ? `(已就绪 ${ol.models?.length || 0})` : '(未检测到)';
            })()}
          </button>
          <button
            onClick={() => {
              // Leaving the local-Ollama preset: clear the placeholder key so it is never sent to a real endpoint
              if (apiUrl.includes('11434')) {
                setApiUrl('');
                if (apiKey === 'ollama') setApiKey('');
              }
              setProviderMode('openai_api');
              setShowConfig(true);
            }}
            className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition cursor-pointer ${
              providerMode === 'openai_api' && !apiUrl.includes('11434')
                ? 'bg-blue-500/20 border-blue-400/60 text-blue-200'
                : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            🔑 OpenAI 兼容 API
          </button>
        </div>

        {providerMode === 'cli_bridge' && (
          <div className="w-full space-y-1.5 pt-1.5 border-t border-slate-800/70">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 flex-wrap">
                <select
                  value={cliProvider}
                  onChange={(e) => setCliProvider(e.target.value as any)}
                  className="bg-slate-900 border border-cyan-500/40 rounded-lg px-2 py-1 text-[11px] text-cyan-200 font-mono"
                >
                  {(['gemini', 'codex', 'claude', 'local_browser_gemini'] as const).map((id) => {
                    const info = bridgesInfo.find((b) => b.id === id);
                    const statusTag = info?.available
                      ? `✓ ${info.bin_path ? info.bin_path.split(/[\\/]/).pop() : '已就绪'}`
                      : '未检测到';
                    return (
                      <option key={id} value={id}>
                        {info?.name || id} [{statusTag}]
                      </option>
                    );
                  })}
                </select>
                {(() => {
                  const activeCli = bridgesInfo.find((b) => b.id === cliProvider);
                  return activeCli?.available ? (
                    <span className="text-[11px] text-emerald-300 font-mono truncate max-w-[360px]" title={activeCli.bin_path || ''}>
                      ✓ 已就绪: {activeCli.bin_path || activeCli.name}
                    </span>
                  ) : (
                    <span className="text-[11px] text-amber-300">
                      未检测到 {cliProvider} CLI（安装指引: <code>{activeCli?.setup_hint || ''}</code>）
                    </span>
                  );
                })()}
              </div>
              <button
                type="button"
                onClick={() => setShowConfig((v) => !v)}
                className="text-[11px] text-cyan-300 hover:underline cursor-pointer"
              >
                {showConfig ? '收起高级参数' : '展开超时/片段设置'}
              </button>
            </div>
            <div className="text-[11px] text-slate-400 leading-relaxed">
              <span className="text-cyan-300 font-semibold">CLI 桥接用法：</span>
              无需填写上方 OpenAI API Key。直接在下方输入框发送分析需求，WaveCraft 会先在本机运行 Multiwfn 提取实测数据，再自动调用所选官方 CLI（复用本机 OAuth 登录态）生成科研报告。
            </div>

            {/* Bridge test & step-by-step setup */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-2.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleTestCliBridge}
                    disabled={bridgeTestBusy}
                    className="px-3 py-1 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/50 text-cyan-100 text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    title="用固定短提示词实际调用一次所选官方 CLI（不读取任何文件），快速验证登录态、PATH 与退出码"
                  >
                    {bridgeTestBusy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Terminal className="w-3.5 h-3.5" />
                    )}
                    <span>{bridgeTestBusy ? '正在实测桥接…' : `测试桥接 (${cliProvider})`}</span>
                  </button>
                  <span className="text-[10.5px] text-slate-500">
                    使用固定提示词「请只回复 OK」实测一次（15~90s 上限，不读写文件）
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setGuideOpen((v) => !v)}
                  className="inline-flex items-center gap-1 text-[11px] text-sky-300 hover:text-sky-200 cursor-pointer"
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  <span>{guideOpen ? '收起分步配置指引' : '查看分步配置指引'}</span>
                </button>
              </div>

              {cliProvider === 'gemini' && (
                <div className="rounded-lg border border-amber-400/40 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-100 space-y-1.5">
                  <div className="flex items-center gap-1.5 font-semibold text-amber-200">
                    <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                    <span>Gemini CLI 个人账号免 Key 通道已停服（重要变化）</span>
                  </div>
                  <p className="leading-relaxed text-slate-300">
                    Google 已停止 Gemini CLI 对个人 Google 账号（Gemini Code Assist for individuals）的免 Key
                    OAuth 通道，CLI 会提示 “This client is no longer supported for Gemini Code Assist for
                    individuals… migrate to the Antigravity” 并以非零状态退出。企业版账号需设置{' '}
                    <code className="text-sky-300">GOOGLE_CLOUD_PROJECT</code> 或{' '}
                    <code className="text-sky-300">GOOGLE_CLOUD_PROJECT_ID</code>。建议改用下方更稳定的引擎：
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => setCliProvider('codex')}
                      className="px-2 py-1 rounded-md bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/40 text-emerald-100 font-semibold cursor-pointer"
                    >
                      改用 OpenAI Codex CLI
                    </button>
                    <button
                      type="button"
                      onClick={() => setCliProvider('claude')}
                      className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 cursor-pointer"
                    >
                      改用 Claude Code CLI
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setProviderMode('prompt_handoff');
                        setShowConfig(false);
                      }}
                      className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 cursor-pointer"
                    >
                      改用 Prompt 接力（免 API）
                    </button>
                  </div>
                </div>
              )}

              {bridgeTestError && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-2 text-[11px] text-rose-200 flex items-start gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>{bridgeTestError}</span>
                </div>
              )}

              {bridgeTestResult && (
                <div
                  className={`rounded-lg border px-2.5 py-2 space-y-1.5 text-[11px] ${
                    bridgeTestResult.ok
                      ? 'border-emerald-400/40 bg-emerald-500/10 text-emerald-100'
                      : 'border-rose-500/40 bg-rose-500/10 text-rose-100'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-semibold">
                      {bridgeTestResult.ok ? (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-300" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-rose-300" />
                      )}
                      <span>
                        {bridgeTestResult.ok
                          ? `桥接测试成功（${bridgeTestResult.provider}）`
                          : `桥接测试未通过（${bridgeTestResult.provider}）`}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[10.5px] font-mono opacity-90">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {(bridgeTestResult.duration_ms / 1000).toFixed(2)} s
                      </span>
                      <span>退出码：{bridgeTestResult.exit_code ?? (bridgeTestResult.timed_out ? '超时' : '—')}</span>
                      {bridgeTestResult.timed_out && (
                        <span className="text-amber-300 font-semibold">已超时并终止进程树</span>
                      )}
                    </div>
                  </div>

                  {bridgeTestResult.diagnosis && (
                    <p className="leading-relaxed text-slate-200">{bridgeTestResult.diagnosis}</p>
                  )}
                  {!bridgeTestResult.ok && !bridgeTestResult.diagnosis && (
                    <p className="leading-relaxed text-slate-300">
                      {bridgeTestResult.error || 'CLI 返回非零退出码，请查看下方 stderr 末尾定位原因。'}
                    </p>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5 text-[10.5px] font-mono">
                    <div className="rounded bg-slate-950/60 border border-slate-800 px-2 py-1 break-all">
                      <span className="text-slate-500">可执行文件：</span>
                      {bridgeTestResult.bin_path || '未在 PATH 中找到'}
                    </div>
                    <div className="rounded bg-slate-950/60 border border-slate-800 px-2 py-1 break-all">
                      <span className="text-slate-500">命令预览：</span>
                      {bridgeTestResult.command_preview || '—'}
                    </div>
                  </div>

                  {bridgeTestResult.ok && bridgeTestResult.output && (
                    <div className="rounded bg-slate-950/70 border border-slate-800 p-2">
                      <div className="text-[10px] text-emerald-300 font-semibold mb-1">CLI 实际回复</div>
                      <pre className="whitespace-pre-wrap break-words text-[10.5px] font-mono text-emerald-100 max-h-32 overflow-y-auto">
                        {bridgeTestResult.output.slice(0, 1200)}
                      </pre>
                    </div>
                  )}

                  {!bridgeTestResult.ok && bridgeTestResult.stderr_tail && (
                    <details open className="rounded bg-slate-950/70 border border-slate-800 p-2">
                      <summary className="cursor-pointer text-[10.5px] font-semibold text-rose-200">
                        stderr 末尾（排障关键）
                      </summary>
                      <pre className="mt-1 whitespace-pre-wrap break-words text-[10px] font-mono text-rose-100 max-h-40 overflow-y-auto">
                        {bridgeTestResult.stderr_tail}
                      </pre>
                    </details>
                  )}
                  {!bridgeTestResult.ok && bridgeTestResult.stdout_tail && (
                    <details className="rounded bg-slate-950/70 border border-slate-800 p-2">
                      <summary className="cursor-pointer text-[10.5px] font-semibold text-slate-300">
                        stdout 末尾
                      </summary>
                      <pre className="mt-1 whitespace-pre-wrap break-words text-[10px] font-mono text-slate-200 max-h-40 overflow-y-auto">
                        {bridgeTestResult.stdout_tail}
                      </pre>
                    </details>
                  )}
                  {!bridgeTestResult.ok && (
                    <div className="text-[10.5px] text-slate-400 leading-relaxed">
                      排查顺序：① 在系统终端手动运行上方配置指引中的命令；② 若刚安装或登录，请重启 WaveCraft 刷新环境变量；③
                      仍失败可展开「超时/片段设置」调大 CLI 超时（15~600s），或切换 Codex / Claude / Ollama / Prompt 接力。
                    </div>
                  )}
                </div>
              )}

              {guideOpen && activeCliSetup && (
                <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-2.5 space-y-2 text-[11px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold text-slate-100">{activeCliSetup.title}</div>
                      <div className="text-[10.5px] text-slate-400">{activeCliSetup.summary}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => copyCommandText(activeCliSetup.commands.join('\n'), '配置命令')}
                      className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10.5px] text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                      <span>复制命令</span>
                    </button>
                  </div>
                  <div className="rounded-lg bg-slate-950 border border-slate-800 p-2 font-mono text-[10.5px] text-emerald-200 whitespace-pre-wrap break-all">
                    {activeCliSetup.commands.join('\n')}
                  </div>
                  <ol className="space-y-1 pl-4 list-decimal text-slate-300 leading-relaxed">
                    {activeCliSetup.notes.map((note, idx) => (
                      <li key={idx}>{note}</li>
                    ))}
                  </ol>
                  {activeCliSetup.warning && (
                    <div className="rounded-md border border-amber-400/35 bg-amber-500/10 px-2 py-1.5 text-amber-100 leading-relaxed">
                      {activeCliSetup.warning}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {providerMode === 'prompt_handoff' && (
          <div className="w-full space-y-2 pt-1.5 border-t border-slate-800/70">
            <div className="flex flex-wrap items-center gap-1.5">
              {lastReadyPrompt && (
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(lastReadyPrompt);
                    setActionToast('✅ 已复制实测科研 Prompt，可直接粘贴到 DeepSeek / ChatGPT / Gemini 等网页');
                    setTimeout(() => setActionToast(null), 3000);
                  }}
                  className="px-2.5 py-1 rounded-lg bg-emerald-500/20 border border-emerald-400/50 text-emerald-200 text-[11px] font-semibold hover:bg-emerald-500/30 cursor-pointer flex items-center gap-1"
                >
                  <Copy className="w-3 h-3" />
                  <span>一键复制 Prompt</span>
                </button>
              )}
              {[
                { label: 'DeepSeek ↗', url: 'https://chat.deepseek.com', cls: 'text-sky-300 hover:border-sky-400/60' },
                { label: 'ChatGPT ↗', url: 'https://chatgpt.com', cls: 'text-emerald-300 hover:border-emerald-400/60' },
                { label: 'Gemini ↗', url: 'https://gemini.google.com', cls: 'text-cyan-300 hover:border-cyan-400/60' },
                { label: 'Claude ↗', url: 'https://claude.ai', cls: 'text-amber-300 hover:border-amber-400/60' },
                { label: 'Kimi ↗', url: 'https://kimi.moonshot.cn', cls: 'text-violet-300 hover:border-violet-400/60' },
                { label: '豆包 ↗', url: 'https://www.doubao.com', cls: 'text-blue-300 hover:border-blue-400/60' },
                { label: '通义千问 ↗', url: 'https://tongyi.aliyun.com', cls: 'text-indigo-300 hover:border-indigo-400/60' },
              ].map((site) => (
                <a
                  key={site.label}
                  href={site.url}
                  target="_blank"
                  rel="noreferrer"
                  className={`px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-[11px] font-medium transition ${site.cls}`}
                >
                  {site.label}
                </a>
              ))}
              <button
                onClick={() => setPasteModalOpen(!pasteModalOpen)}
                className="px-2.5 py-1 rounded-lg bg-indigo-500/20 border border-indigo-400/50 text-indigo-200 text-[11px] font-semibold hover:bg-indigo-500/30 cursor-pointer"
              >
                粘贴外部 AI 回复渲染
              </button>
            </div>
            <div className="text-[11px] text-slate-400 leading-relaxed">
              <span className="text-emerald-300 font-semibold">免 API 原理：</span>
              发送问题后，WaveCraft 先在本机自动运行真实 Multiwfn 提取定量数据（HOMO/LUMO/能隙、IGMH 散点统计等）并打包为专业科研提示词，不调用收费 API；一键复制粘贴给任意网页 AI 即可免费获得高质量解读，如需全自动直连生成请切至「官方 CLI / 本地 Ollama / OpenAI 兼容 API」。
            </div>
          </div>
        )}
      </div>

      {/* External AI Reply Paste & KaTeX Render Drawer */}
      {pasteModalOpen && (
        <div className="glass-panel rounded-2xl p-3 border border-indigo-500/40 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-indigo-200">粘贴官方 Gemini / 豆包回复（自动用 KaTeX + DOMPurify 渲染并支持导出）</span>
            <button onClick={() => setPasteModalOpen(false)} className="text-slate-400 hover:text-slate-200 cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <textarea
            value={pastedReply}
            onChange={(e) => setPastedReply(e.target.value)}
            rows={4}
            placeholder="将 Gemini 或豆包生成的 Markdown / LaTeX 科研分析粘贴到此处..."
            className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-xs text-slate-200 focus:outline-none focus:border-indigo-500/60"
          />
          <div className="flex justify-end gap-2">
            <button
              onClick={() => {
                if (!pastedReply.trim()) return;
                setMessages((prev) => [
                  ...prev,
                  {
                    id: `bridge-reply-${Date.now()}`,
                    role: 'assistant',
                    content: pastedReply.trim(),
                    steps: [{ type: 'final_answer', title: '外部官方 AI 回复已导入渲染', detail: '已通过 DOMPurify 消毒与 KaTeX 渲染，可直接导出学术报告。' }],
                    timestamp: new Date().toLocaleTimeString(),
                  },
                ]);
                setPastedReply('');
                setPasteModalOpen(false);
              }}
              className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer"
            >
              导入并渲染报告
            </button>
          </div>
        </div>
      )}

      {/* Expandable Model Configuration Panel */}
      {showConfig && (
        <div className="glass-panel rounded-2xl p-4 border border-cyan-500/30 space-y-3 animate-in fade-in duration-200">
          <div className="flex items-center justify-between flex-wrap gap-2 pb-2 border-b border-slate-800">
            <span className="text-xs font-bold text-slate-200">大语言模型 API 直连设置（填入 Key 即全自动生成报告）</span>
            <button
              disabled={loadingModels}
              onClick={handleFetchModels}
              className="text-xs text-cyan-400 hover:text-cyan-300 flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${loadingModels ? 'animate-spin' : ''}`} />
              <span>从服务器同步最新可用模型列表</span>
            </button>
          </div>

          {/* 1-Click Endpoint Base URL Templates (model still synced live or user-entered) */}
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="text-slate-400">接口地址模板:</span>
            {[
              { name: 'DeepSeek', url: 'https://api.deepseek.com/v1' },
              { name: 'OpenAI', url: 'https://api.openai.com/v1' },
              { name: 'Kimi', url: 'https://api.moonshot.cn/v1' },
              { name: '通义千问', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
              { name: '硅基流动', url: 'https://api.siliconflow.cn/v1' },
              { name: 'OpenRouter', url: 'https://openrouter.ai/api/v1' },
              {
                name: '本地 Ollama',
                url: bridgesInfo.find((b) => b.id === 'ollama_local')?.base_url || 'http://127.0.0.1:11434/v1',
              },
            ].map((pre) => (
              <button
                key={pre.name}
                type="button"
                onClick={() => {
                  setProviderMode('openai_api');
                  setApiUrl(pre.url);
                }}
                className="px-2 py-0.5 rounded-lg bg-slate-900 hover:bg-cyan-500/20 border border-slate-700 hover:border-cyan-400/50 text-slate-200 transition cursor-pointer"
              >
                {pre.name}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div>
              <label className="text-slate-400 block mb-1">OpenAI 兼容 API 地址</label>
              <input
                value={apiUrl}
                onChange={(e) => setApiUrl(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 font-mono text-slate-200 text-xs"
                placeholder="填写端点 URL，例如 https://api.deepseek.com/v1"
              />
            </div>
            <div>
              <label className="text-slate-400 block mb-1">API Key 授权令牌</label>
              <input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 font-mono text-slate-200 text-xs"
              />
            </div>
            <div>
              <label className="text-slate-400 block mb-1">模型 ID（支持手动输入或同步）</label>
              <input
                list="wavecraft-agent-models"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 font-mono text-slate-200 text-xs"
                placeholder="点击右上角同步模型或手动输入"
              />
            </div>
          </div>

          {/* Customizable Execution & Physical Thresholds */}
          <div className="pt-2 border-t border-slate-800/80 grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
            <div>
              <label className="text-slate-400 block mb-1">最大生成 Token</label>
              <input
                type="number"
                min={256}
                step={512}
                value={maxTokens}
                onChange={(e) => setMaxTokens(Math.max(256, parseInt(e.target.value, 10) || 8192))}
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 font-mono text-slate-200 text-xs"
              />
            </div>
            <div>
              <label className="text-slate-400 block mb-1">采样温度 (0~2)</label>
              <input
                type="number"
                min={0}
                max={2}
                step={0.05}
                value={temperature}
                onChange={(e) => {
                  const v = parseFloat(e.target.value);
                  if (Number.isFinite(v)) setTemperature(Math.min(2, Math.max(0, v)));
                }}
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 font-mono text-slate-200 text-xs"
              />
            </div>
            <div>
              <label className="text-slate-400 block mb-1">联动 IGMH 网格精度</label>
              <select
                value={agentGridQuality}
                onChange={(e) => setAgentGridQuality(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-slate-200 text-xs"
              >
                <option value="Coarse">Coarse (粗糙极速)</option>
                <option value="Medium">Medium (中等推荐)</option>
                <option value="Fine">Fine (精细)</option>
              </select>
            </div>
            <div>
              <label className="text-slate-400 block mb-1 flex items-center justify-between gap-1">
                <span>IGMH 片段划分 (空=对半自动)</span>
                <span
                  className="text-[10px] text-sky-400 cursor-help"
                  title={'IGMH 用于计算分子间弱相互作用（必须指定两个及以上片段）。\n• 留空：按原子序号自动对半拆分为片段 1 与片段 2。\n• 填单段（如 1-94）：片段 1 为 1-94，其余原子自动作为片段 2。\n• 填多段（如 1-14; 15-25）：用分号分隔自定义任意多个片段。\n• 支持逗号与区间（如 1,3,5-8），末尾可用 c 表示互补集。'}
                >
                  规则?
                </span>
              </label>
              <input
                value={agentFragmentAtoms}
                onChange={(e) => setAgentFragmentAtoms(e.target.value)}
                placeholder="例如 1-94 或 1-14; 15-25"
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 font-mono text-slate-200 text-xs"
              />
              <p className="text-[10px] text-slate-500 mt-1 leading-snug">
                留空=按原子数对半拆；单段 <code className="text-slate-400">1-94</code>=自动配其余原子；多段用分号 <code className="text-slate-400">1-14; 15-25</code>，末尾 <code className="text-slate-400">c</code>=互补集。
              </p>
            </div>
            <div>
              <label className="text-slate-400 block mb-1">Multiwfn 联动超时 (s，0=无限制)</label>
              <input
                type="number"
                min={0}
                value={multiwfnTimeoutSecs}
                onChange={(e) => {
                  const v = parseInt(e.target.value, 10);
                  setMultiwfnTimeoutSecs(Number.isFinite(v) && v >= 0 ? v : 0);
                }}
                placeholder="0 = 无限制"
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 font-mono text-slate-200 text-xs"
              />
            </div>
            <div>
              <label className="text-slate-400 block mb-1">LLM 请求超时 (s，10~600)</label>
              <input
                type="number"
                min={10}
                max={600}
                value={llmTimeoutSecs}
                onChange={(e) => {
                  const v = parseInt(e.target.value, 10);
                  setLlmTimeoutSecs(Number.isFinite(v) ? Math.min(600, Math.max(10, v)) : 120);
                }}
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 font-mono text-slate-200 text-xs"
              />
            </div>
            <div>
              <label className="text-slate-400 block mb-1">CLI 桥接超时 (s，15~600)</label>
              <input
                type="number"
                min={15}
                max={600}
                value={cliTimeoutSecs}
                onChange={(e) => {
                  const v = parseInt(e.target.value, 10);
                  setCliTimeoutSecs(Number.isFinite(v) ? Math.min(600, Math.max(15, v)) : 120);
                }}
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 font-mono text-slate-200 text-xs"
              />
              <div className="text-[10px] text-slate-500 mt-1">
                超时或取消时自动终止 CLI 整个进程树；「测试桥接」使用上限 min(90s, 本值)。
              </div>
            </div>
            <div>
              <label className="text-slate-400 block mb-1">Sobko JSONL 路径 (可选)</label>
              <input
                value={sobkoChunksPath}
                onChange={(e) => setSobkoChunksPath(e.target.value)}
                placeholder="未检测则留空或填真实文件路径"
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 font-mono text-slate-200 text-xs"
              />
            </div>
          </div>
        </div>
      )}

      {/* Main Conversational Area (Freely Resizable Vertically + Always Keeps Input Dock Visible) */}
      <ResizablePanel
        storageKey="ai_agent_chat"
        defaultHeight={460}
        minHeight={300}
        allowMaximize={false}
        className={isMaximized ? 'flex-1 min-h-0 !h-auto' : 'border border-slate-800/80'}
        bodyClassName="flex flex-col overflow-hidden"
      >
        {/* Messages Stream */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4 font-sans select-text">
          {messages.map((msg) => {
            const isUser = msg.role === 'user';
            return (
              <div
                key={msg.id}
                className={`flex gap-3 max-w-4xl ${
                  isUser ? 'ml-auto flex-row-reverse' : 'mr-auto'
                }`}
              >
                {/* Avatar */}
                <div
                  className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 border shadow-md ${
                    isUser
                      ? 'bg-cyan-500/20 border-cyan-400/40 text-cyan-300'
                      : 'bg-indigo-500/20 border-indigo-400/40 text-indigo-300'
                  }`}
                >
                  {isUser ? <User className="w-4 h-4" /> : <Bot className="w-4 h-4" />}
                </div>

                {/* Message Bubble */}
                <div
                  className={`rounded-2xl p-4 space-y-2 border text-xs max-w-[85%] ${
                    isUser
                      ? 'bg-cyan-950/40 border-cyan-500/30 text-slate-100 shadow-lg shadow-cyan-950/20'
                      : 'bg-slate-900/80 border-slate-800 text-slate-200 shadow-xl'
                  }`}
                >
                  {/* Attached Images preview */}
                  {msg.images && msg.images.length > 0 && (
                    <div className="flex items-center gap-2 flex-wrap mb-2">
                      {msg.images.map((img, idx) => (
                        <div key={idx} className="relative group">
                          <img
                            src={img.dataUrl}
                            alt={img.name}
                            className="w-24 h-24 object-cover rounded-lg border border-slate-700 shadow"
                          />
                          <span className="absolute bottom-1 left-1 right-1 text-[9px] bg-slate-950/80 rounded px-1 truncate text-slate-300">
                            {img.name}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Executed Action Pills */}
                  {msg.actionsExecuted && msg.actionsExecuted.length > 0 && (
                    <div className="flex items-center gap-1.5 flex-wrap pb-1 border-b border-slate-800/60">
                      <span className="text-[10px] text-cyan-400 font-semibold flex items-center gap-1">
                        <Zap className="w-3 h-3 text-cyan-400" />
                        <span>已触发 3D 联动指令:</span>
                      </span>
                      {msg.actionsExecuted.map((act, i) => (
                        <span
                          key={i}
                          className="px-2 py-0.5 rounded-full bg-cyan-500/20 text-cyan-200 border border-cyan-400/40 text-[10px] font-mono"
                        >
                          {act}
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Message Content Rendered with MarkdownViewer */}
                  <MarkdownViewer content={msg.content} />

                  {/* Agent Reasoning & Tool Steps Accordion */}
                  {msg.steps && msg.steps.length > 0 && (
                    <details className="mt-3 rounded-xl border border-slate-800 bg-slate-950/70 p-2.5">
                      <summary className="cursor-pointer text-xs font-semibold text-cyan-300 hover:text-cyan-200 flex items-center gap-1.5 select-none">
                        <Sparkles className="w-3.5 h-3.5 text-cyan-400" />
                        <span>查看 Agent 思考与 Multiwfn 工具执行追踪 ({msg.steps.length} 步)</span>
                      </summary>
                      <div className="space-y-2 mt-2 pt-2 border-t border-slate-800/80">
                        {msg.steps.map((st, i) => (
                          <div
                            key={i}
                            className={`p-2 rounded-lg border text-[11px] font-mono ${
                              st.type === 'error'
                                ? 'bg-rose-950/30 border-rose-800/50 text-rose-300'
                                : st.type === 'thought'
                                ? 'bg-indigo-950/20 border-indigo-800/30 text-indigo-300'
                                : 'bg-slate-900 border-slate-800 text-slate-300'
                            }`}
                          >
                            <div className="font-bold mb-0.5 flex items-center gap-1 text-[11px]">
                              {st.type === 'error' ? (
                                <AlertCircle className="w-3 h-3 text-rose-400" />
                              ) : (
                                <CheckCircle2 className="w-3 h-3 text-cyan-400" />
                              )}
                              <span>{st.title}</span>
                            </div>
                            <p className="opacity-90 leading-relaxed whitespace-pre-wrap text-[10px]">
                              {st.detail}
                            </p>
                          </div>
                        ))}
                      </div>
                    </details>
                  )}

                  {/* Assistant Interactive Action Bar */}
                  {!isUser && msg.id !== 'greeting' && (
                    <div className="flex items-center justify-between pt-2 border-t border-slate-800/60 mt-2 flex-wrap gap-2">
                      <div className="flex items-center gap-1 flex-wrap">
                        <span className="text-[10px] text-slate-500 mr-1">快捷视口操控:</span>
                        <button
                          onClick={() => dispatch3DAction('setStyle', 'spacefill', '🎨 切换空间填充')}
                          className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-300 hover:text-white transition cursor-pointer"
                        >
                          🎨 空间填充
                        </button>
                        <button
                          onClick={() => dispatch3DAction('setStyle', 'ball-stick', '🔬 切换球棍模型')}
                          className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-300 hover:text-white transition cursor-pointer"
                        >
                          🔬 球棍模型
                        </button>
                        <button
                          onClick={() => dispatch3DAction('toggleIndices', null, '🏷️ 开关原子序号')}
                          className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-300 hover:text-white transition cursor-pointer"
                        >
                          🏷️ 开关序号
                        </button>
                        <button
                          onClick={() => dispatch3DAction('toggleSymbols', null, '⚛️ 开关元素符号')}
                          className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-300 hover:text-white transition cursor-pointer"
                        >
                          ⚛️ 开关符号
                        </button>
                        <button
                          onClick={() => dispatch3DAction('resetCamera', null, '🔄 复位视角')}
                          className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-300 hover:text-white transition cursor-pointer"
                        >
                          🔄 复位视角
                        </button>
                      </div>

                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => handleOpenExportModal(msg.content)}
                          className="px-2.5 py-1 rounded-lg bg-cyan-500/20 border border-cyan-400/40 hover:bg-cyan-500/30 text-[11px] font-semibold text-cyan-200 flex items-center gap-1 transition cursor-pointer"
                        >
                          <FolderCheck className="w-3 h-3 text-cyan-300" />
                          <span>自定义导出报告</span>
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="text-[10px] text-slate-500 text-right pt-0.5">
                    {msg.timestamp}
                  </div>
                </div>
              </div>
            );
          })}

          {/* Running Indicator with elapsed timer & timeout budget */}
          {running && (
            <div className="flex items-start gap-3 mr-auto max-w-[85%]">
              <div className="w-8 h-8 rounded-xl bg-indigo-500/20 border border-indigo-400/40 text-indigo-300 flex items-center justify-center animate-pulse shrink-0">
                <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
              </div>
              <div className="p-3 rounded-2xl bg-slate-900 border border-slate-800 text-xs text-slate-300 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Sparkles className="w-3.5 h-3.5 text-cyan-400 animate-spin" />
                  <span>Agent 正在检索 Sobko 文献准则并执行 Multiwfn 计算剖析...</span>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-950 border border-slate-700 font-mono text-[10.5px] text-cyan-200">
                    <Clock className="w-3 h-3" />
                    已等待 {elapsedSecs}s
                  </span>
                </div>
                <div className="text-[10.5px] text-slate-400 leading-relaxed">
                  {providerMode === 'cli_bridge'
                    ? `当前引擎：官方 CLI 桥接 (${cliProvider}) · 超时上限 ${cliTimeoutSecs}s（到时自动终止整个进程树并返回中文诊断）`
                    : providerMode === 'openai_api'
                      ? `当前引擎：OpenAI 兼容 API · 请求超时上限 ${llmTimeoutSecs}s`
                      : `当前引擎：Prompt 接力（本机 Multiwfn 计算，Multiwfn 超时 ${
                          multiwfnTimeoutSecs === 0 ? '无限制，可手动取消任务' : `${multiwfnTimeoutSecs}s`
                        }）`}
                </div>
                {providerMode === 'cli_bridge' && elapsedSecs >= cliTimeoutSecs && (
                  <div className="text-[10.5px] text-amber-300 leading-relaxed">
                    已接近/超过设定超时上限：后端会终止 CLI 及其子进程并返回 stderr
                    诊断。若长时间停留，请检查 CLI 登录态或网络，也可切换到 Prompt 接力 / Ollama。
                  </div>
                )}
                {providerMode === 'openai_api' && elapsedSecs >= llmTimeoutSecs && (
                  <div className="text-[10.5px] text-amber-300 leading-relaxed">
                    已超过设定的 LLM 超时上限：请检查 API 地址、网络与模型可用性，或在设置面板调大「LLM 请求超时」。
                  </div>
                )}
              </div>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        {/* Input & Control Dock */}
        <div className="p-3 border-t border-slate-800/80 bg-slate-900/60 space-y-2">
          {/* Quick Command Chips */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none text-[11px]">
            <span className="text-slate-400 shrink-0">快捷指令:</span>
            {[
              {
                label: '🚀 全面分析当前分子',
                text: '根据文献标准对当前体系执行深入的弱相互作用 (IGMH) 剖析，定量量化层间 π-π 堆积相互作用与位阻排斥，结合 Sobko 知识库准则撰写专业学术报告。',
              },
              {
                label: '🎨 切换空间填充 (CPK)',
                text: '切换到空间填充模型，并分析当前分子表面位阻空间特征',
              },
              {
                label: '🔬 切换球棍模型',
                text: '切换到球棍模型，并开启原子序号',
              },
              {
                label: '🏷️ 开启原子序号',
                text: '开启原子序号显示，标出核心原子编号',
              },
              {
                label: '⚛️ 开启元素符号',
                text: '开启元素符号显示',
              },
              {
                label: '🔄 复位 3D 视角',
                text: '复位 3D 视角至最佳等角居中视角',
              },
              {
                label: '📐 计算 HOMO/LUMO 能隙',
                text: '计算体系的前线分子轨道能级阶梯与 HOMO-LUMO 能隙，评估电荷转移倾向与光电活性。',
              },
              {
                label: '⚡ Multiwfn 净电荷分析',
                text: '调用 Multiwfn 计算各原子的 CM5 与 Hirshfeld 净电荷，并输出电荷分布表格。',
              },
            ].map((chip) => (
              <button
                key={chip.label}
                disabled={running}
                onClick={() => {
                  setInputPrompt(chip.text);
                  handleSendMessage(chip.text);
                }}
                className="px-2.5 py-1 rounded-full bg-slate-950 border border-slate-800 hover:border-cyan-500/50 hover:bg-slate-900 text-slate-300 hover:text-cyan-200 transition whitespace-nowrap cursor-pointer shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {chip.label}
              </button>
            ))}
          </div>

          {/* Attached Images Preview in Input Area */}
          {attachedImages.length > 0 && (
            <div className="flex items-center gap-2 flex-wrap p-2 rounded-xl bg-slate-950 border border-slate-800">
              {attachedImages.map((img, idx) => (
                <div key={idx} className="relative group">
                  <img
                    src={img.dataUrl}
                    alt={img.name}
                    className="w-16 h-16 object-cover rounded-lg border border-slate-700"
                  />
                  <button
                    onClick={() => removeAttachedImage(idx)}
                    className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-rose-500 text-white flex items-center justify-center text-[10px] cursor-pointer"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Main Input Row */}
          <div className="flex items-end gap-2">
            <div className="flex items-center gap-1 shrink-0 pb-1">
              <Tooltip content="截取当前 3D 视口画布快照并传给大模型">
                <button
                  onClick={handleCaptureCanvas}
                  className="p-2 rounded-xl bg-slate-950 border border-slate-800 hover:border-cyan-500/50 text-slate-400 hover:text-cyan-300 transition cursor-pointer"
                >
                  <Camera className="w-4 h-4" />
                </button>
              </Tooltip>

              <Tooltip content="附加本地实验图、光谱图或文献截图">
                <button
                  onClick={() => fileInputRef.current?.click()}
                  className="p-2 rounded-xl bg-slate-950 border border-slate-800 hover:border-cyan-500/50 text-slate-400 hover:text-cyan-300 transition cursor-pointer"
                >
                  <Upload className="w-4 h-4" />
                </button>
              </Tooltip>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={handleUploadImage}
              />
            </div>

            <textarea
              ref={promptTextareaRef}
              rows={2}
              value={inputPrompt}
              onChange={(e) => setInputPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  handleSendMessage();
                }
              }}
              placeholder="向 AI Agent 发送学术分析需求或软件控制命令 (Enter 发送 · Shift+Enter 换行 · 输入框自动随内容增高)..."
              className="flex-1 min-h-[54px] max-h-[42vh] bg-slate-950 border border-slate-800 focus:border-cyan-500/60 rounded-xl p-2.5 text-xs leading-relaxed text-slate-100 placeholder-slate-600 focus:outline-none resize-none overflow-y-auto"
            />

            <button
              disabled={running || (!inputPrompt.trim() && attachedImages.length === 0)}
              onClick={() => handleSendMessage()}
              className="px-4 py-3 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-slate-950 font-bold text-xs flex items-center gap-1.5 transition cursor-pointer shadow-lg shadow-cyan-500/20 disabled:opacity-40 shrink-0"
            >
              {running ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              <span>发送</span>
            </button>
          </div>
        </div>
      </ResizablePanel>

      {/* Custom Export Modal */}
      <ExportReportModal
        isOpen={exportModalOpen}
        onClose={() => setExportModalOpen(false)}
        markdownContent={exportContent}
        sourceFilePath={inspection?.file_path}
        moleculeName={inspection?.file_name}
      />
    </div>
  );
};
