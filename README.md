# 图像质量主观测试（在线版）

浏览器静态版主观质量测试，用于比较 **PICO** 与 **PULSE** 在 CLIC2020 20 张测试图上的感知质量。与本地 tkinter 版（`user_study/`）使用同一套 CSV 列结构，**导出直接喂给 `tools/merge_results.py`**。

纯原生 JS，无外部依赖、无 CDN、无后端；任何静态托管（GitHub Pages / Cloudflare Pages）或本地 HTTP 服务即可运行。

在线地址：<https://huangzichuan.github.io/image-quality-study/>

## 入口

| 协议 | 正式 | 演示 |
|---|---|---|
| ACR 第 1 场（124 题，约 20–25 min） | `study.html?mode=acr&set=full&session=1` | `study.html?mode=acr&set=demo` |
| ACR 第 2 场（124 题，约 20–25 min） | `study.html?mode=acr&set=full&session=2` | — |
| Pairwise（113 组，约 15–18 min） | `study.html?mode=pairwise&set=full` | `study.html?mode=pairwise&set=demo` |

可选 `&seed=12345` 复现某次题序；不传时每次随机并在浏览器控制台打印种子。

## 本地预览

```bash
cd image-quality-study
python3 -m http.server 8000
# 打开 http://127.0.0.1:8000/
```

必须经 HTTP 访问；直接双击 HTML 时浏览器会禁止 `fetch` 读取 manifest。

## 部署

- **GitHub Pages**：仓库 Settings → Pages → Source 选 *Deploy from a branch* → `main` / `(root)` → Save。
- **Cloudflare Pages（国内通常更稳）**：见下方「Cloudflare Pages 部署」。
- 仓库根目录的 `_headers` 只在 Cloudflare Pages 生效（`samples/` 与带版本号的 `assets/` 长缓存，HTML/manifest 不缓存），用于让页面更新即时生效。

### Cloudflare Pages 部署

1. 注册/登录 <https://dash.cloudflare.com>（免费账号即可，不需要域名，也不需要绑卡）。
2. 左侧 **Workers & Pages** → **Create** → **Pages** → **Connect to Git**。
3. 授权 GitHub，选择仓库 `HuangZichuan/image-quality-study`，Production branch 选 `main`。
4. 构建设置：**Framework preset** 选 `None`；**Build command 留空**；**Build output directory** 填 `/`（若界面不接受可填 `.`）。
5. 点 **Save and Deploy**；1–2 分钟后得到 `https://<project-name>.pages.dev`，即为国内可用的正式链接（首次部署后每次 push 到 main 会自动重新部署）。
6. 无需域名；如需自定义域名，在 Pages 项目的 **Custom domains** 里绑定，并在域名服务商处按提示加 CNAME。
7. 日常更新：直接 `git push`，Pages 自动构建。若想手动上传（不接 Git）：`npx wrangler pages deploy . --project-name image-quality-study`。

> 注意：`*.pages.dev` 在国内部分地区可能同样偏慢或被拦截，建议先用手机 4G/5G 测一次；若仍慢，可自定义域名或把 `samples/` 放到国内对象存储/CDN（需相应修改 manifest 里的相对路径为绝对 URL）。

## 数据回收与分析

1. 被试完成测试，浏览器自动下载 `result_<编号>_<协议>_<时间>.csv`（完成页也可再次下载，另可下载原始 JSONL 日志）。
2. 被试把 CSV 发回；负责人存入一个文件夹，例如 `inbox/`。
3. 汇总（28 列 CSV schema 与桌面版一致）：

```bash
python3 tools/merge_results.py --inbox inbox --out results_merged
```

依赖 `pandas`、`numpy`。输出：`sessions.csv`、`acr_ratings.csv`、`acr_mos.csv`（MOS + 95% CI）、`acr_by_codec.csv`、`acr_content_codec.csv`、`acr_repeat_consistency.csv`、`pairwise_trials.csv`、`pairwise_pairs.csv`、`pairwise_content_codec.csv`、`pairwise_codec_ratings.csv`（codec 级 Elo + bootstrap CI）等，并在终端打印会话清单、重复被试、不完整会话与 Elo 汇总。

