<div align="center">

# WaveCraft

**基于 Rust + WebGL 的高性能 Multiwfn 3.8 量子化学波函数可视化分析工作台**

[![CI](https://github.com/yangdw2024/WaveCraft/actions/workflows/ci.yml/badge.svg)](https://github.com/yangdw2024/WaveCraft/actions/workflows/ci.yml)
[![PyPI](https://img.shields.io/pypi/v/wavecraft-gui.svg)](https://pypi.org/project/wavecraft-gui/)
[![npm](https://img.shields.io/npm/v/@yangdw2024/wavecraft.svg)](https://www.npmjs.com/package/@yangdw2024/wavecraft)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

[English](README.md) | 简体中文 | [科学验证报告 (VALIDATION.md)](docs/VALIDATION.md)

</div>

---

WaveCraft 采用原生 **Rust** 计算与解析核心（Tokio 异步隔离 Multiwfn 进程池、128 KB 零拷贝早停流式解析器、双精度 `f64` Gaussian Cube 与 Marching Cubes 引擎）与 **React 19 + TypeScript + Three.js (WebGL)** 现代暗黑科研工作台相结合，将 Multiwfn 3.8 升级为直观、可复现、支持论文级出图的波函数分析平台。

## 真实渲染效果预览

| 3D 前线分子轨道（HOMO 正负双相等值面） | ESP 静电势映射表面（ρ = 0.001 a.u. · 双单位 BWR 色标） |
| :---: | :---: |
| ![HOMO 轨道等值面](docs/assets/wavecraft_orbital_homo.png) | ![ESP 双单位 BWR 映射表面](docs/assets/wavecraft_esp_bwr.png) |

| 弱相互作用分析（NCI / RDG 散点图与 3D BGR 等值面） |
| :---: |
| ![NCI RDG 弱相互作用](docs/assets/wavecraft_nci_rdg.png) |

---

## 核心特性

- **数 GB 大文件零拷贝直读 (`crates/wavecraft-core/src/parser.rs`)**
  - 系统原生文件选择器（Windows / macOS / Linux）直接传递物理磁盘路径，0 字节 HTTP 传输、不产生巨型临时副本。
  - 128 KB 早停流式读取与 UTF-8 / GBK 自动兼容（`LossyLines`）：实测 **189.4 MB** 真实 OPV 二聚体 `.fchk`（216 原子、2,096 轨道）仅需 **20.5 ms** 完成几何与能隙提取。
  - 完整支持闭壳层 RHF/RKS、**开壳层 UHF/UKS 自旋分辨**（独立 α/β HOMO、LUMO、能隙）与**重原子 ECP 内层核心电子**识别，覆盖 `.fchk/.fch/.wfn/.wfx/.molden/.cube/.out/.gjf/.xyz/.pdb`。
- **双精度体数据、二进制流式与内存预算引擎 (`crates/wavecraft-core/src/cube.rs`, `pbc.rs`)**
  - 精确支持 Bohr 与 Å（负 $N$）双单位、负 `natoms` MO 头、Fortran `D` 指数，以及非正交三斜晶格的 $A^{-1}$ 三线性插值与 $A^{-T}$ 物理外法线。
  - 内置跨平台可用内存预算护栏（Windows `GlobalMemoryStatusEx` / Linux `/proc/meminfo`，预留 `max(2 GiB, 20% 可用内存)`）、有界二进制 `float32`-LE 分块流式接口（`/api/cube/{id}/stream`，单块 ≤ 4 MiB）及奇异/共面晶胞校验（`|det(lattice)| > 1e-8`）。
  - 与 Multiwfn `3.8` / `2026.12.11` `Menu 12` 分子表面定量分析（$\rho = 0.001\text{ a.u.}$）实测比对：表面积偏差 **0.24%–0.31%**，体积偏差 **0.52%–0.60%**。
- **出版级高 DPI 透明出图 + 统一双单位 BWR 色标**
  - 3D 视口一键导出 **2×–4×（300 DPI）透明背景 / 纯白底** PNG 论文插图（自动隐藏选区高亮与交互控件）。
  - 严格对齐 VMD `BWR` 色阶方向（蓝 `#1a1aff` = 负电势/富电子 → 纯白 `#ffffff` = 中点 → 红 `#ff1a1a` = 正电势/缺电子），同屏与导出均支持 **`kcal/mol` + `a.u.` / `eV`** 统一双单位色标及单独色标 PNG 导出。
- **11 大全功能分析工作台 + GaussView 式 3D 振动联动**
  - 覆盖 3D 结构测量与 MO 等值面、实空间 2D/3D 热图与 ESP 映射表面、**20 种原子电荷**（含 Multiwfn `2026.12.11+` 新增 `HLY` / `MMFF94` / `AM1-BCC` / `ABCG2` 与旧版防串菜单拦截）、10 种键级、轨道成分、DOS 态密度、**ORCA 4–7 & Gaussian IR/Raman/UV-Vis/ECD 光谱与点击表格同步 3D 简正振动动画/位移矢量箭头**、NCI/RDG/IGM/IGMH 弱相互作用、QTAIM 临界点、芳香性/MPP 平面性、Linux/Slurm 超算 SSH 协同。

---

## 科学验证摘要

WaveCraft 建立了公开、可复现的 [**Scientific Validation Suite**](tests/scientific_validation/)（包含 16 个自包含标准测试集与 15 个真实 Multiwfn 3.8 交叉验证体系）。完整误差矩阵与复现命令请参见 [**`docs/VALIDATION.md`**](docs/VALIDATION.md)。

| 验证维度 | 权威外部基准 | 实测结果 |
| :--- | :--- | :--- |
| Gaussian Cube 逐点数值解析（53 万格点） | 独立 `f64` 参考解析器 | 最大逐点误差 **`0.000e+00`**（门槛 `< 1e-6`） |
| Marching Cubes 表面积（`H2O` / `CH3Cl`，$\rho=0.001$） | Multiwfn 3.8 Menu 12（`43.15` / `80.87 Å²`） | **`43.29`**（**0.31%**）/ **`81.06 Å²`**（**0.24%**） |
| Marching Cubes 包围体积（`H2O` / `CH3Cl`） | Multiwfn 3.8 Menu 12（`26.24` / `63.16 Å³`） | **`26.40`**（**0.60%**）/ **`63.49 Å³`**（**0.52%**） |
| 前线轨道能隙（闭壳层 / 开壳层 UKS / ECP Pt·Au） | 真实 Multiwfn 3.8（9 个 `.fch/.fchk` 体系） | 全部 **`0.0000 eV`** 偏差 |
| 189.4 MB OPV 二聚体 128 KB 早停流式解析 | 216 原子、2,096 轨道真实 `.fchk` | **`20.53 ms`** 完成解析 |

---

## 快速启动

### 方式一：PyPI 安装（推荐 Windows 用户）
```bash
pip install wavecraft-gui
wavecraft
```

### 方式二：npm / npx 启动
```bash
npx @yangdw2024/wavecraft
```

### 方式三：从源码构建（Windows / Linux / macOS）
```bash
# 1. 构建前端
cd frontend
pnpm install --frozen-lockfile
pnpm run build
cd ..

# 2. 编译并启动 Rust 核心服务（自动通过 PATH / Multiwfnpath / 常见目录探测 Multiwfn）
export Multiwfnpath=/path/to/Multiwfn_3.8_dev_bin_Linux_noGUI   # Linux / macOS
cargo run --release --bin wavecraft-app -- --port 18420
```

默认监听 `http://127.0.0.1:18420`，支持 `--port <PORT>` 与 `--no-open`。

---

## 已知边界与局限

- **Multiwfn 菜单版本契约**：自动化指令流已基于 **Multiwfn `2026.12.11`**（并兼容 `3.8 / 2026-Jan-7`）实测校准；若使用旧版 3.7 且子菜单编号不同，可通过「全功能菜单 / 自定义指令」工作台直接运行。
- **超大网格降采样**：当网格任一维超过 160（如超精细 `200³`）时，WebGL 实时等值面会按步长 2 抽稀以保证交互帧率；定量分子表面描述符请始终以 Multiwfn Menu 12 输出为准。
- **周期性体系（实验性）**：仓库内 `crates/wavecraft-core/src/pbc.rs` 已提供 `.cif`、VASP `POSCAR`/`DOSCAR`/`EIGENVAL`、CP2K `.pdos` 解析及超胞扩展（含 `|det| > 1e-8` 奇异晶胞防护），但目前仅属 **Experimental / 尚未纳入外部基准验证矩阵**；周期性波函数分析仍不在当前核心范围内。
- **外部引擎依赖**：WaveCraft 不内置分发 Multiwfn 本体，请从 [Multiwfn 官网](http://sobereva.com/multiwfn/) 下载后配置 `PATH` 或 `Multiwfnpath`。

## 发布地址

- **GitHub**: https://github.com/yangdw2024/WaveCraft
- **PyPI**: https://pypi.org/project/wavecraft-gui/
- **npm**: https://www.npmjs.com/package/@yangdw2024/wavecraft
- **科学验证报告**: [docs/VALIDATION.md](docs/VALIDATION.md)
