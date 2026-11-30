<p align="center">
  <img src="web/app-icon.png" width="96" alt="Along">
</p>

<h1 align="center">Along</h1>

<p align="center">
  <b>你的目标，陪你一步步实现</b><br>
  从目标到行动，Along 帮你分析拆解、持续追踪，并随着进展实时调整方向，直到达成目标。
</p>

<p align="center">
  <a href="https://artstur.github.io/along/"><img src="https://img.shields.io/badge/demo-在线体验-2ea44f" alt="Live demo"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22.19-339933?logo=node.js&logoColor=white" alt="Node >= 22.19">
  <img src="https://img.shields.io/badge/platform-iPhone%20%7C%20Web-lightgrey?logo=apple" alt="iPhone | Web">
  <img src="https://img.shields.io/badge/build-no%20bundler-informational" alt="No bundler">
</p>

<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="#它是怎么工作的">工作原理</a> ·
  <a href="#和-iphone-配对">和 iPhone 配对</a> ·
  <a href="ios/README.md">iPhone App</a> ·
  <a href="#开发与发布">开发与发布</a>
</p>

---

## 为什么是 Along

大多数目标写下来就静止了：「本周运动 120 分钟」挂在那里，你得自己算还差多少、今天该做什么、计划被打乱后怎么补。

Along 把一个目标拆成三样东西，并让它们保持联动：

| | 是什么 | 例子 |
| --- | --- | --- |
| **目标** | 你想达成的结果 | 本周累计运动 120 分钟 |
| **动态任务** | 根据进度算出来的下一步 | 「本周只差 35 分钟，找一个活动时段」 |
| **连接数据源** | 页面底部与目标有关的真实数据 | Apple Health 的本周健身记录 |

目标卡展示简介，有经过核实且仍有效的重要进展时，再显示最新一条。任务按「待完成」「已完成」「跟进中」查看。打开对应任务的详情，可以读推荐方案和有证据的执行记录。[动态任务](docs/dynamic-task-design.md) · [任务详情](docs/task-detail-layout.md)

新架构中，来源变化先更新事实，足以影响安排时才交给 Agent 判断；目标与任务经程序校验后自动生效，你通过聊天纠正。普通变化只在目标里展示，需要你回答、近期安排有实质变化或执行受阻时才通知。

## 新架构与实现状态

阶段 C 已接入健康事件自动跟进：在目标页授权所选 Apple Health 摘要后，iPhone 在前台及系统允许的后台机会自动补传；服务端按目标筛选变化，Router 判断需要采取具体行动时才派工，任务调整经校验后生效。无须再发聊天，也无采用步骤。原始样本仍留在手机。设计与验收见 [阶段 C](docs/stage-c-tech-design.md)。

Along Host 负责配对与协议代理，Along Agent（基于 DSH Super Agent）保存业务状态并执行编排；iPhone 提供聊天、授权摘要、离线缓存和待同步队列。新事件链路可在 Mac 本机或云端栈运行。两种形态及验收入口见[架构与开发入口](docs/agent-architecture.md)。

已确定的交互边界：

- **明确行动意图才自动建目标**。例如「我想改善睡眠」可直接建立目标；「最近睡得不好」先回应，仅在缺少意图时询问，不把现象直接变成目标。
- **校验后自动生效，通过聊天纠正**。目标对话页可确认删除当前目标及其任务、对话、提醒和工单。
- **按需要通知**。普通变化只在目标里展示；需要你回答、近期安排有实质变化或执行受阻时才通知。通知仍受 iOS 权限与执行机会限制。
- **忘记不删除历史聊天**。撤回对应记忆，立即停止将其作为有效记忆使用，并清理派生记忆与索引；历史聊天保留，不能从旧聊天重新提取并复活已撤回的记忆。不因此自动取消目标或重排已有任务。

