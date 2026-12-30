# 阶段 B：聊天到自动维护的最小闭环

> 2026-11-15 的阶段 B 方案及后续聊天输入实现。现行路由与同步规则见[目标与事件协议](goal-agent-flow.md)，各段测试记录对应当时的版本。

## 目标与范围

iPhone 的原话通过阶段 A 事件队列进入 Mac；Worker 读取服务端对话和当前版本，调用受校验的 Along 工具维护目标与任务，结果自动同步到既有目标页、聊天页。明确行动意图才创建目标，现象描述先回应，缺少决定性信息时询问；用户可以在执行中继续聊天，旧输入的结果不能覆盖新意图。

复用现有新建、目标选择、聊天、连接和返回入口，不加页面入口或模式开关。新链路的目标卡、任务、对话仅展示已校验的服务器状态，不显示采用、直接编辑或删除入口。健康新协议、记忆宿主接线、跨目标协调、完整通知策略和批量复盘不属于本轮；普通同步不发系统通知。

## 实现方案

1. **能力协商**：Host 在已鉴权的连接检查返回 `eventProtocol: 1` 和服务端绑定用户 ID。启用 `ALONG_EVENT_INGEST=on` 时优先检查 Along Source，不依赖旧 Kimi 选择。客户端按绑定用户隔离缓存和队列；曾进入新链路后，断网不回退旧写入。旧手机缓存原样保留，本轮不自动导入旧目标；正式数据接管仍须按阶段 A 备份/导入/核对后进行。
2. **可靠聊天**：复用事件信封和待同步队列，入队必须持久化成功才清输入框。新增消息在本机先可见，重试复用同一信封；收到 accepted 不等于 Agent 完成。连接恢复和前台轮询顺序重投，终态拒绝保留失败原因。一个用户的发送与同步串行，重复刷新单飞。
3. **服务端对话**：补齐无目标对话读取与 Worker 答复工具。工具的身份、事件、工作和目标均由宿主绑定；回复持久化并进入 sync，重复提交不重复消息。原话和历史都从库读取，客户端不上传自称的历史。无目标聊天可以携带同一会话的根消息引用，仅在归属验证通过时读上下文；创建目标后将该会话关联到新目标。
4. **意图与版本**：Along 派工加载内置目标/任务 Skill 与强制边界；语义由模型判断，不用关键词分类器替代意图理解。读取当前 `input_version`、`base_revision` 后提交；聊天纠正立即提升输入版本。对无目标同一会话亦检查较新输入，防止旧工作晚创建或重复创建；版本冲突要求重读原话后重规划，不把旧方案换一个版本号强行重交。
   Router 在本地 Along 部署中把已配对且允许的用户聊天视为需要回应的对话工作；不能因“不是仓库改动”或“只是现象”而静默 ignore。对不存在或已结束工单的误 stop 同样拒绝重试，避免被 Engine 终结成 ignore；有效停止仍交给原 Engine。是否建目标交给 Worker 判断，沿用暂停、停止、身份与授权检查；健康观察不受这条规则影响。
5. **同步展示**：sync 提供当前目标快照（含任务、版本和安全派生布局）及持久对话。客户端先校验整页，再原子写入一份缓存，然后 ack；失败不推进游标。服务器分配的稳定 ID、接收序号用于合并，客户端时间不用于重排。重新安装/缓存丢失从游标 0 重建，分页拉完，断网保留最近成功缓存。界面用服务器当前状态，归档目标从活动列表移除，原会话保留可查。
6. **旧链路边界**：新链路页面不调用旧 goals/tasks、旧采用或后台复评，暂停旧后台模板；未启用新链路的 Host 保持原兼容行为。iOS 新资源由 build 生成，并联动 HTML/SW/壳/Bundle 版本。

## 验收标准

- 从手机真实提交处理器到事件、回执、同步页：原话先保存；重试同号；失败不丢；新目标/任务自动展示，无采用入口。
- 真实 SQLite/Runtime 测试宿主：聊天→派工→读取→提交→答复→同步；现象路径仅回复、无目标写入；明确行动路径创建并关联原话；纠正使旧提交冲突，新提交生效；同会话无目标的过时创建被拒。
- 无目标连续对话和目标对话在重启后可读；回复幂等；跨用户/跨目标/伪造引用拒绝；缓存按绑定用户隔离。
- 同步分页、重复页、ack 失败、缓存写失败、坏 payload、断网重连、执行中第二句聊天均有回归；坏数据不进入目标空间、不推进游标。
- Along `npm run check`、superagent `pnpm check` 全绿；build 后两份前端产物与源码一致；本地页面可打开。真实模型/真机验收与测试替身证据分别记录。

## 实施与验证记录

代码落点：Along `web/event-workspace.mjs`（协议与缓存）、`web/app.mjs`（既有入口接线）、`host/agent-host.mjs`（能力协商与配对登记门）；Along Agent 的 `tools.ts`、`inbox.ts`、`store.ts`、`changeset.ts`、`worklink.ts` 与内置 Along 目标/任务 Skill。

- 创建工单最初没有目标；首个有效 ChangeSet 创建目标后，后续工具调用由宿主自动绑定到同一目标。客户端和 Worker 都不能自行换目标 ID。
- 业务 ChangeSet 的完整校验保持不变。工具层把 `goal.create` 分为 custom 与数值域两种参数形状：custom 的 metric 只能省略或为 null，由宿主固定补 null；health/finance 必须给完整 metric。这样去掉定性目标的冗余参数；`{}` 或自定义 metric 仍被拒绝，不做宽松转换。
- Harness 0.2.2 先要求工具结果为 lossless JSON，之后才渲染。可选对象字段中的 `undefined` 必须省略；数组中的 `undefined`、非有限数和非 JSON 对象仍拒绝。已用失败复现和独立只读核实确认，并纳入回归。
- 页面前台空轮询不重建表单；有变化时保留未发送文字、焦点、选区与滚动位置。旧连接退休后不能用迟到响应覆盖新连接的缓存。
- 工单执行说明保存在完整服务端记录中，手机聊天只展示实际答复；普通同步不发通知。

### 2026-11-16 收尾核对

