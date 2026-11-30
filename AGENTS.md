# Along 项目约定

这里只写代码里看不出来、做错就会出问题的事。产品说明见 `README.md`，iPhone App 见 `ios/README.md`，接口和参数以代码为准。

## 1. 简单是第一需求

页面已经花了大量时间重构和简化。默认做减法，不做加法。

- 加任何入口、开关、说明、状态或页面前先问：用户没有它会做不成事吗？不会，就不加。
- 一屏只服务一个主要任务。
- 能改现有的就不新建；不为假想需求预留配置、模式或分支。
- 改动会让页面明显变复杂时，先问用户。

## 2. 一份源码，两份产物

没有打包器。`web/` 是前端唯一源码，`host/` 是 Mac 和云端共用的服务，`test/` 是测试，`tools/` 是构建与图标脚本。`npm run build` 按 `tools/build.mjs` 的 `files` 白名单，把 `web/` 里的文件复制到 `dist/`（GitHub Pages）和 `ios/AlongHealth/Web/`（App 内置页面）。

- 不要手改这两个产物目录，改了会被下次 build 覆盖。
- 新增前端文件放进 `web/`，并同时登记到 `tools/build.mjs` 的 `files` 和 `web/sw.js` 的 `FILES`。漏登记会导致产物缺文件，或者离线时打不开。`web/` 内保持平铺：产物目录也是平铺的，App 和 Service Worker 都按平铺路径取文件。
- `host/` 会从 `../web/` 引用共享校验逻辑（如 `task-results.mjs`）。这些文件必须同时能在浏览器和 Node 里运行，不要在里面引入 Node 专用模块。
- 用户可见的改动要让旧缓存失效。从仓库根目录运行 `node tools/bump-shell-version.mjs <新版本号>`，统一更新网页入口、模块导入、Service Worker 缓存名和 iOS 壳的网页版本。重新安装 App 时还要提高 `ios/AlongHealth/Info.plist` 的 `CFBundleVersion`，再构建内置页面。

## 3. 怎样算改完

- 先写文档，再实现：新增功能、调整行为或修 bug 前，先在仓库文档中写清目标、范围、实现方案和验收标准，再开始改代码。优先更新已有文档；实现中方案有变化，同步更新文档。
- 修 bug 走 `docs/bugfix-goal-prompt.md` 里的流程（复现 → 独立核实 → 修复 → 回归验证 → 交付）。那份文档同时是跨轮次的记忆：第 7 节记着这个仓库已经踩过的坑，PR 描述的遗留清单记着还没修的——**开工前先读这两处，别重犯、别重修**。
- 跑 `npm run check`，这是 CI 用的检查（语法检查加全部测试）。`npm test` 只跑全部测试，不能替代它。
- `check` 按目录匹配：`web/`、`host/` 下的 `.mjs` 自动做语法检查，`test/*.test.mjs` 自动运行。新文件放对目录即可，不用改 `package.json`。
- GitHub Pages 手动触发。iPhone 用 `./tools/install-ios.sh` 构建并安装。Linux 云端由 Multica 每小时触发部署器检查两个仓库的主干。

## 4. 运行时

- Agent 工程统一称为 **Along Agent**；本地目录沿用 `../along-superagent/`，包名与插件 ID 沿用 `dsh-superagent`。

- Along Agent 使用事件协议维护目标、任务与对话。App 只接受声明 `eventProtocol: 1` 的配对回执和服务状态；Host 持桥接凭证代理事件与同步。绑定表只读取 `pairings.json`。
- 状态目录由 `ALONG_AGENT_STATE_DIR` 决定，默认 `~/.along/agent-host/`（直接 `npm run agent-host`）；`npm run activate` 用 `~/.along/phone-test/`；云端部署用挂载卷（`/opt/along/data/host`）。环境变量见 `README.md` 与 `deploy/env.example`。
- 云端部署形态（一台云主机 + Docker Compose、2 个静态用户、每用户一次性配对码）的设计、决策与上线 Runbook 见 `docs/cloud-deploy-multi-user.md`；先从 `deploy/README.md` 选编排。云端与本地共用同一套源码，不新增模式开关。Mac 本地 Host 用于事件协议开发。iPhone Build 95 起只配对云端 HTTPS。
- 线上是**一套**栈（compose 项目 `deploy`：`anchor` + `superagent` + `host`），443 与 10531 两个入口都指向它；不要另起一套"个人栈"——同一份业务库只能有一个写端。
- 基础 Compose 默认取固定的远端 Agent 提交，独立 Linux Compose 默认取相邻工作区。手工指定 `ALONG_SUPERAGENT_SOURCE` 时填完整 Git URL（含提交）或 checkout 路径。该变量只决定 Agent 的构建输入，Along 取所用的 Along checkout。
- 线上部署器按两个提交展开干净源码构建。查版本用 `/usr/local/libexec/along/auto-deploy.sh status`，探活用 `verify`。复现指定版本和回退见[部署手册](deploy/README.md#日常操作)。
- 每份个人工作区只允许一个业务写端；旧源退役后不得恢复写入。
- Agent 的工作区变更通过校验后自动生效。不要为 Agent 变更增加采用、确认或审批环节。

## 5. 红线

- 凭证只留在服务端安全存储（Mac 或云主机的卷/secrets/env）：模型、桥接和 APNs 凭证绝不发给 iPhone 或网页，也不写进运行结果和日志；配对 token 服务端只存哈希、只在配对响应里出现一次，不复用为服务端内部凭证。
- Agent 的输出必须先通过校验才能生效：经过 `validateGoalReply`、`safeAdaptiveLayout` 及对应的变更校验，通过后自动写入目标空间，不等用户采用；用户不认可时通过聊天纠正。校验只能加严，不能为了让结果通过而放宽。
- 单个目标的内容和计划通过聊天改变。目标对话页可经本人确认删除该目标及关联工作。设置页可经本人确认重置整个工作区。两种清理都保留已记住的全局长期偏好。
- 健康数据只发汇总值，不发原始 HealthKit 样本。
- 数据优先在用户授权且实际可达的设备采集；密钥只留在采集设备安全存储，不进入网页、Agent、日志或同步数据。设备采集、Host校验与持久来源事件、Agent按能力读取遵循 `docs/device-data-sources.md`；不能把按钮点击当数据就绪。
- 理财默认使用演示数据；用户明确授权的 OKX 连接由 iPhone 原生采集账户摘要及有界的成交、账单明细，API Key 实际权限必须仅只读。旧 Mac 密钥只清理不下发手机；禁止转账和交易。
