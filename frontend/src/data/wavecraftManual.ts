export interface ManualSection {
  id: string;
  tag: string;
  title: string;
  summary: string;
  steps: string[];
  tips?: string[];
  code?: string[];
  links?: Array<{ label: string; url: string }>;
}

export interface CapabilityMatrixRow {
  format: string;
  geometry: string;
  wavefunction: string;
  orbitalLevels: string;
  vibrational: string;
  excited: string;
  thermo: string;
  note: string;
}

export const CAPABILITY_MATRIX: CapabilityMatrixRow[] = [
  {
    format: '.fchk / .fch（Gaussian）',
    geometry: '✓',
    wavefunction: '✓ 完整',
    orbitalLevels: '✓',
    vibrational: '取决于内容*',
    excited: '取决于内容*',
    thermo: '取决于内容*',
    note: '最推荐格式，可直接解锁轨道等值面、电荷、键级、ESP、AIM、IGMH 等全部基于波函数的分析。',
  },
  {
    format: '.wfn / .wfx / .mwfn / .molden(.input)',
    geometry: '✓',
    wavefunction: '✓ 完整',
    orbitalLevels: '✓',
    vibrational: '—',
    excited: '—',
    thermo: '—',
    note: '含基组与 MO 系数，可用于 Multiwfn 波函数分析；ORCA 可用 orca_2mkl job -molden 生成 .molden.input。',
  },
  {
    format: '.gbw / .json（ORCA）',
    geometry: '✓（自动转换后）',
    wavefunction: '✓（自动转换）',
    orbitalLevels: '✓（自动转换后）',
    vibrational: '—',
    excited: '—',
    thermo: '—',
    note: '需本机 orca_2mkl（.json 额外需要 orca_2json）在 PATH 中，或在 Multiwfn settings.ini 配置 orca_2mklpath=。',
  },
  {
    format: '.chk（Gaussian）',
    geometry: '✓（自动转换后）',
    wavefunction: '✓（需 formchk）',
    orbitalLevels: '✓（转换后）',
    vibrational: '—',
    excited: '—',
    thermo: '—',
    note: 'WaveCraft 会调用 formchk 转为 .fchk；需在 PATH 或 Multiwfn settings.ini 配置 formchkpath=。',
  },
  {
    format: '.log / .out（Gaussian / ORCA）',
    geometry: '✓',
    wavefunction: '✗ 不含 MO 系数',
    orbitalLevels: '✓ 若日志打印本征值*',
    vibrational: '✓ 若含 freq*',
    excited: '✓ 若含 TD-DFT*',
    thermo: '✓ 若含热化学*',
    note: '文本日志仅能用于几何/能量/能级阶梯/DOS/光谱展示；轨道等值面、电荷、键级、ESP、AIM、IGMH 必须提供 .fchk / .wfn / .molden。',
  },
  {
    format: '.xyz / .pdb / .mol / .cml',
    geometry: '✓',
    wavefunction: '✗',
    orbitalLevels: '✗',
    vibrational: '—',
    excited: '—',
    thermo: '—',
    note: '仅含坐标。可用于结构预览与几何检查；电子结构分析需先做单点计算并导出波函数文件。',
  },
  {
    format: '.gjf / .com（Gaussian 输入）',
    geometry: '✓',
    wavefunction: '✗',
    orbitalLevels: '✗',
    vibrational: '—',
    excited: '—',
    thermo: '—',
    note: '仅为输入模板，尚未运行。用于查看坐标/检视输入；计算完成后请载入 .log 与 formchk 生成的 .fchk。',
  },
  {
    format: '.cub / .cube',
    geometry: '—',
    wavefunction: '✗',
    orbitalLevels: '✗',
    vibrational: '—',
    excited: '—',
    thermo: '—',
    note: '三维格点数据，可用于等值面/切片展示；不携带基函数或 MO 系数。',
  },
];

