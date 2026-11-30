# 设备侧数据采集通用规则

用户于 2026-11-18 明确：沿用 Apple Health 的设备采集方式；OKX 应由 iPhone 获取，再交 Agent 执行，并沉淀为通用规则。主分类 client/data，依赖诊断版 PR32 与并行来源事件桥、Agent source-state/task-trigger。验收为 iPhone 前台实际读取官方只读 API，原目标收到可读取摘要并解锁相关 Agent 工作；重试、断开、撤权、重连与健康原流程均保持正确。

## 架构边界

数据优先在用户授权且实际可达的设备采集。平台负责校验授权、真实读数与规范化，密钥留在采集设备安全存储；Along Host 校验设备身份、目标、授权版本和摘要协议，保存必要数据及可信来源事实；Agent 通过目标限定的能力读取数据并执行。手机不是任意网络代理，不接收 Agent/JS 指定 URL、HTTP 方法或签名材料。

Apple Health 保留现有 HealthKit 权限、七类摘要和 wire 协议；提取通用持久队列、先落盘再发送、同号重试、回执匹配与撤回隔离。OKX 作为原生 provider 复用该投递模式，不伪装健康事件或聊天。iOS 前台采集/刷新优先；后台运行机会由系统决定，不承诺常驻采集。

## OKX 采集与迁移

凭证仅在 iPhone 原生表单输入并保存至 WhenUnlockedThisDeviceOnly、非同步的 Keychain，按本人/目标/provider/配对/授权grant隔离。只允许固定官方 HTTPS GET time/config/balance/positions/fills-history/bills-archive，禁止重定向和任意域，限制超时/响应大小，校时后 HMAC-SHA256 签名。实际 `perm` 必须恰为 read_only，读取与验证全部成功后才保存连接。

保留 `okx + trading_account_summary`（交易权益、资产数、持仓数）；新手机还采集有界历史并提供 `trading_history`，保留真实窗口、分页覆盖、币种和缺失数据。Host 对明细生成确定性费用与普通交易分量报告，Agent 按目标解读；不把部分窗口称完整策略收益。见[历史接入契约](okx-trade-history.md)。界面区分本机已读取、Host 已接收、Agent源事实/按需读取结果已记录、Agent实际任务产出。手机收到publish回执只显示Host 已接收，不称Agent已同步或已执行。

OKX 仅经原生设备来源接口 `/sources/device` 接入。设备建立授权后，Host 按目标作用域清理旧 Mac vault 文件。iPhone 在传输已排队摘要前通过服务状态核对当前事件协议与用户。采集事实的 provenance 为 iOS 原生设备报告，不能称 Host 独立向 OKX 验证。

## 云端接收 OKX 明细（Bug#12）

私用云端支持成交、账单复盘。iPhone 继续核验 OKX 只读权限，沿用现有配对及目标授权发送账户摘要和规范化历史。云端将通过校验的历史与摘要一起保存到本人的目标记录，经 `trading_history` 向该目标的 Agent 任务提供复盘报告。iPhone 继续持有 OKX 凭证。

此前多用户 Host 在入口及缓存读路径拒绝 `history`。因为摘要和明细同属一个投递事件，该拒绝会让手机连接停在等待接收，并显示授权变化。服务端修复沿用已有摘要和历史协议，收发均通过现有字段、大小、窗口、配对、目标和授权版本校验。没有历史的摘要仍可单独同步。状态页和来源事件只返回摘要或元数据。断开或撤回会清除 Host 缓存中的明细。旧 Mac 凭证库和来源缓存继续留在原机，云端资料由现役 iPhone 重采。

验收使用合成明细走真实多用户 Host 的设备入口和 Agent 读取回执。测试覆盖合法明细持久化、重启读取、重复事件、跨用户拒绝、权限或字段非法拒绝、撤权清理、摘要兼容和报告准确性。云端升级后，先前失败且已停用的连接可在现有 App 从原目标重新连接。

## 原生专用入口

POST `/sources/device`，沿用原配对 TLS/鉴权；仅本地 App 原生代码可调用，通用网页 request 禁止此路径。服务端本人身份只来自配对，client 不能自报 userId/deviceId。固定 action：context/open/publish/disconnect/status；固定 provider 当前仅 okx。