> **关于 Elo**：pairwise 只比较同一 content、同一 bpp 水平下的 PICO vs PULSE，刺激比较图分成 20 个连通分量，**单个刺激的全局 Elo 不可识别**；脚本会自动把刺激级 Elo 留空并给出 **codec 级 Elo**（可识别，推荐用这个）。`pairwise_content_codec.csv` 给出每个 content 内的胜率。
>
> **关于 bpp**：每个刺激在 `manifest.json` 里带 `bpp` 与 `level`（L1–L5）；CSV 本身不含 bpp 列，做 R-D / BD-rate 时需要按 `content` + `codec` + `level`（或 stimulus id）与 manifest 关联。

## 目录

```
index.html               入口页（5 个入口）
study.html               测试页（表单 → 说明 → 校准 → 试次 → 完成）
assets/core.js           manifest 加载、可复现随机、试次生成
assets/csv.js             CSV 导出（与 export_csv.py 同列）
assets/study.js          页面流程控制（含跟随鼠标的放大窗、场次过滤、预加载）
assets/style.css
samples/session1/GT/      第 1 场原图 WebP（10 张，REF）
samples/session1/PICO/    第 1 场 PICO WebP（50 张 = 10 content × L1–L5）
samples/session1/PULSE/   第 1 场 PULSE WebP（50 张）
samples/session2/GT/      第 2 场原图 WebP（10 张，REF）
samples/session2/PICO/    第 2 场 PICO WebP（50 张）
samples/session2/PULSE/   第 2 场 PULSE WebP（50 张）
manifest.json            正式清单（全部）：20 content / 220 stimuli（Pairwise 与向后兼容用）
manifest_session1.json   第 1 场 ACR 清单：10 content / 110 stimuli
manifest_session2.json   第 2 场 ACR 清单：10 content / 110 stimuli
demo_manifest.json       ACR 演示：6 stimuli（2 content × PICO L1 / PULSE L1 / REF）
demo_pairs_manifest.json Pairwise 演示：12 stimuli（6 对）
tools/build_clic20.py    从 CLIC2020/PICO/PULSE 源目录构建本测试集与 manifest
tools/merge_results.py   回收 CSV → 统计表（含 Elo / MOS / CI）
tools/summarize.py       面向 JSONL 日志的汇总（本地 tkinter 版）
tools/export_csv.py      本地版 CSV 导出（列定义参考）
docs/参与说明.md         发给被试的说明
```

## 实验设计

