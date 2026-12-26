# DZWebView Inspector 0.2.0

DZWebViewTools 是面向 [DZWebView](https://github.com/yuboabc/DayZWebView) 的 Windows x64 桌面调试工具。打开 DayZ 模组的源码目录，就能预览 HTML、检查 Flex 和 Grid 布局、查看 3D 图层、修改 CSS 并写回源文件。工具可以直接显示 PAA 贴图，也能将 PNG 转为 PAA。

## 快速开始

运行时需要 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。如果拿到的是成品包，解压整个目录后双击 `Inspector/dz-inspector.exe`。GNU 构建需保留旁边的 `WebView2Loader.dll`。运行成品无需安装 Rust、Node.js、Python 或 DayZ。

从 GitHub 克隆或通过 **Code → Download ZIP** 下载的是源码。请先按[从源码构建](#从源码构建)生成 `dist/Inspector/dz-inspector.exe`，再启动程序。

在仓库内启动时，工具默认打开[山野路书](tools/remote/gui/pages/expedition/index.html)。点击「检查」，选中路线卡片，在右侧调整 CSS 数值。按 Esc 取消编辑，按 Enter 将改动写回文件。示例所需的[初始数据](tools/remote/gui/pages/expedition/actions.json)、[样式](tools/remote/gui/pages/expedition/style.css)和[贴图](tools/remote/gui/shared/images)随源码提供，无需启动资源服务。

如需调试自己的面板，点左上角「打开项目」并选择模组源码目录，也可以将目录拖到可执行文件上。若页面引用了 `gui/shared/` 中的公共资源，请打开包含整个 `gui/` 的项目目录。也可以在仓库根目录传入项目路径。

```powershell
.\dist\Inspector\dz-inspector.exe 'D:\Mods\MyPanel'
```

## 操作

| 目标 | 操作 |
| --- | --- |
| 选择页面 | 在文件树中单击 HTML，或用 Ctrl+P 搜索并按 Enter。目录刷新会重新读取磁盘 |
| 显示 PAA 贴图 | HTML 可用 `<img src="images/map_co.paa">`，CSS 可用 `background-image: url(images/map_co.paa)`。无论是否开启 DZWebView 适配，`<img src="map.png" data-dayz-src="map_co.paa">` 都优先加载 PAA，失败时回退到原图。3D 视图会在对应元素的图层显示贴图 |
| 调整视口 | 选择预设、输入宽高或交换方向。适应模式只改变预览比例，媒体查询仍按设定的 CSS 像素计算 |
| 查看布局 | 在预览或元素树悬停，查看盒模型、Flex 子项及间隙、Grid 轨道。标尺贴住预览区上边和左边，零点对应页面左上角 |
| 查看 3D 层级 | 点击“检查”右侧的“3D”，按 DOM 嵌套深度展开当前视口。每层显示所属元素的文字、图片、背景和边框，隐藏整页底图。拖动旋转，Shift + 拖动平移，滚轮缩放。用“层间距”调整距离，向左拖动“显示至”逐层隐藏子元素。单击图块定位到元素树，点击“复位”恢复默认视角和全部图层。再次点击“3D”或按 Esc 返回平面预览 |
| 定位元素 | 单击预览或元素树。Ctrl+F 支持 CSS 选择器、标签、属性或文字，F2 编辑选中的节点 |
| 原位编辑 | 双击预览中的文字，或双击元素树中的文字、标签名、属性名或属性值。Enter 或移出焦点保存，Esc 取消。模板文本会显示原始绑定，替换表达式会移除该绑定 |
| 编辑为 HTML | 右键单击预览或树中的元素，选择“编辑为 HTML”，或按 F2。在元素树原行编辑完整源码，Ctrl+Enter、Ctrl+S 或移出焦点保存，Esc 取消 |
| 编辑 CSS | 单击目标数值，在输入框上滚动滚轮或按 ↑↓，每次调整 1。按住 Shift 调整 10，按住 Alt 调整 0.1。例如在 `padding: 4px 8px 12px 16px` 中单击 `12px` 后向上滚动一格，只有下内边距变成 `13px`。修改即时预览，Enter 或移出焦点保存，Esc 取消。行内、内嵌及本地外链 CSS 均支持撤销和重做 |
| PNG 转 PAA | 从资源管理器拖动一张或多张 PNG 到左侧文件夹，也可以拖动文件树中已有的 PNG。进度弹窗逐项报告转换结果。原图留在原处，目标目录只新增 PAA，重名时自动追加 _2、_3 等序号 |
| 撤销或重做 | 顶栏箭头或 Ctrl+Z / Ctrl+Shift+Z。历史仅保留在当前项目会话中，最多 50 次，受内存限制 |
| 检查请求 | 在“网络”查看当前预览加载的样式、图片、HTML 和初始数据，按文件名、路径或状态码筛选，点击行展开详情。刷新会重置记录 |
| 其他操作 | Ctrl+O 打开项目，Ctrl+B 切换文件树，Ctrl+Shift+C 切换检查模式，Ctrl+R 从磁盘刷新，F11 专注预览。拖动面板分隔线调整宽高 |

保存直接修改 UTF-8 源文件。工具在原始文本上替换目标片段，保留文件开头的 BOM 和片段外的换行、注释与格式。外部编辑导致版本不一致时会拒绝写入。请先保留自己的编辑内容，再刷新预览。建议在版本管理下工作。共享样式会影响引用它的所有页面。

## 预览与编辑范围

- 默认启用 DZWebView 适配，可在右下角切回普通浏览器布局。支持相对路径、项目根路径、唯一的 `$PBOPREFIX$` 前缀、DXT1 / DXT5 PAA 及 LZO。支持本地 `dz-actions` 的 `ui.*` 初始数据，以及部分示例控制器中的字面量。缺失绑定显示为空。
- 预览使用浏览器排版，字体、绝对定位和动画与游戏内可能存在差异。旋转元素使用轴对齐外框，Flex 换行依据子项位置推算。不会执行网页脚本、Enforce Script、动态 Repeat、动作回调或服务器 RPC，也无法访问游戏图集。
- 本地请求显示 Rust 资源处理耗时和返回体大小，PAA 返回体是解码后的 PNG。跨域资源来自浏览器资源计时，服务器未公开的字段显示为未知。未监听游戏或其他进程的网络流量。
- 样式编辑仅针对直接匹配的本地规则。计算值面板可看继承后的结果。浏览器生成的隐式节点、跨域样式、复杂 CSS 嵌套、`@import` 内规则等不能保证可写。
- 转换会生成带多级纹理的有损 DXT1 或 DXT5 文件。采用仓库工具的尺寸规则，长宽调整为 2 的幂，单边最多 2048，最多 1,048,576 像素。输入 PNG 限 64 MiB、单边不超过 16,384 且总像素不超过 16,777,216。
- 只打开可信项目。每次运行使用独立的本机回环端口和会话，关闭窗口即退出。预览禁用脚本和表单提交，但会请求外链样式、字体和图片。可修改项目内已有的 .html、.htm、.css 文件或新建转换出的 .paa，跳过目录联接和符号链接。项目最多 5 万项，单个源码文件上限 8 MiB，单个资源上限 64 MiB。

## 从源码构建

使用 PowerShell 7、Node.js 22.12+ 和稳定版 Rust。推荐 Windows x64 MSVC 工具链和 Windows SDK（含 `rc.exe`）。如使用 GNU 工具链，需在 PATH 中提供 MinGW 的 `windres.exe` 和 `ar.exe` 来嵌入应用图标。

在仓库根目录用 PowerShell 7 运行以下命令。

```powershell
.\build.ps1
.\dist\Inspector\dz-inspector.exe
```

脚本安装锁定的 npm 依赖、打包前端、编译 Rust，并将成品复制到仓库内的 `dist/Inspector/`。已有依赖时可加 `-SkipInstall`。HTML、CSS、JavaScript 和图标会嵌入 EXE，修改工具自身的前端后需要重新构建。编辑被检查的模组页面后，按 Ctrl+R 即可从磁盘重新加载。

如需同时运行 Rust、Vitest 和端到端测试，执行 `.\build.ps1 -Test`。端到端测试需要安装 Microsoft Edge，写回测试仅在临时项目中进行。开发参数 `--serve` 用于无窗口测试，输出的会话链接仅供本机使用。