- **多目标由 Agent 协调**。优先遵守你明确的优先级和硬约束，其余自动协调；无法同时满足硬约束时才询问。
- **数据来源由你管理**。在 iPhone 的设置中查看 Apple Health、地理位置和当前目标的 OKX 连接。[设置与授权](docs/user-settings.md#42-数据源)
- **个人记忆可以查阅**。从「设置 → 我的记忆」阅读或复制当前有效的个人背景、偏好和长期约束。通过聊天补充、纠正或撤回。[我的记忆](docs/agent-memory-design.md#我的记忆)
- **不设应用侧模型用量上限**。不设每日预算或累计调用额度；批量作业、超时和失败重试仍按技术方案运行。

## 能体验什么

顶部下拉即可在目标之间切换。一屏只做一件事：看清进度，知道下一步。

| 目标 | 数据从哪来 | 你能看到 |
| --- | --- | --- |
| **健康** · 本周累计运动 120 分钟 | iPhone App 连接 Apple Health；普通网页可选演示数据 | 按所选摘要计算进度与下一步，连接页可一键选择全部可读指标 |
| **理财** · 三个月存下 ¥10,000 应急金 | 纯演示：点「体验连接」出现 ¥3,200 余额 | 「模拟 +¥800」后进度与任务文字随之更新 |
| **＋ 定义新目标** | 你用自然语言描述期限、偏好和约束 | Along Agent 校验后自动更新，后续通过聊天调整 |

> [!NOTE]
> 上述理财示例仍用演示数据。真实目标中的 OKX 由 iPhone 原生验证只读权限、采集交易账户摘要及有界的近三个月成交、账单，凭证只存本机钥匙串；Host 保存私有规范化明细，计算分币种费用与普通交易收益分量，再通过来源能力交给 Agent 按目标读取。不支持转账或交易。见 [设备采集通用规则](docs/device-data-sources.md)。

## 它是怎么工作的

新事件链路的目标流程（聊天与健康跟进已实现，真机验收边界见阶段 B/C）：

```mermaid
flowchart LR
    A[聊天 / 授权健康摘要 / 任务反馈] --> B[可靠接收并保存]
    B --> C{是否需要行动?}
    C -- 否 --> Q[只更新事实与展示]
    C -- 是 --> D[DSH Agent 判断]
    D --> E[程序校验]
    E -- 通过 --> F[自动更新目标与任务]
    F --> G[同步到手机]
    G --> H[用户通过聊天纠正]
    H --> A
```

## 快速开始

健康情境可用广州样本回放。`node examples/guangzhou-health-replay.mjs` 输出完整合成数据集，加上 `--stage short-sleep` 或 `--stage friday-weekend` 会输出各阶段的合成观察摘要。每个阶段只使用当时已出现的睡眠、运动和外部材料。脚本只输出本地样本。

### 只想看看

直接打开 [在线体验](https://artstur.github.io/along/)。健康和理财示例都能在纯网页里用演示数据跑通。

### 本地运行

在 Mac 上开发事件协议时，将两个仓库相邻检出。在 Along 根目录运行：

```sh
npm install
npm run activate
```

它会构建相邻的 `../along-superagent` 和 App 内置页面，首次创建独立的 `along-phone` DSH profile，初始化新链路并启动 DSH 与 Along Host。优先复用桌面 DSH 的模型设置；缺少模型配置或 API Key 时在终端询问，Key 隐藏输入并仅保存在 Mac 的 0600 凭证文件中，后续免输。Ctrl+C 关闭本次服务。数据在 `~/.along/phone-test/`，重跑沿用原数据。本机需安装 DSH、Node/npm 和 pnpm。详情见[一条命令激活](docs/stage-b-tech-design.md#一条命令激活本机服务)。

```sh
npm install        # 会安装项目自带的 Node 22.23.4
npm run dev        # http://localhost:4173，仅监听 127.0.0.1
```

没有打包器：`web/` 就是前端唯一源码，改完刷新即可。

### 和 iPhone 配对

打开 iPhone App 的「设置 → Along 服务」，输入云端部署提供的 HTTPS 地址和一次性配对码。首次配对和换服务都走这个入口。已有云端配对随 App 更新继续使用。私有 CA 需要在 iPhone 系统设置中安装并信任其根证书。

iPhone App 的签名、安装与 HealthKit 读取口径见 [ios/README.md](ios/README.md)。

## 配置

本地网页可直接使用默认配置。Host 接入 Along Agent 需要桥接凭证。服务端状态目录：直接 `npm run agent-host` 在 `~/.along/agent-host/`，`npm run activate` 在 `~/.along/phone-test/`，云端部署在挂载卷 `/opt/along/data/host`（云端部署变量见 `deploy/env.example` 与[部署手册](deploy/README.md)）。

| 变量 | 默认值 | 作用 |
| --- | --- | --- |
| `PORT` / `HOST` | `4173` / `127.0.0.1` | `npm run dev` 本地服务 |
| `ALONG_AGENT_PORT` | `4176` | Agent Host 的 HTTPS 端口 |
| `ALONG_AGENT_HOST` | `en0` 的 IPv4，取不到时为 `127.0.0.1` | Agent Host 绑定地址 |
| `ALONG_AGENT_STATE_DIR` | `~/.along/agent-host` | 服务端状态目录（配对绑定、用户表、来源和通知状态） |
| `ALONG_SUPERAGENT_URL` | `http://127.0.0.1:3082` | DSH Super Agent 地址 |
| `ALONG_BRIDGE_TOKEN_FILE` | 未设置 | Along Agent 的 `alongBridgeTokenFile` 对应文件绝对路径；凭证只在服务端两个进程间传递 |
| `ALONG_TLS_MODE` | `local` | 云端编排设为 `ca`，要求用户表和预签发的 TLS 证书。 |
| `ALONG_TLS_DAYS` / `ALONG_TLS_CN` | `30` / `Along Local Agent` | 本地自签证书的天数与 CN，只在生成证书时生效。云端形态不再自签：`ALONG_TLS_CN` 是期望的 DNS 主机名，Host 读状态目录里预签发的 CA 叶证书（`tls/current`），缺证或不合规则监听前拒启（[CA 方案](docs/iphone-ca-profile-design.md)） |
| `ALONG_PAIR_FAIL_LIMIT` | `10` | 公网配对失败窗口上限，按来源（连接 IP）分桶计数。某来源满窗时对该来源停止验码，可将上限调低 |

## 隐私与安全

Along 处理的是健康这类敏感数据，所以边界写得很死：

| 原则 | 具体做法 |
| --- | --- |
| 健康数据范围 | iPhone 只补传用户选定的 HealthKit 摘要。授权摘要存入已配对的服务端，原始样本留在手机。[设备采集规则](docs/device-data-sources.md) |
| 凭证只留服务端 | 模型、桥接和 APNs 凭证只保存在服务端安全存储（Mac 或云主机的卷/secrets/env），绝不发给 iPhone 或网页，也不写进运行结果和日志；配对 token 只在配对响应出现一次，服务端只存哈希 |
| 部署面收敛 | Mac 本地模式默认不发布公网入口。基础云端 Compose 对外只开放 443 一个端口提供 Along 服务；公共 IP 叠加另开放 80 用于 HTTP-01。其他实测入口见[部署说明](deploy/README.md)。云端配对码另有按来源（连接 IP）失败限速 |
| TLS 信任 | iPhone 使用云端 HTTPS：服务端读预签发的 CA 叶证书；若由 nginx 终止公网 TLS，手机校验 nginx 的证书。iPhone 按系统信任评估校验链/主机名/有效期，公网 IPv4 核对 IP SAN。仅私有 CA 需要安装根描述文件并开启完全信任（[CA 方案](docs/iphone-ca-profile-design.md)） |
| 通过聊天纠正 | Along Agent 校验目标变更后自动生效 |
| 忘记与历史分开 | 新架构中「忘记这件事」撤回对应记忆，不删除历史聊天；旧聊天不能重新激活已撤回的记忆 |

连接凭证的哈希只保存在服务端状态目录的 `pairings.json`（每用户一条；本地模式在 `~/.along/agent-host/` 或 `~/.along/phone-test/host/`，云端在 `/opt/along/data/host`），连接信息同时保存在 iPhone Keychain。

## 项目结构

```text
.
├── web/                                   # 前端唯一源码（保持平铺）
│   ├── index.html  app.mjs  style.css     # 页面与交互
│   ├── sw.js  manifest.webmanifest        # 离线缓存与 PWA
│   ├── health.mjs                        # 目标进度与健康摘要
│   ├── workspace.mjs  adaptive-ui.mjs     # 目标空间与自适应布局校验
│   ├── goal-agent-core.mjs                # Agent 回复解析、路由与校验
│   └── event-workspace.mjs  agent-client.mjs  # 事件工作区与前端 Agent 客户端
├── host/                                  # Mac 和云端共用的服务源码
│   ├── agent-host.mjs                     # HTTPS Agent Host
│   └── server.mjs                         # npm run dev 本地服务
├── test/                                  # *.test.mjs，npm run check 自动运行
├── tools/                                 # build.mjs 构建脚本
├── ios/                                   # iPhone App（HealthKit + WKWebView）
└── deploy/                                # 云端部署入口
```

`host/` 会从 `../web/` 引用共享校验逻辑，所以这些共享文件必须同时能在浏览器和 Node 里运行。

## 开发与发布

```sh
npm run check   # CI 同款：语法检查 + 全部测试
npm run build   # 产出 dist/（GitHub Pages）与 ios/AlongHealth/Web/（App 内置页面）
```

新增前端文件或更新资源版本时，按[项目约定](AGENTS.md)第 2 节同步构建白名单、离线缓存与 iOS 壳。第 3 节列出 CI 检查的范围。

各端发布方式如下。

- GitHub Pages：手动触发工作流（GitHub Actions → Deploy GitHub Pages → Run workflow，或 `gh workflow run pages.yml --ref main`），依次执行 `npm ci`、`npm run check`、`npm run build` 并发布 `dist/`。
  工作流固定使用 `macos-15-intel`，在 ARM macOS 队列容量不足时保留真实 Swift/Keychain 回归。发布以 Pages 成功回执和线上资源比对为准。Build 成功且产物仍有效时，可单独重跑 Deploy job。每次重跑全部 job 会生成该次构建专用的产物名。
- iPhone：配置好设备和签名后，运行 `./tools/install-ios.sh` 构建、安装并核对 Build 号。[真机安装](ios/README.md#一键安装到真机)
- Linux 云端：Multica 每小时触发部署器检查两个仓库的主干。查当前运行版本用部署机上的 `/usr/local/libexec/along/auto-deploy.sh status`。[部署手册](deploy/README.md#日常操作)

## 新协议任务通知与到期复查

iPhone 在已同步的任务到点时提醒。Along Agent 得出需要告知的推荐或执行结果后，通过通知引导用户回到对应目标和任务。一次性提醒只执行一次，每日续排使用用户已表达的持续委托。复查以持久事件和工单为准，缺少新摘要时可以等待或询问。

- Agent 在既有同步项的 `payload.notification` 标记已生效且需要告知的结果，包括稳定 `event_id`、`kind`（`recommendation_ready` 或 `task_result`）和 `revision`。归属使用该同步项的 `goalId`、可选 `taskId` 和配对用户。普通执行进度和 keep 保持安静。
- iPhone 从通过校验的有效任务快照维护本地系统队列。授权设备通过配对连接向 `POST /notifications/device` 登记 APNs token、环境、用户和通知作用域。撤权和本地排程回执使用同一作用域；iPhone 只打开作用域与当前绑定相符的远程通知。宿主单独消费 Agent 的持久同步记录，iPhone 挂起时仍可将新结果发送至 APNs。远程开启状态随同步页返回；缺少远程能力时，已授权手机在前台同步可补收近期结果。
- Host 使用专属于 Along 的 Apple APNs 令牌签名密钥。为 Host 进程设置 `ALONG_APNS_KEY_FILE`（私有 P-256 .p8，0600）、`ALONG_APNS_KEY_ID` 和 `ALONG_APNS_TEAM_ID`。App 标识为 `com.artstur.along`。开发和生产设备使用各自签名环境，发布包应具备对应的 aps-environment。设备令牌和签名材料留在私有目录，通知正文只提示用户打开 Along 阅读。
- 验收覆盖重复同步、改期和取消、授权与配对切换、服务重启、失败重试、实际复评及跨日续排。iOS 系统接受排程、通知中心实际送达、点开定位分别记录。远程送达需要有效签名与 provider，并单独在 App 挂起时验证。

已取得的 iOS 系统排程回执通过 `POST /notifications/scheduled` 回传。Agent 为到点的任务产生 `reminder_due`，Host 遇到同一目标、任务和触发时刻已有本地回执时抑制远程副本。用户一直未打开 App 时，服务端次日才生成的安排可在到点走 APNs。手机完全离线期间，系统仍可能展示断线前已经预约的旧时刻，重连后按当前任务校准。

Host 逐事件保存待发记录。APNs 拒收或短时失败后，已授权 iPhone 下次拉取同步页也能接手近期推荐，即使业务游标已经前进；原生处理后返回回执。到期提醒的远程补送及结果交接只在十分钟有效期内重试。提供方接受请求和设备确实展示分别验收。

## 当前边界

- **健康更新按授权触发**。锁屏读取、系统唤醒与网络可达仍受环境限制，真机边界见[阶段 C](docs/stage-c-tech-design.md)。
- **通知由 iOS 处理**。新事件链路维护已同步任务的本地预约，明确的推荐与任务结果可走配对通知通道；普通进度和 keep 保持安静。APNs 需要对应签名与 Host 配置，预约成功、提供方接单、设备展示与点开应分别验收，详见[新协议通知](#新协议任务通知与到期复查)。
- **新一轮 Agent 处理依赖配对 Host 和运行时可达**。本机模式依赖 Mac，云端模式不要求 Mac 在线。断网仍可读已保存内容；事件工作区的待发数据待连接恢复后同步。GitHub Pages 是静态站，不运行 Agent。
- **OKX 支持 iPhone 只读历史复盘**。其他理财示例仍为演示。原生采集近三个月有界成交与账单，保留完整/截断/不可用覆盖状态；Agent 可读取分币种费用和实际普通交易分量，策略归属与完整收益仍依赖真实成本、规则和数据覆盖。见[历史契约](docs/okx-trade-history.md)。不转账、不交易。
- **个人团队签名**。Xcode 个人团队的配置文件通常 7 天后到期，需要重新构建安装。

## 相关文档

- [文档索引](docs/README.md)：按当前实现、设计、历史验收和开发流程查阅
- [架构与开发入口](docs/agent-architecture.md)：两工程分工、实现状态与交互边界
- [iPhone 开发与安装](ios/README.md)：原生运行步骤、HealthKit 范围和数据口径
- [项目约定](AGENTS.md)：参与开发前必读的构建、校验和隐私边界


### 目标聊天与后台编排

“聊聊这个目标”只显示用户本人的直接对话和 Agent 的直接答复。提醒补齐、健康跟进、续排和开发执行留在后台；需要用户回答的必要问题仍按原目标交互。后台生成的推荐在对应任务详情展示，点通知打开该详情，选择“聊聊这个方案”后可向 Agent 反馈。内部工作记录不会伪装成用户发言。

宿主按真实来源维护消息 audience；旧客户端升级后首次前台同步会分页补齐历史分类，保留目标、任务、原提醒与草稿。离线旧缓存不做猜测删除；已存内部记录在完成该同步后从 chat 移除。开发与验收只使用隔离身份，正式维护沿宿主内部 ChangeSet 或健康/到期通道执行，不经正式用户聊天代发消息。

等待 Agent 答复时，聊天里只显示三个动态点，不显示「Agent 正在回复…」文字；这段状态文字仍留在页面的无障碍树里，读屏照旧播报「Agent 正在回复…」，三个点本身不单独播报。验收：等待中气泡只有三个点且动画照常，本会话回复出现后整条等待气泡消失，读屏仍能播报等待状态。