- context：核验 active goal 与 okx 推荐，返回绑定的 userId/deviceId/goalId/provider，不改变连接状态。
- open：携带先在手机持久化的稳定requestId，重试同一requestId取得同一grantId。它立即替换/撤回旧授权，Host journal提交disconnected使旧ready不可读，不是候选保留。新Key失败不恢复旧连接；界面正常只在未连接状态可发起open。旧Mac vault必须由设备gateway作用域接管，禁止后续adopt恢复。
- publish：`{action,provider,goalId,grantId,eventId,sequence,observedAt,permission:'read_only',summary:{tradingEquityUsd,assetCount,positionCount}}`。同 eventId/同内容为 duplicate，冲突拒绝；旧 grant/sequence 返回 stale，不修改新连接。当前目标/推荐/配对仍有效才保存。
- disconnect：`{action,provider,goalId,grantId,eventId,sequence}`。本机先持久撤回、删除凭证、丢弃旧代际摘要，再将稳定撤回事件补传。Host 同所有者可清理已归档目标，旧 grant 的断开不能删除新的连接。
- 回执含匹配 event_id、status accepted/duplicate/stale/rejected；accepted/duplicate确认Host接收，stale/rejected/conflict放入held后移出队首，未知/不匹配回执仍保留原id重试。不得换id复活旧授权。schema 严格白名单，拒绝任何凭据、签名、请求头、UID或任意数据字典。新版publish可携带严格规范化的私有history，记录绑定同grant/sequence/event并参与digest；旧三字段事件继续有效。

Host gateway 作为并行 source journal 的缓存适配器，不另建 Agent source 状态：先将实际接收的admitted metadata/规范摘要/稳定事件与序号原子落盘，再调用统一recordVerifiedState并保存返回的Host stamp；重启以相同metadata重放对账。只有open立即撤回旧epoch保留prepareAbsent/commitAbsent，native ready不再走旧vault的prepareReady/commitSaved。metadata固定为connectionId=grantId、version=sequence、state、observedAt及ready时的digest；retired的disconnected/revoked重放返回stale属于安全终态，不能恢复旧summary。提供现有 source-event-bridge 要求的 `sourceSnapshot({userId,goalId,stillAuthorized})` 和 `handle(disconnect)` 接口。source generation/revision 由既有 Host journal 管理；手机 grantId/sequence 只负责设备授权与投递排序，两者不得混用。Agent 继续用 /source-events → /source-reads → /source-read-results 及既有 ready/generation/revision/reference 契约。

手机先持久连接requestId/作用域，再请求open；成功验证后存Keychain，再把summary/sequence/事件同文件原子提交。后者失败补偿删除Keychain，中断留下的opening记录不能被当成connected。Host已接收但响应丢失时同id重试。撤回先持久tombstone+撤回事件，再删Keychain；中断在下次前台继续清理，不再采集。Host admitted-cache→recordVerifiedState→stamp任何中断以已保存metadata幂等对账，不能凭内存成功返回。若文件写入失败，仍尝试删除Keychain并明确报断开未完成；若文件与Keychain同时失败，只能在当前进程阻止读取，不能承诺跨重启已撤回或远端已清理。采集时间允许未来最多5分钟，但未来值仍不能被read bridge冒充新鲜；Agent freshness继续按实际observedAt计算。

## 交付证据

先验证 iPhone 自身无凭证 public/time 可达性，再做真实授权。隔离测试覆盖 HMAC、权限拒绝、Keychain隔离、队列重启/重复/冲突、配对变化、撤回与重连竞态、源事实/按需读取/任务恢复。手机覆盖安装保留原目标、任务、提醒与配对；不代发正式测试消息。模拟器、真机联网、真实API授权、Agent实际执行分别记录。

## 连接轮换条件与有界重试记录

