<div align="center">

# WaveCraft

**基于 Rust + WebGL 的高性能 Multiwfn 3.8 / 2026.12 量子化学波函数可视化分析工作台**

[![CI](https://github.com/yangdw2024/WaveCraft/actions/workflows/ci.yml/badge.svg)](https://github.com/yangdw2024/WaveCraft/actions/workflows/ci.yml)
[![PyPI](https://img.shields.io/pypi/v/wavecraft-gui.svg)](https://pypi.org/project/wavecraft-gui/)
[![npm](https://img.shields.io/npm/v/@yangdw2024/wavecraft.svg)](https://www.npmjs.com/package/@yangdw2024/wavecraft)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

[English](README.md) | 简体中文 | [完整实战教程](docs/TUTORIAL.md) | [科学验证报告](docs/VALIDATION.md)

</div>

---

WaveCraft 采用原生 **Rust** 计算与解析核心（Tokio 异步隔离 Multiwfn 进程池、128 KB 零拷贝早停流式解析器、双精度 `f64` Gaussian Cube 与 Marching Cubes 引擎）与 **React 19 + TypeScript + Three.js (WebGL)** 科研工作台相结合，支持 **6 套精致暗色 + 3 套明亮白底主题**、**全局字体切换**（系统默认、微软雅黑、楷体、宋体、`Times New Roman`、`Georgia`、`Arial`、等宽及自定义字体，字号 `12–26 px`）与 **4 大可折叠侧边栏分组**，将 Multiwfn 升级为直观、可复现、支持顶刊级出图的分析平台。

## 真实渲染效果预览

| 3D 前线分子轨道（HOMO 正负双相等值面） | ESP 静电势映射表面（ρ = 0.001 a.u. · 双单位 BWR 色标） |
| :---: | :---: |
| ![HOMO 轨道等值面](docs/assets/wavecraft_orbital_homo.png) | ![ESP 双单位 BWR 映射表面](docs/assets/wavecraft_esp_bwr.png) |

| 弱相互作用分析（NCI / RDG 散点图与 3D BGR 等值面） |
| :---: |
| ![NCI RDG 弱相互作用](docs/assets/wavecraft_nci_rdg.png) |

---

## 模块全景导览（侧边栏 4 大分组 · 14 个工作台）

### ① 数据与 3D 视口
| 工作台 | 核心能力与亮点 |
| :--- | :--- |
| **波函数中心** | 系统原生文件弹窗零拷贝直读（支持数 GB 大文件，128 KB 早停解析 189.4 MB OPV 二聚体仅 **20.5 ms**）；内置 Multiwfn `examples/` 示例库检索、最近文件记录、引擎路径与线程配置。 |
| **3D 结构与轨道** | 球棍 / 空间填充 (CPK) / 线框 / 甘草棒渲染；原子测距/键角/二面角、框选/套索选区与撤销重做；HOMO/LUMO 等值面提取（6 套期刊相位配色自适应换行）、2×–4× 透明/白底出版级出图。 |
| **实空间分析** | 14 种实空间函数（电子密度、ELF、LOL、拉普拉斯等）2D 切面热图与 3D 体渲染；**ESP 映射表面**（$\rho = 0.001\text{ a.u.}$，VMD BWR 双单位 `kcal/mol` + `a.u.`/`eV` 色标）；有界 `float32`-LE 分块流式读取与系统可用内存预算护栏。 |

### ② 电子结构与光谱
| 工作台 | 核心能力与亮点 |
| :--- | :--- |
| **原子电荷** | 支持 **20 种电荷方案**（含 Multiwfn `2026.12.11+` 新增 `HLY` / `MMFF94` / `AM1-BCC` / `ABCG2`，旧版 `3.8` 自动 Fail-Closed 拦截防串菜单），支持 3D 电荷映射着色与多模型横向对比导出三线表。 |
| **键级分析** | Mayer、Wiberg、Fuzzy (FBO)、Laplacian (LBO)、Mulliken、IBSI 等键级分析，交互式表格 + 柱状图 + CSV/Word 三线表/LaTeX 导出。 |
| **轨道成分** | **单分子轨道成分与能级阶梯** + **多分子 HOMO/LUMO 能级对比图**（空心柱 / 实心柱 / 能级线、自适应列宽、可选透明背景轨道缩略图、参考能级线、`FloatingPlotCard` 浮窗调参）。顶部切换分子时自动保留对比列表！ |
| **DOS 态密度** | Gaussian/Lorentzian 展宽 TDOS、HOMO/LUMO 标记与带隙标注；支持 `ACS 粗体` / `Nature 极简` 等期刊预设及 7 种格式导出。 |
| **光谱分析** | **ORCA 4–7 & Gaussian** IR / Raman / UV-Vis / ECD / VCD / NMR 解析（自动兼容 UTF-16LE/UTF-8/GBK）；IR 默认 X/Y 双反轴；**点击振动峰表格同步触发 GaussView 式 3D 简正振动动画与位移矢量箭头**；内置 **多分子光谱叠加对比**（默认 0–1 归一化）。 |
| **弱相互作用** | NCI(RDG) / IGM / IGMH / mIGM / IRI / DORI 全套分析；BFS 共价键连通分子检测防误切；`sign(λ₂)ρ` 规范排版与双色标同步；实时预览 + 100% 原始全量二进制散点流（70 万+ 点级）。 |

### ③ 高级与导出工具
| 工作台 | 核心能力与亮点 |
| :--- | :--- |
| **高级量子工具** | QTAIM 临界点、芳香性（HOMA/Bird/PDI/FLU/MCI/Shannon）、Fuzzy LI/DI 矩阵、概念 DFT（OW-Fukui）、**片段偶极矩**（BFS 自动分片 + 每片段独立样式/显隐）、MPP/SDP 平面性与 3D $d_s$ BWR 着色、ESP 定量描述符、**异步多分子批量队列**（最高 500 分子、断点续跑）。 |
| **全功能菜单 (`CLI`)** | 30 类 / 120+ 官方菜单模板 + 嵌入式**实时交互 Multiwfn 终端** + 原始命令逃生舱 + 自定义模板 JSON 导入导出 + Linux `.sh` / Windows `.bat` 脚本生成。 |
| **导出与归档** | 自定义导出目录与报告选项；完整 **归档历史记录、覆盖前自动备份与一键回滚**；分析产物扫描复用（避免重复跑 Multiwfn）；RFC 5987 中文文件名无乱码下载。 |

### ④ 智能体与超算
| 工作台 | 核心能力与亮点 |
| :--- | :--- |
| **AI 量子智能体** | **Prompt 接力（默认零 Key、零风控）**、本地 **Ollama** 离线模型、白名单官方 CLI 桥接（`codex` / `gemini` 等）与自定义 OpenAI 兼容端点（严格防 SSRF 与防服务端 Key 外泄）；Markdown + KaTeX 渲染全程经 `DOMPurify` 净化。 |
| **Linux 智算中心** | 自动扫描本机 `~/.ssh/config` 与 WSL2 发行版；SFTP 文件浏览/编辑/同步、远程交互终端、远程 Multiwfn 卸载、100% 只读节点探空（Slurm/SGE/PBS）与安全作业脚本生成；配置落盘自动剥离密码与私钥。 |

---

## 科学验证摘要

WaveCraft 建立了公开、可复现的 [**Scientific Validation Suite**](tests/scientific_validation/)（包含 16 个自包含标准测试集与 15 个真实 Multiwfn 交叉验证体系）。完整误差矩阵请参见 [**`docs/VALIDATION.md`**](docs/VALIDATION.md)。

| 验证维度 | 权威外部基准 | 实测结果 |
| :--- | :--- | :--- |
| Gaussian Cube 逐点数值解析（53 万格点） | 独立 `f64` 参考解析器 | 最大逐点误差 **`0.000e+00`**（门槛 `< 1e-6`） |
| Marching Cubes 表面积（`H2O` / `CH3Cl`，$\rho=0.001$） | Multiwfn Menu 12（`43.15` / `80.87 Å²`） | **`43.29`**（**0.31%**）/ **`81.06 Å²`**（**0.24%**） |
| Marching Cubes 包围体积（`H2O` / `CH3Cl`） | Multiwfn Menu 12（`26.24` / `63.16 Å³`） | **`26.40`**（**0.60%**）/ **`63.49 Å³`**（**0.52%**） |
| 前线轨道能隙（闭壳层 / 开壳层 UKS / ECP Pt·Au） | 真实 Multiwfn（9 个 `.fch/.fchk` 体系） | 全部 **`0.0000 eV`** 偏差 |
| 189.4 MB OPV 二聚体 128 KB 早停流式解析 | 216 原子、2,096 轨道真实 `.fchk` | **`20.53 ms`** 完成解析 |

---

## 快速启动

### 方式一：npm / npx 启动（推荐跨平台，优先自动下载校验三端原生预编译包）
```bash
npx @yangdw2024/wavecraft
```
> 自带 `release.yml` 三端原生预编译矩阵（`windows-x86_64`、`linux-x86_64`、`macos-arm64`）与 `SHA256SUMS.txt` 严格校验，**摆脱系统 Python / PEP 668 限制**；若离线或旧版本无预编译包则自动回退至 PEP-668 友好的 Python 启动器。

### 方式二：PyPI 安装
```bash
pip install -U wavecraft-gui
wavecraft
```
*(Debian 12 / Ubuntu 24.04 / Homebrew macOS 可使用 `pipx install wavecraft-gui` 或 `uv tool install wavecraft-gui`)*

### 方式三：GitHub Releases 绿色便携包
前往 [Releases](https://github.com/yangdw2024/WaveCraft/releases) 下载对应系统压缩包，解压后直接运行 `wavecraft-app`（或 `wavecraft-app.exe`）。

### 方式四：从源码构建（Windows / Linux / macOS）
```bash
cd frontend && pnpm install --frozen-lockfile && pnpm run build && cd ..
export Multiwfnpath=/path/to/Multiwfn_2026.12.11_bin_Linux_noGUI   # Linux / macOS
cargo run --release --bin wavecraft-app -- --port 18420
```

默认监听 `http://127.0.0.1:18420`，支持 `--port <PORT>`、`--no-open`、`--self-test`、`--version`。

---

## 常见错误与排错速查

| 现象 / 报错 | 原因与解决方法 |
| :--- | :--- |
| 运行 ESP / 电荷 / 键级 / AIM / IGMH 报 `400` | 当前加载的是纯坐标或日志（`.log`/`.out`/`.xyz`/`.pdb`），不含波函数。请用 `formchk job.chk job.fchk` 或 `orca_2mkl job -molden` 生成 `.fchk`/`.molden.input`/`.wfn` 后打开。 |
| 选 `HLY` / `MMFF94` / `AM1-BCC` / `ABCG2` 被拦截 | 这 4 种方法为 **Multiwfn `2026.12.11+` 新增（Menu 7 `27..30`）**；旧版 `3.8 (2026-Jan-7)` 会静默退化到 Hirshfeld，因此 WaveCraft 主动拦截。请升级至最新 Multiwfn。 |
| Linux 下 `AM1-BCC` / `ABCG2` 偶有 SCF 偏差 | 官方 `Multiwfn_noGUI 2026.12.11` Linux 构建在 `CH3Cl.fchk` 上存在上游 NDDO SCF 数值差异（BCC 位移一致），详见 [docs/VALIDATION.md](docs/VALIDATION.md)。 |
| ORCA 输出 `.out` 在 Windows 下无法识别光谱 | Windows PowerShell `orca job.inp > job.out` 默认输出 UTF-16LE；WaveCraft 已内置自动解码，若仍无光谱请确认输入包含 `FREQ` / `TDDFT` 且未截断。 |
| 加载 `.gbw` / `.chk` 自动转码失败 | 跨版本 ORCA `.gbw` 或跨平台 `.chk` 二进制不兼容；请在原计算环境导出 `.molden.input` 或 `.fchk`。 |
| IGMH 分子间等值面为空或提示切断共价键 | 未分片段时 Multiwfn 仅计算分子内 `δg_intra`；请点击「一键自动填入片段」（例如 `1-6; c`，`c` 为其余原子互补集）。 |
| Linux/macOS 执行 `pip install` 报 `externally-managed-environment` | 系统触发 PEP 668 保护；请使用 `npx @yangdw2024/wavecraft`、`pipx install wavecraft-gui` 或 `uv tool install wavecraft-gui`。 |
| 自定义指令报 `forrtl 59` / `forrtl 24` | `59` 为输入参数类型错误（例如偶极参考点 `-10` 需两行：坐标 + 单位 `1/2`）；`24` 为指令提前结束或缺退出符 `q`。 |
| 导出图片会不会混入界面背景色或白底？ | 不会。切换深色/亮白主题、字体与字号只作用于 UI 壳层，3D 视口与图表「出版出图」始终使用独立的透明底或纯白底。 |

---

## 已知边界与局限

- **Multiwfn 菜单版本契约**：自动化指令流基于 **Multiwfn `2026.12.11`**（并兼容 `3.8 / 2026-Jan-7`）校准；旧版 3.7 请使用「全功能菜单」原始指令流。
- **超大网格降采样**：当 Cube 任一维 > 160 时，WebGL 实时等值面按步长 2 抽稀；定量表面指标请始终以 Multiwfn Menu 12 为准。
- **周期性体系（实验性）**：`crates/wavecraft-core/src/pbc.rs` 提供的 `.cif`、VASP `POSCAR`/`DOSCAR`/`EIGENVAL`、CP2K `.pdos` 解析及超胞扩展仍属 **Experimental / 尚未纳入外部基准验证**。
- **外部引擎依赖**：WaveCraft 不内置分发 Multiwfn 本体，请从 [Multiwfn 官网](http://sobereva.com/multiwfn/) 下载。

## 发布地址

- **GitHub**: https://github.com/yangdw2024/WaveCraft
- **PyPI**: https://pypi.org/project/wavecraft-gui/
- **npm**: https://www.npmjs.com/package/@yangdw2024/wavecraft
- **完整实战教程**: [docs/TUTORIAL.md](docs/TUTORIAL.md)
- **科学验证报告**: [docs/VALIDATION.md](docs/VALIDATION.md)
