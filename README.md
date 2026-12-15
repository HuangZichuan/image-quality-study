# 图像质量主观测试（在线版）

浏览器静态版主观质量测试，用于图像 codec 横向对比。与本地 tkinter 版（`user_study`）使用同一套刺激清单、随机规则和 CSV 列结构，**导出直接喂给 `tools/merge_results.py`**。

纯原生 JS，无外部依赖、无 CDN、无后端；任何静态托管（GitHub Pages / Cloudflare Pages）或本地 HTTP 服务即可运行。

在线地址（启用 Pages 后）：<https://huangzichuan.github.io/image-quality-study/>

## 四个入口

| 协议 | 正式 | 演示 |
|---|---|---|
| ACR（1–5 分，算 MOS） | `study.html?mode=acr&set=full` | `study.html?mode=acr&set=demo` |
| Pairwise（1 左 / 2 平 / 3 右，算胜率 / Elo） | `study.html?mode=pairwise&set=full` | `study.html?mode=pairwise&set=demo` |

可选 `&seed=12345` 复现某次题序；不传时每次随机并在浏览器控制台打印种子。

## 本地预览

```bash
cd image-quality-study
python3 -m http.server 8000
# 打开 http://127.0.0.1:8000/
```

必须经 HTTP 访问；直接双击 HTML 时浏览器会禁止 `fetch` 读取 manifest。

## 部署

- **GitHub Pages**：仓库 Settings → Pages → Source 选 *Deploy from a branch* → `main` / `(root)` → Save。约 1–2 分钟后访问 `https://<user>.github.io/<repo>/`。
- **Cloudflare Pages（国内通常更稳）**：Cloudflare 控制台 → Workers & Pages → Create → Pages → Connect to Git → 选本仓库；Build command 留空，Output directory 填 `/`，部署后得到 `https://<project>.pages.dev`。

## 数据回收与分析

1. 被试完成测试，浏览器自动下载 `result_<编号>_<协议>_<时间>.csv`（完成页也可再次下载，另可下载原始 JSONL 日志）。
2. 被试把 CSV 发回；负责人存入一个文件夹，例如 `inbox/`。
3. 汇总（与桌面版同一套分析，28 列 CSV schema 完全一致，本地与在线数据可混合）：

```bash
python3 tools/merge_results.py --inbox inbox --out results_merged
```

依赖 `pandas`、`numpy`。输出：`sessions.csv`、`acr_ratings.csv`、`acr_mos.csv`（MOS + 95% CI）、`acr_by_codec.csv`、`acr_content_codec.csv`、`acr_repeat_consistency.csv`、`pairwise_trials.csv`、`pairwise_pairs.csv`、`pairwise_content_codec.csv`、`pairwise_codec_ratings.csv`（codec 级 Elo + bootstrap CI）等，并在终端打印会话清单、重复被试、不完整会话与 Elo 汇总。

> **关于 Elo**：默认 pairwise 只在同一 content 内配对，刺激比较图分成 24 个连通分量，**单个刺激的全局 Elo 不可识别**；脚本会自动把刺激级 Elo 留空并给出 **codec 级 Elo**（可识别、推荐用这个）。`pairwise_content_codec.csv` 给出每个 content 内的胜率。

`tools/summarize.py` 面向 JSONL 日志目录，适合本地 tkinter 版；在线版导出的 CSV 直接用 `merge_results.py` 即可。

## 目录

```
index.html              入口页
study.html              测试页（表单 → 说明 → 校准 → 试次 → 完成）
assets/core.js          manifest 加载、可复现随机、试次生成（对应 study_core.py）
assets/csv.js           CSV 导出（与 export_csv.py 同列）
assets/study.js         页面流程控制
assets/style.css
samples/                GT / CADC / H265 图像（24 个 content）
manifest.json           正式清单：72 stimuli（24 × CADC/H265/REF）
demo_manifest.json      ACR 演示：6 stimuli（2 content）
demo_pairs_manifest.json Pairwise 演示：12 stimuli（6 对）
tools/                  merge_results.py / summarize.py / export_csv.py
docs/参与说明.md        发给被试的说明
```

## 实验设计（与桌面版一致）

- **ACR**：5 级（1 很差 … 5 很好）。正式 72 张（含 REF 隐藏参考 24 张）+ 7 隐藏重复 + 3 练习 = 82 题；开始前先看两张基准图（GT 原图 `kodim01`、画面失真最明显的样例）。
- **Pairwise**：每次两张并排，`1` 左图更好 / `2` 差不多 / `3` 右图更好。正式 24 对 + 2 隐藏重复 + 3 练习 = 29 次；左右随机；REF 不参与。
- **图片预加载**：页面打开后立即在后台并发预加载本协议用到的全部图片（并发 6，表单处显示进度）；预加载完成前「开始实验」保持禁用，试次渲染不再等待网络。校准使用的“压缩最明显”样例优先取 manifest 的 `size` 字段，不需要额外 HEAD 请求。
- 最短观看 0.5 秒；每 40 题提示休息；`Backspace` 可返回上一题；`F` 全屏。
- 进度自动保存到 `localStorage`，刷新或关闭后在同一浏览器里可恢复；换浏览器 / 清缓存会丢失。
- `session_start` 会记录屏幕分辨率、`devicePixelRatio`、视口和全屏状态，供分析时检查显示条件。

## 修改刺激

替换 `samples/` 下图片并重新生成 manifest（可用桌面版 `app/build_manifest.py --include-reference`，会顺带写入每个刺激的 `size`；或手工编辑 JSON；路径相对 manifest 所在目录，`size` 缺省时校准自动回退 HEAD 检测）。带 `is_reference: true` 的 REF 只参与 ACR（评分与校准），Pairwise 会跳过。

## 已知限制

- 浏览器无法统一显示器、亮度和观看距离，只能记录，不能控制；正式研究建议说明环境要求，或与线下实验室结合。
- 图片是公开可下载的（Kodak 等公开素材）；不要放未公开素材。
- 只收集被试代号与选填的年龄组 / 性别 / 色觉，不收集真名、联系方式。
- 数据留在被试本地并下载为文件，不自动上传；需要自动回收时再加 Cloudflare Worker / Supabase 或 JATOS。

## 许可

代码供本课题内部使用；`samples/` 中的图像来自公开测试集（Kodak 等），版权归原作者。
