# CHANGELOG

## v1.2.7

升 API 契约版本 + 顺版本号。

### api_version 2.0.0 → 2.0.1

宿主文档明确要求新建 Operit2 ToolPkg 写 `2.0.1`：

- `SKILL.md:19`　为 Operit2 新建 ToolPkg 显式声明 `"api_version": "2.0.1"`，使用本 Skill 的当前版本类型
- `TOOLPKG_FORMAT_GUIDE.md:32`　Operit2 支持 `2.0.0`、`2.0.1`，当前 SDK 类型对应 `2.0.1`

本次只改 `api_version` 字段，代码逻辑未动。2.0.1 新增的接口（`chat.callStreaming`、`ui.captureFrame`、WebView 返回 Promise 等）本插件未使用，不涉及适配。

### 为什么升版本号

市场提交报 `409 version_conflict: Version 1.2.6 must be greater than existing version 1.2.6`——上一轮 1.2.6 已登记成功，市场要求新版本严格大于已有版本，故升到 1.2.7。

### 验证

- Node 自测：116 通过 / 0 失败
- 真机 selftest：11 通过 / 0 失败
- 包：14 文件 / 46579 字节

## v1.2.6

修复关键词芯片撑爆页面。

### 根因

`guardExtras()` 里关键词芯片的删除按钮写成了：

```js
UI.IconButton({
  name: '移除必保关键词 ' + item,             // ❌ IconButton 不认 name
  icon: UI.Icon({ name: 'Close', size: 16 }), // ❌ icon 只认字符串
  variant: 'tertiary',                        // ❌ 不认
  size: 'extra-small',                        // ❌ 不认
})
```

宿主 `IconButtonProps` 只认 `icon?: string` / `tooltip?` / `content?` / `onClick` / `shape?` / `enabled?`。把 `icon` 传成 UI 节点后，宿主解析该节点时尺寸约束失效，整张卡片被拉成几屏高，页面滑不到底。

同样的错误在规则行的 4 个图标按钮里也存在（上移 / 下移 / 编辑 / 删除），一并修正。

### 改法

- 关键词芯片：去掉内嵌 IconButton，整个芯片改为 `Surface` + `onClick`（点芯片直接移除），`UI.Icon({name:'Close', size:16})` 作为内容而非 icon 参数
- 规则行 4 个按钮：`icon` 改为字符串 `'KeyboardArrowUp'` 等，`name` → `tooltip`，删掉 `variant` / `size`（48dp 触控目标仍由 `modifier: tap` 保证）

## v1.2.5

UI 美化 + 修复按键超出屏幕。只改 UI 层，不动业务逻辑。

### 溢出

根因：宿主 `UI.Row` 不支持 wrap（`RowProps` 无此参数），一行塞多个按钮必然溢出。改用 `UI.FlowRow`（`runSpacing` 控制行距）。

新增 `buttonGroup()` 辅助函数，6 处多按钮行统一走它：折叠模式二选一、规则编辑保存/取消、批量三个按钮、新建/导出、导入/清空、试算。其中「全部启用 / 全部停用 / 再点一次确认删除」最严重，超长文案在窄屏下必然出界。

`slimExtras()` 两处「开关 + 文字」并排，给文字加 `Modifier.weight(1)`，窄屏占剩余宽度而不是被压成竖排。

### 美化

- 卡片圆角 16、块间距 10 → 12、标题与内容间留呼吸
- `card()` 支持副标题，标题 `titleMedium` / 说明 `bodySmall` 层级清晰
- 新增 `sectionTitle()` 分组标题（`titleSmall`）
- 排版重排：功能开关 → 规则 → 诊断与统计，常用项上移

### 提示不跳动

原 `if (toast)` 条件渲染会把下方内容顶下去。改为固定高度 44 的 `Box` 占位，空时渲染空文本、不显底色。3 秒自动消失不变。

### 触控

`tap = ctx.Modifier.defaultMinSize(48, 48)` 保持，面板按钮均符合 Android 48dp。未改动任何胶囊栏尺寸。

## v1.1.3

