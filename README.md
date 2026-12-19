# 影调体检台 · ToneScope

> 先看清影调，再决定如何调整。

影调体检台 ToneScope 是一款面向摄影与后期工作的**本地视觉分析工具**。将 JPEG、PNG、WebP 或 AVIF 导入浏览器，即可查看 RGB 直方图、中位亮度与反差跨度、影调区间、通道硬剪裁和像素取样读数，为曝光与色彩判断提供可复核的依据。照片在当前浏览器内解码分析，不上传，也不写入 Cookie 或本地存储。

## 实际界面

![影调体检台 ToneScope 桌面端界面：暖象牙纸底、墨色分析读数与陶色直方图](docs/screenshots/desktop-loaded.png)

<sub>桌面端：直方图、影调摘要、通道剪裁与读数排在同一页。更多画面见 [移动端](docs/screenshots/mobile-loaded.png) 与 [公式指南界面](docs/screenshots/guide-desktop.png)。</sub>

## 四组读数

| 模块 | 读什么 | 怎么读 |
| --- | --- | --- |
| 影调摘要 | P50、平均编码亮度、P5–P95 跨度、反差类型 | 最近秩分位数；0–59 偏平、60–149 适中、150–255 较高 |
| RGB 直方图 | R/G/B 与编码亮度 Y′ 各 256 桶 | 纵轴 `√count` 缩放以看见低峰；横向 0 黑场到 255 白场 |
| 两端溢出 | 单通道/全通道到顶、并底占比 | 分母为可见采样像素；≥0.05% 注意、≥1% 暖色警示，不判断创作对错 |
| 影调与通道 | 暗部/中间调/高光占比；R/G/B 均值与相对绿色差 | 三区阈值为编码值 `<64 / 64–191 / ≥192`；均值不构成白平衡结论 |

点击预览，可读取分析图单个像素的 RGB、HEX、编码亮度与周围 5×5 均值。十字线只画在预览画布上，不写回文件。

## 隐私与离线

- 严格 CSP：`default-src 'self'`、`script-src 'self'`、`style-src 'self'`、`connect-src 'none'`、`object-src 'none'`。应用脚本没有网络 API、分析 SDK、`innerHTML` 或浏览器持久存储。
- Service Worker 只预缓存自身 12 项最小外壳（应用、两个脚本、图标与 favicon、清单及离线指南），不缓存照片。首次 HTTPS 访问并激活后可断网刷新和重开。
- 选片使用本地 Object URL；换图/清空会释放上一个预览 URL，重开是空灯箱。

## 公式与已知边界

完整说明见 [公式与边界](docs/GUIDE.html)。

- `Y′ = 0.2126 R + 0.7152 G + 0.0722 B`，输入是浏览器解码到 8-bit canvas 的显示编码值，四舍五入索引 0–255。**非物理亮度、非 RAW、非线性光。**
- 长边最多缩到 **960 px** 再统计，采用 Canvas 高质量平滑；`alpha < 16` 不参与。缩小会平均细小噪点/高光点；取样坐标属于分析图，不一定对应原始像素。
- 这是描述性观察器：不做白平衡估计、自动曝光、色调建议、图像修改或云端分析。彩色主体的引入色（蓝天、草地、灯光）会影响通道均值；请把它当线索，不当结论。

## 本地运行与验证

需要 Node ≥ 20。应用无运行时依赖与构建步骤。

```powershell
# 任意静态服务器即可，端口只是示例
python -m http.server 8769 --directory tonescan

# 13 项 Node 内置测试（8 项纯分析 + 5 项站点完整性）
node --test tonescan/tests/analysis.test.cjs tonescan/tests/site.test.cjs

# 语法与离线发布 ZIP
node --check tonescan/src/app.js
node --check tonescan/src/analysis.js
node tonescan/scripts/package.mjs
```

浏览器验证使用独立测试脚本在本机 Chrome 中操作示例图；105 项检查覆盖选片、拖放、粘贴、统计口径、取样、错误恢复、换图、清空、键盘焦点、响应式、离线刷新、零第三方请求。测试图和临时脚本不进入发布包。

## 目录

```text
tonescan/
  index.html            离线灯箱界面
  styles.css            响应式视觉与动效
  src/analysis.js       纯函数：直方图、分位、剪裁、报告
  src/app.js            浏览器本地解码、Canvas 绘制、交互
  sw.js                 离线最小外壳缓存
  manifest.webmanifest  PWA 安装清单
  assets/               生成图标与 favicon
  docs/GUIDE.html       公式、假设与边界（无脚本）
  docs/screenshots/     真实 Chrome 截图
  scripts/package.mjs   零依赖 ZIP 发布器
  tests/                Node 内置测试
  release/              ZIP、SHA-256、文件清单（gitignored）
```

## 在线体验

- 灯箱：https://lucia52100.github.io/tonescan/
- 公式与边界：https://lucia52100.github.io/tonescan/docs/GUIDE.html
- 源码：https://github.com/Lucia52100/tonescan
- 发布包：在 GitHub Releases 的 `v1.0.0` 附件下载，SHA-256 记录在 `.sha256` 与 `.files.json`。

## 许可

MIT © 2026 Lucia52100。影调体检台帮助你看见照片里的光如何分布，不评价照片，也不替你决定它应该是什么样。
