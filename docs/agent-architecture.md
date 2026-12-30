# Along 架构与开发入口

## 当前实现与规范

Along 提供 iPhone、Web 和 Host；相邻 `../along-superagent/` 是 Along Agent，负责持久业务状态、派工与校验变更。以下区分源码能力与验收记录，不表示每种部署均已验证。

| 范围 | 当前状态与入口 |
| --- | --- |
| A：业务基座 | 存储、配对、事件队列与版本机制已实现；[阶段 A 设计](stage-a-tech-design.md)与[集成记录](https://github.com/artstur/along-superagent/blob/main/docs/along/005-phase-a-integration.md) |
| B：聊天闭环 | 聊天、自动建目标、纠正、语音草稿和单图发送已实现。[阶段 B 实施与启动](stage-b-tech-design.md) |
| C：健康跟进 | 前后台队列补传摘要。Agent 直接核对[本期达标证据](dynamic-task-design.md#健康数据自动完成与完成通知)。需要按目标复评时，Router 另行判断是否建立 Worker 工单。定时复查沿用已保存的计划。见[健康派工规则](https://github.com/artstur/along-superagent/blob/main/docs/along/024-proactive-health-and-results.md#router-admission-for-health-observations)、[阶段 C](stage-c-tech-design.md)；需重新安装 App，真机后台机会仍待验收 |
| 地理位置 | iPhone 原生采集前台定位与系统到访，Host 代理投递，Agent 按账号持久化。相关工单可按需读取。见[接入契约](device-data-sources.md#地理位置接入) |
| D：长期记忆 | 支持有作用域的聊天记忆、任务反馈、授权观测及「我的记忆」只读文档。详见[来源与验收](agent-memory-design.md) |
| E：批量作业 | [定时记忆维护](https://github.com/artstur/along-superagent/blob/main/docs/along/008-scheduled-maintenance.md)已接通，可配置 `alongMaintenanceTime`；完整复盘、Skill 自动发布及回退待实现 |
| 运行拓扑 | 本机用 `npm run activate`。云端见[部署入口](../deploy/README.md)。Host 通过桥接凭证代理[事件、同步与目标操作](goal-agent-flow.md)，Along Agent 是目标、任务和对话的持久写端。 |

App 仅连接声明 `eventProtocol: 1` 的服务。离线工作区校验绑定作用域和 HTTPS origin。同一个 UID 在不同服务地址上的草稿、缓存和待发队列按 origin 隔离。同步始终请求当前对话投影，通知按当前绑定与用户登记。聊天恢复与结果已读使用原请求和结果发布的身份。[原请求恢复与结果已读](goal-agent-flow.md#原请求恢复与结果已读)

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

目标与任务校验后自动生效，内容和计划通过聊天改变。用户可在目标对话页确认删除单个目标。明确行动意图才自动建目标；仅描述现象先回应，缺少意图才询问。普通进度留在目标里。需要用户回答、近期安排有实质变化或执行受阻时可主动告知。到时提醒、推荐、任务结果和健康达标按[任务与通知职责](#任务与通知职责)处理。「忘记这件事」撤回对应记忆，不删除历史聊天，也不能从旧聊天重新激活该记忆；不因此自动取消目标或重排现有任务。

多目标冲突优先遵守用户明确的优先级和硬约束，其余由 Agent 自动协调，无法同时满足硬约束时才询问。数据授权的管理和撤回见[设备采集规则](device-data-sources.md)。

配对后的账号操作由 Host 代理。重置工作区和删除目标在转发前复查配对，Along Agent 也要核对当前登记设备。验收时用换绑前的请求确认目标和版本未变。重置成功回执必须匹配请求号、下一版本和正整数同步序号，否则 Host 保留原通知队列。`POST /profile` 读取或按版本保存昵称。`POST /memory/document` 读取本人当前有效的[个人记忆文档](agent-memory-design.md#读取接口与-app)。`POST /workspace/reset` 重置整个账号的工作区，其他设备在同步后切换版本。`POST /goals/delete` 删除指定目标，并通过原有同步流移除该目标。见[重置目标和任务](user-settings.md#7-重置目标和任务)与[删除目标](goal-agent-flow.md#删除目标)。

## 任务与通知职责

一次性提醒只触发一次。周期计划沿用用户已有的持续委托。Along Agent 校验计划并生成到期事件 `reminder_due`。复查以持久事件和工单为准，缺少新摘要时可以等待或询问。[任务期次](dynamic-task-design.md)

1. iPhone 根据完整任务投影预约系统提醒，通过 `POST /notifications/scheduled` 回传实际排程。Host 在回执覆盖目标、任务和到期期次时抑制远程副本。手机离线时本地仍按已预约的时刻提醒，重连后按当前安排对账。
2. Agent 在同步项的 `payload.notification` 中标记推荐（`recommendation_ready`）、执行结果（`task_result`）或健康达标（`task_completed`）。各类通知按 `event_id` 去重，达标通知的 `revision` 取自 `occurrence_id` 对应的期次。归属取该同步项的用户、`goalId` 及可选 `taskId`。普通进度和 keep 保持安静。
3. iPhone 经配对连接向 `POST /notifications/device` 登记 APNs 设备令牌、环境和通知作用域。撤权、排程回执和通知点开均校验绑定作用域。Host 独立消费 Agent 的同步流，已配置 APNs 时可在 App 挂起期间投递。
4. Host 保存逐事件的待发记录。APNs 投递失败或远程能力不可用时，前台同步可将有效的推荐、执行结果和[达标通知](goal-agent-flow.md#健康事件回执与达标通知)交给支持相应类型的 iPhone。Host 交接后停止远程重试，原生处理后回传回执。提醒的远程重试和结果交接均受十分钟有效期约束。

Host 用 `ALONG_APNS_KEY_FILE` 读取 Along 专属的 P-256 `.p8` 私钥（权限 `0600`），用 `ALONG_APNS_KEY_ID` 和 `ALONG_APNS_TEAM_ID` 签发凭证。APNs topic 为 `com.artstur.along`，通知正文只提示用户打开 Along。云端配置与 App 签名分别见[部署手册](../deploy/README.md#构建与启动)和[iPhone 通知](../ios/README.md#新协议任务通知)。

验收覆盖重复同步、改期和取消、授权与配对切换、服务重启、失败重试、实际复查和跨日续排。分别核对 iOS 预约、APNs 接受、设备实际展示及点开定位，远程送达另在 App 挂起时验证。

### 通知中断后的恢复

- **网页前台**。没有原生通知桥时，健康达标提示随同步页和游标一起保存。若确认请求失败或下一页中断，重开后先补确认、拉完后续页，再按最新目标、任务、期次和十分钟时效复核。有效的同一事件只提示一次。删除目标、重置工作区或达标证据失效后不再提示。网页不代替 iPhone 确认原生补投。
- **Host 后台**。用户和序号校验通过后，单条通知的任务列表或附加期次结构异常时，跳过无法核实的通知，继续处理同页后续记录。重启后从已保存的游标继续。后台派发与手机同步先按各自的起始游标和工作区边界校验整页，再应用重置或删除。用户不符、序号重复或倒退、分页游标与末条序号不符时拒绝整页，保留原有通知队列、排程和游标。

验收时分别模拟网页确认失败后重开、后续快照撤销达标，以及 Host 同页先收到异常快照再收到有效通知。核对提示次数、实际交给推送提供方的事件号和重启后的游标。
