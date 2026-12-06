# Along 两仓库代码质量与文档整理 Goal

## 可复用 Prompt

在 Goal 模式执行以下目标，直到完成可审阅交付：

> 对 `artstur/Along` 与 `artstur/along-superagent` 做一轮代码质量改进和文档清理。先读取工作区与仓库 AGENTS.md、修 bug 流程和最近 PR 遗留；核实最新 main，分别建立独立工作树、分支和 PR，保全已有改动。按 agent/data/ui/client/release 标明分类、依赖与用户可观察验收，先写方案再实现。
>
> 跑基线检查，巡检关键输入边界、状态转换和失败恢复。仅修复可复现、可说明正确行为的缺陷；每项补先失败后通过的回归测试，并临时回退修复证明测试能捕捉回归。对相关代码按单一职责、显式数据流和适用设计模式消除重复与含混逻辑；抽象应减少复杂度，避免为假想需求增加层次、功能或依赖。
>
> 同时清理重复、过时和互相矛盾的文档，整理 README 与文档导航、链接和命名。明确区分当前实现、目标设计、历史验收和待验项；保留历史证据，失效操作给出替代入口。接口和参数以当前源码为准。
>
> 遵守简化产品、Mac 凭证、健康汇总、Agent 输出校验、聊天纠正及理财演示边界。Along 运行 `npm run check`，修改前端后运行 `npm run build` 并核对 Web/iOS 产物及缓存版本；Along Agent 运行 `pnpm check`（类型、测试和构建）。根据影响做本地运行验收。独立只读代理在固定提交上核实复现、修复与回归，处理有效发现至通过。
>
> 验证后分别提交、推送并维护 PR，写明根因、设计取舍、依赖、测试与回退检测证据、文档整理及遗留。结束条件是两仓库都有经验证的实际改进、可审阅 PR 和可重跑证据；构建、模拟、本地运行、公开部署及真机验收分别报告。

## 2026-11-30 Along 主干清理

目标是让沿用事件协议的代码和文档只保留当前使用的入口。以 Along `5163184` 为基线，查找旧 Host 页面删除后无引用的私有函数和样式；核对静态模板、动态类名与测试，逐项保留分组规则中仍有引用的选择器。同步删除旧 Host 的工作流和离线评估草案，以当前事件队列、部署入口与 iPhone 通知契约接替。记忆设计的实施状态以 Along Agent 主干为准，运行验收继续分开记录。

验收要求：`npm run check` 通过，前端源码、`dist/` 和 iPhone 内置资源一致，Web 与 iOS 壳版本同步，清理后的文档链接可达。当前配对、旧数据恢复、通知期次和事件接口继续由原回归覆盖。

## 本轮范围（2026-11-16）

- Along 主分类：ui/data（事件工作区状态与共享协议校验）；基线 `aa1d7b2c79a74bdf766d2d0a28ce5f418f0bb212`。
- Along Agent 主分类：agent/data；独立任务从该仓库最新 main 开始，方案与证据见配套 PR。
- 默认无跨仓接口变更或 PR 依赖。开工时避开正在开发的通知功能（Along #17/#18、Along Agent #3）；交付前这些 PR 已并入主线，本轮同步后重验兼容性。
- 用户可观察验收：目标归档后仍能返回可操作的首页或其余目标，已保存的对话和草稿不丢；畸形健康摘要被明确拒绝，队列调用不因校验异常而中断。

## 实现方案与候选（已完成）

1. C1：复核上轮 PR #16 记录的归档目标选择问题。把“当前/返回目标必须有效且未归档”的状态约束集中处理，覆盖缓存恢复、目标选择与同步后状态；保持新对话和迟到结果隔离。
2. C2：复核健康摘要观测窗口为非对象时的校验行为。先校验结构，再访问字段；沿用现有契约，不放宽有效摘要与时间范围要求。
3. 文档：整理架构入口，修正指向旧开发分支的导航；拆清现行事件链路与旧 Host 兼容路径；修 bug Prompt 的历史机器路径/分支只作历史说明，新任务遵守工作区基线约定。

## 验收与交付记录

- 基线：`npm run check` 304/304 通过；日志 `/tmp/along-quality-baseline.log`。
- C1 → Bug#2：`node --test test/event-workspace.test.mjs test/event-workspace-app.test.mjs`，修复前 3 failed / 10 passed，修复后 13/13；只回退 `web/event-workspace.mjs` 后同样 3 项失败。`e253bcb` 集中维护导航选择不变量，缓存恢复与状态写入共用，历史快照、草稿和无关新会话保留。
- C2 → Bug#3：`node --test test/event-envelope.test.mjs`，修复前 2 项因 `Cannot use 'in' operator to search for 'start'` 失败，修复后 2/2；只回退 `web/event-envelope.mjs` 后再次 2 项失败。`d17f574` 提取窗口结构校验，再执行已有摘要约束；无效输入明确拒绝，不入队不发网络。
- 契约未变：仍只接受既有信封与已校验状态；修复使无效输入按原契约拒绝，归档历史仍保留且不作为活动目标。
- 初轮修复 `npm run check`：309/309 通过，0 跳过。`npm run build`：18 个文件与 `dist/`、`ios/AlongHealth/Web/` 逐字节一致。
- 资源版本 v62：Web 查询串、Service Worker、iOS 内置壳同步；避开待集成通知 PR 的 v61。初轮未安装 App，Bundle 当时为 52；后续同步主线沿用其 Bundle 53。生成资源独立提交 `7eb1e39`。
- 真实 Chrome 393×852 浏览器：合成协议桥接下“选目标 → 聊天 → 同步归档 → 返回首页”可退出，归档前草稿保留，新对话草稿返回后可恢复；无横向溢出或页面异常。本地 `host/server.mjs` 实际启动并提供页面与模块，验收后停止。此项不是实际 Agent 或真机验证。
- 文档：新增统一索引，收敛重复长导航；24 个旧开发分支链接改为主线；修正新事件能力被写成待实现、旧采用流程被混作现行规范，以及固定旧机器路径/复用已合并分支的指引。45 个本地链接和 24 个跨仓主线文件路径核对成功，历史验收数字保留。
- 日志：`/tmp/along-quality-{baseline,final}.log`、`/tmp/along-{archive,window}-{before,rollback}.log`；浏览器证据在工作区 `outputs/Along-code-quality-20261116/`。独立核实终态见下节，PR 随本轮任务分支交付。
- 本轮不涉及安装真机、公开部署或现有用户数据迁移；这些流程未执行时不得记录为已验收。

