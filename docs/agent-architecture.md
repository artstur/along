# Along 架构与开发入口

## 当前实现与规范

Along 提供 iPhone、Web 和 Host；相邻 `../along-superagent/` 是 Along Agent，负责持久业务状态、派工与校验变更。以下区分源码能力与验收记录，不表示每种部署均已验证。

| 范围 | 当前状态与入口 |
| --- | --- |
| A：业务基座 | 存储、配对、事件队列与版本机制已实现；[阶段 A 设计](stage-a-tech-design.md)与[集成记录](https://github.com/artstur/along-superagent/blob/main/docs/along/005-phase-a-integration.md) |
| B：聊天闭环 | 最小聊天、自动建目标与聊天纠正已实现；[阶段 B 实施与启动](stage-b-tech-design.md) |
| C：健康跟进 | 前后台队列补传摘要。新观测由 Router 逐目标判断，接受后才建立 Worker 工单。定时复查沿用已保存的计划。见[健康派工规则](https://github.com/artstur/along-superagent/blob/main/docs/along/024-proactive-health-and-results.md#router-admission-for-health-observations)、[阶段 C](stage-c-tech-design.md)；需重新安装 App，真机后台机会仍待验收 |
| 地理位置 | iPhone 原生采集前台定位与系统到访，Host 代理投递，Agent 按账号持久化。相关工单可按需读取。见[接入契约](device-data-sources.md#地理位置接入) |
| D：长期记忆 | 支持有作用域的聊天记忆、任务反馈、授权观测及「我的记忆」只读文档。详见[来源与验收](agent-memory-design.md) |
| E：批量作业 | [定时记忆维护](https://github.com/artstur/along-superagent/blob/main/docs/along/008-scheduled-maintenance.md)已接通，可配置 `alongMaintenanceTime`；完整复盘、Skill 自动发布及回退待实现 |
| 运行拓扑 | 本机用 `npm run activate`。云端见[部署入口](../deploy/README.md)。Host 通过桥接凭证代理[事件、同步与目标操作](goal-agent-flow.md)，Along Agent 是目标、任务和对话的持久写端。 |

App 仅连接声明 `eventProtocol: 1` 的服务。离线工作区校验绑定作用域和 HTTPS origin；同一个 UID 在不同服务地址上的草稿、缓存和待发队列按 origin 隔离。同步始终请求当前对话投影，通知按当前绑定与用户登记。

## 文档分工

完整导航见[文档索引](README.md)。

本仓库记录手机、Web 与 Host 的设计及验收；Along Agent 的 `docs/along/` 保存系统规范与服务端实施记录。远端链接沿用实际仓库地址，本地按相邻目录查阅。

- [决策记录](https://github.com/artstur/along-superagent/blob/main/docs/along/000-decisions.md)：已定边界与原因，含记忆更新的 D18。
- [本地 Agent 系统架构](https://github.com/artstur/along-superagent/blob/main/docs/along/001-architecture.md)：目标架构；具体完成范围以上表及实施记录为准。
- [记忆与技能](https://github.com/artstur/along-superagent/blob/main/docs/along/002-memory-and-skills.md)：记忆治理、批处理与 Skill 版本设计。
- [实施与验收](https://github.com/artstur/along-superagent/blob/main/docs/along/003-implementation.md)：阶段范围、验收门槛和迁移边界。
- [业务测试用例](business-test-cases.md)：业务验收标准与执行记录，未执行项不等于已通过。
- [阶段 0 验证](https://github.com/artstur/along-superagent/blob/main/docs/along/004-phase0-validation.md)：前置验证快照，后续接线以上表各阶段记录为准。

## 交互边界

目标与任务校验后自动生效，内容和计划通过聊天改变。用户可在目标对话页确认删除单个目标。明确行动意图才自动建目标；仅描述现象先回应，缺少意图才询问。普通变化只在目标里展示，需要用户回答、近期安排有实质变化或执行受阻时才通知。「忘记这件事」撤回对应记忆，不删除历史聊天，也不能从旧聊天重新激活该记忆；不因此自动取消目标或重排现有任务。

多目标冲突优先遵守用户明确的优先级和硬约束，其余由 Agent 自动协调，无法同时满足硬约束时才询问。数据授权的管理和撤回见[设备采集规则](device-data-sources.md)。

配对后的账号操作由 Host 代理。`POST /profile` 读取或按版本保存昵称。`POST /memory/document` 读取本人当前有效的[个人记忆文档](agent-memory-design.md#读取接口与-app)。`POST /workspace/reset` 重置整个账号的工作区，其他设备在同步后切换版本。`POST /goals/delete` 删除指定目标，并通过原有同步流移除该目标。见[重置目标和任务](user-settings.md#7-重置目标和任务)与[删除目标](goal-agent-flow.md#删除目标)。

## 任务与通知职责

Along Agent 校验提醒计划并生成到期任务或期次。Host 消费 Agent 同步流，按配对作用域投递待发通知。iPhone 根据完整任务投影维护系统提醒，并通过 `POST /notifications/scheduled` 回传系统实际排程。Host 用该回执和到期期次去重；计划、系统待发、实际送达与点开定位分别验收。见[任务期次](dynamic-task-design.md)与[iPhone 通知](../ios/README.md#新协议任务通知)。