图标重制为 iOS 设置风格。v1.1.2 的齿轮几何有硬伤：12 个齿、齿高 20、齿宽 13，而齿根圆周间隙仅 2.7——齿比间隙还窄，挤在一起糊成一团；再加上深蓝底与高饱和蓝渐变，与系统图标并列时很突兀。

现改为：8 个短粗齿（齿高 10 / 齿宽 18 / 间隙 10.3）、中性灰渐变底（#CFCFD4 → #8B8B92）、白到淡灰齿轮（#FFFFFF → #D8D8DF）、圆角 29/128（iOS 约 22.4%），加 1.6px 柔和投影与中心孔内阴影。

## v1.1.2

补上插件图标。之前 manifest 没写 `logo` 与 `resources`，安装后在插件列表里只显示占位。现新增 `resources/logo.svg`（齿轮形状，深蓝底 + 蓝类渐变），manifest 声明 `logo: package_logo` 与对应 resources 条目。宿主 `plugin show` 已认到 `Resources: 1`。

## v1.1.1

统计落盘修复。瘦身与摘要守卫的计数此前只累加在模块内存，而钩子每次执行都在新引擎重新 require 模块，函数返回即丢失，导致 `/butler list` 永远显示「0 次，省 0 字符」——功能明明在跑，界面却说没跑。现改为 `await storage.saveData()` 真正写回存档。真机实测：`瘦身：1 次，省 257035 字符`。

- 新增 `stats.lastSlimKind` / `lastSlimTouched` / `lastGuardOutcome` 字段
- 新增 2 条回归：瘦身生效时 `slimRuns` 必须增长、守卫运行时 `guardRuns` 必须增长
- Node 自测 89 通过 / 0 失败

## v1.1.0

移除「敏感信息打码」功能（整段删除，非隐藏）。

真机实测结论：`registerMessageStreamTransform` 的 `thinking` 路径可用（思维链折叠生效），但 `markdown` 正文路径不生效——即使下发 Rust regex 最基础的 `sk-[A-Za-z0-9]{8,}` 单条规则、无捕获组、无断言，也零效果且宿主不报任何错。密钥明文出现在正文里永远拦不住。留着它只会给出「以为在保护、其实没保护」的假安全感，故整段删除。

删除范围：`model.js` 的 FEATURES 项与 3 个配置字段、`builtins.js` 的 12 条 MASK_RULES、`stream.js` 的 mask 分支、`main.js` 的日志/命令/自检、`page.js` 的 maskExtras 与测试按钮、manifest 中英文描述。

功能从五项变为四项。

## v1.0.2

钩子改为自己读盘。

宿主每次执行钩子都会重新 require 模块（日志可见 `stage=require_module module=shared/stream.js`），拿到的是全新实例，模块里的 `_config` / `_state` 永远是初始值。原设计靠 UI 通过 IPC 推送内存态，在钩子里根本读不到，表现为「开关打开了但功能不生效」——`prepare_display` 执行 5 次全部 `success=true`，实际每次只花 5ms 直接返回 null。

新增 `shared/config.js`，三个钩子（瘦身 / 守卫 / 显示变换）在运行时 `await` 读取磁盘存档再取 config。读盘失败返回 null 放行，绝不拦截消息。宿主类型确认钩子支持 Promise。

## v1.0.1

修复「全开后消息发不出去」。

`client.log` 连续报 `COMMAND_ERROR: request failed: Invalid native transform context_butler_display: unknown field 'name', expected one of 'pattern', 'replacement', 'flags', 'kinds', 'trimStrings'`。宿主 Rust 侧严格反序列化，多一个字段就整批拒收，整次发送失败。而只有折叠 / 打码 / 导入会产出规则，所以只有全开才触发。

新增 `toNativeRule()` 白名单投影，下发前只保留宿主认的 5 个字段；`isSendable()` 拦掉空 pattern 与空 kinds。回传 `preparedHistory` 前同样投影 turn 字段。

## v1.0.0

首个版本。四项纯 hook 能力（原为五项）+ 角色卡正则导入，每项独立开关、默认全关。侧边栏与工具箱双入口，管理页，`/butler selftest|list|mode|aitest` 命令。不申请任何系统权限。