## 独立发现与主线同步

首轮独立核实为 PARTIAL：原始两项缺陷复现与校验修复成立，但发现归档聊天后旧 textarea 值被复制进新会话，以及跨目标聊天后仍残留先前绑定的会话根。两处均补先失败回归，修复 `5100d69`；分别恢复旧 textarea 处理、旧根判定时，各有 1 项测试失败。现在由工作区提供统一 draftScope，页面只在同一作用域保留真实输入；移除目标选择后仅保留真正未绑定的新对话。无关的新会话草稿仍可恢复。

交付前同步 Along `43464b4c` 与 Along Agent `b79fccc`：通知与到期复查已成为主线能力。保留上游通知实现与测试，解决共同文件和资源版本冲突；本轮资源 v62，高于主线 v61，Bundle 沿用主线 53。本轮没有将新资源安装到设备或发布，主线发布/验收记录属于其他任务。

## 第一次主线集成验收（43464b4c）

- 第三项独立发现：未绑定对话收到新目标时，第二句未发送补充会因作用域变化而不可见。`709d7be` 让草稿通过持久消息关联目标，保留原会话作用域；即使清掉当前根后重选目标也可恢复。较新的会话草稿先继续编辑/发送，目标原有草稿保持独立，之后仍可恢复。新增模块与真实 textarea 两项回归先失败，修复后通过；只回退作用域解析时再次 2 项失败（`/tmp/along-binding-{before,after,rollback}.log`）。
- 最终固定代码快照：`62faf97b13f5ae4a1d3f04f9b61bab14247115a4`。独立复核 **PASS**：28 项定向、48 项相邻通知/原生/队列/共享校验通过；独立旧快照叠加新增绑定测试为 24 passed / 2 failed。三项独立发现全部关闭，没有带未处理发现交付。
- 最新主线同步后的 `npm run check`：**332/332，0 跳过**，日志 `/tmp/along-quality-final-reviewed.log`。初轮 309 与中间集成 330 是历史检查快照，不能替代最终结果。
- `npm run build`：**18** 份资源与 Web 源码、dist、iOS 内置目录逐字节一致。资源 **v62**，沿用上游 Bundle **53**；本轮没有重新安装或发布。
- 增强的真实 Chrome 393×852 验收同时覆盖归档隔离与合法绑定恢复，草稿返回重开不丢、原目标草稿仍保留，无横向溢出，`pageErrors=[]`。证据位于工作区 `outputs/Along-code-quality-20261116/browser-proof.json` 与两张截图；桥接为合成数据，不是实际 Agent 或设备验收。
- Along Agent 配套质量改进见 [PR #4](https://github.com/artstur/along-superagent/pull/4)：路径包含守卫修复、文档索引与部署说明整理。同步该仓库主线后 81 个文件 / **1544** 项通过，类型检查、构建、合成持久化冒烟与独立复核 PASS；两 PR 无协议依赖。
- 两仓库保留独立工作树、分支和 PR 供审阅；未合并质量 PR、未触发公开 Pages 部署、未替换正式 Host/Agent 或安装真机。通知真实送达、后台机会等沿用发版任务的独立验收，不由本轮测试推断。

## 最终交付（23d78f3）

推送前主线又合入 PR #19 的本机旧通知兼容与默认目标恢复。最终固定代码快照 `4c9e3731c254ead66dd8bd685400da61c9c7082e` 已保留该实现和冷启动定位测试；选择恢复统一复用上游 `restoreSelection`，移除本轮先前的重复恢复函数。归档后按主线行为回退其余活动目标，无其他目标才回空首页；显式开始新对话时不会继承旧目标根。两项测试按上游行为核对回退目标及先返回首页后重开聊天，不删除草稿或发送信封的断言。

- 最新全量 `npm run check`：**336/336，0 跳过**，日志 `/tmp/along-quality-latest-final.log`。
- 独立集成复核 **PASS**：**32/32** 定向通过，确认通知兼容、默认选择与本轮草稿保护共同成立；全部既有独立发现已关闭。
- **18** 份资源与两端产物逐字节一致；资源版本 **v63**，沿用主线 Bundle **54**。之前 v62 / Bundle 53 属于前一快照。
- 真实 Chrome 393×852 合成桥接再次通过归档隔离、草稿返回重开及同根绑定恢复，`pageErrors=[]`；更新同一组浏览器证据。
- `git diff --check` 与工作树检查通过；最终变更通过独立任务分支与 PR 交付。本轮未合并质量 PR、未部署或安装真机。

## 2026-11-25 部署回归与开发指引整理

两组部署回归分别保留各自的断言，共用 Dockerfile 的 `COPY` 解析及 Host 引用 Web 文件的遍历。验收时比较整理前后取得的文件列表、检查现有用例并逐份比对两端 Web 构建产物。README 的开发与发布段保留运行命令，构建白名单和缓存版本规则统一见[项目约定](../AGENTS.md)第 2 节。

### 可复用的维护任务提示词

> 清理目标仓库的文档和代码，保持线上功能一致。读取项目约定，从已核实的远端主干新建独立工作树。保全原检出的本地改动和历史记录，每仓一个维护 PR。
>
> 在已有维护文档中写清重复项、调用方、预期收益及如何证明等价。将重复说明集中到一个入口，核对命令、链接与引用，保留历史提交、失败记录和待验事项。代码改动限于可证明等价的局部简化，保留接口、返回值、错误、执行顺序和副作用。发现功能缺陷另行记录。
>
> 将运行时读取的提示词、技能、任务触发、权限、数据格式和依赖作为兼容边界。使用隔离数据运行工程规定的全量检查，对真实模块或产物做前后比对。撤回无法证明等价的改动，提交并推送已验证的改动，在 PR 列出固定提交、差异、验证结果及跳过项。线上部署另行安排。

### 复查 PR #61

在包含完整 Git 历史的仓库根目录运行下面的命令。依赖为 Git、Python 3 和项目支持的 Node.js。脚本把两个固定提交导出到临时目录，检查两组部署测试的断言和辅助函数、22 个 Web 资源以及文档入口。

```sh
python3 docs/verification/pr-61/replay.py
```

[PR #61](https://github.com/artstur/along/pull/61) 的清理前提交为 `c90569368330eb3a5394e7116d6e63cea491d269`，验收提交为 `c29928e21178ee0c6b80e8fc2482aa26071ec7af`。

## 2026-11-27 死代码清理（TASK-83）

### 范围与口径

只删除**确认无入口且无兼容用途**的导入、失效样式与私有辅助逻辑；涉及接口、持久化数据或兼容性语义的候选只记录证据，留待单独评估，不在本轮删除。沿用本文档的两仓库口径，Along 与 Along Agent 同批排查、同批交付。

### 排查手段

- **模块可达性**：从真实入口（`web/index.html` → `web/app.mjs`、`web/sw.js`、`host/server.mjs`、`host/agent-host.mjs`、`tools/*`、`deploy/*`、`test/*`）沿 `import` / `import()` 边遍历，列出无任何入口引用的模块；CLI 类脚本（`host/pair-code.mjs`、`tools/*`、`deploy/*`）按进程入口计。
- **导入级死代码**：解析 `web/`、`host/`、`tools/`、`deploy/`、`examples/`、`test/` 的全部 `import`（含跨行写法），对每个绑定名在导入文件其余部分做词边界检索。
- **声明级死代码**：`function` / `class` / `const` / `let` / `var` 的名字在全仓出现次数 ≤ 1（只有声明处）才列为候选。
- **未使用参数**：逐函数体括号配平后，对形参在函数体内做词边界检索；`...spread` 形式按同一前缀排除误判。
- **样式级死代码**：解析 `web/style.css` 的类选择器，逐个在 `web/`、`host/`、`ios/AlongHealth/Sources/` 的 HTML/JS/Swift 源码里反查；同时反查 `hidden-`、`generated-`、`orchestration-`、`architecture-` 等前缀，确认没有拼接生成的同名类。`ios/AlongHealth/Web/` 是 `web/` 的构建产物，不计入重复。
- **端点侧休眠**：列出 `host/` 暴露的 HTTP 路径，在 `web/`、`ios/AlongHealth/Sources/`、`deploy/`、`test/`、`docs/` 反查调用方。

### 已删除

**1. 4 条失效样式规则（`web/style.css`）**——没有任何标记使用，且不存在拼接生成的同名类：

| 类 | 原位置 | 判断依据 |
| --- | --- | --- |
| `.hidden-count` | `web/style.css:65`（与 `.module-more` 合并声明） | 全仓无 `hidden-count`；源码里也没有 `hidden-` 前缀的类名 |
| `.generated-status` | `web/style.css:98`（独立规则） | 全仓无 `generated-status`；源码里只有 `generated-task` |
| `.orchestration-section` | `web/style.css:152`（与 `.workers-section`、`.activity-section` 合并声明） | 全仓无 `orchestration-section`；源码里只有 `orchestration-flow` |
| `.architecture-note` | `web/style.css:187-189`（含 `strong`、`p` 两条子选择器） | 全仓无 `architecture-` 前缀的类名 |

合并声明里仍在使用的 `.module-more`、`.workers-section`、`.activity-section` 保留。

**2. `test/` 6 处未使用导入**（生产代码零命中）：

| 文件 | 删除的绑定 |
| --- | --- |
| `test/ca-tls-material.test.mjs` | `readdirSync` |
| `test/ios-phone-source-coordinator.test.mjs` | `readFileSync` |
| `test/pairing-host-verify.test.mjs` | `randomBytes` |
| `test/tier2-orchestration.test.mjs` | `existsSync` |

### 当时保留的候选

- `POST /goal/chat`、`POST /goal/event` 和 `host/codex-agent.mjs` 后续随旧 Host 编排在[移除运行时切换的提交](https://github.com/artstur/along/commit/ac61de3)退役。
- **7 处只被本文件使用的 `export` 修饰**（`host/okx-history.mjs` 的 `OKX_HISTORY_TYPES`、`host/source-event-bridge.mjs` 的 `SourceBridgeError`、`deploy/superagent-preset-lockdown.mjs` 的 `rootEntryIds` / `presetRegistryRow` / `globalDenials`、`examples/guangzhou-health-replay.mjs` 的 `makeRequest`、`test/fixtures/okx-history.mjs` 的 `START`）：符号本身都在本文件内被使用，死的只是 `export` 关键字。收窄模块公开面属于接口变更，未纳入本轮。

### 结论与验证

除上述 4 条样式规则外，Along 仓的生产代码（`web/`、`host/`、`tools/`、`deploy/`、`examples/`、`ios/AlongHealth/Sources/`）在本轮口径下**没有**可达性缺失的模块、没有未使用导入、没有未使用参数或局部量、没有只声明不使用的符号、没有其余未被引用的 CSS 类。沿用多轮记录的结论：死代码在本仓主要集中在导入层与样式层，且此前已被逐步清掉。

- `npm run check`：**887** 项，**883 passed / 0 failed / 4 skipped**，与清理前基线逐项一致；差异只删除未使用绑定，未增删用例（`git diff -U0 -- test` 无用例声明行变化）。
- 样式改动按 `AGENTS.md` 第 2 节同步资源版本：`node tools/bump-shell-version.mjs 100` 把 `web/index.html` 的 `?v=`、`web/sw.js` 的 `CACHE`、`ios/AlongHealth/Sources/AlongShellView.swift` 的 `build=` 与全部 `web/*.mjs` 的模块说明符一起推进到 **v100**，并重新生成 `dist/` 与 `ios/AlongHealth/Web/`（22 份产物与 `web/` 逐字节一致）。
- **版本号说明**：本轮最初把版本推进到 v99，但主干随后合入 PR #80（聊天流时间分割线）并已占用 v99。合入主干时 `web/app.mjs:5` 与 `ios/AlongHealth/Web/app.mjs:5` 的同一行 import 冲突（#80 新增 `chatTimeline`、`captureChatAnchor`、`anchoredScrollTop`），按主干版本解决并保留这三个符号；资源版本随之推进到 **v100**——停在 v99 会让已缓存 v99 的客户端继续用 #80 的样式，本轮删除不生效。
- 未验证事项：未安装真机、未部署公开环境、未替换线上 Host/Agent；这些流程本轮未执行，不得记为已验收。删除的样式没有任何标记使用，因此不改变渲染结果；但「渲染结果逐像素不变」未在真机或真实浏览器上复核。

## 2026-12-06 主干审查第 1 轮（ATS-234）

### 范围与基线

- 只审 `artstur/along`；基线为 `origin/main` 的 `7b442da03538c35efb38bfbef7d66b100d025cb2`。本轮不涉及 `along-superagent`，跨仓接口未改动。
- 审查范围：`web/`（19 个模块）、`host/`（17 个模块）、`tools/`、`deploy/`、`ios/AlongHealth/Sources/`（12 个 Swift 文件）与 `test/`（116 个用例文件）。逐份读过 `host/` 全部模块、`web/` 的共享协议与渲染模块、`web/app.mjs` 与 `web/event-workspace.mjs` 全文。
- 死代码按本文档既有口径重跑：模块可达性、导入级、声明级、样式级与端点侧休眠。样式级与端点级零命中；导入级与声明级各命中 1 处（见下）。
- 基线检查：`npm run check` **835** 项，829 passed / 0 failed / 6 skipped。6 项跳过都是环境门禁（`ALONG_AUTO_DEPLOY_INTEGRATION`、`ALONG_TIER2_INTEGRATION`、相邻 `along-superagent` 仓库、本机无法构造两个来源 IP），不是死代码。
- 环境前置：检出目录没有 `node_modules` 时，`host-multi-user-isolation` 与 `host-multi-user-rebind` 会因 `proper-lockfile` 解析失败而挂住整轮检查。`npm ci` 之后两项各 0.8s 通过。这是环境缺依赖，不是代码缺陷。

### 修复

**1. `host/ca-profile.mjs`：描述文件里的环境标识没有按 XML 转义**

`buildRootProfile` 把 `environment` 原样插进 `PayloadDescription`，而同一段里的 `displayName` 走的是 `xmlEscape`。`tools/ca-profile.mjs` 把命令行 `--environment` 直接传进来，所以带 `&` 或 `<` 的标识会产出一个**不是良构 XML** 的 `.mobileconfig`：

- `--environment 'test&prod'`：工具打印全部核验摘要并写出文件，但 Python `plistlib` 报 `ExpatError: not well-formed (invalid token): line 30`，`xmllint` 报 `EntityRef: expecting ';'`。iOS 与任何真实 plist 解析器都会拒绝这个描述文件。
- 本仓的宽松 `parsePlist` 却把它读成「结构合规」，于是 `verifyRootProfile` 给出假结论——正是本文件注释里已经警告过的「两个工具口径打架」。
- `--environment 'x</string><key>PayloadType</key><string>com.apple.security.pkcs12'` 能靠标识带出真实 plist 结构（`verifyRootProfile` 的白名单与「只含一个 payload」会拦住它，但产物本身已经错了）。

修法：`PayloadDescription` 改用 `xmlEscape(environment)`。回归 `test/ca-tls-material.test.mjs` 断言三件事——文本节点里不留裸 `&`/`<`、`<key>` 数量不随标识变化、正常标识的产物不含任何转义实体。只回退 `host/ca-profile.mjs` 时该用例失败。

**2. `web/task-result-view.mjs`：未配对的行内标记被吃成空元素**

`inline()` 按「以标记开头且以标记结尾」判定代码/加粗，而不是按模式是否真的匹配到。于是没配对的标记会被当成空元素吃掉：`**` 渲染成 `<strong></strong>`、`***` 渲染成 `<strong>*</strong>`、`` `` `` 渲染成 `<code></code>`——读者看到的正文里那几个字符凭空消失。

修法：只把模式真正匹配到的片段转成 `code`/`strong`，其余一律转义。回归 `test/task-result-view.test.mjs` 覆盖 `**`、`***`、`` `` ``、`a``b`、`价格 ** 元` 五种输入，并钉住配对完整的标记照旧生效。只回退 `web/task-result-view.mjs` 时该用例失败。

未纳入本轮：未配对反引号与**后续**真实代码片段的配对错位（`` ` `a` `` 会渲染成 `<code> </code>a\``）。那是 `` `[^`\n]+` `` 从左到右配对的固有语义，CommonMark 同样如此；改成「最短匹配优先」会改变已配对内容的边界，属于行为变更，留待单独评估。

### 清理

- `test/host-multi-user-rebind.test.mjs`：删除未使用的 `import vm from 'node:vm'`。
- `test/app-clear-health.test.mjs`：删除未使用的 `const TICKET_KEY`。

两处都在 `test/`，生产代码零命中，符合本文档「死代码集中在导入层与样式层」的既有结论。

### 验证

- `npm run check`：**837** 项，**831 passed / 0 failed / 6 skipped**（基线 835/829/0/6，新增 2 项回归）。
- 资源版本按 `AGENTS.md` 第 2 节推进到 **v163**（`?v=`、`along-shell-v163`、`build=` 与全部 `web/*.mjs` 模块说明符），`npm run build` 后 22 份产物与 `web/` 逐字节一致。`CFBundleVersion` 仍为 154：本轮没有重新安装 App。
- 独立解析器核对：`--environment 'test&prod'` 的产物在修复前被 `plistlib`/`xmllint` 判为不良构，修复后通过。
- 未验证事项：未安装真机、未部署公开环境、未替换线上 Host/Agent、未在真实 iPhone 上安装描述文件；这些流程本轮未执行，不得记为已验收。

## 2026-12-06 主干审查第 2 轮（ATS-234）

### 范围与基线

- 基线为第 1 轮合并后的 `origin/main` `83723adadfc2690aa899533d804ef45aa12e4c98`。范围仍是 `artstur/along`，不涉及 `along-superagent`。
- 本轮补齐第 1 轮没覆盖的部分：`web/event-workspace.mjs` 后半（同步、通知清单、完成事实台账、历史翻页）、`deploy/` 的 `audit-window.mjs`、`netns-proxy.mjs`、`superagent-preset-lockdown.mjs`、全部 `deploy/*.sh` 的语法检查，以及 `ios/AlongHealth/Sources/` 的 12 个 Swift 文件。
- 死代码按既有口径重跑：模块可达性、导入级、声明级、样式级、端点侧休眠与**未使用参数**。前五项零命中；未使用参数逐个核对后也零命中（`new Promise((_,reject)=>…)` 的 `_` 是有意占位），沿用 2026-11-27 的结论。`bash -n` 对 5 个 shell 脚本全部通过。
- 基线检查：`npm run check` **837** 项，831 passed / 0 failed / 6 skipped。

### 修复

**`web/app.mjs`：没有时间的期次内建议让整页 render() 抛 RangeError**

`eventTaskStamp` 先用 `Intl.DateTimeFormat.format` 算「年份要不要带出来」，再把结果交给 `formatStamp`。`formatStamp` 的契约是「无效时间显示 `—`」（它上面的注释写明：Intl 格式化无效日期会抛 RangeError，整个 render() 挂掉，界面停在旧页面上再也动不了），但 `eventTaskStamp` 在委托之前就先踩了这条红线——`undefined` 会变成 `new Date(undefined)`，直接抛错。

可达路径：目标内的建议在带 `occurrenceId` 时**不要求** `scheduledAt`（`web/event-workspace.mjs` 的 `cleanSuggestions` 只在 `occurrenceId` 缺省时才校验时间与时区），而 `suggestionChoices` 只要建议有 `title` 就会渲染 `eventTaskStamp(s.scheduledAt, s.timezone)`。实测调用链：

```
eventTaskStamp → suggestionChoices → occurrenceCard → eventTaskCard → eventWorkspacePage → render
RangeError: Invalid time value
```

后果是整页不重画：`app.innerHTML` 停在旧内容上，期次卡片与建议都不出现，用户看到的是上一个画面。

修法：`eventTaskStamp` 只在日期有效时才算年份，`formatStamp` 返回 `—` 时直接返回（不再拼时区后缀）。回归 `test/app-suggestion-render.test.mjs` 用 DOM 桩拉起真实 `web/app.mjs`，喂一条「有标题、无 `scheduledAt`」的期次内建议，断言期次卡片与建议区块都画出来；只回退 `web/app.mjs` 时该用例以 `RangeError: Invalid time value` 失败。

同一形状下 `s.timezone` 缺失不会有问题（`zone` 退化为空对象）；`esc(s.detail)` 对 `undefined` 返回空串，也不会漏出字面量 `undefined`。

### 验证

- `npm run check`：**838** 项，**832 passed / 0 failed / 6 skipped**（基线 837/831/0/6，新增 1 项回归）。
- 资源版本按 `AGENTS.md` 第 2 节推进到 **v164**，`npm run build` 后 22 份产物与 `web/` 逐字节一致。`CFBundleVersion` 仍为 154：本轮没有重新安装 App。
- 未验证事项：未安装真机、未部署公开环境、未替换线上 Host/Agent；这些流程本轮未执行，不得记为已验收。

## 2026-12-06 主干审查第 3 轮（ATS-234）

### 范围与基线

- 基线为第 2 轮合并后的 `origin/main` `b1faefaa42a115612d5953ebc6a3a37beac9209a`。范围仍是 `artstur/along`。
- 本轮补齐前两轮没覆盖的部分：`ios/AlongHealth/Sources/` 的 12 个 Swift 文件（4919 行）、`deploy/public-ip-certificate.py`、`deploy/superagent-seed.mjs`、`deploy/superagent-start.sh` 与 `deploy/superagent-profile.patch.yml`。
- 死代码按既有口径重跑：模块可达性、导入级、声明级、样式级、端点侧休眠与未使用参数，全部零命中。`bash -n` 对 5 个 shell 脚本通过；`swiftc -parse` 对改动的 Swift 文件通过。
- 基线检查：`npm run check` **838** 项，832 passed / 0 failed / 6 skipped。
- 本轮没有改动 `web/`，因此不推进 Web 壳资源版本（仍为 v164），也不重新生成 `dist/` 与 `ios/AlongHealth/Web/`。

### 修复

**1. `ios/AlongHealth/Sources/VoiceInputController.swift`：超时把已识别的原话丢掉**

`handle(result:error:)` 写明口径：「已经识别出文字就按成功交付，没有文字才让网页提示重试——把用户已经说清楚的话丢掉比提示重试更糟。」但 `stop()` 装的超时定时器直接 `fail(code: "timeout")`，不看 `bestText`：停止采集后 5 秒内既没有终稿也没有错误时，用户已经说清楚的话被丢弃，网页只看到「语音识别没有完成，请重试」。

修法：超时走新的 `finishAfterStop()`，与识别器以错误收尾同一口径——有已识别文字就 `settle`，没有才 `fail(code: "timeout")`。回归 `test/ios-voice-input.test.mjs` 断言 `stop()` 不再无条件 `fail`，且 `finishAfterStop()` 先看 `bestText`；只回退 Swift 文件时该用例失败。Swift 侧按本仓既有做法只做静态核对（`swiftc -parse` 校验语法），真机行为由真机验收覆盖。

**2. `host/source-event-bridge.mjs`：`reconcile` 的目标 id 校验放过了非字符串**

`found.some(g=>!ID.test(g))` 里的 `ID` 是 `/^[A-Za-z0-9][A-Za-z0-9_-]{0,100}$/`，而 `ID.test(undefined)` 与 `ID.test(null)` 都为真——`RegExp.test` 会把参数转成字符串，`"undefined"` / `"null"` 恰好是合法形状。于是这一层「挡掉畸形 id」的检查对非字符串完全无效，`undefined` 会进 `goals`，随后按它去查授权与快照（`encodeURIComponent(undefined)` → 请求 `/along-source/api/goals/undefined`）。

同一文件里其余同类检查都用 `??''`（`requestValid`、`validSourceStamp`、`binding`），宿主自己的 `listGoals` 也是 `g?.id??''`。修法：改成 `ID.test(g??'')`，与全文件口径一致。回归 `test/source-event-bridge.test.mjs` 用一个 `listGoals` 返回 `[undefined]` 的适配器，断言 `pump` 上报 `invalid_source_goals` 且不拿它去查授权；只回退 `host/source-event-bridge.mjs` 时该用例失败。

现状影响：生产路径的 `listGoals`（`createHostSourceEventBridge`）已经严格校验，所以这是纵深防御失效而非线上可达的越权；本轮按「校验口径必须一致」修掉。

### 验证

- `npm run check`：**840** 项，**834 passed / 0 failed / 6 skipped**（基线 838/832/0/6，新增 2 项回归）。
- `swiftc -parse ios/AlongHealth/Sources/VoiceInputController.swift` 通过。
- 未验证事项：未安装真机、未部署公开环境、未替换线上 Host/Agent；iOS 语音输入的超时分支没有真机复现（该分支要求识别器在 `endAudio()` 后 5 秒内既不给终稿也不给错误），不得记为已验收。

## 2026-12-06 图片上传与状态容错第 4 轮（隔离工作树，未合并）

### 范围与基线

- 基线 `npm run check` **840** 项，834 passed / 0 failed / 6 skipped（HEAD `09fd577`）。现有测试没有失败，候选全部来自巡检。
- 范围：`web/` 事件工作区与聊天图片、`web/health.mjs` 读数口径、`host/` 配对与通知登记、iOS 选图面板本地化与相机权限。
- 改动只留在隔离工作树 `.worktrees/feat-auto-20261206-0a95722f`，未 push、未合并回主目录。

### 修复

**1. `web/event-workspace.mjs`：图片上传回执缺引用时静默成功，用户的原话和图片无声消失**

选图发送后输入框被清空、预览被丢，消息没有发出去，也没有任何提示。`submit()` 在 `stageChatImage` 返回成功但体里没有 `attachment_id` 时静默 `return eventId`，而 `web/app.mjs` 只在 resolve 之后才清输入区、丢预览；host 把上游 200 原样透传，所以这种回执可达。修法：只有「工作区已换掉 / 已销毁」两种情况继续静默返回，缺引用时 `throw Error('图片上传未完成，请重试或移除图片')`，调用方 catch 后保留输入区并提示。回归 `test/chat-image-submit.test.mjs`（`assert.rejects`）与 `test/app-chat-image-scope.test.mjs`（app 层：失败后预览与原话都留在输入区、事件不入队）。回退 throw 后两条用例变红：`Missing expected rejection`、`失败后用户原话必须留在输入框`（actual `''` / expected 原文）。

**2. `ios/AlongHealth/Info.plist`：缺相机权限说明，点「拍照」会崩**

`web/app.mjs` 的选图入口是 `<input type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/*">`，WKWebView 的选图面板带「拍照」；App 没有声明 `NSCameraUsageDescription` 时系统直接终止进程。已补中文说明。回归 `test/ios-chat-image-locale.test.mjs` 断言该键存在且为中文，删掉该键即变红。真机上「点拍照不再崩」未验证。

**3. `web/app.mjs`：建议里的非法时区让整页 render 抛 RangeError**

`cleanSuggestions` 只校验 timezone 长度，脏 IANA 名原样进本地缓存；渲染时 `eventTaskStamp` 把它交给 `Intl.DateTimeFormat` → `RangeError: Invalid time zone specified`，整页卡死，冷启动因为坏数据还在缓存里照样崩。修法：渲染层对非法时区降级为本地时区显示，尾部「（北京时间）」也只对合法时区显示。回归 `test/app-suggestion-render.test.mjs`，回退后报 `RangeError: Invalid time zone specified: Asia/Shangha`。取舍：脏建议仍留在缓存里，没有改 `cleanSuggestions` 用同文件已有的 `validTimezone` 在入库时丢弃——那会改变「建议被丢掉」的既有契约，记为遗留。

**4. `web/health.mjs`：睡眠摘要算不算「读到了数据」，网页与原生口径不一致**

只选睡眠、最近一夜没记录但一周有记录时，原生显示「5/7 天有记录」并允许导入；比较历史没下发（`comparisonHistoryAllowed` 为假）时网页手里只有这份摘要，设置页会说「已选 N 项，但本机读不到数值」。可达面有限：两个开关当前总是成对写入，只有在比较历史开关引入之前导入过健康数据、之后没重新导入的用户会停在这种状态。`summaryHasData` 只看标量与 `recentHistory`，没算 `sleepSummary`，而原生 `hasReadableValue`（`ios/AlongHealth/Sources/HealthModels.swift`）把它算作有数据。修法：`summaryHasData` 计入 `snapshot.sleepSummary`。两点口径说明：`workoutSummary` 不计入，因为原生门禁不含它，且 `HealthKitReader.recentWorkouts` 没有训练记录时返回 nil、有记录时 `workoutMinutes` 必非空；`setSnapshot` 里「空读数不覆盖」分支在真实 iOS 链路上不会因摘要触发（原生只在 `contextReviewAllowed` 为真时下发摘要，该分支要求新旧快照都没允许评估）。这是设备读数口径，不是 Agent 输出校验，发往 Agent 的健康数据没有变化。回归 `test/health-snapshot.test.mjs`，回退后 `睡眠摘要就是读到的数据` actual false / expected true。

**5. `host/pairing.mjs`：`/pair` 的状态文件损坏答 400，并把内部文件名和解析器原文回给手机**

云端 `pairing-codes.json` 被截断或写坏后所有用户都配不上，手机收到 `400` 加 `Expected property name or '}' in JSON at position 2` 或 `pairing-codes.json 格式无效`。`consumeUserCode` 直接调 `readCodeState`，普通 `Error` 被 `statusForError` 映射成 400，`host/agent-host.mjs` 又把 `error.message` 原样回给手机。修法：包成 `HostError('配对状态未就绪，请稍后重试',503)`，与同函数里用户表坏掉的口径一致；只包 `/pair` 路径，CLI 的 `issuePairingCode` / `revokePairing` 仍把真实原因抛给管理员。真实起 host 复现：修复前 `400 {"error":"Expected property name or '}' in JSON at position 2 (line 1 column 3)"}`，修复后 `503 {"error":"配对状态未就绪，请稍后重试"}`。回归 `test/host-multi-user-pairing.test.mjs`，回退即变红。

**6. `host/task-notifications.mjs`：通知登记落盘失败答 400，并把服务器绝对路径回给手机**

落盘失败（权限、磁盘满）时 fs 错误原样上抛，手机收到 `400` 和 `EACCES: permission denied, open '/…/notification-device.u_x.json.tmp'`。修法：`save()` 包成 `HostError('通知登记暂不可用，请稍后重试',503)`。回归 `test/host-task-notifications.test.mjs` 用只读目录夹具，root 下 `t.skip`（不再静默通过），回退即变红。

### 上传图片流程的中文化

现状：Web 层（`web/chat-image.mjs` 的错误文案、`web/app.mjs` 的 `aria-label="添加图片"` / `alt="已选择的图片"` / `aria-label="移除图片"` / 「已发送一张图片」）、host 返回给 app 的提示（`CHAT_IMAGE_REFUSALS` 七条与兜底、409 文案）本来就是中文；Swift 侧没有图片相关的错误文案（只有 `AlongShellView.swift` 的路径白名单），图片链路的提示都来自 Web 与 host。链路里没有 OCR、没有 `file.name` 展示。唯一的英文来源是 iOS 系统选图面板（拍照 / 照片图库 / 选择文件），它按 App 声明的本地化取语言，而工程只有 `developmentRegion = en`、没有任何 `.lproj`。

改动：`ios/AlongHealth.xcodeproj/project.pbxproj` 的 `developmentRegion` 改为 `zh-Hans`、`knownRegions` 增加 `zh-Hans`、把 `zh-Hans.lproj` 以文件夹引用登记进 Resources；新增 `ios/AlongHealth/zh-Hans.lproj/Localizable.strings`（只有注释，用来向系统声明 App 支持简体中文）；`Info.plist` 加中文 `NSCameraUsageDescription`。

验证：`test/ios-chat-image-locale.test.mjs` 四条（Web 文案中文、host 提示中文、iOS 声明简体中文且登记进 Resources、相机权限说明中文）；`plutil -lint` 通过；`xcodebuild -target AlongHealth -sdk iphonesimulator` `** BUILD SUCCEEDED **`，产物 `ios/build/Debug-iphonesimulator/AlongHealth.app` 内含 `zh-Hans.lproj/Localizable.strings`，`CFBundleDevelopmentRegion` 为 `zh-Hans`，`NSCameraUsageDescription` 为中文。

未验证与行为变化：系统面板在真机/模拟器上的实际语言没有看（只验证了 bundle 声明与目录存在）；App 现在只声明简体中文，英文设备的系统权限弹层与选图面板也会是中文——App 界面本来就硬编码中文，这是自洽的，但属于未记录过的行为变化。

### 独立核实

只读核实代理结论 **PARTIAL**：七处改动方向正确、无代码类红线违反，六组「回退单条修复再跑测试」证明新测试都能钉住。它报出的每一处缺陷下落：

- 健康口径注释两处与事实不符（原生门禁不含 `workoutSummary`；「把新快照丢掉」在真实 iOS 链路上不可达）→ 已改：只计 `sleepSummary`，注释与原生一致，测试里原生不会产生的组合已删。
- `test/host-task-notifications.test.mjs` 在 root 下 `return` 导致回归静默通过 → 改为 `t.skip`。
- 失败后「用户原话留在输入框」缺断言 → 已补，并把它提到最前单独回退验证（actual `''` / expected 原文）。
- 第 2 条「系统面板变中文」缺效果证据 → 补了完整 `xcodebuild` 取证（产物含 `zh-Hans.lproj`）；真机仍待验。
- 三条不钉本轮修复的断言（`/events` 不得被调用、页面不含 `Asia/Shangha`、Web/host 文案是中文）→ 保留：它们钉的是相邻不变量，回归由同用例的其它断言承担。
- CLI 路径 `revokePairing` / `issuePairingCode` 仍抛含内部文件名的错误 → 记为遗留（面向管理员，保留真实原因更有用）。
- `docs/` 零记录 → 本节。

### 验证

- `npm run check`：**849** 项，**843 passed / 0 failed / 6 skipped**（基线 840/834/0/6，新增 9 条）。
- Web 壳资源版本按 `AGENTS.md` 第 2 节推进到 **v166**，`npm run build` 后 22 份产物与 `web/` 逐字节一致（`diff -rq web ios/AlongHealth/Web` 无差异）。`CFBundleVersion` 154→155。
- 未验证事项：未安装真机、未部署公开环境、未替换线上 Host/Agent；系统选图面板语言与「拍照不崩」需真机复核，不得记为已验收。

### 遗留（巡检发现但本轮没修）

1. 期次非法时区（`web/event-workspace.mjs`）抛裸 RangeError：一页里一个坏目标让整页同步失败、账号所有目标读不到且无提示；修它要改「一页坏 = 整页坏」的既有契约。
2. host `/sync` 的 `tasks_page.cursor` / `goal_id` 无长度上限：超长游标把 30KB URL 发给上游，431 被翻译成 502；游标是 Agent 侧 `JSON.stringify([at,id])`，不能套严格 ID 正则，需先定长度上限。
3. 健康域目标数值不支持千分位（`web/goal-agent-core.mjs`）：「目标改成 1,200 分钟」读不出数字，用户指定数值守卫失效；修它要按 `docs/bugfix-goal-prompt.md` 第 7 节做上一版与新版差分，并与上游 `changeset.ts` 同步。
4. 任务 ID 长度两套口径（事件契约 96 vs `web/adaptive-ui.mjs` 的 64）：65–96 字符的合法任务 ID 会让整个目标快照被丢；放宽会踩「校验只能加严」。
5. 提案 `target` 数字字符串两套口径（`validateGoalReply` 拒 `"150"`，`adaptive-ui` 接受并归一）：上游已归一，属潜伏。
6. 语音错误码走原型链（`web/voice-input.mjs`）：`code="constructor"` 时 toast 显示 `function Object() { [native code] }` 并误判为权限被拒；一行 `Object.hasOwn` 可修，因本轮数量上限未纳入。
7. `loadState` 只验容器不验元素（`web/health.mjs`）：缓存 `goals:[null]` 会让 `workspace.mjs` 抛 TypeError、整个工作台渲染失败。
8. 读体上限按字符判、注释与 nginx 按字节说：中文正文可塞约 6.9 MB（声明 2.2 MB 的 3 倍）；改量纲会收紧现有中文长对话可用长度，第 7 节明确警告。
9. 本地单用户形态 `/pair` 写绑定未走跨进程锁，与注释不符；未构造出并发丢失更新的复现。
10. `source-events/journal.json` 损坏时 `SourceBridgeError` 无 status → 落 400（与本轮已修两处同根因），端到端未跑通。
11. Swift 侧仍有英文界面文案：`ios/AlongHealth/Sources/OkxConnection.swift` 的 "Secret Key" / "Passphrase"（OKX 连接页，不属图片上传链路，按范围未动）。
12. `cleanSuggestions` 没有在入库时用 `validTimezone` 丢掉脏时区建议（本轮只在渲染层容错）。

交付注意：`ios/AlongHealth/zh-Hans.lproj/` 与 `test/ios-chat-image-locale.test.mjs` 目前是未跟踪文件，而 `project.pbxproj` 已经引用 `zh-Hans.lproj`——提交时必须显式 `git add` 这两项，用 `git commit -a` 会漏掉它们并让 Xcode 构建失败。