- **测试集**：CLIC2020 20 个 content（10 mobile，10 professional；含竖图 / 横图 / 1 张方图）。每个 content 由 PICO / PULSE 各自 8 个原始 bpp 点中，按公共 bpp 范围 [max(min), min(max)] 取对数等距 5 个目标点（L1–L5）做最近点匹配，全部 20 个 content 的匹配误差 ≤ 10%。
- **ACR 正式**：每场 10 个 content ×（PICO L1–L5 + PULSE L1–L5 + REF）= 110 个刺激 + 3 练习 + 11 隐藏重复 = **124 题**；拆为第 1 场 / 第 2 场，每场只加载自己的 `manifest_sessionN.json` 与 `samples/sessionN/` 下图片（预加载只拉本场 110 张），两场都做完才覆盖 20 个 content。开始前先看两张基准图（原图 REF、码率最低 L1 样例）。
- **Pairwise 正式**：20 个 content × L1–L5 = 100 对（每对 PICO vs PULSE，同 content 同 bpp 水平）+ 3 练习 + 10 隐藏重复 = **113 组**；**固定三列**：从左到右依次是「左图」、原图（REF，始终可见，橙色边框 +「原图 · 参考」角标）、「右图」，左/右待比较两张随机，可判平局；只评左图与右图，原图仅作参考。
- **1.5× 放大窗（跟随鼠标，演示与正式一致）**：主图按窗口自动缩放（`object-fit: contain`）。鼠标移到图上任意位置，弹出跟随鼠标的 1.5× 放大窗（图像 1 像素显示为 1.5 屏幕像素；ACR 取 480×480 原像素显示为 720×720，Pairwise 取 300×300 原像素显示为原图/左图/右图各 450×450 并排、同一区域；屏幕放不下时按视口自动等比缩小），鼠标移出图片即隐藏，被查看区域在主图上用方框标出（`USE_LOUPE = true`）。
- 均按 `devicePixelRatio` 绘制，响应日志记录 `inspect_used`。
- **图片预加载**：页面打开后立即并发预加载本场实际用到的全部图片（并发 6；ACR 每场 110 张约 60–95 MB，Pairwise 全量 220 张含 20 张原图参考）；表单处显示进度，校准图与前 8 张就绪即可开始，其余后台继续；试次渲染优先命中缓存。
- 最短观看 0.5 秒；每 40 题提示休息；`Backspace` 可返回上一题；`F` 全屏。
- **最后一题完成后先弹出「确认完成」**：需点击「确认提交」才会导出 CSV，`Space/Enter` 不再触发结束（防止误触）；可点「返回上一题」或按 `Esc` 回去检查。
- 进度自动保存到 `localStorage`（键含协议 / 场次），刷新或关闭后在同一浏览器里可恢复；换浏览器 / 清缓存会丢失。恢复时需在编号栏填写**上次的被试编号**（或点「清除旧进度」重新开始），避免不同被试数据混在一起；「已完成 N 题」按唯一试次去重计数，重答不重复累加。
- `session_start` 会记录屏幕分辨率、`devicePixelRatio`、视口、全屏状态、场次与随机种子。
- 静态资源带版本参数（`?v=20261215g`）；GitHub Pages 浏览器缓存约 10 分钟，更新后若仍看到旧版布局，请强制刷新（macOS `Cmd+Shift+R`，Windows `Ctrl+F5`）。

## 修改/重建刺激

核心脚本是 `tools/build_clic20.py`（路径常量在文件顶部：`GT_DIR`、`PICO_DIR`、`PULSE_DIR`、`OUT_DIR`）。修改 `MOBILE`/`PROFESSIONAL`（20 个 content）、`SESSION_1`（第 1 场 content 索引集合）、`DEMO_ACR`、`DEMO_PAIRWISE` 或 `WEBP_QUALITY` 后运行：

```bash
python3 tools/build_clic20.py
```

脚本会从源目录读取 PICO / PULSE 各 bpp 点的重建图，按 5 点 log 阶梯匹配 L1–L5，重新编码 WebP，按 content 所属场次写到 `samples/session1/`、`samples/session2/`，并写出 `manifest.json`、`manifest_session1.json`、`manifest_session2.json`、`demo_manifest.json`、`demo_pairs_manifest.json` 五个清单。注意：源数据目前在 Obsidian 库的绝对路径下（`/Users/huangzichuan/Documents/*ObsidianVault/03_Projects/PICO/...`），换机器需改路径常量或先拷贝源数据。

## 已知限制

- 浏览器无法统一显示器、亮度和观看距离，只能记录，不能控制；正式研究建议说明环境要求，或与线下实验室结合。
- 总图片量约 148 MB（WebP q95，含近无损 REF）；ACR 单场预加载约 60–95 MB，宽带下需数秒到十几秒；对网络敏感可把 `WEBP_QUALITY` 降到 90–92 后重建（会略增失真）。
- 图片、manifest 与代码都在 public 仓库，任何人可下载；不要放未公开素材。
- 只收集被试代号与选填的年龄组 / 性别 / 色觉，不收集真名、联系方式。
- 数据留在被试本地并下载为文件，不自动上传；需要自动回收时再加 Cloudflare Worker / Supabase 或 JATOS。

## 许可

代码供本课题内部使用；`samples/` 中的图像来自公开测试集 CLIC2020，版权归原作者。