- Along：`npm run check` 290 项通过；构建后 18 个源码文件与两份产物逐字节一致。
- Along Agent：`VITEST_MAX_WORKERS=4 pnpm check` 77 个文件、1484 项通过，类型检查与构建通过。限制测试并行数，不修改超时阈值或断言。
- 独立只读核实通过：lossless JSON、严格参数、同 work 创建后绑定、不能用无效 stop 变相忽略聊天。
- 真实 Harness 0.2.2-rc.3 / MiniMax-M3.1-Flash 合成验证通过：现象先回应不建目标；明确意图建立 custom 目标且没有数值指标；聊天纠正更新任务；3 条答复落库且工单结束。证明在 Along Agent 忽略目录 `.artifacts/along-phaseb-chat-ready/proof.json`；失败的早期探针没有计作通过。验证进程已停止。
- Playwright 390×844（原生桥/响应替身）：目标和任务自动展示，草稿及焦点跨空轮询保持，没有横向溢出、旧接口请求或控制台错误。
- Xcode 27.2 对 generic iOS 目标的无签名构建成功；尚未在实际 iPhone 上安装、配对或验证离线重连。健康新协议已在后续阶段 C 实现，见 [阶段 C](stage-c-tech-design.md)；完整迁移恢复仍待后续验收。记忆宿主接线已于后续实现，见 `../along-superagent/docs/along/006-memory-implementation.md` §5；定时记忆维护后续已实现，见相邻工程 `docs/along/008-scheduled-maintenance.md`，完整复盘和 Skill 作业仍待实现。

## 本地开发与验收

### 一条命令激活本机服务

