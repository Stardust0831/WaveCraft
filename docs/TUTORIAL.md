# WaveCraft 完整科研实战教程（出版级出图 · 规范三线表 · 批量队列 · Multiwfn 3.8 兼容指南）

> **WaveCraft** 是基于 **Rust + React + Three.js WebGL** 构建的开源免费 **Multiwfn 3.8** 图形化工作台与出版级可视化辅助工具。  
> 所有波函数核心数值计算均由您本机或超算的官方 **Multiwfn** 执行（结果 100% 忠实于 Multiwfn），WaveCraft 负责安全子进程调度、自动二进制格式转码、高速 Marching Cubes 3D 网格提取、顶刊级 2D/3D 论文出图、学术三线表导出及大批量分子异步队列处理。

---

## 目录

1. [安装与环境配置](#1-安装与环境配置)
2. [支持的量子化学输入格式与自动转码（ORCA / Gaussian）](#2-支持的量子化学输入格式与自动转码orca--gaussian)
3. [核心分析模块与顶刊级出图/出表实战](#3-核心分析模块与顶刊级出图出表实战)
   - [3.1 HOMO / LUMO 前线分子轨道与几何结构](#31-homo--lumo-前线分子轨道与几何结构)
   - [3.2 静电势表面（ESP）与定量表面描述符](#32-静电势表面esp与定量表面描述符)
   - [3.3 弱相互作用（IGMH / IGM / mIGM / NCI(RDG) / IRI / DORI）](#33-弱相互作用igmh--igm--migm--ncirdg--iri--dori)
   - [3.4 偶极矩 / 多极矩与分子平面性（MPP / SDP）](#34-偶极矩--多极矩与分子平面性mpp--sdp)
   - [3.5 红外 / 拉曼 / 紫外-可见 / 圆二色光谱（IR / Raman / UV-Vis / ECD / VCD）](#35-红外--拉曼--紫外-可见--圆二色光谱ir--raman--uv-vis--ecd--vcd)
   - [3.6 态密度（TDOS）与轨道成分分析](#36-态密度tdos与轨道成分分析)
   - [3.7 原子电荷、键级、QTAIM 拓扑、芳香性与概念 DFT](#37-原子电荷键级qtaim-拓扑芳香性与概念-dft)
4. [出版级图表样式、多格式导出与学术三线表总表](#4-出版级图表样式多格式导出与学术三线表总表)
5. [异步多分子批量处理队列（支持百分子级筛选）](#5-异步多分子批量处理队列支持百分子级筛选)
6. [全功能指令控制台、自定义模板导入导出与脚本生成](#6-全功能指令控制台自定义模板导入导出与脚本生成)
7. [远程 Linux 超算联动（零插件自动发现 SSH）与 AI 量子智能体](#7-远程-linux-超算联动零插件自动发现-ssh与-ai-量子智能体)
8. [升级 Multiwfn 后的兼容性自检与常见问题排错](#8-升级-multiwfn-后的兼容性自检与常见问题排错)

---

## 1. 安装与环境配置

### 1.1 前置要求
- **Multiwfn 3.8**（推荐官方最新版）：请从 [Multiwfn 官网](http://sobereva.com/multiwfn/) 下载并解压到**纯英文且无空格的目录**（如 `<Multiwfn_Dir>/Multiwfn_3.8_bin_Win64`）。
- 建议配置系统环境变量 `Multiwfnpath` 指向 Multiwfn 解压目录（也可在 WaveCraft 首页手动指定 `Multiwfn.exe` 路径）。

### 1.2 安装与启动 WaveCraft

| 渠道 | 命令 / 方式 | 适用人群 |
|---|---|---|
| **Python / PyPI（推荐）** | `pip install -U wavecraft-gui` 后运行 `wavecraft` | Windows / 科研 Python 环境 |
| **npm / Node.js** | `npx @yangdw2024/wavecraft` | 已安装 Node.js 环境 |
| **GitHub Release 绿色版** | 下载最新 Release 的压缩包解压运行 `wavecraft-app.exe` | 零依赖双击即用 |
| **源码编译（Linux / macOS / Windows）** | `cd frontend && npm ci && npm run build && cd .. && cargo build --release` | 开发者与 Linux/macOS 用户 |

常用命令行参数：
```bash
wavecraft                     # 启动服务并自动打开应用窗口
wavecraft --port 19420        # 指定本地端口
wavecraft --no-open           # 仅启动后台服务，不自动弹浏览器
wavecraft --self-test         # 一键运行 9 模块 Multiwfn 契约自检（约 2 秒）
wavecraft --version           # 查看当前版本号
```

---

## 2. 支持的量子化学输入格式与自动转码（ORCA / Gaussian）

| 量化程序 | 推荐优先格式 | 二进制格式自动转码支持 | 注意事项 |
|---|---|---|---|
| **Gaussian 09 / 16** | `.fchk` / `.fch` / `.wfn` / `.wfx` | **`.chk`**：自动按 `settings.ini` (`formchkpath=`) → `GAUSS_EXEDIR` / `G16ROOT` / `G09ROOT` → `PATH` 发现 `formchk` 并自动转 `.fchk` | `.chk` 绑定平台与版本，跨机器传文件强烈建议先在集群上用 `formchk` 转为 `.fchk` |
| **ORCA 5 / 6** | `.molden` / `.wfn` / `.wfx` | **`.gbw` / `.json`**：自动按 `settings.ini` (`orca_2mklpath=`) → `ORCA_DIR` → `PATH` 发现 `orca_2mkl` / `orca_2json` 完成转换 | 跨版本 ORCA（如用 ORCA 6 算的 `.gbw` 却装了 ORCA 5 的 `orca_2mkl`）会导致二进制不兼容，推荐用计算同版本 ORCA 导出 `.molden.input` |
| **Multiwfn / 通用** | `.mwfn` / `.molden` / `.cub` / `.cube` / `.xyz` / `.pdb` | 原生直读 | 光谱分析（IR / Raman / UV-Vis / ECD / VCD）请直接加载 Gaussian `.log` / `.out` |

> **说明**：WaveCraft 采用**零拷贝直读**（通过本地文件选择器直接传入绝对路径），读取数 GB 的大分子 `.fchk` / `.molden` 不会复制多余副本；所有临时运行目录均在 `workspace_runs/` 下自动按 LRU 保留最近 50 次并清理旧缓存，不会撑爆硬盘。

---

## 3. 核心分析模块与顶刊级出图/出表实战

### 3.1 HOMO / LUMO 前线分子轨道与几何结构
- **入口**：左侧栏 **「3D 结构与轨道」**
- **操作流程**：
  1. 加载波函数后，右侧自动识别 `HOMO-1`、`HOMO`、`LUMO`、`LUMO+1` 快捷按钮及对应能量（eV）与占据数；
  2. 网格精度选择：**粗糙**（预览）、**中等**（日常平衡）、**精细**（期刊投稿推荐）；
  3. 点击 **「计算并渲染 3D 分子轨道」**，Rust Marching Cubes 实时提取正/负双相等值面，拖动 `Isovalue` 滑条（常用 `±0.020` 或 `±0.030 a.u.`）即时重绘；
  4. 点击 3D 视口右上角 **「出版出图」**，选择 **透明背景 / 纯白底** + **3× / 4× 超采样**，导出 **PNG (600 DPI) / TIFF (600 DPI) / PDF (ACS 6.5 in)**；
  5. 下方 **「共价键几何参数表」** 与 **「笛卡尔原子坐标 (Å)」** 均支持一键导出 **CSV / Word 三线表 / LaTeX `booktabs` / JSON**（直接用于论文 SI 的 XYZ 坐标表与键长表）。

### 3.2 静电势表面（ESP）与定量表面描述符
- **入口**：左侧栏 **「实空间分析」**（3D 映射表面 + 2D 切面）与 **「高级量子工具 → ESP 分子表面定量分析 (Menu 12)」**
- **顶刊出图规范**：
  1. 在「实空间分析」点击 **「ESP 映射表面（BWR 蓝白红）」**，默认在 $\rho = 0.001\text{ a.u.}$ 电子密度等值面上映射静电势；
  2. 色标严格遵循 VMD BWR 规范：**蓝（负电势/富电子）→ 白（中点）→ 红（正电势/缺电子）**，内置 CODATA 精确换算（$1\text{ a.u.} = 627.5095\text{ kcal mol}^{-1} = 27.2114\text{ eV}$）；
  3. 对阳离子/阴离子体系，系统自动检测表面极值范围，避免整面过饱和全红/全蓝；也可手动设定统一色标（如 `-0.042 ~ +0.028 a.u.`）以保证一组对比分子的色标完全一致；
  4. 支持一键导出 **带双单位色标（`kcal/mol` + `a.u.`/`eV`）的 3D 透明/纯白图**，或**单独导出 300 DPI 双单位统一色标 PNG** 供多图拼版；
  5. 在「高级量子工具 → ESP 分子表面定量分析」计算 $V_{s,\min}$、$V_{s,\max}$、$\text{MPI}$、$\sigma^2_{\text{tot}}$、$\nu$、$\Pi$、极性面积比、分子体积与密度，并直接导出 **Word 三线表 / LaTeX**。

### 3.3 弱相互作用（IGMH / IGM / mIGM / NCI(RDG) / IRI / DORI）
- **入口**：左侧栏 **「弱相互作用」**
- **多片段定义（IGMH / IGM / mIGM）**：
  - 点击 **「+ 多片段」** 可定义 **2 个、3 个或更多片段**（如水三聚体 `1-3; 4-6; 7-9`，或任意体系 `1-5; 6-14; c`，其中 `c` 表示剩余原子互补集）；
  - 也可直接在 3D 分子上框选/点选原子自动填入片段编号；
  - 后端自动适配波函数文件（`.wfn/.fch/.fchk/.molden/.gbw`）与纯坐标文件（`.xyz/.pdb`）的 Multiwfn 菜单差异，并在执行前校验原子序号越界。
- **高保真 100% 全点散点图**：
  - 实时预览采用高达 **120,000 点** GPU 2D Canvas 亚像素渲染（彻底消除高格点下的“断层缺口”和离散感）；
  - 点击导出出版级散点图时，自动向后端拉取 **100% 原始全量二进制浮点流**（实测可稳定渲染数十万至百万级原始散点），支持 **7 套期刊配色预设 + 透明背景 + 7 种格式导出**，与 Multiwfn 官方 `IGMscatter.gnu` + `gnuplot` 逐点一致。

### 3.4 偶极矩 / 多极矩与分子平面性（MPP / SDP）
- **入口**：左侧栏 **「高级量子工具」**
- **偶极矩与 3D 矢量可视化**：
  - 点击 **「计算反应性与偶极矩」** 后，自动展示总偶极矩 $\mu$（Debye）、三分量 $(\mu_x, \mu_y, \mu_z)$ 与电子空间范围 $\langle R^2\rangle$（a.u.）；
  - 勾选上方 3D 视口的 **「3D 叠加偶极矢量箭头」**，即可按分子尺度等比叠加立体金色偶极箭头，并导出 600 DPI 透明/白底 PNG / TIFF / PDF；
- **分子平面性（MPP / SDP）与 3D 偏离着色**：
  - 点击 **「计算 MPP / SDP」**（可选「仅重原子」，默认符合共轭有机分子常规标准），提取分子平面性参数 $\text{MPP}$（Å）、平面跨度 $\text{SDP}$（Å）、最大正/负偏离及全部原子偏离 $d_s$；
  - 勾选 3D 视口的 **「3D 平面性 $d_s$ 蓝白红着色」**，自动按 $L = \max(0.6, \max |d_s|)$ 归一化 BWR 色阶将每个原子着色，直观呈现分子扭曲与侧翼偏离，并支持一键导出完整原子偏离三线表。

### 3.5 红外 / 拉曼 / 紫外-可见 / 圆二色光谱（IR / Raman / UV-Vis / ECD / VCD）与 3D 振动联动
- **入口**：左侧栏 **「光谱分析」**（加载含频率或 TD-DFT 激发态的 Gaussian / ORCA 4–7 `.log`/`.out`，自动支持 UTF-16LE）
- **期刊规范与 GaussView 式振动联动**：
  - **IR**：默认启用化学期刊标准的 **X/Y 双反轴**（降序波数 `高 → 低 cm⁻¹` + 向下透射式吸收峰，支持在可缩放「绘图参数」浮窗中自由调整）；
  - **VCD / NMR**：默认反向 X 轴；**Raman / UV-Vis / ECD**：默认正轴；
  - **点击右侧表格 → 3D 同步分子振动**：加载含频率的 Gaussian/ORCA 输出后，点击右侧振动峰表格任意行（或聚焦按 `↑`/`↓`/`Space`），即可实时切换 3D 原子与键的简正振动动画，支持播放/暂停、振幅、速度、实频/虚频区分标记及位移矢量箭头开关；
  - 所有光谱图均带 **四边框（Journal Box Frame）**、X/Y 刻度数字与 **7 种格式导出**，右侧跃迁/振动峰列表支持直接导出 **Word 三线表 / LaTeX**。

### 3.6 态密度（TDOS）与轨道成分分析
- **入口**：左侧栏 **「DOS 态密度」** 与 **「轨道成分」**
- **TDOS 出版图**：支持 Gaussian / Lorentzian 展宽与 FWHM（eV）实时调节；图表自带四边框、完整 X/Y 刻度、占据态/虚态分色填充、**HOMO / LUMO 双虚线**与 **带隙 $E_g$ 阴影标注**；右侧分子轨道能级表支持一键导出三线表。
- **轨道成分**：基于 Hirshfeld / Mulliken / SCPA 等方法解析指定轨道的原子/壳层贡献百分比，支持柱状图与表格导出。

### 3.7 原子电荷、键级、QTAIM 拓扑、芳香性与概念 DFT
- **原子电荷（Menu 7）**：支持 ADCH、Hirshfeld、Hirshfeld-I、CM5、Mulliken、Löwdin、SCPA、VDD、Becke、CHELPG、MK、RESP、AIM、MBIS、EEM、Gasteiger 以及 **Multiwfn `2026.12.11+` 新增的 HLY、MMFF94、AM1-BCC、ABCG2** 共 **20 种模型**（旧版 `3.8` 会自动安全拦截 `27..30` 并提示升级，绝不串菜单）；支持 3D 电荷着色、柱状图导出及多模型横向对比表一键导出三线表。
- **键级分析（Menu 9）**：Mayer、Wiberg、Fuzzy (FBO)、Laplacian (LBO)、Mulliken、IBSI 本征键强指数，支持柱状图与三线表导出。
- **QTAIM 拓扑分析（Menu 2）**：自动解析 `CPs.txt` 与 `CPprop.txt`，在 3D 分子上标注全部临界点（NCP/BCP/RCP/CCP），完整提取 $\rho(\mathbf{r})$、$\nabla^2\rho(\mathbf{r})$、ELF 等指标并导出三线表。
- **芳香性（Menu 25）**：支持自定义环原子编号计算 HOMA、Bird、PDI、FLU、MCI、Shannon 芳香性指标。
- **Fuzzy 原子空间（Menu 15）与概念 DFT（Menu 22）**：提取定域/离域指数（LI/DI）与轨道权重 Fukui 函数（$f^- / f^+ / \Delta f$），均已配齐导出栏。

---

## 4. 出版级图表样式、多格式导出与学术三线表总表

| 导出对象 | 支持格式 | 典型用途 |
|---|---|---|
| **全部 8 个 2D 科学图表**（电荷、键级、能级阶梯、TDOS、光谱、IGMH/RDG 散点、线剖面、2D 切面） | `PNG 600 DPI` / `PNG 300 DPI` / `SVG` / `TIFF 600 DPI` / `PDF (ACS 6.5 in)` / `JPEG` / `WebP` | 7 套期刊预设（ACS/Nature/Science/经典黑白/透明无底等），可自由定制字体、字号、加粗与透明底，并「应用到全部图表」 |
| **3D 分子与等值面视口**（轨道、ESP、IGMH、AIM、偶极矢量、MPP 着色） | `PNG (2×/3×/4×)` / `TIFF (600 DPI)` / `PDF (ACS 6.5 in)` / 独立双单位色标 `PNG` / 带顶点色 `.obj` / `.cub` | 透明或纯白底无锯齿导出，可直接拖入 PPT / Word / LaTeX / Blender |
| **全部数据表格**（电荷、键级、坐标、轨道、光谱峰、AIM、MPP、ESP、CDFT、Fuzzy、批量汇总） | `CSV (UTF-8 BOM)` / **`Word 三线表`（一键复制到剪贴板）** / **`LaTeX booktabs (.tex)`** / `JSON` / `原始输出 .txt` | Excel / Origin 打开零乱码；Word `Ctrl+V` 直接粘贴标准 ACS/JPCL 三线表 |
| **自定义命令流模板** | **模板包 `.json` 导入导出** / Linux `.sh` / Windows `.bat`（安全保留空行回车） | 课题组共享自定义分析流、跨电脑迁移 |

---

## 5. 异步多分子批量处理队列（支持百分子级筛选）

当您需要对几十甚至上百个候选分子（如 OPV 给/受体库、催化剂配体库）统一提取电子结构与几何描述符时，请在 **「高级量子工具 → 异步多分子批量分析队列」** 中操作：

1. **目录一键扫描**：输入存放波函数文件的文件夹路径（可选勾选「递归子目录」），点击 **「扫描目录」** 自动导入全部 `.fchk/.fch/.wfn/.wfx/.molden/.gbw/.chk` 文件（单批最高支持 **500 个分子**）；
2. **自定义计算项与并发度**：自由勾选 `偶极矩`、`MPP/SDP`、`ESP 描述符`，并选择 **1–4 并发**（后台采用 Tokio 信号量异步调度，永不触发浏览器超时）；
3. **实时进度、一键中止与断点续跑**：
   - 进度条实时显示 `已完成 / 总数` 与 `成功 / 失败` 统计；
   - 每个分子状态独立隔离，若某一个文件损坏或报错，会在「备注/错误」列明确记录原因，绝不影响队列中其他分子；
   - 任务中途点击 **「中止队列」** 后，或修复失败文件后，直接点击 **「断点续跑/重试失败」**，系统自动跳过已成功分子，仅补算剩余项；
4. **一键出表**：队列完成后点击 **「CSV / Word 三线表 / LaTeX」** 即可直接用于论文主文或 SI 汇总表。

---

## 6. 全功能指令控制台、自定义模板导入导出与脚本生成

- **入口**：左侧栏 **「全功能菜单」**
- **原始指令逃生舱**：若新版 Multiwfn 推出了 WaveCraft 尚未图形化封装的新功能，或某个子菜单编号临时调整，可直接在指令编辑框编写原始 Multiwfn 菜单序列并执行；
- **畸形命令防护**：后端内置前置校验（拦截空命令、超长/超过 200 行刷屏、控制字符与空字节），子进程启用 `kill_on_drop` 超时强杀（杜绝僵尸进程），`stdout` 上限 4 MB 防内存溢出，并能精准识别 Fortran `forrtl 59`（参数类型错）与 `forrtl 24`（命令流不完整/缺 `q`）返回清晰的中文排错提示；
- **模板持久化与分享**：
  - 点击 **「另存为自定义模板」** 可保存到左侧「我的自定义模板」列表；
  - 点击 **「导出 JSON」 / 「导入 JSON」** 可将整套自定义模板打包分享给课题组同事或备份迁移；
  - 点击 **`.sh` / `.bat`** 可导出可直接在 Linux 集群或 Windows CMD 脱离界面独立运行的批处理脚本（Windows `.bat` 已用 `echo.` 安全保留空行回车）。

---

## 7. 远程 Linux 超算联动（零插件自动发现 SSH）与 AI 量子智能体

### 7.1 Linux 智算中心（无需安装任何外部插件）
- **零插件开箱即用**：后端自动扫描您本机标准的 `~/.ssh/config` 主机别名（同时可选兼容外部 `~/.hpc-web-copilot/profiles/*.profile.env`），也支持在界面上直接填写任意 SSH IP/端口/密钥或本机 WSL2 发行版；
- **100% 只读探空**：点击 **「100% 只读节点探空」** 自动识别 Slurm / SGE / PBS 队列空闲节点与可用计算软件（Gaussian / ORCA / Multiwfn / GROMACS / VASP / LAMMPS）；
- **安全作业脚本生成**：内置仅预览不落盘的作业脚本生成器（含 `/tmp` 本地暂存与 `trap` 异常回收），无 SSH 权限的纯 Web 门户用户可直接复制脚本粘贴到网页终端使用。

### 7.2 AI 量子智能体（零 Key 低风险模式）
- **Prompt 接力模式（推荐）**：本地先跑完 Multiwfn 实测数据，一键打包结构化科研提示词，由您手动复制给任意大模型，零 API Key、零数据外泄风险；
- **本地离线与白名单桥接**：支持本机 Ollama 离线模型，以及白名单官方 CLI（Gemini / Codex / Claude，Windows 下隐藏后台执行无黑框且防批处理注入）；
- **自定义 OpenAI 兼容接口**：默认完全留空（不硬编码任何代理地址），且内置严格的内网/元数据 SSRF 防护。

---

## 8. 升级 Multiwfn 后的兼容性自检与常见问题排错

Multiwfn 3.8(dev) 迭代非常勤快。每当您从官网覆盖更新了新版 Multiwfn 后，建议运行一次内置契约自检：

```bash
wavecraft --self-test
```

自检会在约 **2 秒内** 对内置 `benzene.fch` 自动验证 Multiwfn 版本日期横幅与 9 大核心模块（波函数解析、Hirshfeld 电荷、Mayer 键级、MO Cube + Marching Cubes、QTAIM `CPs.txt`/`CPprop.txt`、MPP/SDP、TDOS、Prompt-Aware 交互式 NCI/RDG、芳香性 HOMA）。

### 常见排错速查

| 现象 | 原因与解决方法 |
|---|---|
| 加载 `.gbw` 报 `orca_2mkl` 失败或版本不匹配 | `.gbw` 与本机 `orca_2mkl` 的 ORCA 大版本不一致；请改用计算时同一版本的 ORCA 导出 `.molden.input` 或 `.wfn` 后加载 |
| 加载 `.chk` 报 `formchk` 失败 | `.chk` 跨平台（Linux → Windows）通常不可直接转换，请在计算机器上运行 `formchk xxx.chk xxx.fchk` 后加载 `.fchk` |
| 运行 ESP / 电荷 / 键级 / AIM / IGMH 报 `400` | 当前加载的是纯坐标或日志（`.log`/`.out`/`.xyz`/`.pdb`），不含波函数数据；请先转为 `.fchk`/`.molden.input`/`.wfn` |
| 选择 `HLY`/`MMFF94`/`AM1-BCC`/`ABCG2` 被拦截 | 这 4 种电荷为 Multiwfn `2026.12.11+` 新增（Menu 7 `27..30`），旧版 `3.8` 会静默退化到 Hirshfeld；请升级至最新版 Multiwfn |
| 切换顶部文件后多分子对比会不会丢失？ | 不会。`轨道成分 → 多分子 HOMO/LUMO 对比` 与 `光谱分析 → 多分子光谱叠加` 在切换文件时均完整保留已添加列表 |
| Linux/macOS `pip install` 报 PEP 668 | 系统 Python 受保护；推荐直接运行 `npx @yangdw2024/wavecraft`（自动下载校验三端预编译原生包），或使用 `pipx`/`uv tool` |
| 自定义指令报 `forrtl 59` 或 `forrtl 24` | `forrtl 59` 表示某步输入类型与菜单要求不符（如偶极参考点 `-10` 需两行：坐标 + 单位 `1/2`）；`forrtl 24` 表示指令提前结束或缺少退出指令 `q` |
| 某菜单在新版 Multiwfn 中编号变化 | 先运行 `wavecraft --self-test` 确认受影响模块，并临时在「全功能菜单」中通过原始指令模板完成计算，同时欢迎向仓库提交 Issue |

---

## 学术引用

如果在您的科研论文中使用了 WaveCraft，请**务必引用 Multiwfn 官方核心文献**：
1. Tian Lu, Feiwu Chen, *Multiwfn: A Multifunctional Wavefunction Analyzer*, **J. Comput. Chem.** 2012, 33, 580–592.
2. Tian Lu, *A comprehensive electron wavefunction analysis toolbox for chemists, Multiwfn*, **J. Chem. Phys.** 2024, 161, 082503.
