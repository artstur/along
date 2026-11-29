# 设备侧数据采集通用规则

用户于 2026-11-18 明确：沿用 Apple Health 的设备采集方式；OKX 应由 iPhone 获取，再交 Agent 执行，并沉淀为通用规则。主分类 client/data，依赖诊断版 PR32 与并行来源事件桥、Agent source-state/task-trigger。验收为 iPhone 前台实际读取官方只读 API，原目标收到可读取摘要并解锁相关 Agent 工作；重试、断开、撤权、重连与健康原流程均保持正确。

## 架构边界

数据优先在用户授权且实际可达的设备采集。平台负责校验授权、真实读数与规范化，密钥留在采集设备安全存储；Mac Host 校验设备身份、目标、授权版本和摘要协议，保存必要数据及可信来源事实；Agent 通过目标限定的能力读取数据并执行。手机不是任意网络代理，不接收 Agent/JS 指定 URL、HTTP 方法或签名材料。

Apple Health 保留现有 HealthKit 权限、七类摘要和 wire 协议；提取通用持久队列、先落盘再发送、同号重试、回执匹配与撤回隔离。OKX 作为原生 provider 复用该投递模式，不伪装健康事件或聊天。iOS 前台采集/刷新优先；后台运行机会由系统决定，不承诺常驻采集。

## OKX 采集与迁移

凭证仅在 iPhone 原生表单输入并保存至 WhenUnlockedThisDeviceOnly、非同步的 Keychain，按本人/目标/provider/配对/授权grant隔离。只允许固定官方 HTTPS GET time/config/balance/positions/fills-history/bills-archive，禁止重定向和任意域，限制超时/响应大小，校时后 HMAC-SHA256 签名。实际 `perm` 必须恰为 read_only，读取与验证全部成功后才保存连接。

云端 iPhone 只采集 `okx + trading_account_summary`（交易权益、资产数、持仓数）。有界历史采集和 `trading_history` 的处理边界见[历史接入契约](okx-trade-history.md)。手机收到匹配的 publish 回执后才能显示云端已接收。Agent 的按需读取与任务执行分别确认。

OKX 仅经原生设备来源接口 `/sources/device` 接入。设备建立授权后，Host 按目标作用域清理旧 Mac vault 文件。iPhone 在传输已排队摘要前通过服务状态核对当前事件协议与用户。采集事实的 provenance 为 iOS 原生设备报告，不能称 Host 独立向 OKX 验证。

## 云端 OKX 连接修复（Bug#12）

线上在 19:45 为当前设备创建了 OKX 授权，摘要状态仍待接收。隔离复现中，原生 App 默认读取近三个月成交和账单，把 `history` 和摘要放入同一 publish。云端按既有隐私规则拒收这类请求，App 却显示「目标或授权已变化」。

本次修正 iPhone 的连接、刷新及前台恢复。面向云端的默认采集只调用校时、权限、余额、持仓接口，继续要求 OKX 实际权限恰为只读。连接页按实际采集范围调整文案。已落盘的旧明细事件在发送前移出待发队列。如果其中最新一笔仍需同步，则保留原采集时间和摘要，用原授权及新的事件编号和递增序号发送。未确认的摘要事件继续按原编号重试。旧事件内容和编号不得合并复用；云端明细拒收规则不变。

匹配的授权拒绝或过期回执继续停止旧授权；数据拒绝或冲突也停止该次连接，并显示固定的数据拒绝提示。临时网络故障继续保留待发事件。验收覆盖无正式凭证的云端首次连接和刷新、旧队列重启及重试、真实授权失败与普通数据拒绝的文案，以及只读和云端明细拒收回归。

## 原生专用入口

POST `/sources/device`，沿用原配对 TLS/鉴权；仅本地 App 原生代码可调用，通用网页 request 禁止此路径。服务端本人身份只来自配对，client 不能自报 userId/deviceId。固定 action：context/open/publish/disconnect/status；固定 provider 当前仅 okx。

- context：核验 active goal 与 okx 推荐，返回绑定的 userId/deviceId/goalId/provider，不改变连接状态。
- open：携带先在手机持久化的稳定requestId，重试同一requestId取得同一grantId。它立即替换/撤回旧授权，Host journal提交disconnected使旧ready不可读，不是候选保留。新Key失败不恢复旧连接；界面正常只在未连接状态可发起open。旧Mac vault必须由设备gateway作用域接管，禁止后续adopt恢复。
- publish：`{action,provider,goalId,grantId,eventId,sequence,observedAt,permission:'read_only',summary:{tradingEquityUsd,assetCount,positionCount}}`。同 eventId/同内容为 duplicate，冲突拒绝；旧 grant/sequence 返回 stale，不修改新连接。当前目标/推荐/配对仍有效才保存。
- disconnect：`{action,provider,goalId,grantId,eventId,sequence}`。本机先持久撤回、删除凭证、丢弃旧代际摘要，再将稳定撤回事件补传。Host 同所有者可清理已归档目标，旧 grant 的断开不能删除新的连接。
- 回执含匹配 event_id、status accepted/duplicate/stale/rejected；accepted/duplicate确认Host接收，stale/rejected/conflict放入held后移出队首，未知/不匹配回执仍保留原id重试。不得换id复活旧授权。schema 严格白名单，拒绝任何凭据、签名、请求头、UID或任意数据字典。历史协议的 Mac 开发形态可携带严格规范化的私有 history，绑定同 grant/sequence/event 并参与 digest；云端只接收三字段摘要。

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