可信配对的 `context` 额外返回 `currentGrantId`（未建立作用域为 null）。手机先将该值与稳定 requestId 一起持久化，`open` 必须显式携带 `expectedGrantId:null|64hex`。已记录 requestId 优先返回原 grant，不再轮换；未知 requestId 只有 expectedGrantId 严格等于当前 grant 才能创建新授权，否则拒绝为 stale_authorization。晚到旧 open 不得撤回较新的连接。

Host 的 opens 按实际插入顺序保留最近 2048 项；每次新 grant 清空 events，当前 grant 的 events 同样按插入顺序保留最近 2048 项。达到上限只淘汰最早记录，不永久阻断新连接或正常同步。被淘汰旧 open 以原 expectedGrantId 重试会因授权条件不匹配被拒绝；被淘汰旧事件以原序号重试返回 stale，不能恢复旧状态。验收同时覆盖延迟 open、跨重启、超过 2048 次轮换／事件，以及被淘汰记录重放。

## 健康事件保留已授权上下文汇总

健康数据在前台由原生重新采集，事件通道按实际内容变化去重。HealthSummary已有的睡眠时段、近7天参考和运动活动/时段汇总，过去只进入网页快照，事件协议仅传7个标量。这会使Agent知道睡眠总时长却缺少判断用户“2点前入睡”的观测依据。

本修复在既有schema_version 1的每条health summary增加可选context，旧value/unit/statistic/window不变。仅选中的sleep/workout且已授权contextReview时从原生现成summary提取白名单。sleep保留windowDays、daysWithData、averageThroughAt、latestWindowOpen、averageMinutes、latestNightMinutes、previousNightMinutes、latestSleepStartAt和latestWakeAt；缺值省略。workout保留windowDays、weekStartAt、todayMinutes、todayCount、yesterdayMinutes、latestWorkoutAt和最多40项patterns，每项只有activity、weekday、hour、count、recentCount、averageMinutes、lastObservedAt。原始HK样本、样本ID和任意字典不进入事件。

统计窗口结束与实际醒来分开，最新夜与前一夜有明确字段。标量回退前一夜时，不补造最新夜起止；latestWindowOpen仍描述最新观察窗，不能反推为回退统计窗的状态。缺时段时保持未知。相同标量但时段改变会形成新内容；仅metric_version变化继续静默。授权收窄、配对变化与持久同event_id重试沿原有队列约束。接收方先兼容可选context，再交付原生新包。网页event-envelope镜像与Agent同样严格校验字段、聚合数值上界、类型/producer绑定、观测时刻不晚于采集及睡眠时段所属窗口；既有标量事件继续有效。

验收使用真实HealthModels.swift及HealthEventOutbox源码编译执行，覆盖时段与统计窗区别、白名单/数量上界、旧无context事件、选择收窄和内容去重。修复前回归失败，修复后同命令通过且回退修复再失败；正式手机仅验证自然前台采集与真实事件，不造健康样本或正式消息。

## 地理位置接入

在「设置 → 数据源 → 地理位置」连接已配对的 iPhone。使用期间授权支持前台单次定位，获取经纬度、水平精度、观测时间和时区。「始终允许」后监听 iOS 到访，保存系统提供的到达或离开时间。系统决定到访投递时机。手机记录收到观测时的系统时区。

手机按配对绑定持久化待发队列。原生 `POST /sources/location` 携带 `{event_id, timezone, observation}`，由 Host 以绑定身份转发到 `POST /along-source/api/location-events`。Agent 校验观测字段和时间，按账号与稳定事件号幂等保存。同号同内容可重试，同号不同内容返回冲突。收到匹配的接收回执后卡片显示「已连接」。[Agent 端契约](https://github.com/artstur/along-superagent/blob/main/docs/along/016-source-state.md#paired-iphone-location)

相关工单通过 `along_location_read` 按需读取本账号的最近定位或指定窗口的到访。返回观测时间、精度与可用状态。位置只用于私有上下文，原始坐标禁止发送给公开搜索。位置事件只入库。

验收覆盖模拟观测从 Host 到 Along Agent 的持久写入与按需读回、同号重发和冲突、跨用户和旧配对隔离、旧定位和到访补传，以及 iOS 构建。真实权限、后台唤醒与系统到访延迟需要在 iPhone 上单独验证。
