# ToneScope 影调分析台

ToneScope 把浏览器已解码的照片读成可核对的影调数字：RGB 叠加直方图、P5–P95 反差跨度、暗部与高光占比、通道溢出和 5 × 5 像素取样。它服务摄影与后期阶段，帮助你在调色前定位亮度与色彩分布；全部计算在当前页面完成，照片不上传。

界面采用暗房工作台的视觉语言：深墨蓝暗场承载内容，青、品红、蓝与琥珀只作为直方图波形、测量读数与状态信号。桌面端把片源托盘和读数屏并排展开，手机端改为纵向的取样与读数序列。

## 实际界面

![ToneScope 影调分析台桌面端：深色工作台左侧显示已载入的样片，右侧显示亮度统计、RGB 叠加直方图与影调区间](docs/screenshots/desktop-loaded.png)

<sub>桌面端 1440 × 900：首屏直接显示片源与分析读数，顶部“工具介绍”打开完整的方法和边界说明。另有 [手机端 390 × 844](docs/screenshots/mobile-loaded.png)、[工具介绍弹层](docs/screenshots/desktop-intro.png) 与 [独立公式指南](docs/screenshots/guide-desktop.png)。</sub>

## 首屏与工具介绍

- 打开页面即可选择、拖入或粘贴照片，不用先阅读介绍。文件只在内存中解码，不写入浏览器存储。
- 顶部“工具介绍”按钮打开模态说明，按“用途 / 指标解释 / 边界”组织长篇内容；可通过关闭按钮、Esc、点击遮罩或浏览器关闭动作退出。打开时焦点进入弹层并留在其中，背景滚动被锁定，关闭后焦点回到触发按钮。
- 独立参考页 [公式与边界](docs/GUIDE.html) 保持无脚本，可离线阅读完整公式、阈值和适用范围。

## 四组读数

| 模块 | 读什么 | 怎么读 |
| --- | --- | --- |
| 影调摘要 | P50、平均编码亮度、P5–P95 跨度、反差描述 | 最近秩分位数；编码值跨度 0–59 偏平、60–149 适中、150–255 较高 |
| RGB 直方图 | R/G/B 与编码亮度 Y′ 各 256 桶 | 纵轴按 `√count` 压缩以看见低峰；横轴 0 黑位到 255 白位 |
| 两端溢出 | 单通道到顶/并底、全通道纯白/纯黑占比 | 分母为可见采样像素；≥0.05% 提示、≥1% 高优先级观察，不判断创作对错 |
| 影调与通道 | 暗部/中间调/高光占比；R/G/B 均值与相对绿色差 | 编码值分区 `<64 / 64–191 / ≥192`；均值差异不是白平衡结论 |

点击或键盘操作预览，可读取分析图单个像素的 RGB、HEX、编码亮度与周围 5 × 5 均值。十字线只画在预览画布上，不写回原文件。

## 隐私与离线

- 严格 CSP：`default-src 'self'`、`script-src 'self'`、`style-src 'self'`、`connect-src 'none'`、`object-src 'none'`。应用脚本没有网络 API、分析 SDK、`innerHTML` 或浏览器持久存储。
- Service Worker 只预缓存自身 13 项最小外壳（页面、样式、脚本、图标、清单、指南与本地字体），缓存名带版本；不缓存照片。清除旧缓存后，首次 HTTPS 访问并激活即可断网刷新和重开。
- 选片使用本地 Object URL；换图或移除会释放上一个预览 URL 和分析像素，重开时回到空工作台。

## 公式与已知边界

完整说明见 [公式与边界](docs/GUIDE.html)。

- `Y′ = 0.2126 R + 0.7152 G + 0.0722 B`，输入是浏览器解码到 8-bit canvas 的显示编码值，四舍五入索引 0–255。**非物理亮度、非 RAW、非线性光。**
- 长边最多缩到 **960 px** 再统计，采用 Canvas 高质量平滑；`alpha < 16` 不参与。缩小会平均细小噪点或高光点；取样坐标属于分析图，不一定对应原始像素。
- 这是描述性观察器：不做白平衡估计、自动曝光、色调建议、图像修改或云端分析。彩色主体（蓝天、草地、灯光）会改变通道均值；请把差异当线索，不当结论。

## 本地运行与验证

需要 Node ≥ 20。应用无运行时依赖与构建步骤。

```powershell
# 任意静态服务器即可，端口只是示例
python -m http.server 8811 --directory tonescan

# 13 项 Node 内置测试（8 项纯分析 + 5 项站点完整性）
node --test tonescan/tests/analysis.test.cjs tonescan/tests/site.test.cjs

# 语法检查与离线发布 ZIP（会更新被 gitignore 的 release/）
node --check tonescan/src/app.js
node --check tonescan/src/analysis.js
node tonescan/scripts/package.mjs

# 浏览器验收：自启 127.0.0.1:8811、自清理；可选截图目录
python tests/browser/acceptance.py --capture-dir tests/browser/captures
```

浏览器验收在本机 Chromium 中覆盖桌面 1440 × 900 与手机 390 × 844：首屏片源与读数是否可见、弹层焦点/滚动/关闭路径、真实图片分析、像素取样、清空释放、错误文件反馈、PWA 旧缓存淘汰与断网分析、独立指南公式保留、横向溢出及控制台/页面/请求错误。需要 Python Playwright、Pillow 与已安装 Chromium。若同级 `.work/tonescan_demo.png` 存在则用于真实分析，否则测试生成临时 PNG；截图和临时输出不进入发布包。

## 目录

```text
tonescan/
  index.html            单页分析工作台与工具介绍弹层
  styles.css            暗房色彩令牌、桌面与手机布局
  src/analysis.js       纯函数：直方图、分位、剪裁、报告
  src/app.js            浏览器本地解码、Canvas、取样、弹层焦点
  sw.js                 版本化离线外壳缓存
  manifest.webmanifest  PWA 安装清单
  assets/               图标、favicon 与本地字体
  docs/GUIDE.html       公式、假设与边界（无脚本）
  docs/screenshots/     真实 Chromium 单屏截图
  scripts/package.mjs   零依赖 ZIP 发布器
  tests/                Node 测试与浏览器验收
  release/              ZIP、SHA-256、文件清单（gitignored）
```

## 发布状态与来源

- 源码：https://github.com/Lucia52100/tonescan
- 在线入口：https://lucia52100.github.io/tonescan/ 与 [公式与边界](https://lucia52100.github.io/tonescan/docs/GUIDE.html)。
- 当前版本为 **1.1.0**，暗房工作台改版已发布；对应离线发布包见 [ToneScope v1.1.0](https://github.com/Lucia52100/tonescan/releases/tag/v1.1.0)，SHA-256 记录在 `.sha256` 与 `.files.json`。`v1.0.0` 保留为初版记录。

## 许可

MIT © 2026 Lucia52100。ToneScope 帮你把影调读成有依据的数字，不评价照片，也不替你决定它应该呈现成什么样。
