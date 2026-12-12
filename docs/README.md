# Along 文档索引

产品启动入口见[仓库 README](../README.md)，修改代码前读[项目约定](../AGENTS.md)。当前实现以 `main` 源码为准；文档里的设计方案、测试快照和真机验收分别记录。

## 当前使用与实现

| 需要了解什么 | 入口 | 阅读边界 |
| --- | --- | --- |
| 两工程分工、当前能力与待验事项 | [架构与开发入口](agent-architecture.md) | 实现状态的导航，不替代逐端验收 |
| 一条命令启动、语音草稿与聊天图片 | [阶段 B](stage-b-tech-design.md) | 含本机联调、输入契约及各阶段验收 |
| 配对后的事件、原请求恢复与结果已读 | [目标与事件协议](goal-agent-flow.md) | Host 路由、状态查询、重投及展示条件 |
| 授权健康摘要、可靠补传与自动跟进 | [设备采集与回执](device-data-sources.md#健康事件保留已授权上下文汇总)、[阶段 C](stage-c-tech-design.md) | 当前摘要协议与早期派工验收 |
| iPhone OKX 只读成交、账单与复盘口径 | [历史接入契约](okx-trade-history.md) | 明细私有、窗口与分页覆盖、分币种确定性报告 |
| 云端部署、配对与入口选择 | [部署产物与运维入口](../deploy/README.md) | 编排、入口、自动部署、探活与回退 |
| Linux 云端部署实测（V-1 通过、settings seed、资源与网络约束） | [Along Agent 云端部署经验](superagent-cloud-deploy.md) | 2026-11-23 的验证记录；现行编排看 `deploy/` |
| Along Host 云端部署实测（三容器栈、两层证书、命名空间锚点、MiniMax 接线） | [Host 云端部署经验](host-cloud-deploy.md) | 实测事实与踩过的坑；编排见 `deploy/docker-compose.cloud.yml` |
| iPhone 根证书描述文件、系统信任与旧叶指纹迁移 | [CA 描述文件与 TLS 迁移](iphone-ca-profile-design.md) | 私有 CA 路径；公共 CA 的公网 IP 入口见部署文档，不要求安装私有根 |
| iPhone 安装、桥接、HealthKit 与签名 | [iPhone README](../ios/README.md) | 系统和设备要求以当前工具链为准 |
| 设置、账号与工作区重置 | [用户设置页](user-settings.md) | 昵称同步、个人记忆入口、连接状态及重置范围 |
| iPhone 授权采集 | [设备数据来源](device-data-sources.md) | 健康摘要、目标私有 OKX 报告以及账号内地理位置 |
| 运动与睡眠的统计口径 | [健康上下文：近期运动与睡眠分期](health-context-details.md) | 汇总字段、观察窗与不确定标记 |
| 目标卡与动态任务 | [目标重要进展](goal-agent-flow.md#目标重要进展)、[动态任务](dynamic-task-design.md)、[任务详情](task-detail-layout.md) | 查询进展的证据规则、任务期次、跟进状态和执行记录 |
| 联网推荐 | [联网推荐在原目标内展示](live-recommendations.md) | 来源有效期、过期标注与重新核实口径 |
| 健康达标与提醒撤销 | [自动完成](dynamic-task-design.md#健康数据自动完成与完成通知)、[通知协议](goal-agent-flow.md#健康事件回执与达标通知)、[中断恢复](agent-architecture.md#通知中断后的恢复) | 完成依据、原期次、补投和撤销范围 |
| 提醒与结果通知 | [任务与通知职责](agent-architecture.md#任务与通知职责)、[iPhone 通知与验收](../ios/README.md#新协议任务通知) | 通知资格、排程回执、远程投递与真机送达 |
| Agent 运行时、派工及长期记忆 | [Along Agent 实施与验收](https://github.com/artstur/along-superagent/blob/main/docs/along/003-implementation.md#1-现有能力与扩展位置) | 服务端入口、业务库版本与能力状态 |

## 设计与验收依据

- [Along Agent 记忆](agent-memory-design.md) · 聊天、反馈、授权观测的源码能力及验收范围。
- [字号层级](typography-scale.md)：App 与网页共用的排版层级，对话正文 17 px / 行高 1.6，其余按文字用途分档。
- [阶段 A 设计](stage-a-tech-design.md)：骨架、存储及协议设计，保留设计时基线与行号。
- [业务测试用例](business-test-cases.md)：业务验收标准；未登记执行结果的项目不能视为已通过。
- [OKX 只读连接](okx-readonly-connection.md)：现行规则已迁到[设备数据来源](device-data-sources.md)，本文只保留 Mac 采集与凭证保存的历史兼容契约。
- [Along Agent 决策](https://github.com/artstur/along-superagent/blob/main/docs/along/000-decisions.md)、[目标架构](https://github.com/artstur/along-superagent/blob/main/docs/along/001-architecture.md)及[实施范围](https://github.com/artstur/along-superagent/blob/main/docs/along/003-implementation.md)：已定边界、设计目标与已实现范围分开查阅。
- [删除目标入口设计与实现](delete-goal-design.md)：已有目标对话页的删除入口、二次确认与删除链路；入口位置与窄屏布局的独立 Demo 在 `docs/delete-goal-demo/`。

## 兼容与历史参考

- [云端部署设计](cloud-deploy-multi-user.md)与[公网安全加固记录](cloud-security-hardening.md) · 保留早期编排和安全决策，现行部署见[部署手册](../deploy/README.md)。
- [Along Agent 本机运行图](https://github.com/artstur/along-superagent/blob/main/docs/along/009-current-runtime.md) · 2026-11-16 的 Mac 快照。
- [新目标返回修复](bugfix-new-goal-back.md)：PR #16 的行为与验收标准。
- [左上角图标连点缩放修复](bugfix-brand-double-tap-zoom.md)：Bug#4 的正确行为、局部 `touch-action` 方案与模拟器手势实测；真机复测待做。
- [App 页面双指缩放修复](bugfix-pinch-page-zoom.md)：Bug#5 的正确行为、各层实测对比（原生容器与 CSS 都拦不住，只有 viewport 有效）与模拟器手势实测；真机复测待做。
- [内置页面进程意外退出](bugfix-web-content-process-termination.md)：Bug#17 的正确行为——WebContent 进程退出是 WebKit 的正常生命周期事件，外壳要自己把页面重新加载回来。
- 2026-12-04 的三条交互旅程验收：[首次连接与聊天](journey-chat-dec04.md)、[任务列表查看详情再返回](journey-daily-dec04.md)、[后台结果与通知返回](journey-notification-dec04.md)；可复跑脚本在 `docs/verification/journey-dec04/`。

## 开发与质量流程

- [全链路交互评审与可复用 Prompt](interaction-journey-review.md) · 五条用户旅程、问题优先级、复现步骤和跨端验收用例。
- [修 bug Goal Prompt](bugfix-goal-prompt.md)：复现、独立核实、回退检测、交付及已踩过的坑。
- [两仓库质量与文档整理 Goal](code-quality-goal.md)：可复用 Prompt、清理范围与验证记录。
- [CI 测试夹具生命周期](ci-fixture-lifecycle.md)：Host、子进程和临时状态的启动与收尾约定。

`docs/verification/` 放可复跑的验收脚本（`journey-dec04/` 跨端旅程、`pr-61/` 视觉对比），不属于文档正文。

历史验收中的日期、构建号、提交和测试条数均保留原值。跨仓链接指向 GitHub 各自 `main`；本地开发仍采用 `Along/` 与 `along-superagent/` 相邻布局。
