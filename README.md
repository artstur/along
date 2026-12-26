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

你说「本周想运动 120 分钟」，Along 会把它变成可以跟进的目标。授权 Apple Health 健身摘要后，目标会随记录更新。假如本周还差 35 分钟，下一步可以是安排一段 35 分钟的活动。如果周末有变，告诉 Along 就能调整计划。

目标卡显示目标简介，有经过核实且仍有效的重要进展时显示最新一条。「待完成」显示用户的当前安排，「跟进中」显示 Agent 正在办理或等待触发的任务。「已结束」保留完成、忽略、取消及到期未确认等实际结果。推荐方案和执行记录放在对应任务的详情里。[动态任务](docs/dynamic-task-design.md) · [任务详情](docs/task-detail-layout.md)

「我想改善睡眠」表达了行动意图，可以直接建目标。「最近睡得不好」会先收到回复。目标和任务通过校验后自动更新，调整和纠正都在聊天中完成。普通进度在目标页查看。需要你回答、近期安排有实质变化或执行受阻时，Along 会主动告知。[交互规则](docs/agent-architecture.md#交互边界)

iPhone 上可以把语音转成可编辑的草稿，再手动发送。服务支持聊天图片时，每条消息可附一张图。[聊天输入](ios/README.md#聊天输入)

在 iPhone 的「设置」管理设备数据和配对，从「我的记忆」查看 Along 记住的背景、偏好和长期约束。记忆可以通过聊天补充、纠正或撤回。要结束一个目标，可以从目标对话页确认删除。[设置与授权](docs/user-settings.md#42-数据源) · [我的记忆](docs/agent-memory-design.md#我的记忆) · [删除目标](docs/goal-agent-flow.md#删除目标)

## 它是怎么工作的

Along Host 负责配对和同步。Along Agent 基于 DSH Super Agent，保存目标、任务与对话，判断是否需要采取行动。iPhone 保留离线缓存，并在连接恢复后同步待发内容。[架构与开发入口](docs/agent-architecture.md)

```mermaid
flowchart LR
    A[聊天 / 授权健康摘要 / 任务反馈] --> B[可靠接收并保存]
    B --> C{是否需要行动?}
    C -- 否 --> Q[只更新事实与展示]
    C -- 是 --> D[Along Agent 判断]
    D --> E[程序校验]
    E -- 通过 --> F[自动更新目标与任务]
    F --> G[同步到手机]
    G --> H[用户通过聊天纠正]
    H --> A
```

## 快速开始

### 只想看看

打开[在线体验](https://artstur.github.io/along/)，用演示数据体验「本周运动 120 分钟」或「三个月存下 ¥10,000 应急金」。在理财示例中模拟存入 ¥800，可以看到进度和下一步一起更新。要创建自己的目标，在 iPhone 的 Along App 内完成配对，再点「新建」。

### 和 iPhone 配对

在 App 的「设置 → Along 服务」输入云端 HTTPS 地址和一次性连接码。App 更新可沿用已有配对。使用私有 CA 的部署需要在 iPhone 上安装并信任根证书。[安装与配对](ios/README.md#在-iphone-上运行) · [云端部署](deploy/README.md#https-入口)

### 只调网页

安装 Node.js 22.19 或更新版本，在仓库根目录运行以下命令。服务启动后，在浏览器打开 `http://localhost:4173`。网页源码在 `web/`，修改后刷新即可。

```sh
npm install
npm run dev
```

### 本机联调 Along Agent

在当前仓库旁检出 [Along Agent](https://github.com/artstur/along-superagent)，目录名用 `along-superagent`。Mac 需安装 DSH，Node.js 和 pnpm 版本按 Agent 的 `package.json` 选择。从 Along 根目录启动本机联调。

```sh
npm install
npm run activate
```

启动器构建相邻的 Agent 和 App 内置页面，随后启动 Along Agent 与 Host。优先复用桌面 DSH 的模型配置。按 Ctrl+C 停止，重启时沿用 `~/.along/phone-test/` 下的测试工作区。[本机启动与排障](docs/stage-b-tech-design.md#一条命令激活本机服务)

## 配置

本地网页可直接使用默认配置。Host 接入 Along Agent 需要桥接凭证。Host 将配对等状态保存在 `ALONG_AGENT_STATE_DIR`。直接运行 `npm run agent-host` 时默认为 `~/.along/agent-host/`，启动器使用 `~/.along/phone-test/host/`。云端容器的 `/data` 挂载自宿主机的 `/opt/along/data/host`。云端变量见 `deploy/env.example` 与[部署手册](deploy/README.md)。

| 变量 | 默认值 | 作用 |
| --- | --- | --- |
| `PORT` / `HOST` | `4173` / `127.0.0.1` | `npm run dev` 本地服务 |
| `ALONG_AGENT_PORT` | `4176` | Agent Host 的 HTTPS 端口 |
| `ALONG_AGENT_HOST` | `en0` 的 IPv4，取不到时为 `127.0.0.1` | Agent Host 绑定地址 |
| `ALONG_AGENT_STATE_DIR` | `~/.along/agent-host` | 服务端状态目录（配对绑定、用户表、来源和通知状态） |
| `ALONG_SUPERAGENT_URL` | `http://127.0.0.1:3082` | DSH Super Agent 地址 |
| `ALONG_BRIDGE_TOKEN_FILE` | 未设置 | Along Agent 的 `alongBridgeTokenFile` 对应文件绝对路径；凭证只在服务端两个进程间传递 |
| `ALONG_TLS_MODE` | `local` | 云端编排设为 `ca`，要求用户表和预签发的 TLS 证书。 |
| `ALONG_TLS_DAYS` / `ALONG_TLS_CN` | `30` / `Along Local Agent` | 本地自签证书的天数与 CN，只在生成证书时生效。云端用 `ALONG_TLS_CN` 指定叶证书须匹配的 DNS 名或 IP 地址，Host 读状态目录里预签发的 CA 叶证书（`tls/current`），缺证或不合规则监听前拒启（[CA 方案](docs/iphone-ca-profile-design.md)） |
| `ALONG_PAIR_FAIL_LIMIT` | `10` | 公网配对失败窗口上限，按来源（连接 IP）分桶计数。某来源满窗时对该来源停止验码，可将上限调低 |

远程通知的 APNs 配置见[部署手册](deploy/README.md#构建与启动)和[iPhone 签名说明](ios/README.md#新协议任务通知)。

## 隐私与安全

| 原则 | 具体做法 |
| --- | --- |
| 健康数据范围 | iPhone 只补传用户选定的 HealthKit 摘要。授权摘要存入已配对的服务端，原始样本留在手机。[设备采集规则](docs/device-data-sources.md) |
| 凭证只留服务端 | 模型、桥接和 APNs 凭证只保存在服务端安全存储（Mac 或云主机的卷/secrets/env），绝不发给 iPhone 或网页，也不写进运行结果和日志；配对 token 只在配对响应出现一次，服务端只存哈希 |
| 部署面收敛 | Mac 本地模式默认不发布公网入口。基础云端 Compose 对外只开放 443 一个端口提供 Along 服务；公共 IP 叠加另开放 80 用于 HTTP-01。其他实测入口见[部署说明](deploy/README.md)。云端配对码另有按来源（连接 IP）失败限速 |
| TLS 信任 | iPhone 使用云端 HTTPS：服务端读预签发的 CA 叶证书；若由 nginx 终止公网 TLS，手机校验 nginx 的证书。iPhone 按系统信任评估校验链/主机名/有效期，公网 IPv4 核对 IP SAN。仅私有 CA 需要安装根描述文件并开启完全信任（[CA 方案](docs/iphone-ca-profile-design.md)） |

连接凭证的哈希只保存在服务端状态目录的 `pairings.json`（每用户一条；本地模式在 `~/.along/agent-host/` 或 `~/.along/phone-test/host/`，云端在 `/opt/along/data/host`），连接信息同时保存在 iPhone Keychain。

## 项目结构

```text
.
├── web/                                   # 前端唯一源码（保持平铺）
│   ├── index.html  style.css  app.mjs     # 页面、样式与交互
│   ├── sw.js  manifest.webmanifest  app-icon.png  # 离线缓存与 PWA
│   ├── health.mjs  contextual-planning.mjs  # 健康摘要与健康上下文清洗
│   ├── workspace.mjs  adaptive-ui.mjs     # 演示目标空间与自适应布局校验
│   ├── goal-agent-core.mjs                # Agent 回复解析与目标提案校验
│   ├── event-envelope.mjs  agent-client.mjs  # 事件信封与前端 Agent 客户端
│   ├── event-workspace.mjs                # 事件工作区：同步、任务与完成事实台账
│   ├── execution-continuity.mjs           # 请求执行状态与结果发现的协议校验
│   ├── task-results.mjs  task-result-view.mjs  # 结果相关性判定与结果正文渲染
│   ├── recommendations.mjs  data-sources.mjs  # 联网推荐卡片与数据源目录
│   ├── chat-image.mjs                     # 聊天图片的本地转码（上传前）
│   ├── voice-input.mjs                     # 语音输入的会话、草稿拼接与提示规则
│   └── user-profile.mjs                   # 昵称按「已核验 Host + UID」隔离
├── host/                                  # Mac 和云端共用的服务源码
│   ├── agent-host.mjs                     # HTTPS Agent Host（配对、同步、通知与来源桥）
│   ├── server.mjs                         # npm run dev 本地服务
│   ├── pairing.mjs  pair-code.mjs         # 绑定表、按来源失败窗口与发码 CLI
│   ├── task-notifications.mjs  apns.mjs   # 任务通知登记、排程回执与 APNs 投递
│   ├── source-event-bridge.mjs  device-source-gateway.mjs  # 来源事件日志与设备采集缓存
│   ├── device-source-routes.mjs  source-access.mjs  # 设备来源路由与 OKX 归属守卫
│   ├── okx-history.mjs                    # OKX 明细契约与确定性复盘报告
│   ├── along-bridge.mjs  tls-material.mjs  ca-profile.mjs  # 回环桥接、云端证书与根描述文件
│   └── host-error.mjs  request-body.mjs   # 上游故障口径与请求体读取
├── test/                                  # *.test.mjs，npm run check 自动运行
├── tools/                                 # build.mjs、bump-shell-version.mjs、activate.mjs、install-ios.sh
├── ios/                                   # iPhone App（HealthKit + WKWebView）
└── deploy/                                # 云端部署入口
```

## 开发与发布

```sh
npm run check   # CI 同款：语法检查 + 全部测试
npm run build   # 产出 dist/（GitHub Pages）与 ios/AlongHealth/Web/（App 内置页面）
```

前端文件登记、缓存版本和 App 内置资源的更新步骤见[项目约定](AGENTS.md#2-一份源码两份产物)。

- GitHub Pages：手动触发工作流（GitHub Actions → Deploy GitHub Pages → Run workflow，或 `gh workflow run pages.yml --ref main`），依次执行 `npm ci`、`npm run check`、`npm run build` 并发布 `dist/`。
  工作流固定使用 `macos-15-intel`，在 ARM macOS 队列容量不足时保留真实 Swift/Keychain 回归。发布以 Pages 成功回执和线上资源比对为准。Build 成功且产物仍有效时，可单独重跑 Deploy job。每次重跑全部 job 会生成该次构建专用的产物名。
- iPhone：配置好设备和签名后，运行 `./tools/install-ios.sh` 构建、安装并核对 Build 号。[真机安装](ios/README.md#一键安装到真机)
- Linux 云端：Multica 每小时触发部署器检查两个仓库的主干。查当前运行版本用部署机上的 `/usr/local/libexec/along/auto-deploy.sh status`。[部署手册](deploy/README.md#日常操作)

用 `node examples/guangzhou-health-replay.mjs` 输出健康情境的合成样本。加 `--stage short-sleep` 或 `--stage friday-weekend` 可查看对应阶段的观察摘要。

## 当前边界

- **健康摘要按授权自动补传**。iPhone 在前台及系统允许的后台机会发送摘要，Along Agent 按目标判断是否需要跟进。[阶段 C 与真机验收](docs/stage-c-tech-design.md)
- **iPhone 预约已同步的提醒**。授权的健康摘要能证明本期达标时，Along 会记录完成并主动告知。iPhone 收到步行完成回执或同步最新安排后撤下本期提醒，保留下一期。已配置 APNs 时，Host 可推送推荐、任务结果和达标通知。[任务与通知职责](docs/agent-architecture.md#任务与通知职责)
- **iPhone 的 Agent 处理依赖已配对的云端 Host 与 Along Agent 可达**。断网仍可读已保存内容，待发数据在连接恢复后同步。GitHub Pages 提供静态网页。
- **OKX 支持 iPhone 只读历史复盘**。经授权采集账户摘要及有界的近三个月成交和账单，API Key 留在 iPhone 钥匙串。策略归属与完整收益依赖真实成本、规则和数据覆盖。[OKX 历史接入契约](docs/okx-trade-history.md)
- **个人团队签名**。Xcode 个人团队的配置文件通常 7 天后到期，需要重新构建安装。

## 相关文档

- [文档索引](docs/README.md)：按当前实现、设计、历史验收和开发流程查阅
- [架构与开发入口](docs/agent-architecture.md)：两工程分工、实现状态与交互边界
- [iPhone 开发与安装](ios/README.md)：原生运行步骤、HealthKit 范围和数据口径
- [项目约定](AGENTS.md)：参与开发前必读的构建、校验和隐私边界

## 许可

Along 的自有代码和文档采用 [MITNC-1.0](LICENSE)（MIT + NO CLAUDE）。第 2 条列明对 Anthropic 及相关主体的限制。第三方组件保留各自的许可。

运行 `npm run build` 后，检查 `dist/LICENSE` 和 `ios/AlongHealth/Web/LICENSE` 与根目录的 `LICENSE` 一致。Host 和 Along Agent 的运行镜像各自携带对应仓库的许可文件。
