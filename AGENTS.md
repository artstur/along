# Along 项目约定

用户流程见[产品说明](README.md)，设计与验收见[文档索引](docs/README.md)。接口和参数以当前代码为准。

## 1. 简单是第一需求

- 一屏只服务一个主要任务。新增入口、开关、说明、状态或页面前，先判断用户缺了它是否做不成当前任务。
- 优先复用现有入口和能力。不为假想需求预留配置、模式或分支。
- 改动会让页面明显变复杂时，先问用户。

## 2. 一份源码，两份产物

- 前端只改 `web/`。运行 `npm run build` 生成 Pages 的 `dist/` 和 App 的 `ios/AlongHealth/Web/`。提交前端改动时一并提交 App 内置产物，`dist/` 由发布流程生成。
- 新增前端文件时保持平铺，同时登记到 `tools/build.mjs` 的 `files` 和 `web/sw.js` 的 `FILES`，确保两个产物和离线缓存都能取到文件。
- Host 从 `web/` 导入的共享校验（如 `task-results.mjs`）必须同时兼容浏览器和 Node。
- 用户可见的改动先运行 `node tools/bump-shell-version.mjs <新版本号>`，再运行 `npm run build`。脚本会同步网页入口、模块导入、离线缓存名和 iPhone App 使用的网页版本。重新安装 App 时，还要提高 `ios/AlongHealth/Info.plist` 中的 `CFBundleVersion`。

## 3. 怎样算改完

- 新增功能、调整行为或修 bug 前，先在仓库文档写清目标、范围、方案和验收标准。优先更新已有文档，并随实现同步方案。
- 修 bug 前读[修复流程](docs/bugfix-goal-prompt.md)第 7 节和相关 PR 的遗留清单，再按复现、独立核实、修复、回归验证、交付的顺序执行。
- 交付前运行 `npm run check`，覆盖 CI 的语法检查和全部测试。新增测试使用 `test/*.test.mjs`，由命令自动发现。
- 发布按[各端流程](README.md#开发与发布)执行。iPhone 使用 [`tools/install-ios.sh`](ios/README.md#一键安装到真机)，安装后核对 Build 号。

## 4. 运行时

- 文档和界面统一称 **Along Agent**。本地目录沿用 `../along-superagent/`，包名与插件 ID 沿用 `dsh-superagent`。
- Along Agent 是目标、任务与对话的持久写端。App 的配对回执和服务状态必须声明 `eventProtocol: 1`。Host 持桥接凭证代理事件与同步，绑定表只读取 `pairings.json`。
- Host 从 `ALONG_AGENT_STATE_DIR` 读取状态。直接运行 `npm run agent-host` 时默认为 `~/.along/agent-host/`，`npm run activate` 指向 `~/.along/phone-test/host/`。云端容器使用 `/data`，对应宿主机的 `/opt/along/data/host`。环境变量见 `README.md` 与 `deploy/env.example`。
- 云端部署形态（一台云主机 + Docker Compose、2 个静态用户、每用户一次性配对码）的安装、探活与回退统一见 `deploy/README.md`。云端与本地共用同一套源码，不新增模式开关。Mac 本地 Host 用于事件协议开发。iPhone Build 95 起只配对云端 HTTPS。
- 同一业务库和个人工作区各只允许一个业务写端，旧源退役后不得恢复写入。线上 443 和 10531 共用 Compose 项目 `deploy`（`anchor`、`superagent`、`host`）。
- 改动 Agent 构建来源时，按[部署手册](deploy/README.md#上游来源是钉死的提交)核对两种 Compose。手工指定 `ALONG_SUPERAGENT_SOURCE` 时填包含提交的完整 Git URL 或 checkout 路径。Along 自身仍取当前 checkout。
- 改动聊天附件、请求恢复、结果已读、同步或通知时，对照[目标与事件协议](docs/goal-agent-flow.md)与相邻 Along Agent 的实现和测试。
- 线上部署按两个仓库的提交展开干净源码构建。用 `/usr/local/libexec/along/auto-deploy.sh status` 核对已部署提交，用 `verify` 探活。[复现与回退](deploy/README.md#日常操作)

## 5. 红线

- **严禁将任何密钥或访问凭证提交到仓库。** 私钥、API Key、令牌和密码即使已加密、仅供测试或临时生成，也一律禁止提交。测试需要密钥时，在隔离的临时目录中生成并在测试结束后清理。每次提交前逐项检查暂存区的文件名和内容，发现疑似密钥立即停止提交，移出暂存区并核实。
- 凭证只留在服务端安全存储（Mac 或云主机的卷/secrets/env）：模型、桥接和 APNs 凭证绝不发给 iPhone 或网页，也不写进运行结果和日志；配对 token 服务端只存哈希、只在配对响应里出现一次，不复用为服务端内部凭证。
- Agent 变更经过 `validateGoalReply`、`safeAdaptiveLayout` 及对应的变更校验后自动写入目标空间。用户通过聊天纠正，流程不加采用、确认或审批环节。校验只能加严，不能为了让结果通过而放宽。
- 单个目标的内容和计划通过聊天改变。目标对话页可经本人确认删除该目标及关联工作。设置页可经本人确认重置整个工作区。两种清理都保留已记住的全局长期偏好。
- 健康数据只发汇总值，不发原始 HealthKit 样本。改动[健康达标链路](docs/goal-agent-flow.md#健康事件回执与达标通知)时，分别验证原期次完成、本机提醒撤销和完成通知，检查续排后的下一期。
- 数据优先在用户授权且实际可达的设备采集；密钥只留在采集设备安全存储。改采集、投递或读取时，先核对[设备数据规则](docs/device-data-sources.md)中的绑定作用域和回执。地理位置只按账号供相关工单读取，原始坐标留在私有链路。
- 理财默认使用演示数据；用户明确授权的 OKX 连接由 iPhone 原生采集账户摘要及有界的成交、账单明细，API Key 实际权限必须仅只读。旧 Mac 密钥只清理不下发手机；禁止转账和交易。
