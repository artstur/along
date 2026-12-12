# Along for iPhone

Along for iPhone 在内置工作区提供目标聊天、离线缓存和任务提醒。原生层负责云端配对、凭据保存与授权设备采集。[设备数据来源](../docs/device-data-sources.md)

## 在 iPhone 上运行

从 Build 95 起，在「设置 → Along 服务」输入云端 HTTPS 地址与一次性连接码。云端域名走系统证书信任。固定公网 IPv4 由系统校验证书的 IP SAN，部署见[公网 IPv4 直连](../deploy/README.md#固定公网-ipv4-直连)。已配对的云端连接及同地址换叶继续沿用原绑定。

App 配对后自动协商事件接入，聊天变更经过服务端校验后同步。

1. 从仓库根目录运行 `npm run build`，然后用支持手机系统版本的 Xcode 打开 `ios/AlongHealth.xcodeproj`。在 **Signing & Capabilities** 选自己的 Team，确认 **HealthKit** 已开启；如签名冲突，为新的测试安装使用自己的 Bundle ID。覆盖已有正式安装时不要更换 Bundle ID 或签名身份。
2. 连接并信任 iPhone，按系统提示启用开发者模式，在 Xcode 选择这台手机后点 Run。HealthKit 真实读取需用真机。
3. 配对后从目标的 Apple Health 卡片连接或管理数据，选择类型、预览，并点「导入并允许 Agent 评估」。事件工作区由前后台共用的原生持久队列补传，Host 可达后由 Agent 跟进已有目标。唤醒与锁屏读取受系统限制；解锁或回前台会重试。见[阶段 C](../docs/stage-c-tech-design.md)。

网页界面改动后，从仓库根目录运行 `npm run build`（会同时写入 `dist/` 与 `ios/AlongHealth/Web/`），随后重新构建 App。移动端通过 `along://app/` 自定义协议加载这些内置资源，避免公司网络或 CDN 状态导致启动白屏。

### 一键安装到真机

在本机设置一次设备和签名。用 `xcrun devicectl list devices` 查看 iPhone 的 UDID，用 Xcode 的签名设置核对 Team ID。工程默认 Bundle ID 为 `com.artstur.along`，真机签名使用该 ID 对应的描述文件。这三项由同一仓库的工作树共用。

```sh
git config --local along.iosDevice '<iPhone UDID>'
git config --local along.iosTeam '<Xcode Team ID>'
git config --local along.iosBundleId com.artstur.along
```

连接 iPhone 后，从要安装的检出目录运行 `./tools/install-ios.sh`。脚本生成内置网页资源，签名构建 Release 版，安装到指定真机，再回读并核对 Build 号。相同 Bundle ID 和签名身份的后续安装会覆盖对应 App。不同 Bundle ID 作为独立 App 安装，其本机数据和授权各自独立。Xcode 产物保存在该检出目录的 `ios/build/install/`。启用 APNs 时，Host topic 也使用 `com.artstur.along`。

#### 安装通道

脚本先尝试 Apple 官方通道。查不到设备上的安装状态或安装命令失败时，再切到 usbmux。

1. `xcrun devicectl`：走 CoreDevice。
2. `pymobiledevice3`：直接走 usbmux 的 USB 通道，需要本机有 `uvx`（`brew install uv`）。

有些机器上 CoreDevice 会把已经插上数据线的 iPhone 判成 `unavailable`（`xcrun devicectl list devices` 显示 unavailable、安装报 CoreDevice error 4016 / deviceIsUnavailable），此时第一条通道必然失败，但 usbmux 其实仍然可用，第二条通道能装上。所以看到 `unavailable` 不等于手机没插好，先看 `ioreg -p IOUSB -l | grep -i "USB Serial Number"` 确认线缆与设备枚举，再决定是重插数据线还是直接走回退通道。

设备不可用时，构建会自动从 `platform=iOS,id=<device>` 退回 `generic/platform=iOS`；描述文件里的设备列表仍会校验目标机，不影响签名结果。

#### 升级前先提高 Build 号

升级前提高 `ios/AlongHealth/Info.plist` 的 `CFBundleVersion`。每条通道在调用安装命令前都要确认指定 Bundle ID 未安装，或设备上的 Build 号小于等于构建产物。设备 Build 更高时立即退出。查询失败、响应格式异常或已安装 App 缺少有效 Build 号时，该通道不会安装。usbmux 通过包含系统 App 的应用列表确认首装，整个列表为空时视为无法确认。两条通道都无法确认时，脚本在写入设备前退出。安装完成后仍需回读并核对 Build 号。

用 `node --test test/install-ios.test.mjs` 验证脚本入口。模拟设备应允许首装和同号重装，支持重新查询后切换通道，并在设备版本更高或两条通道都无法确认时退出。失败场景检查安装命令的调用记录。

### 页面滚动

iPhone App 的顶部栏和页面外框固定在屏幕上。目标页与任务详情的长内容在工作区内滚动，聊天继续在消息区滚动，输入框跟随键盘。内置页面使用独立的工作区滚动容器，原生 WebView 关闭外层回弹。任务详情同步刷新时，从该滚动容器恢复同一份结果的阅读位置。普通网页沿用文档滚动。

验收时在短页面的空白处上下拖动，确认顶部栏与页面外框不移动。在长目标页和任务详情滑到末尾，确认内容完整可达且顶部栏固定。打开有多条消息的聊天，确认消息可滚动，点输入框后键盘上方仍可看到输入框。打开一份长任务结果后触发同步，确认阅读位置保留。

## 聊天输入

在「新目标」和已有目标的对话里，点麦克风可在手机上转写。首次使用需允许麦克风和语音识别，识别结果回到输入框供编辑，由你点发送。[语音输入与权限](../docs/stage-b-tech-design.md#2026-12-05-语音输入首版)

已配对的服务支持图片时，输入框旁显示「添加图片」。每次可选一张，支持预览、移除和随文字发送。使用系统选图面板的「拍照」入口时需允许相机访问。[聊天图片与发送回执](../docs/stage-b-tech-design.md#2026-12-05-对话支持上传图片ats-216)

## 设置页

从顶部栏右侧进入设置，管理昵称、数据源及 Along 服务，也可打开「我的记忆」阅读或复制账号的个人记忆文档。[设置页](../docs/user-settings.md#4-设置项)

昵称按已核验的 Host 和 UID 隔离。未配对时先存在本机，配对就绪后同步到账户。离线也可改名或清空，恢复连接后补传。配对身份和凭据保持有效。

服务支持时，可在设置中确认「重置目标和任务」。此操作影响同一账号的所有设备，清空目标、任务和相关对话，清理旧工作区工单并停止提醒。已记住的全局长期偏好会保留。[设置与重置范围](../docs/user-settings.md#7-重置目标和任务)

Apple Health 在原生弹层选择数据类型、预览并导入。有效读数已导入且已允许 Agent 评估时显示「已连接」。读数为空时显示「无可读取记录」，可检查系统授权或「健康」App 里的记录。设置页只为支持 OKX 的活跃目标提供入口，打开时会重新读取原生状态。[数据源状态与回执](../docs/user-settings.md#42-数据源)

在「设置 → 数据源 → 地理位置」点击「连接」。允许使用 App 时访问位置后，回到前台会刷新一次定位。需要系统到访记录时，在同一张卡点「允许后台」，并在 iOS 授权中选择「始终允许」。卡片在收到对应投递回执后显示「已连接」。系统到访和后台送达时机由 iOS 决定。[地理位置接入](../docs/device-data-sources.md#地理位置接入)

服务端沿用既有配对与连接检查：未配对时页面直接给配对表单；已配对且检查通过显示「已连接」；配对成功但检查没通过显示「已配对」并按可观测结果分出原因（凭据失效需重新配对 / 服务暂不可用 / 联系不上 Host），「重试连接」复用现有凭据，不重新配对。同一绑定下的多次状态检查按发起顺序裁决，晚到的旧响应不覆盖较新的结论。配对凭据仍只进 iPhone Keychain。

真机验收覆盖昵称修改及重启读回、数据源授权及失败重试、首次配对及升级后续用。新增入口分别核对位置回执和后台到访，以及「我的记忆」打开、复制和换绑后读回。自动化入口见 `test/app-settings-page.test.mjs`。

## 读取和发送的范围

| 用户选项 | HealthKit 读取 | 导入本机 Along 页面 |
| --- | --- | --- |
| 步数 | 今日步数累计 | `steps` 整数 |
| 健身记录 | 本周 workout，确认情境评估后增加近 28 天汇总 | 本周总量、最近两个完整七日各自记录的分钟数、次数及有记录天数，以及近 28 天的类型与时段分布 |
| 活动消耗 | 今日 `activeEnergyBurned` | `activeEnergyKcal` 整数，单位千卡 |
| 体重 | 最近一次 body mass，确认新版预览后增加最近两个完整七日 | 最近值及两期平均体重。每个有记录的日期取最后一次读数，各日期权重相同 |
| 静息心率 | 近 7 天最近一次 `restingHeartRate` | `restingHeartRate` 整数，单位次/分 |
| 睡眠期间手腕温度 | 近 30 天最近一次 `appleSleepingWristTemperature` | `wristTemperatureC`，绝对温度 °C，保留一位小数 |
| 睡眠 | asleep 阶段，确认情境评估后增加近 7 天汇总，确认新版预览后可对比前后两个七日 | 去重后的分钟数、覆盖天数、各期有记录睡眠日的平均时长、最近一次记录的睡眠结束时间 |

Apple 健康 App 的手腕温度通常展示相对个人基线的偏差；HealthKit 读取的是绝对温度，两者显示口径不同。Apple 睡眠评分没有公开的 HealthKit 读取类型，Along 不会把睡眠时长换算成同名评分；连接页会说明这一限制。

App 只请求所选类型的读取权限。已有导入可从「Apple Health → 管理」重新预览并允许 Agent 评估。开启后，iPhone 通过配对连接发送已授权的汇总事件，包括统计窗口，以及睡眠和健身的白名单上下文。原始 HealthKit 样本和样本 ID 留在手机，配对信息保存在 Keychain。Agent 根据已保存的目标和任务筛选值得跟进的变化。没有可读取记录时页面显示「无可读取记录」，至少一项可读取才可确认导入。HealthKit 的空读数无法区分没有记录和拒绝读取。[发送字段与窗口](../docs/device-data-sources.md#健康事件保留已授权上下文汇总)

本机健康页的「清除本机健康摘要」会清掉页面摘要和 App 保存的健康读取选择，停止 HealthKit 观察并作废在途读取。系统层面的读取权限需在 iOS「设置 → 健康 → App 与服务 → Along」撤销。

同一次只允许一个健康导入在进行中：在原生弹层还没选完时再点一次「连接 Apple Health」，这次会明确收到「已有健康数据导入正在进行」，不会被静默丢掉（网页那边的等待会一直悬着，界面看上去像点了没反应）。

## 健康与签名边界

- HealthKit 对没有匹配记录的统计查询可能返回 `errorNoData`；此时界面显示“无可读取记录”，不会把它当作整个连接失败。
- 当前使用 Xcode 个人团队签名。个人团队的配置文件通常 7 天后到期，届时需重新构建并安装。GitHub 提交和 Pages 更新不会自动更新已安装的 iPhone App；移动端需重新同步内置资源并安装。

## 新协议任务通知

对已配对用户，App 根据同步后的有效任务及期次，预约未来的提醒。系统标识包含绑定作用域、目标、任务，以及可用时的期次 ID。新期次逐期预约，改期或取消由完整任务投影对账。既有周期提醒以关联排程回执与服务端到期事件去重。同步回执不等于通知送达，验收分别核对 iOS pending、delivered 以及点击后的目标、任务与期次。

健康摘要被受理后，iPhone 核对当前绑定、待发事件和回执中的 `completed_reminders`，只撤下匹配目标、任务和期次的提醒。下一期继续保留。旧版重复提醒缺少期次 ID，需等完整同步对账。达标通知点开后定位原期次，未获系统通知权限时可在前台显示完成提示。[健康达标规则](../docs/dynamic-task-design.md#健康数据自动完成与完成通知)

推荐、执行结果和健康达标通知各有独立事件号。已配置远程推送时由 Host 发 APNs，凭据由 Host 保管；设备注册沿用配对连接的原生 HTTPS 信任策略。无远程通道时，已授权的手机在前台同步到仍有效的新结果后可发本机通知。手机把确认过的系统队列摘要回传 Host，用于按实际覆盖去重。离线期间的改期需等连接恢复后同步。

使用隔离身份和测试目标验证一次性提醒：创建任务、退出到主屏、等待通知、点开核对目标与任务，再从测试对话取消。正式工作区只做只读验收，不代发聊天、增测试通知或重配对。

已在 Apple 开发者账户启用 Push Notifications 且签名描述文件允许时，签名构建设置 CODE_SIGN_ENTITLEMENTS=AlongHealth/AlongPush.entitlements 与 ALONG_APNS_ENVIRONMENT=development 或 production，与实际签名环境对应。默认描述文件继续支持本地提醒。原生向 Apple 注册的时机由条件决定，不是每次启动都注册：绑定到用户、通知授权已授予、且构建配置了 APNs 环境（`AlongAPNsEnvironment`）三者都成立时才走注册流程；其中**当前缺设备令牌才向 Apple 重新注册**，已有令牌就把它提交给当前配对的那个 Host——并只向该 Host 传递设备令牌。云端 DNS 和公网 IPv4 均使用 iOS 系统信任评估（`system-pki-v1`）。

Debug 真机验收可用环境变量 ALONG_NOTIFICATION_PROBE_TASK 指定真实测试任务的 ID。将 App 送回主屏，等待到时并点击通知，再用 devicectl 读取 App 数据容器 Library/Caches/AlongNotificationProbe.json。该文件只记录指定任务的匿名哈希、系统回读时间、已送达、点击与定位时间。回到前台读取通知中心也可独立验证送达。验收后通过目标聊天撤销测试任务。

任务详情、实际执行记录和结果深链见[任务详情](../docs/task-detail-layout.md)。期次与三个任务页签见[动态任务](../docs/dynamic-task-design.md)。
