# book-engine/
> L2 | Parent: ../AGENTS.md

build-joka.mjs: 执行 `node book-engine/build-joka.mjs`。读取相邻 joka-mobile 的渲染器，复用 qiaomu-reader 的 esbuild 编译并 Gzip 预压缩输出 `ext/sip-native/assets/sip-joka.js.gz` 与 48 款模板样张。
build-defuddle.mjs: 执行 `node book-engine/build-defuddle.mjs`。将 `defuddle/full`（Obsidian Web Clipper 核心）与 `src/sip-defuddle.js` 编译并 Gzip 预压缩输出 `ext/sip-native/assets/sip-defuddle.js.gz`，供离屏 WKWebView 零依赖调用。
src/sip-defuddle.js: 浏览器端 Defuddle 提取入口（含懒加载图片还原与 SPA 就绪检测），挂载 `window.__sipDefuddleExtract`。
src/sip-joka.js: 对接 Joka 主题、灵感画廊与组合生成器。加载本机字体与标志（可选字体离线或拉取失败时自动清理失败 Promise 缓存并回退内嵌霞鹜文楷出图）。用同一画布生成预览和导出图。
build.mjs: 用 Binaryen 移除 OpenJPEG 对 Relaxed SIMD 的依赖。Foliate 等待正文就绪再分页。复用相邻 qiaomu-reader 的依赖，并通过 `pdfjs-patch-plugin.mjs` 在构建期为 PDF.js 注入对象级配色与透明组渲染加速补丁。校验阅读脚本语法。将离线资源输出至 ext/sip-native/assets/book-engine。
pdfjs-patch-plugin.mjs: esbuild 构建期插件，对 `pdfjs-dist/legacy/build/pdf.mjs` 精确应用对象级 `pageColors.mapColor`（保留 RGB 位图/渐变原色）、Knockout 透明组直绘与常量 Alpha 透明组原地绘制补丁。将 OpenJPEG、JBIG2 的备用模块编入离线脚本。WebAssembly 初始化失败时按需启用。
src/pdf-theme.js: PDF 对象级配色映射器（深色/浅色纸张自适应 + 4096 项缓存）。
src/pdf-annot-export.js: 基于 PDF.js `annotationStorage` + `saveDocument()` 的无损增量批注写回引擎（含 macOS 预览 1.5pt 下划线细条与图表区域批注）。
package-lock.json: 固定 KaTeX 与 Binaryen 的安装版本。
package.json: 管理离线 KaTeX（MathML 输出，零额外字体体积）及构建期 `binaryen` 依赖。
src/pdf-math.js: 离线 KaTeX MathML 渲染、Unicode 数学符转 TeX 与翻译前公式占位保护/还原。
src/pdf-xrefs.js: 无内链 PDF 的正则交叉引用补全（Fig/Table/Eq/Sec/`[N]`）与双向引用回跳索引。
src/pdf-markup.js: 免按 Alt 的 PDF 涂画与文字批注引擎（平滑 SVG 笔迹、页内可拖拽/编辑文本框、橡皮擦、撤销/重做与防抖归一化持久化）。
src/pdf-layout.js: 零等待本地 PDF 几何版面解析器（单/双栏检测、页眉页脚过滤、参考文献免译识别、表格行提取与防公式注入 CSV 导出、跨页断句合并、标题/正文/图注/公式块切分与稳定 `blockId`）。
src/pdf-bilingual-view.js: PDF 四视图控制器（原文/对照/重排/译文、停稳对齐、双向 hover 联动、跨页续段归并、参考文献免译、KaTeX 公式保护与渲染、表格导出 CSV、图表/公式灯箱与文档术语表行内改译全文联动）。
生成的 book-engine.js 含内嵌数据。保留原始字节。提交前执行 node --check ext/sip-native/assets/book-engine/book-engine.js。用 gzip -n -9 同步 .js.gz 并更新资产摘要。
src/index.html: 载入阅读画布与本地脚本。
test_pdf_scans.py: Playwright 分别启用和禁用 WebAssembly，以合成图像校验 JPX、JBIG2 和 CCITT 离线绘制。
test_pdf_selection.py: Playwright 加载打包资产和合成 PDF。按原坐标双击与跨行拖选。检查查词消息、缩放和旋转后的选区。
src/book-engine.css: 字宽、旋转与 PDF.js TextLayer 同步。页码不参与选词。PDF 在滚动条内侧居中。整页能放下时不额外滚动。放大时保留首行和左边缘。宿主页面样式。区分品牌橙和错误红，含引用悬停预览、返回原处胶囊、图表框选与四视图双语布局样式。
src/sip-book-engine.js: 扫描页通过本机接口读取文字和行框。PDF 封面生成跳过近纯白画布，防止解码失败页落盘。PDF.js TextLayer 按原页字宽和行尾建立选区。按鼠标事件区分双击和拖选。文本章节保留原目录键。正文与检索共用 HTML 解析规则。章节禁用脚本。清空旧书页后复位滚动条，再装载新页。视频请求单独提取当前章。普通上下文保持 24,000 字上限。桥接原生阅读器、Foliate 与 PDF.js。同步清理已删除 EPUB CFI 高亮批注，分片让步式提取 PDF AI 上下文；PDF 引擎支持对象级配色、24 页 LRU 密度缓存、零白屏缩放/切主题复用、固定缩放文字层、文内引用悬停预览与返回原处、`Option+拖拽` 图表区域批注、`Cmd+Z` 批注撤销、AI 溯源脉冲高亮（`flashPdfQuote`）及四视图双语联动。

[PROTOCOL]: Update this header on change, then check AGENTS.md
