# Bug#17 · iPhone App 首次打开弹出「页面进程意外退出」

## 正确行为

App 内置页面由 WKWebView 加载。**WebContent 进程退出是 WebKit 的正常生命周期事件**：系统会在内存压力或 App 挂起时回收渲染进程，渲染进程自身崩溃也会走同一个回调。它不是用户只能靠「重新打开 App」解决的死路——外壳要自己把页面重新加载回来；只有反复恢复仍失败时才显示失败页。

用户在 App 里不应该看到「页面进程意外退出，请重新打开 App」这种让他自己去重启 App 的提示。

## 现象与定位

- 现象：iPhone 上打开 Along（首次打开常见，退到后台一段时间后回到前台也会），整屏显示「页面暂时无法加载 / 页面进程意外退出，请重新打开 App」。
- 这段文案在仓库里只有一处：`ios/AlongHealth/Sources/AlongShellView.swift` 的 `webViewWebContentProcessDidTerminate`。它把内容进程退出当成不可恢复的致命错误：既不重载页面，也不给第二条出路；SwiftUI 的 `ContentUnavailableView` 又盖在 WebView 上面，把整个页面换成一张要用户重启 App 的图。
- 同一层的两条相邻路径把可恢复事件也当成致命错误：
  - `didFailProvisionalNavigation` / `didFail` 收到 `WKError.webContentProcessTerminated`（内容进程在加载途中死掉）时，直接把 `error.localizedDescription` 当成失败页文案；
  - 被取消的导航（`NSURLErrorCancelled`，外壳主动 `decisionHandler(.cancel)` 时会走到这里）也落进同一条路——导航被取消不是加载失败，页面其实好好的，却会被盖成同一张失败页。
- 层级判断：这是**iOS 壳（原生层）的响应逻辑**问题，不是 `web/` 前端、不是 `host/` 服务、不是缓存版本或产物不同步。失败文案由原生层写死，`web/` 与 `host/` 不参与这条路径。

## 范围与方案

只改 `ios/AlongHealth/Sources/AlongShellView.swift` 一个文件的导航错误处理。不动 `web/`、`host/`、不动数据与接口、不加新入口或开关。

1. 新增 `WebPageRecovery.failureMessage(afterAttempts:)`：重试还有余地时返回 nil，壳要自己重新加载页面；重试用完才返回那句失败文案。**失败文案全仓库只有这一份**，壳里不另写——否则重试与失败会各说各话。
2. 新增 `recoverWebPage(_:)`：还有余地就清掉失败文案、回到「正在加载 Along…」进度态、`webView.reload()`；没有余地才显示失败页。
3. `webViewWebContentProcessDidTerminate` 改走恢复路径。
4. 导航失败统一走 `handleNavigationFailure(_:webView:)`：被取消的导航直接放行；内容进程终止走恢复路径；其余错误维持现在的失败页文案。
5. 页面成功加载（`didFinish`）时把重载预算清零，之后再出问题仍有完整预算。

不采用的做法：

- **不加「重试」按钮**：能自动恢复的错误不新增入口，按「简单是第一需求」保持一屏一个任务。
- **不做无限重载**：内容进程反复死掉时要有终点，否则用户看到的是永远转圈的加载态，比明确失败更难排查。
- **不动 `web/`**：页面本身没问题，问题在壳把可恢复事件当成致命错误。改前端不会让用户少看到这张失败页。

用户可见改动只在原生代码，网页资源不变 → 不升 `web/index.html` 的 `?v=`、不升 Service Worker 缓存名、不升壳的 `build=`；需要重新安装 App 才好验证，`ios/AlongHealth/Info.plist` 的 `CFBundleVersion` 从 117 提到 118。

回归测试 `test/ios-web-content-recovery.test.mjs`（6 条）：

1. 从真实 Swift 源码里切出 `WebPageRecovery` 编译运行：前 3 次给出重载，第 4 次才放弃并给出明确文案（断言的是 App 里真正在跑的那段判断）。
2. 那句失败文案在原生源码里只有一份来源，且落在处置判断里。
3. `recoverWebPage` 作为一个单元：问处置判断、真的 `webView.reload()`、失败页用处置判断给出的文案、花掉一次预算，且自己不写那句文案。
4. 终止回调走恢复路径，且不直接写失败文案。
5. 两条导航失败回调统一走 `handleNavigationFailure`：里面认内容进程终止并走恢复路径，被取消的导航在写失败文案之前就被放行。
6. `didFinish` 清零重载预算。

回退检测（在 `/tmp` 的副本上做，仓库不动）：把修复逐处退回，每一处都必须让上面的测试变红——退回旧行为（终止回调直接写失败文案）、保留原始 bug 但塞一句无意义的 `reload()`、无限重载不看处置判断、内容进程终止不重载，四种都变红。

## 验收标准

1. iPhone 上打开 App，内容进程退出时页面自动重新加载，用户不再看到「请重新打开 App」。
2. App 退到后台足够久再回前台，页面能自己恢复；连续恢复都失败时才显示失败页。
3. 回归：`npm run check` 全绿；新增测试在把恢复路径改回旧写法（终止回调直接写失败文案、不调用 `reload()`）时必须变红。
4. 真机复测需要重新安装 App（`CFBundleVersion` 118），原生壳改动不进网页产物。

## 待确认

- 本轮没有真机证据：当前没有连接在册的 iPhone，无法直接复现「内容进程被系统回收」的时刻，也无法证明内容进程退出的**具体触发原因**（系统回收 / 内存压力 / 渲染进程崩溃）。这一版修的是「退出之后怎么自愈」，触发原因本身仍待设备日志确认（App 日志里的 `Along web content process terminated`，以及系统侧的 jetsam 记录）。
- 若真机上内容进程在首屏加载途中稳定崩溃（例如内置页面触发 WebKit 缺陷），自动重载会用完预算，最后仍显示失败页。那时要拿设备日志定位到具体资源，再单开一轮。
- 复现与验收都还没在模拟器或真机上跑过：这条路径依赖 WebKit 真实的进程生命周期，单元测试只能钉住壳的处置逻辑。