相邻检出 Along 与 Along Agent，在 Along 根目录运行 `npm ci` 和 `npm run activate`。本机需要 Node/npm、pnpm 与 DSH，Node.js 和 pnpm 版本见 [Agent 工具链](https://github.com/artstur/along-superagent/blob/main/package.json)。启动器只在缺少 `node_modules/.modules.yaml` 时安装 Agent 依赖。切换提交后若已安装版本与锁文件不符，在 `along-superagent/` 运行 `pnpm install --frozen-lockfile`，再回到 Along 启动。

`tools/activate.mjs` 构建 Along Agent 和手机内置资源，首次初始化独立的 `along-phone` profile 与 `~/.along/phone-test/` 状态目录。已有同名但非启动器管理的 profile 会被保留，启动器会报告冲突。已有模型配置优先复用，缺少配置或密钥时在终端询问。新写入的密钥只保存于本机私有凭证文件。

启动器检查 DSH 与桥接是否可用，然后启动本机 Host。Ctrl+C 关闭本次进程。重跑用同一测试工作区。本机 Host 用于验证协议，iPhone 真机从设置配对云端 HTTPS，见 [iPhone 指南](../ios/README.md#在-iphone-上运行)。

本地验收在 Along 运行 `npm run check` 与 `npm run build`，在 Along Agent 运行 `pnpm check`。隔离联调依次验证现象描述仅产生答复、明确行动意图产生目标、聊天纠正产生新版本，以及断网重连后同一事件重投。真机 HTTPS 配对、HealthKit 和后台执行机会单独验收。

# 目标数据源推荐与官方接入入口（2026-11-17）

主分类 ui，依赖 Along Agent 的目标级数据源推荐和同步契约。用户可观察验收：OKX 交易目标显示 Agent 推荐的 OKX，并可从 App 点击进入 OKX 官方 API 设置；没有健康关联的目标不显示 Apple Health。原健康目标继续使用原生授权和管理。

当前目标页把非 finance 的目标都显示为 Apple Health，且同步投影丢弃数据源。修复将接收目标快照 `dataSources: [{provider, status:"recommended", reason}]`，目前提供者为 `okx`、`apple-health`。Agent 只提供经宿主校验的提供者和理由，不提供可执行网址或连接成功状态；客户端将提供者映射到固定官方入口。OKX 使用 `https://www.okx.com/account/my-api`，按钮为“前往 OKX 设置”，说明只读接入仍待设置。此次没有 OAuth 应用，打开设置网页不代表授权、连接或读到账户。

数据源按目标存储和同步；缓存恢复和旧缓存重放保留目标、任务、草稿与推荐。新协议不按目标标题或关键词猜测数据源。缺少推荐的 custom 目标隐藏来源卡；health 域旧快照仍可显示原生健康入口，custom 健康目标通过服务端的实际健康关联或 Agent 推荐显示。使用现有 iOS 用户点击 HTTPS 外链的系统浏览器路径，不新增权限桥、不收集凭据、不读取真实理财账户。

验证包含：原始复现先失败后通过、来源跨目标隔离、离线重启/旧缓存重放、未知提供者/伪造连接状态/任意 URL 的拒绝、HTML 转义、官方入口链接以及原健康连接回归；全量 check、双端 build、浏览器和原配对 iPhone 分别取证。


## 2026-11-26 聊天等待态

目标：提交原话后立即看到「Agent 正在回复…」，在等待首条可见回复期间跨同步与重渲染保留；收到可见回复、发送失败或进入明确的离线待同步时结束等待，并保留原有反馈。复用现有三点样式、消息状态和聊天页，不新增入口或模式开关。

范围：`web/event-workspace.mjs` 从持久缓存派生等待请求；`web/app.mjs` 在事件工作区渲染等待行，旧 Host 兼容聊天页的三点提示在重渲染后按原目标恢复；复用 `web/style.css` 的 `.agent-thinking`。发送、校验和同步协议不变。

实现：

- 等待态不放在 `agentBusy` 这类瞬时变量里，而是从持久缓存派生。取当前可见范围（已选目标，或未绑定目标时的当前会话）里 seq 最大的用户消息，本机刚提交、还没有服务端 seq 的原话视为最新。以下情况不等待：该原话失败或被拒；它仍在待同步队列且同步已报错（明确的离线待同步）；同一会话已有 seq 更大的可见 assistant 消息。
- 同一范围里更新的原话会取代旧请求（服务端会把旧工作判为 `conflicted_input`），所以等待跟随最新原话；其他会话的消息、后台任务结果（`audience: background` 或 `presentation: execution`）不会提前结束它。
- 渲染复用 `agent-message assistant pending` 与 `agent-thinking` 三点样式和 `role="status"`；旧兼容聊天页的三点提示改由模块状态记录，重新渲染后只在原目标下恢复。
- 资源版本号联动：`web/index.html`、`web/sw.js`、`ios/AlongHealth/Sources/AlongShellView.swift` 的 `build=` 提升到 93。

验收：提交后立即出现「Agent 正在回复…」且可被辅助技术读出；空轮询、同步和重渲染后仍在；同会话可见回复、失败/被拒、离线待同步后消失并保留对应反馈；切到其他目标或新对话时不出现，回到原请求确认仍在等待时恢复；其他会话与后台结果不提前清除；`npm run check` 全绿，build 后源码与两份产物一致。
## 2026-11-26 聊天等待态（第 2 轮：修 PR #71 review 出的缺陷）

根因：等待态的范围判定用 `message.goalId===activeGoalId` 直接筛原话，而本机刚提交、还没被服务端回填 `goalId` 的原话 `goalId` 是 `undefined`（`web/event-workspace.mjs` 的 `submit()`）。会话被绑定到目标那一刻 `activeGoalId` 由 null 变成目标，判定口径随之从「当前会话」切成「这个目标」，原话掉出范围 → `awaiting` 变 `null` → 「Agent 正在回复…」提前消失：既没有可见回复，也没有失败或离线反馈。服务端今天只在 `goal.create` 分支保证回填（along-superagent `src/along/changeset.ts`），所以线上多数时候碰巧是对的；客户端把「还在等」绑在这个服务端并不保证回填的字段上，属于隐藏耦合。

改法：范围规则收成一份（`web/event-workspace.mjs` 的 `visibleScope()`），页面渲染与等待判定共用同一份结论：

- 会话归属只认消息自己的 `conversationId`；目标只决定「这条消息算不算当前可见的目标」。
- 消息所属会话绑定了目标就按那个目标算，没有才回退消息自己的 `goalId`；不再用 `message.goalId===activeGoalId` 直接筛原话。（第 3 轮把优先级再调了一次：消息自己的 `goalId` 在前，会话关联在后——见下。）
- 可见性（`audience: background` / `presentation: execution` 不算可见回复）也在同一份规则里：页面历史与等待判定给出同样的结论（§7：同一件事的两条读取路径要给出同样的结论——原来的分叉正是本缺陷的成因）。

等待态的终止条件（与 `awaitingReply` 一致）：同一会话出现 seq 更大的可见 assistant 消息；该原话失败或被拒；该原话仍在待同步队列且同步已报错（明确的离线待同步）；被更新的原话取代。

旧 Host 兼容路径：`agentPendingRequest` 的清理只认「我这条还是当前的那一条」（id 守卫），不再挂在 `agentConfig===config` 守卫下——请求在途时重新配对会换掉 `agentConfig`，挂在守卫下会留下一条永久的假等待，用户只剩一个永远转圈的界面（§7 已记过这条坑）。`agentBusy` 同理，不再挂在配置守卫下。

实施与验证记录（第 2 轮）：

- 修前失败证据：新增三条回归用例，在未修复的代码上 **3 failed / 71 passed**（`node --test test/app-agent-pending-rerender.test.mjs test/event-workspace.test.mjs test/event-workspace-app.test.mjs`）。两条红在「绑定目标不结束等待：还没有任何可见回复」（工作区级与页面级各一条），一条红在「重新配对后不留永久的假等待」。
- 修复后：同三条 **74 passed / 0 failed**。
- 回退复测：只回退 `web/event-workspace.mjs` 与 `web/app.mjs` 的修复、保留新增用例，三条重新变红（**3 failed / 71 passed**，红在同样三条断言）；恢复修复后重新全绿（**74 passed / 0 failed**）。
- 全量 `npm run check`：**856 tests / 853 pass / 0 fail / 3 skipped**。3 个 skip 是本机缺 docker compose 的环境用例（public IPv4 Compose 入口、来源限流、Tier 2 Linux Compose），与本次改动无关。
- build：`npm run build`（Built 22 files）后 `web/` 与 `ios/AlongHealth/Web/`、`dist/` 的对应文件逐字节一致（`cmp` 校验）；重跑 build 后 `git status` 干净，产物不是手改的。
- 资源版本：`web/index.html` 的 `?v=`、`web/sw.js` 的 `CACHE`、`ios/AlongHealth/Sources/AlongShellView.swift` 的 `build=` 一起提升到 **94**（该轮的临时编号；第 3 轮 rebase 到主线 v97 后，最终随 **v98** 交付，`CFBundleVersion` 随主线保持 **88**）；`ios/AlongHealth/Info.plist` 的 `CFBundleVersion` 本轮不产新安装包——**本轮修复要随下次 App 安装才到达设备**。
- 顺带修掉一条**主线既有失败**（与本次改动无关，但在本分支上会挡住全量检查）：主线给模块说明符加了资源版本参数（`./x.mjs?v=97`）后，`test/helpers/dockerfile-web-dependencies.mjs` 的 import 正则只认「引号紧跟 .mjs」，于是跟不到 web→web 的引用，`web/health.mjs` 从实测闭包里消失，`Dockerfile.host` 的 web COPY 列表与闭包对不上（`test/deploy-orchestration.test.mjs`、`test/security-deploy-hardening.test.mjs` 各红一条）。修法：正则容忍版本参数（版本参数不属于文件名）。按修好的正则重算，主线实测闭包正好是 Dockerfile 已复制的那 7 个文件——镜像的 COPY 列表本来就对，坏的是量闭包的那段代码。
- 仓库没有 PR CI（`.github/workflows/` 只有手动触发的 `pages.yml`），全量检查以本地 `npm run check` 为准。

本轮不做（记录理由）：

- 等待态没有时间上限：Agent 这一轮没在该会话落可见回复时会一直转。加超时属于产品决策（慢回复不该被误杀，§7「别给等用户操作的调用加超时」），且当前没有宿主「本轮结束但无可见回复」的显式信号可用，留待产品决定。
- `role="status"` 可能被整页重建反复朗读：`app.innerHTML` 整体替换 DOM 是既有架构，改它是渲染层重构，不在 bugfix 轮做。记为遗留风险，需真机/VoiceOver 验证。
- 旧 Host 兼容路径的文案与结束点：保留「正在连接 <runtime>…」语义（该路径确实在连接旧运行时），结束条件是拿到 HTTP 回执；与事件工作区路径的差异在此写明。该路径运行期间仍有「Super Agent 编排中…」与禁用的输入框，用户不会没有反馈。
- 旧 Host 兼容路径「在途重新配对」时的失败提示：失败原因仍被 `agentConfig===config` 守卫挡住（避免把旧绑定的错误误报到新绑定上），用户看不到失败提示。本轮只清理等待态，失败提示的去向另议。

## 2026-11-26 聊天等待态（第 3 轮：修独立复核复现出的两条用户路径回归）

第 2 轮的提交 `0632210`（本分支已 rebase 为 `c9d2a72`）通过了上一轮的三条回归，但独立复核在两条基线通过、该提交失败的路径上复现出回归。两条都不是「等待行」的样式或文案问题，而是**归属**问题：谁持有请求、谁持有等待、这条原话属于哪个目标。

### 回归 1：切换目标后原话串到旧目标，当前目标不显示等待

触发：在事件工作区打开目标 A 并发送 → 切到目标 B 再发送。

- 根因：`select()` 保留旧会话根，`submit()` 复用它（`const root=next.conversationId??receipt.event_id`），`visibleScope()` 又用该会话根上的第一条目标关联覆盖 B 的显式 `goalId`。于是 B 的原话被记到 A 的会话上：当前目标看不到自己的原话和「Agent 正在回复…」，切回 A 反而看到 B 的原话。
- 服务端口径：客户端只给**未绑定目标**的会话带 `causation_id`，服务端因此把每条目标内消息各自起一段会话（along-superagent `src/along/inbox.ts` 的 `conversationRoot`）。本地记录必须和它一致，否则本地记录与回执长期分叉，等待行也可能永远等不到同一会话的回复。
- 改法：
  - `submit()`：目标内的消息各自起一段会话（`root=receipt.event_id`），只有未绑定目标的会话沿用旧根（`root=next.conversationId??receipt.event_id`）。
  - `visibleScope()`：目标的判定改成**消息自己的 `goalId` 优先**，缺失时才回退到它所属会话的目标关联。服务端在 `goal.create` 回链时会把会话里的消息改挂到新目标，沿用旧关联会把刚回链的原话判到旧目标上。

### 回归 2：旧 Host 的迟到结果解除新请求的忙碌保护

触发：旧 Host 的请求 A 在途时重新配对并发出新请求 B，B 仍在途时 A 返回失败。

- 根因：旧请求的 `finally` 只用 id 守卫保护等待行，随后仍**无条件**清掉共享的 `agentBusy`。B 的等待行还在，但忙碌保护没了，运行时切换在 B 途中就被放开。
- 改法：忙碌状态有主人（`agentBusyOwner`），只有发起这条请求的那一次能释放它——旧请求的 `finally` 只在 `agentBusyOwner===pendingId` 时清 `agentBusy`。换端（`activateAgentConfig` 的 replaceBinding 分支）时旧绑定的忙碌状态与等待行一并作废：那条等待属于已经换掉的 Host，留着只会转圈。

### 实施与验证记录（第 3 轮）

- 修前失败证据：把两条 DOM 探针固化成仓库里的回归用例（`test/event-workspace-app.test.mjs` 的「switching goals keeps the request, the original message and the waiting row on the new goal」、`test/app-agent-pending-rerender.test.mjs` 的「the old Host response cannot unlock a newer request after pairing again」），在未修复的代码上 **3 failed / 73 passed**（同三个文件）。三条红分别是：切换目标后新目标看不到自己的原话与等待行、旧目标显示别人的原话、旧 Host 的迟到结果放开了运行时切换。
- 修复后：同三个文件 **76 passed / 0 failed**。
- 回退复测：只回退 `web/app.mjs` 与 `web/event-workspace.mjs` 的修复、保留新增用例，三条重新变红；恢复修复后重新全绿。
- 随之更新的一条既有用例：`archiving after switching goals detaches any previously bound conversation root`（`test/event-workspace.test.mjs`）原来断言「切换目标后会话根仍是旧目标的那一个」——那正是回归 1 的成因。断言改为：会话根跟着目标走，旧目标的根不被沿用；该用例要验的「目标归档后会话根被摘掉」这条边界不变。
- 全量 `npm run check`：**887 tests / 883 pass / 0 fail / 4 skipped**（4 个 skip 是环境门控用例：自动部署集成验证需要 `ALONG_AUTO_DEPLOY_INTEGRATION=1`、public IPv4 Compose 入口、Tier 2 Linux Compose 需要 docker compose、来源限流用例需要两个可用的本机来源 IP；与本次改动无关）。
- build：`npm run build`（Built 22 files）后 `web/` 与 `ios/AlongHealth/Web/`、`dist/` 的对应文件逐字节一致（`cmp` 校验）；重跑 build 后工作区无新增差异，产物不是手改的。
- 资源版本：基于最新主线（`a8b4b9b`，Web v97 / App build 97 / `CFBundleVersion` 88），用仓库自带的 `node tools/bump-shell-version.mjs 98` 一起推进 `web/index.html` 的 `?v=`、`web/sw.js` 的 `CACHE`、`ios/AlongHealth/Sources/AlongShellView.swift` 的 `build=` 和全部模块说明符到 **98**；`ios/AlongHealth/Info.plist` 的 `CFBundleVersion` 保持主线的 **88**（本轮不产新安装包）——**本轮修复随下次 App 安装才到达设备**，已装机的 App 仍是旧页面。已装机的 Service Worker 缓存也不会因为这次合入触发更新，离线时可能继续读到旧资源。
- 仓库没有 PR CI（`.github/workflows/` 只有手动触发的 `pages.yml`），全量检查以本地 `npm run check` 为准。

### 本轮不做（记录理由）

- 等待态没有时间上限：与第 2 轮同因，仍是产品决策，且当前没有宿主「本轮结束但无可见回复」的显式信号可用。
- `role="status"` 可能被整页重建反复朗读：既有渲染架构，需真机/VoiceOver 验证。
- 旧 Host 兼容路径的文案与结束点、失败提示的归属：与第 2 轮同因，另议。

## 2026-11-27 会话时间分割线

目标：「聊聊这个目标」的消息流里，按消息发送时间插入居中的分割线，方便回看时辨认每段对话从何时开始。常规界面改动，不新增入口、模式开关或接口。

范围：`web/event-workspace.mjs` 投影可选的 `sentAt` 并导出纯函数 `chatTimeline`；`web/app.mjs` 在气泡渲染处插入 `<time>`；`web/style.css` 增加 `.agent-time-divider`。请求、响应、服务端存储和同步协议都不变。

实现：

- 发送时间取服务端消息行已有的字段，不新增写入路径：用户消息用入队信封的 `occurred_at`（`message.occurredAt`），Agent 回复用落库时间（`message.createdAt`）。`sentAt` 只是前端可选缓存字段，缺失或非法就当这条没有时间。
- 本机刚提交、还没同步成功的原话，按入队信封的 `occurred_at` 参与计算；队列里还在时按同一 `eventId` 补回这个时间。同步回执继续按同一 `eventId` 覆盖本地回显，因此待发原话和它的分割结果都只有一份。
- 判定在整条可见消息列表上算：首条有时间的消息前显示一条；之后与上一条「有时间的消息」比较，间隔达到 30 分钟，或两条在设备本地时区的日历日不同，就在后一条前显示一条。两个条件同时成立只显示一次；同日时间戳倒序不触发门槛。
- 缺时间或时间无效（空串、非字符串、2 月 30 日这类非法日期）的消息保留气泡，但不参与门槛比较，下一条有时间的消息仍与更早那条有效消息比。空列表或全部无有效时间时显示零条分割线。
- 文案按设备本地时区：当天只显示 `HH:mm`，其他日期显示 `YYYY年MM月DD日 HH:mm`。等待态（`view.awaiting`）沿用现有分支，不计入分割。
- 分页按 `after_seq` 递增拉取，按 `eventId` 合并进同一份可见列表后重算，因此页边界沿用同一套相邻判断。旧缓存缺时间字段时按缺失处理，原消息、草稿和游标照常读取。
- 资源版本号用 `node tools/bump-shell-version.mjs 99` 一次推进：入口 `?v=`、Service Worker 的 `CACHE`、原生壳的 `build=` 和全部模块说明符一起到 99；`ios/AlongHealth/Info.plist` 的 `CFBundleVersion` 从 88 提升到 89。
- **阅读锚点**（独立验收两轮退回后补）：分割线插在读者正在看的那条消息上方时，只按同一个 `scrollTop` 复位会把整段内容顶下去，读者正在读的那条气泡被推离原位。重渲染前记下读者正在读的那条气泡，重渲染后按它复位——`web/event-workspace.mjs` 的 `captureChatAnchor` / `anchoredScrollTop`，`web/app.mjs` 的 `renderEventUpdate` 在不跟底部时优先用它，锚点找不到才退回原来的 `scrollTop`。锚点用消息自己的 `eventId` 认人，不用下标（消息列表会增删，下标会指错人）。贴着底部时仍按最后一条消息的底边对齐，跟随行为不变。
- 锚点怎么选（几轮用例各踩一次）：先只看**与视口相交**的气泡，完全在视口外的不是读者在看它。然后**优先取第一条完整可见的气泡**（只露出一条边的已经在被读过去）；没有完整可见的气泡时，**取露出最多的一条**——一条长回复盖住整屏、或视口两端各露一点时，露出的那条才是读者正在读的，下沿只露 6px 的那条不是。
- 气泡上因此多一个 `data-event-id`，只用于认人。

验收：同日间隔 29 分 59 秒无线、恰好 30 分钟有线；23:59 → 00:00 跨日有线，23:00 → 00:00 双条件只出一条；当天与历史文案格式正确；空列表、全部无时间、列表开头或中间缺时间、非法时间都不丢气泡；两页 sync 回放时接缝按相邻消息正确出一条或零条；重复同步同一 `eventId` 不产生重复气泡或重复分割线；断网重开仍保留时间与原文；`npm run check` 全绿，build 后源码与两份产物一致。
- 阅读锚点：旧缓存 27 条无时间的历史消息回放补齐时间时，读者停在顶部下方 120px 的那条气泡仍停在 120px（插入 27 条分割线，滚动量按插入高度补偿 418px）；同批数据把第 11 条换成长回复并滚到其中段（顶部 −200px、底部 1764px、视口 681px）时，它仍停在 −200px；视口两端各露一点时（第 11 条露出 663px、第 12 条只露 6px），锚点取露出的第 11 条，它仍停在 −1301px。向上翻阅时草稿与焦点不变；贴着底部时新回复的底边跟到可视区底边。
- 已知既有问题（主干同样复现，本轮未修）：输入框里的**非空选区**在重渲染后收起为光标（`web/app.mjs` 只保存并恢复 `selectionStart`，没保存 `selectionEnd` 与方向）。

## 2026-11-29 对话 Markdown 与打开位置

目标对话里的 Agent 回复沿用执行结果的安全 Markdown 渲染，支持标题、强调、列表、引用、表格和代码。原始 HTML 按文本显示，链接保持纯文本。用户消息保留原文和换行。改动在显示层，历史和新同步的回复共用同一渲染路径。

进入或重新打开对话时，在消息列表首次渲染后定位到最后一条消息。对话已打开时沿用近底部跟随和历史阅读锚点，由原有同步逻辑恢复草稿与阅读位置。

验收：带格式的历史回复打开后显示为相应的 HTML 结构，用户输入的 Markdown 原样显示；多屏长对话首次进入和返回后重开均定位到末条，向上阅读期间同步仍保留原有气泡的位置。

## 2026-12-05 语音输入（首版）

目标：在 Along iPhone App 的「新目标」和已有目标聊天里，用语音把原话说给助手，转写结果只作为**可编辑的文字草稿**回到现有输入框，发送仍走原来的发送按钮与事件协议。首版范围止于前台单次录音、转写、编辑、发送；不做连续对话、不做音频上传、不改 Host / Along Agent / 事件协议。

### 方案

1. **原生采集与端侧转写**（`ios/AlongHealth/Sources/VoiceInputController.swift`，加入 Xcode target）：`AVAudioEngine` + `AVAudioSession` + `SFSpeechRecognizer`。首点时分别请求 `AVAudioApplication.requestRecordPermission` 与 `SFSpeechRecognizer.requestAuthorization`；两项通过、App 仍在前台且会话仍有效才采集。先确认识别器存在、`isAvailable` 且 `supportsOnDeviceRecognition`，再设 `requiresOnDeviceRecognition = true`。音频缓冲只在内存里流转，不落盘、不外发；日志只记状态与错误码。`ios/AlongHealth/Info.plist` 声明 `NSMicrophoneUsageDescription` 与 `NSSpeechRecognitionUsageDescription`。
2. **WKWebView 桥**（`ios/AlongHealth/Sources/AlongShellView.swift`）：新增 `alongSpeech` 消息处理器与独立注入脚本，注入与原生处理都只认 `along://app` 主框架、且 `message.webView` 是当前 WebView。网页调用 `{action: start | stop | cancel | openSettings, sessionId}`；原生用 JSON 序列化回调 `window.__alongSpeechEvent({sessionId, state, text?, code?})`。非终态 `requesting`（等授权）、`listening`、`transcribing`；终态 `done`（唯一带 `text`）、`empty`、`error`（带 `code`）、`cancelled`。**每次录音只有一个终态**，终态发出后同一 session 的后续回调全部丢弃。
3. **输入框与会话隔离**（`web/voice-input.mjs`、`web/app.mjs`、`web/style.css`）：麦克风是 `type="button"`，只有原生桥存在时才渲染，网页演示页不出现。录音会话绑定「工作区实例 + `view().draftScope` + 录音 ID」；离开聊天、换目标、换绑、归档、重置任一发生就立刻失效并通知原生取消，切回原目标也不认旧回调。录音期间不锁输入框，用户可继续打字；成功终态把文字追加到**回调那一刻同会话的最新草稿**。中文选词（composition）期间不写入，延到候选提交后再追加。沿用 800 字上限：超限时提示先缩短草稿，草稿原文保持不变。用户先手动发送时先废弃本次录音，再走原有提交。
4. **消息与图片**：表单提交仍走 `web/event-workspace.mjs` 的 `submit` 与 `along.user_message.payload.text`，会话归属由既有队列、回执与同步决定。语音只追加文字草稿，不碰选图、预览、移除的独立状态（图片工单 ATS-216 改同一输入框，两边合并后需复验「图片 + 转写文字」同一次发送）。

### 权限、失败与回退

- 拒绝任一权限：保留草稿，提示原因并提供「打开设置」。系统限制、无可用音频输入、端侧识别不可用：说明原因，可继续打字。权限对话框期间保持 `requesting`；回到前台且原会话仍有效才开始录音。
- 单次录音上限 30 秒。到时或手动停止后立即停止采集并调用 `endAudio()`，最多等 5 秒终稿。停止后若识别器报错或等终稿超时，已有的有效转写仍会加入草稿，只有无有效文字时提示重试。
- 采集中出错、主动取消、切后台、音频中断、WebView 导航或内容进程退出都会终止本次录音，释放采集与识别资源。原生按识别任务开始时的录音 ID 丢弃旧任务回调。原草稿和已选图片继续由当前会话管理。
- 端侧能力不足的机型继续用文字输入。回退时停止发布新版，或回退本次壳与资源改动并用更高 Build 重发；已提交文本仍按原协议同步。

### 可复现验收

1. **首次表达目标**：隔离配对账号的真机点「新建」，首次点麦克风并允许两项权限，说「我想养成晚饭后散步二十分钟的习惯」。停止后只出现可编辑草稿、发件队列无新增消息；把「二十」改成「十五」再发送，首个信封无 `goal_id`，只有一条编辑后的原话，收到回复并落到创建的目标。
2. **语音追问与重投**：进入「聊聊这个目标」，先打字「补充：」，再说「下雨时就在家走十五分钟」。断网完成端侧转写并发送，原话显示待同步；重连后同一事件号、该目标的 `goal_id`、一条原话和该目标内的回复，重开聊天顺序一致。
3. **权限、失败与迟到**：分别拒绝麦克风与语音识别再从设置恢复；静音后停止、取消、回桌面或来电中断、录音未结束切到另一目标再切回；换绑或重置后的迟到回调。每项核对原草稿未被改写、没有误发、录音指示已结束、可继续打字或重试。
4. **现有输入**：两个入口用中文拼音保持候选，期间触发同步，再选词发送，核对焦点、选词与发件内容；网页演示页无麦克风。桥接回归覆盖无自动发送、重复终态、旧会话结果丢弃。`npm run check` 全绿，build 后源码与两份产物一致。

### 资源版本

Web 壳资源版本 158 → 159（`web/index.html` 的 `?v=`、`web/sw.js` 的 `CACHE`、原生壳 `build=` 与全部模块说明符），`ios/AlongHealth/Info.plist` 的 `CFBundleVersion` 127 → 128。新增前端文件 `web/voice-input.mjs` 同时登记到 `tools/build.mjs` 与 `web/sw.js` 的 `FILES`。

## 2026-12-05 对话支持上传图片（ATS-216）

### 目标与范围

「新目标」和已有目标聊天共用一个选图入口。首版每条消息一张图，支持图文同发或仅发图片。输入区可预览、移除或换图，历史保留图片标记。

范围之外：本轮历史不提供原图回看；图片只提供给获授权的对话 Worker，任何目标或任务变更继续走现有原话证据和变更校验。

### 方案

图片先上传到 Along Agent，聊天事件只携带一个小型引用。三条既有边界因此全部保留：Host 普通 JSON 入口仍为 32,000 字符，Agent 回环入口仍为 128 KiB，客户端待发队列仍用 localStorage 且不含图片字节。

1. **客户端选取与发送**（`web/chat-image.mjs`、`web/app.mjs`）。选图只在本地处理：等比缩到长边最多 2048 px，重画到新画布后导出为 JPEG 或 PNG（输出不含 EXIF，拍摄时间与位置不随图片走），编码后最多 1 MiB；超限时依次降 JPEG 质量，仍超限则提示换图。点发送才上传。仅发图片时把默认文字「请看这张图片。」写进输入框，发送前可见，沿用原来的非空文本约定。
2. **配对上传**（`web/agent-client.mjs`、`host/agent-host.mjs`）。新增 `POST /chat/images/stage`，复用同一条配对桥、同一个绑定身份与同一套鉴权；只有这条路径把请求体上限放宽到 1.5 MiB（低于两份边缘 nginx 配置现有的 3 MiB），代理到 Agent 的 `/along-source/api/chat/images/stage`。原生桥的路径白名单同步加入该路径。
3. **原子关联与同步**（`web/event-envelope.mjs`、`web/event-workspace.mjs`，Agent 侧 `src/along/envelope.ts`、`src/along/inbox.ts`、`src/along/store.ts`）。先生成候选 `event_id`，暂存按配对账号、设备、工作区版本和该事件绑定；图片暂存成功后事件才入队。事件保留 schema v1，`payload.text` 沿用 1–800 字符，新增可选 `payload.attachment_id`。Agent 在已有事务里校验图片绑定、固化关联，并一起提交 Inbox、用户消息、投递行与同步行。业务同步只带 `has_image` 标记，不带引用与字节。
4. **交给模型**（Agent 侧 `src/along/chat-image-delivery.ts`、`src/executor/dsh.ts`、`src/app/delivery.ts`）。Router 候选卡与 Worker 输入只带文字和 `has_image` 标记；Worker 首次入队与续聊都从**已接收事件**按服务端归属取图，复用 `attachments.saveImage()` 与 `llm.resolveModelInfo()`，把 `ImageAttachmentRef` 与文字放进同一条 user 消息。图片字节只经过上传与模型附件链路。

### 数据与失败处理

- 暂存请求 `{event_id, workspace_version, media_type, data_base64}`，回应 `{attachment_id, expires_at}`。同一配对和工作区内，响应丢失时同号同摘要返回原引用，同号异内容返回 409。上传前后 Host 重读绑定，等待时撤销配对应返回 403。换绑后新设备不能复用或关联旧设备的暂存图片。入队后原封原号重试，先按原事件判断 duplicate，再检查首次关联需要的暂存状态。
- 选图取消时保留原草稿。转码失败、超限、上传断网、服务失败或成功响应缺少附件引用时，当前会话保留文字与可用预览，提示重试或移除。拿到附件引用后，事件才入队。配对、工作区或草稿切换后丢弃旧响应。上传回执确认图片暂存，事件回执确认消息受理。
- 选中的图片只属于它被选中时的那个会话（`web/app.mjs` 按草稿作用域绑定）：换目标、新建目标或重新配对后，旧图立即作废并释放预览，不再出现在输入区，也不得被上传到新的会话或新的绑定；连选两张时，先发起的那张转码回来不得覆盖后选的那张。
- 上传已发起后，发送仍归原会话。期间若用户换了目标或改了草稿，已入队消息由后续同步补入显示缓存，当前选择和草稿继续使用用户的新操作。
- Host 将格式、尺寸和请求校验等拒绝码转成可操作的中文提示，未知失败用通用提示。409 提示图片已更换或工作区已更新，请重新发送。
- Agent 暂存时检查 Base64 编码、解码后的字节数、图片头部格式与声明类型是否一致，以及图片尺寸。完整解码由 Worker 附件服务执行。Worker 发请求前检查有效路由的图像能力；附件缺失、模型不支持或提供商拒收时，沿用 `delivery_failed` 同步形式给原消息回传稳定原因并结束等待态，日志只记稳定错误码与事件 ID。
- 未关联图片暂存 30 分钟，每个账号最多保留 20 张，新增暂存时先清理更早的未关联记录。已关联数据保留到 Worker 持久化确认，供崩溃重试使用。删除目标、重置工作区时旧引用失效。冷迁移包排除暂存表。

### 能力开关与回退

就绪探测新增 `chatImages: 1`，经 `/connection/status` 透传；前端只在收到该能力时渲染选图入口。回退先撤能力（选图入口随之消失），再停止新上传，服务端对已入队的图片事件继续处理直至排空，最后回退版本。

### 验收标准

- 选图、预览、移除、换图、取消都不改动已有文字；仅发图片时默认文字在发送前可见。
- 带图发送先上传后入队；事件只带引用，待发队列与同步里都没有图片字节；上传失败或回执缺引用时消息不入队。
- 换目标、换绑之后输入区不再出现旧图，也不会发起图片上传；连选两张时只上传后选的那张。
- Agent 拒绝上传时，手机拿到的是能照着做的提示而不是同一句通用文案；未知拒绝码走通用兜底且不泄漏原文。
- 服务端拒绝伪装格式、非规范 Base64、超限与超尺寸图片；同号同摘要重放返回原引用，同号异内容冲突；跨账号、跨事件、过期与工作区重置后的引用一律不可解析。
- 重启重放后图片标记仍在；纯文本对话行为与改动前一致。
- 实际出站模型请求里，同一条 user 消息同时有文字与正确的图片字节；Router 与同步里只有标记。
- `npm run check` 全绿，Agent 侧 `pnpm check` 全绿。

## 2026-12-14 拍照入口与餐食分析（ATS-262）

### 目标与范围

点输入框左侧「＋」从输入框下方升起宫格菜单，只有「拍照」「上传图片」两项，两条入口走同一条本地转码、预览与上传链路。图片仍按 ATS-216 交给多模态模型理解；图片是餐食时直接回一餐分析，健康类目标（`domain='health'`）下结合营养占比给贴合目标的方向性建议。

范围之外：一条消息多图（现状每条一张，一日三餐即三条消息）、跨餐汇总、原图回看、原生相机桥、营养成分数据库、每日热量处方、任何 DB schema 变更。

### 方案

前端只加一个宫格菜单，Agent 侧只加两段提示词，其余复用 ATS-216 已有链路（选图 → 本地转码 → `POST /chat/images/stage` → 事件只带 `attachment_id` → Worker 按服务端归属取图 → `attachments.saveImage()`）。不新增前端文件、不新增工具、不改 schema、不改模型路由、不新增 prompt part key。

1. **宫格菜单**（`web/app.mjs`、`web/style.css`）。「＋」由 `label` 改为 `button[data-action="agent-image-menu-toggle"]`，菜单渲染在 `.agent-composer-dock` 内、form 之后，即从输入框下方升起；两列宫格，每格图标加文字，触控面积不小于 44px。原有 `#agent-image-input` 作为「上传图片」，新增隐藏的 `#agent-camera-input`（`accept="image/*" capture="environment"`）作为「拍照」。`change` 监听同时接受两个 input，其余逻辑（令牌、草稿作用域绑定、预览、默认文字、finally 清空 `value`）完全复用；能力门禁不变，只有 `chatImages === 1` 才渲染入口与菜单。发送、移除图片、换目标、换会话、换绑（`discardChatImage` 的全部调用点）都关闭菜单，`agentBusy` 时入口 disabled。
2. **Agent 侧餐食分析**（`prompts/along/worker.md`、`skills/dsh-superagent-along-health/SKILL.md`）。Worker 收到带图消息时，图片识别为餐食就直接给一餐分析，不追问、不建目标、不改任务、不建提醒；非餐食按普通看图回答；看不清或不是食物就直说。回复仍走 `along_chat_reply`，全文不超过 1200 字符（工具上限）。健康技能只在 `domain='health'` 的目标下做目标对齐建议。
3. **多模态能力验证**。静态门禁看有效路由的 `llm.resolveModelInfo().inputModalities` 是否含 `image`；真实出站用 opt-in 的 `tests/along-chat-image-live.spec.ts`（默认 skip，凭证只从 owner-only env file 读）；真机端到端由人工验收。

### 图片存储与保留边界

- 手机本地：选图即本地转码（长边不超过 2048 px、不超过 1 MiB、重画去 EXIF，拍摄时间与位置不随图走）；预览是 objectURL，发送或移除即释放；不落盘、不进 localStorage 待发队列。
- Host：只代理，不落盘。
- Agent 暂存表 `chat_image_stage`：未关联 30 分钟 TTL，每账号最多 20 张未关联，超出删最旧；已关联保留到 Worker 持久化确认（`delivered`）或失败（`failed`）；删除目标或重置工作区即失效；冷迁移包排除该表。
- 唯一长期留存点是 Worker 交付时 `attachments.saveImage()` 持久化进 DSH 会话消息的那一份；App 历史只显示「已发送一张图片」，不提供原图回看。本轮不改这个保留期。
- 图片字节不进入业务同步、待发队列、记忆提取输入、通知文本与日志。

### 份量与营养估算的不确定性呈现

- 份量只给区间（如「约 1 拳主食，150–200 g 熟重」），不给单点值。
- 热量与营养素给区间，并写明「图片估算，误差常在 ±30% 量级」。
- 三大营养素按占本餐能量给粗略区间，对照常用参考区间（碳水 45–65%、脂肪 20–35%、蛋白质 10–35%）说明偏离方向，并标注「常用参考区间，不是个人处方」。
- 看不出的项写「看不出来」，不填 0 或默认值。
- 目标对齐只给方向性建议（多加、少加、替换）并引用用户目标原话，不给精确克数、不给每日热量目标。
- 禁止诊断、热量处方、过敏、疾病、药物推断与血糖等临床判断。
- 估算值不写入记忆、目标指标、任务或通知；只有用户明确说出的偏好按现有记忆规则写入。

### 验收标准

- 点「＋」从输入框下方升起宫格菜单，只有「拍照」「上传图片」两项；两条入口都能选到图；选图、预览、移除、换图、取消都不改动已有文字；仅发图片时默认文字在发送前可见。
- 拍照入口在真机上直接进相机；桌面网页退化为文件选择器可接受。系统相机权限文案已存在，不新增权限声明。
- 现有图片行为零回归：`test/app-chat-image-scope.test.mjs`、`test/app-voice-image-combo.test.mjs` 与 Agent 侧 `tests/along-chat-image-delivery.spec.ts` 全绿；换目标、换绑后旧图不上传，菜单在这些时刻关闭。
- 餐食图直接得到分析回复，不追问、不建目标、任务或提醒；非餐食图按普通看图回答；看不清或不是食物时明说。回复不超过 1200 字符，含区间、误差说明与参考区间标注。
- 健康目标下给出与目标原话一致的方向性建议，不含处方、诊断、过敏推断；估算值没有写进记忆、目标指标、任务或通知。
- 多模态三层验证：静态门禁含 `image`；真实出站时同一条 user 消息同时有文字与图片字节、回复能说出图里的食物、日志与同步里没有图片字节；真机端到端拍照、发送、收到分析。
- 失败路径可核对：模型不支持图像或附件被拒时，原消息走 `delivery_failed` 稳定原因并结束等待，不静默降级成纯文本回复。
- `npm run check` 全绿，Agent 侧 `pnpm check` 全绿。代码实现、合成测试、实测部署与真机验收分开记录。

### 风险与回退

- 线上提示词可能被覆盖：`along/worker`、`along/health` 是可覆盖 part，健康技能也可被 `config.skills` 覆盖，改仓库不等于线上生效；部署前先核对当前 prompt 配置 revision 有无这些覆盖，有则同步改覆盖文本。
- 线上 Worker 模型可能不支持图像：静态标志来自 DSH 目录声明，不等于端点真收图片，真实出站验证不通过就不上线。
- WKWebView 的 `capture` 行为需真机确认；若仍弹系统面板（面板里有「拍照」），功能可用但不满足「点拍照直接进相机」，记为后续工单，不引入原生桥。
- 回退：前端撤 `chatImages: 1` 能力（入口与菜单一起消失）→ 停止新上传 → 服务端排空已入队的图片事件 → 回退版本；Agent 侧回退两个提示词文件即可，无数据迁移、无 schema 回滚。

### 资源版本

Web 壳资源版本 173 → 174；重新安装 App 时 `ios/AlongHealth/Info.plist` 的 `CFBundleVersion` 155 → 156。本轮不新增前端文件。