export const WAVECRAFT_MANUAL_SECTIONS: ManualSection[] = [
  {
    id: 'quickstart',
    tag: '01 · 入门',
    title: '安装、启动与数据目录',
    summary:
      'WaveCraft 是 Rust 后端 + React/Three.js 前端的本地桌面级工作台，通过 PyPI 的 wavecraft-gui 或 npm 的 @yangdw2024/wavecraft 启动，浏览器访问本机端口即可使用。',
    steps: [
      '推荐安装：pip install -U wavecraft-gui 后运行 wavecraft-gui（或已安装的 wavecraft 命令）；Node 用户可运行 npx @yangdw2024/wavecraft。',
      '启动后终端会打印 http://127.0.0.1:<端口> 访问地址；默认仅绑定回环地址，并采用单次会话令牌保护本地 API。',
      '首次启动会自动在用户数据目录创建 config/wavecraft_config.json：Windows 为 %LOCALAPPDATA%\\WaveCraft，Linux/macOS 为 $XDG_DATA_HOME/wavecraft 或 ~/.wavecraft。',
      '在源码仓库目录内运行时会使用当前目录作为数据目录（方便开发与可复现测试）；也可用 WAVECRAFT_DATA_DIR 环境变量显式指定。',
      '若端口被占用或被防火墙拦截，请确认启动日志中的实际端口，并只从本机浏览器访问；不要把端口直接暴露到公网。',
    ],
    code: [
      'pip install -U wavecraft-gui',
      'wavecraft-gui',
      '# 或：npx @yangdw2024/wavecraft',
    ],
    tips: [
      '更新版本后建议刷新浏览器缓存（Ctrl+F5）以加载最新前端资源。',
      '工作目录 workspace_runs 会保存每次 Multiwfn/ORCA 任务的输入、输出与生成文件，便于追溯与归档。',
    ],
    links: [
      { label: '在线教程 TUTORIAL', url: 'https://yangdw2024.github.io/WaveCraft/TUTORIAL.md' },
      { label: '验证报告 VALIDATION', url: 'https://yangdw2024.github.io/WaveCraft/VALIDATION.md' },
    ],
  },
  {
    id: 'multiwfn',
    tag: '02 · 引擎',
    title: 'Multiwfn 安装、自动探测与连接',
    summary:
      'WaveCraft 通过本机 Multiwfn 可执行文件完成波函数分析。首页文件中心内置「自动扫描并连接」按钮，会检查环境变量、系统 PATH、程序目录以及 Windows 常见盘符/安装目录。',
    steps: [
      '从官方下载页获取 Multiwfn 3.8（Windows 压缩包），解压到不含中文与空格的目录，例如 X:\\Multiwfn\\Multiwfn_3.8_bin_Win64\\，确认目录内存在 Multiwfn.exe。',
      '打开 WaveCraft 左侧「文件中心」，在「Multiwfn 核心配置」区域点击「自动扫描并连接」；系统会依次检查 WAVECRAFT_MULTIWFN_PATH / MULTIWFN_EXE / Multiwfnpath / MULTIWFN_PATH 环境变量、PATH、当前程序目录、用户目录（Downloads/Desktop/Documents/software/apps）以及 C~H 盘常见安装目录。',
      '若自动扫描未找到，可点击「选择或输入路径」手动粘贴 Multiwfn.exe 完整路径并保存；路径仅在文件名属于 Multiwfn / Multiwfn_noGUI 白名单时才会被接受。',
      '可选：设置环境变量 WAVECRAFT_MULTIWFN_PATH 指向 Multiwfn.exe 后重启 WaveCraft，之后每次启动都会自动连接；也可将 Multiwfn 所在目录加入系统 PATH。',
      '如需直接载入 Gaussian .chk 或 ORCA .gbw/.json，请在 Multiwfn 安装目录的 settings.ini 中配置 formchkpath= 与 orca_2mklpath=/orca_2jsonpath=（或在系统 PATH 中提供），WaveCraft 会自动调用转换。',
      '在「默认线程数」设置并行线程（建议不超过物理核心数），「Multiwfn 超时(秒)」填 0 表示不限制（推荐大体系），正数则到时强制终止整个进程树（含 cubegen 子进程）。',
    ],
    tips: [
      '连接成功后配置区会显示绿色「可执行文件已连接」，并显示探测到的 Multiwfn 版本与发布日期。',
      '若页面显示「未检测到」但磁盘上确实存在 Multiwfn，请先确认文件名正确、路径没有被引号包裹、当前用户对该目录有读取/执行权限。',
      '远程 Linux 服务器可在「Linux 服务器」工作区单独配置与探测远端 Multiwfn，不影响本机配置。',
    ],
    code: [
      '# PowerShell 永久设置环境变量（示例，按实际路径修改）',
      '[Environment]::SetEnvironmentVariable("WAVECRAFT_MULTIWFN_PATH", "X:\\Multiwfn\\Multiwfn_3.8_bin_Win64\\Multiwfn.exe", "User")',
      '# Linux/macOS',
      'export WAVECRAFT_MULTIWFN_PATH=/opt/Multiwfn/Multiwfn_noGUI',
    ],
    links: [
      { label: 'Multiwfn 官方下载页', url: 'http://sobereva.com/multiwfn/download.html' },
      { label: 'Multiwfn 官方主页', url: 'http://sobereva.com/multiwfn/' },
      { label: 'sobereva 博客', url: 'http://sobereva.com/' },
    ],
  },
  {
    id: 'formats',
    tag: '03 · 格式',
    title: '波函数格式与能力矩阵',
    summary:
      'WaveCraft 会在文件中心显示当前文件的「格式能力面板」，明确列出该文件可以执行与暂不可执行的分析，并给出具体补救命令，而不是静默失败。',
    steps: [
      '首选波函数文件：Gaussian .fchk/.fch、ORCA .molden.input/.gbw、.wfn/.wfx/.mwfn。这类文件包含基组与 MO 系数，可执行全部基于波函数的功能。',
      'Gaussian 文本日志（.log/.out）：WaveCraft 会解析几何构型、SCF 能量、打印的轨道本征值、振动频率与 TD-DFT 激发态标记；因此可以展示 HOMO-LUMO 能隙（如有本征值）、DOS/能级阶梯、IR/Raman/UV-Vis/ECD 光谱。但日志不含 MO 系数，不能绘制轨道等值面或做 ESP/AIM/电荷/键级/IGMH。补齐方法：formchk job.chk job.fchk 后载入 .fchk。',
      'Gaussian .chk：自动调用 formchk 转为 .fchk；失败时请检查 PATH 或 settings.ini 的 formchkpath=。',
      'ORCA .gbw/.json：自动调用 orca_2mkl / orca_2json 转为 .molden.input；失败时检查 PATH 或 settings.ini 的 orca_2mklpath=。',
      '仅几何文件（.xyz/.pdb/.mol/.cml）与输入文件（.gjf/.com）：仅支持结构预览与几何检查，需先在 Gaussian/ORCA 中做单点计算并导出波函数文件。',
      '能力面板中的标记来自真实解析结果（是否检出几何、能量、频率、激发态、热化学与轨道能量），不做猜测；不同程序/版本输出关键字可能存在差异，请以面板提示与文本日志为准。',
    ],
    tips: [
      '* .fchk/.fch 本身也可包含频率与激发态信息，但当前文件是否可用取决于其中是否实际写入了相应数据与解析结果。',
      'HOMO/LUMO 能隙显示「—」并不一定是错误：对文本日志，若日志未打印或未匹配到轨道本征值，则无法给出能级；对波函数文件，请检查 Multiwfn 是否连接成功。',
    ],
    code: [
      '# Gaussian: 从 chk 生成 fchk',
      'formchk job.chk job.fchk',
      '# ORCA: 生成 Molden 波函数',
      'orca_2mkl job -molden',
    ],
  },
  {
    id: 'filehub',
    tag: '04 · 文件中心',
    title: '文件中心、示例文件与能力面板',
    summary:
      '文件中心是统一入口：打开本地/上传文件、查看分子结构与关键指标（能量、电子数、HOMO-LUMO、原子/键数）、检视当前格式能力与补救建议，并管理引擎配置。',
    steps: [
      '通过文件路径输入、文件选择对话框或拖拽上传打开 .fchk/.wfn/.molden/.log/.out/.xyz 等文件；打开后会立即解析几何、轨道、能量与格式能力。',
      '预设示例文件位于 Examples 目录，可按需载入用于快速体验轨道、ESP、DOS、光谱与弱相互作用；示例目录可通过 WAVECRAFT_EXAMPLES_DIR 指定。',
      '右侧/下方的格式能力面板会用图标和文字标注当前文件支持的能力，例如「三维结构」「电子能量」「轨道能级 / TDOS / PDOS」「IR/Raman 振动光谱」「UV-Vis/ECD 电子光谱」「HOMO/LUMO 等值面」「ESP/AIM/IGMH」等。',
      '对于暂不可用的分析，面板会说明原因并给出补救步骤；进入对应工作区时也会显示同样的上下文提示，避免误以为程序出错。',
      '最近打开的文件会自动记录（最多 16 条），可在文件中心快速回访。',
    ],
  },
  {
    id: 'structure',
    tag: '05 · 三维与轨道',
    title: '三维结构、分子轨道与实空间等值面',
    summary:
      '结构/轨道工作区提供 Three.js WebGL 三维结构预览、球棍/键级渲染、表格到 3D 的高亮联动、轨道选择与等值面生成；实空间工作区支持自定义网格、ESP 映射与切片。',
    steps: [
      '在「结构与轨道」中旋转/缩放/平移分子，检查键长与原子标签；元素配色与共价半径用于自动成键与键级显示。',
      '选择 HOMO / LUMO / 任意分子轨道与等值面数值生成正负相位等值面；网格越细越平滑但耗时与内存越高，可按需选择质量或自定义格点。',
      '「ESP 表面映射」将分子表面静电势用 BGR 色标映射；当等值面数值为 0.001 a.u. 时优先复用壳层优化，修改为其他数值会自动重算完整网格，并可手动点击「重算全网格 ESP」。',
      '实空间切片/等值面可切换 f(x) 函数（电子密度、ELF、LOL、自旋密度等）；功能列表来自后端统一目录，公式与符号含义随项目显示。',
      'cubegen 并发线程限制在 4 以内；若出现内存不足会自动降低线程（最多下调到 2，再失败则禁用）并给出提示。取消或超时会终止整个进程树。',
      '复制脚本按钮可把当前 Multiwfn 指令序列复制到剪贴板，便于在终端中复现或写入论文补充材料。',
    ],
    tips: [
      '轨道等值面与 ESP 依赖完整波函数文件（.fchk/.wfn/.molden）；若当前是 .log 日志，请先在文件中心按提示生成 .fchk 后重新载入。',
      'ESP 与弱相互作用的色标/范围均作为可视化参数默认给出，不构成定量判据；研究结论请结合能量与拓扑分析。',
    ],
  },
  {
    id: 'charges-bonds',
    tag: '06 · 电子结构',
    title: '原子电荷、键级、拓扑与激发态分析',
    summary:
      '电荷工作区支持 Hirshfeld / ADCH / CM5 / RESP 等方案；键级工作区支持 Mayer / Wiberg / Fuzzy / IBSI，并支持表格行与 3D 模型联动高亮。Advanced 工作区覆盖 AIM 拓扑、芳香性、平面性（MPP/SDP）、CDFT 等。',
    steps: [
      '原子电荷：选择方案后运行 Multiwfn，表格显示元素/原子序号/电荷；支持导出 CSV 与复制脚本。电荷数值随所选方案与波函数质量变化，请勿混用不同方案的阈值。',
      '键级：运行后可查看原子对键级并排序；点击表格行或原子可高亮 3D 视图中的对应原子/键，方便核对。',
      '平面性：MPP/SDP 按原子坐标计算，输出每个原子偏离平面的距离；结果可直接用于讨论共轭骨架的扭曲程度。',
      'AIM 拓扑：显示临界点（BCP/RCP 等）与对应路径数据；芳香性模块提供 NICS、HOMA、BIRD、MCI、PDI、Shannon 指数等输出。',
      '所有分析都需要完整波函数；若在文本日志下进入这些工作区，界面会明确提示不可用原因与转换为 .fchk/.molden 的补救步骤。',
    ],
  },
  {
    id: 'spectrum',
    tag: '07 · 光谱',
    title: 'DOS 与 IR / Raman / UV-Vis / ECD / VCD 光谱绘图',
    summary:
      '光谱工作区读取 Gaussian/ORCA 输出的频率或 TD-DFT 激发态数据，使用可调 FWHM 的高斯/洛伦兹展宽生成连续谱与峰位表，并提供面向论文投稿的完整图层控制、坐标轴控制与高分辨率导出。',
    steps: [
      '选择谱类型（UV-Vis / IR / Raman / ECD / VCD）与展宽函数（Gaussian / Lorentzian），设置 FWHM（1~200 cm⁻¹ 或 nm 视类型而定）后运行；示例 .log/.out 可直接从示例列表载入。',
      '图表上方「自定义样式」展开后可选配色预设、背景/透明底、字体与字号、线宽、坐标轴框/网格、主色/次色/强调色，并可一键「应用到全部图表」与导出 PNG(600 DPI) / SVG / TIFF / PDF / JPEG / WebP。',
      '「光谱绘图控制」面板（按谱类型本地记忆）可独立控制：X/Y 轴范围与自动缩放、最大/最小刻度数与小数位、自定义轴标题、反向 X 轴（IR 默认按 cm⁻¹ 从高到低）、是否显示包络曲线、面积填充、棒状峰、峰位标注，以及它们各自的颜色、线宽、透明度。',
      '峰位标注可设置最多标注峰数（Top-N）与相对强度阈值（0~100%，相对最强峰），避免弱峰标签互相遮挡；可单独关闭标注或棒状峰以获得干净的曲线图。',
      'UV-Vis 双 Y 轴可显示振子强度 f（右侧轴）并单独设置范围与自动适配；所有开关与数值都会直接影响当前画面与导出结果（SVG/PNG 同步反映）。',
      '谱峰表列出位置、强度、波长/能量与标签，可导出 CSV/JSON/Word/LaTeX 供论文与补充材料使用。',
    ],
    tips: [
      'IR 通常用波数 cm⁻¹ 从高到低（4000→400）显示，Raman/UV-Vis 通常从低到高；可用「反向 X 轴」按自己的作图习惯调整，软件不替你判定科学结论。',
      '展宽 FWHM 是可视化参数，不同 FWHM 会改变峰高与分辨率；论文中应明确写出展宽函数与半峰宽以便复现。',
      '若某类谱不可用，请确认日志/输出中确实包含频率或 TD-DFT 激发态信息，或按文件中心提示补全计算后重新载入。',
    ],
  },
  {
    id: 'weak',
    tag: '08 · 弱相互作用',
    title: 'IGMH / RDG / NCI 与自由散点图',
    summary:
      '弱相互作用工作区提供 IGMH、RDG、NCI 等分析与 sign(λ2)ρ 散点图。横轴严格标注为 sign(λ₂)ρ (a.u.)，δg / RDG 为纵轴；须正确指定片段，否则界面会提醒补全片段定义。',
    steps: [
      '加载二聚体/多片段波函数文件后，在弱相互作用工作区选择 IGMH 或 RDG/NCI；若未指定片段，界面会持续提示先填写片段原子（如 1-30）或明确选择整体体系，避免把分子内相互作用误当分子间相互作用。',
      'IGMH 生成 δg_inter 与 sign(λ₂)ρ (a.u.) 数据及 output.txt，可在 3D 等值面与自由散点图之间切换；散点图支持自由 X/Y 轴范围与展示开关。',
      '色标默认与 Multiwfn 官方 IGM_inter.vmd 保持一致：BGR 色阶，sign(λ₂)ρ 范围 [-0.05, +0.05] a.u.；该范围只是常用默认可视化窗口，可按体系修改为 ±0.03、±0.02 等，并在图注中如实说明。',
      '颜色定性含义：蓝端（负值）偏吸引作用（氢键/卤键等），绿区（约 0）对应范德华/π-π 弱接触，红端（正值）对应电子耗散/排斥或芳环/稠环中心 (RCP) 等特征，并不必然等于位阻冲突。',
      '可一键复制 VMD/Tachyon 渲染脚本，便于在 VMD 中复现论文级球棍+等值面出图；表格行与 3D 视图支持高亮联动。',
    ],
    tips: [
      '定量结论请结合结合能 ΔE（含 BSSE 校正）、sobEDA/SAPT 或 AIM BCP 等证据，不宜仅凭单张色图下结论。',
      '等值面数值、不透明度和色标范围都是用户可调参数，导出图片时请确保当前参数被记录在图注/补充材料中。',
    ],
    links: [
      { label: 'sobereva.com 弱相互作用色彩标准说明', url: 'http://sobereva.com/494' },
    ],
  },
  {
    id: 'ai',
    tag: '09 · AI 与 CLI',
    title: 'AI 智能体与官方 CLI 桥接排障',
    summary:
      'AI 工作区支持四种模式：OpenAI 兼容 API、Prompt 接力（零 Key）、本机官方 CLI 桥接（Gemini / Codex / Claude / local-browser-mcp）与本地 Ollama。CLI 桥接直接以参数数组启动官方 CLI，不经过 cmd.exe /C，并带管道排空与进程树终止。',
    steps: [
      '「Prompt 接力」最稳妥：WaveCraft 在本地调用 Multiwfn 算完真实数据并生成专业提示词，一键复制到任意网页 AI，再把回复粘贴回 WaveCraft 渲染 KaTeX 报告；零 API Key、零封控风险。',
      '「本机官方 CLI 桥接」复用你已在本机登录的官方 CLI：安装后先在系统终端直接运行一次完成登录（如 codex login、claude、gemini），确认 CLI 能在终端正常回答，再回到 WaveCraft 选择对应提供方。',
      '界面会显示当前提供方的可执行文件路径、将要执行的命令预览与安装/登录步骤；点击「测试桥接」会用固定短提示词实际调用一次并返回耗时、退出码、诊断建议与 stderr/stdout 末尾，便于定位是未安装、未登录、网络问题还是策略限制。',
      '重要：Google 已停止 Gemini CLI 对个人 Google 账号（Gemini Code Assist for individuals）的免 Key OAuth 通道，CLI 会报 “This client is no longer supported for Gemini Code Assist for individuals… migrate to Antigravity”。遇到该错误请改用 Codex CLI / Claude Code CLI / Ollama / OpenAI 兼容 API / Prompt 接力；企业账号需设置 GOOGLE_CLOUD_PROJECT 或 GOOGLE_CLOUD_PROJECT_ID 完成企业登录。',
      'WaveCraft 启动 Gemini CLI 时会注入 GEMINI_CLI_TRUST_WORKSPACE=true（避免非交互模式下因目录未信任 exit 55）、NO_COLOR=1 与 TERM=xterm-256color；若仍失败，测试结果会给出中文诊断。',
      'CLI 桥接超时（默认 120s，范围 15~600s）可调大；超时或取消后会通过 taskkill /T 终止整个进程树，避免 MCP 子进程占用管道导致界面一直「思考中」。等待期间界面会显示已等待秒数与超时设置，便于判断是否继续等待。',
      'LLM API 超时（默认 120s，10~600s）、Multiwfn 超时（0 = 不限制）与 max_tokens、temperature 均在配置面板可调；弱相互作用请求会按需调用 Multiwfn IGMH 并注入实测散点统计，不主动执行未请求的重计算。',
    ],
    tips: [
      '若使用 local-browser-mcp，需要本机 Chrome/Edge 已登录对应账号并允许 CDP 调试；它不提取 Cookie，仅做单次确定性提问。',
      '模型接口地址与 API Key 可来自配置面板或后端环境变量/配置文件；不要把包含密钥的配置提交到 Git。',
      'AI 输出仅作辅助分析，任何数值请以 Multiwfn 原始输出与人工核对为准。',
    ],
    code: [
      '# 在终端逐一验证 CLI 是否可用',
      'codex login',
      'codex exec --skip-git-repo-check "Reply OK only"',
      'claude -p "Reply OK only"',
      'gemini -p "Reply OK only"',
      '# 本地 Ollama',
      'ollama serve',
      'ollama pull qwen2.5:7b',
    ],
  },
  {
    id: 'remote',
    tag: '10 · 远程',
    title: 'Linux 服务器、SSH 与调度器',
    summary:
      '「Linux 服务器」工作区通过 SSH（密码、私钥或 WSL）连接远程节点，探测并切换远端 Multiwfn 路径，支持文件上传/下载、目录浏览、调度器（SGE/Slurm/PBS）感知的作业提交与日志读取。',
    steps: [
      '新建服务器配置：填写主机、端口（默认 22）、用户名，以及密码或私钥路径；WSL 模式可选择发行版名称。建议使用 SSH 密钥并限制私钥文件权限。',
      '点击「测试连接」：后端会返回远程主目录、uname、CPU 型号/核心数、探测到的调度器与候选 Multiwfn 路径，便于确认环境并切换到远端 Multiwfn。',
      '在文件面板浏览远端目录（自动识别量子化学常见扩展名），可上传本地波函数/输入文件、下载远端结果（.log/.out/.fchk 等）。',
      '提交计算时选择队列/作业脚本模板或使用调度器命令；终端面板会考虑当前 shell 与调度器环境，支持实时查看作业输出与读取日志。',
      '公开 Web 超算/受限网关（禁止直连 22 端口）可参考 HPC Web Copilot 的浏览器终端协同方式；WaveCraft 本身只负责标准 SSH 连接与本地文件传输。',
    ],
    tips: [
      '不要把密码/私钥写入仓库或共享截图；配置文件保存在本机用户数据目录。',
      '远端计算结果下载到本地后，按第 3 节能力矩阵选择 .fchk/.molden 进行后续分析。',
    ],
  },
  {
    id: 'export',
    tag: '11 · 导出与界面',
    title: '导出中心、图表样式与自适应界面',
    summary:
      '所有图表与 3D 图均可导出为高分辨率图片或多格式数据；界面采用可拖拽/自适应面板，不预设固定面板尺寸，并提供系统级外观主题。',
    steps: [
      '图表导出：支持 PNG（最高 600 DPI）、SVG（矢量，可直接进 Illustrator/Inkscape）、TIFF、PDF、JPEG、WebP；透明背景与当前图层开关会同步反映到导出结果。',
      '图表样式工具栏：预设、背景（纯白/浅灰/深色/透明无底）、字体族与字号、线宽缩放、字重、调色板、坐标轴框（完整边框或 L 型坐标轴）、网格显隐、主/次/强调色；可「应用到全部图表」保持论文多图风格一致。',
      '3D 视图与报告：导出当前相机下的 PNG 或复制 Multiwfn/VMD 脚本；AI 报告支持渲染 Markdown 与 KaTeX 公式并导出。',
      '工作区拆分面板可拖动分隔条调整比例；抽屉（如手册）可拖拽左边缘自由改变宽度，宽度偏好会保存在本地；最大化按钮可在专注模式与标准模式间切换。',
      '外观设置支持主题/配色/密度切换，随系统或手动选择；所有设置保存在浏览器本地或配置文件，不随版本升级丢失。',
    ],
  },
  {
    id: 'faq',
    tag: '12 · FAQ',
    title: '常见问题与故障排查',
    summary: '汇总安装、引擎探测、格式能力、CLI 桥接与浏览器连接的常见现象、原因与处理办法。',
    steps: [
      '页面提示无法连接本地引擎：确认启动 wavecraft-gui 的终端仍在运行，查看实际监听端口；刷新页面；若刚重启服务请刷新以重新获取会话令牌。',
      '访问返回 401：本地 API 需要会话令牌，通常由页面自动刷新；若长期出现，请刷新页面或检查是否用其他标签页/容器覆盖了会话。',
      '文件中心显示「未检测到 Multiwfn」：点击「自动扫描并连接」；仍失败时按第 2 节手动填写 Multiwfn.exe 完整路径并保存，或设置 WAVECRAFT_MULTIWFN_PATH 后重启。',
      'HOMO/LUMO 显示「—」：文本日志需先确认日志里有 orbital eigenvalues；更推荐载入 .fchk/.wfn/.molden。波函数文件仍缺失时检查 Multiwfn 是否已连接（部分字段依赖 Multiwfn 解析）。',
      '轨道/ESP/电荷/键级/IGMH 工作区提示不可用：当前文件是 .log/.out/.xyz/.gjf 等不含 MO 系数的格式；按能力面板提示用 formchk 或 orca_2mkl 生成波函数文件后重新载入。',
      '载入 .chk 失败：本机缺少 formchk 或 Multiwfn settings.ini 未配置 formchkpath；安装 Gaussian 并将 formchk 加入 PATH，或在 settings.ini 中指定完整路径。',
      'AI CLI 测试失败：先看诊断建议与 stderr 末尾；常见为未安装（检查 PATH 后重启 WaveCraft）、未登录（终端执行登录命令）、目录未信任（WaveCraft 已注入环境变量，仍失败可手动运行一次 CLI）、或 Gemini 个人账号通道已停服（改用 Codex/Claude/Ollama/Prompt 接力）。',
      'AI 一直显示「思考中」：查看已等待时间与超时设置；CLI 卡住超过设定时间会自动终止进程树并返回诊断；可调大 cliTimeoutSecs 或改用更稳定的引擎。',
      'Multiwfn 计算卡住或需要中止：在任务面板点击取消，后端会终止 Multiwfn 及其 cubegen 子进程；超时设为 0 时不会自动终止。',
      '中文路径或空格：建议把 Multiwfn 解压到纯英文无空格路径；Windows 下工作目录同样避免包含特殊字符。',
      '导出图片模糊：优先使用 SVG/PDF 矢量格式；位图导出请选择 PNG 600 DPI 并在导出前最大化图表。',
    ],
    tips: [
      '提交问题/反馈前可先运行内置自检与示例文件，确认本机 Multiwfn 版本与许可证状态正常。',
      '如需彻底重置配置，备份并删除用户数据目录下的 config/wavecraft_config.json 后重启即可重新自动探测。',
    ],
  },
];
