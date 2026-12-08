# 上下文管家 · Context Butler v1.0.0 — 交接文档

- 包 ID：`com.bluefish.context_butler`
- 版本：1.0.0 / ToolPkg API 2.0.0
- 作者：nawu964-dotcom / MIT
- 状态：**已装、已启用、真机 selftest 12 通过 / 0 失败**

## 一、产物路径

| 内容 | 路径 |
| --- | --- |
| 安装包（主） | `/sdcard/Download/BlueFishApps/com.bluefish.context_butler-v1.0.0.toolpkg` |
| 源码目录 | `/sdcard/Download/BlueFishApps/context_butler-repo/context_butler/` |
| 打包脚本 | `/sdcard/Download/BlueFishApps/context_butler-repo/build_toolpkg.py` |
| Node 自测 | `/sdcard/Download/BlueFishApps/context_butler-repo/tools/headless_test.js` |
| 插件数据 | `/sdcard/operit2/identities/identity-1796361732975-02abbcd1/plugin_data/space/com.bluefish.context_butler/context_butler/` |

重建：`cd context_butler-repo && python3 build_toolpkg.py`

## 二、五个功能（默认全关）

1. **上下文瘦身** — 把 N 轮之前的工具输出 / 终端日志 / 超长代码块压成一行摘要。只改送模型的 `preparedHistory`，聊天显示不变。
2. **摘要守卫** — 摘要生成后检查关键词 / 数字 / 文件路径是否丢失，丢了就把原文片段补回摘要。
3. **思维链折叠** — `<think>` 类内容在显示侧折叠成一行标记。
4. **敏感信息打码** — 12 条内置规则（sk- 密钥、password、Bearer token 等）显示侧替换成 `[已打码]`。
5. **角色卡正则导入** — 导入 SillyTavern `regex_scripts`，可增删改、排序、测试、导出。

入口：侧边栏「上下文管家」、工具箱「上下文管家」、命令 `/butler`。

## 三、验证结果

### 已验证

- Node 侧自测：**76 通过 / 0 失败**
- 真机 `/butler selftest`：**12 通过 / 0 失败**
- 安装包与源码**逐字节一致**
- `/butler` 命令已被宿主真实列出（`operit2 plugin commands`）
- 五个开关默认全关（`/butler list` 实测）
- 瘦身实测：2332 → 319 字符（省 2013）；自测样例 6025 → 3292（省 2733）

### 未验证 — 需要你真机点

| 项 | 怎么验 |
| --- | --- |
| 五个开关各自可开可关 | 侧边栏进管理页，逐个拨开关，看是否即时生效 |
| inputTokens 前后对比 | 打开「上下文瘦身」，同一条对话发两次，对比 inputTokens |
| 折叠 / 打码流式即时生效 | 打开开关，让模型输出一段含 `sk-` 的内容，看是否边生成边打码 |
| 按钮是否好点 | 重点点：五个开关、规则新增 / 删除 / 保存、导入、导出 |
| 侧边栏与工具箱入口 | 两处都应出现「上下文管家」 |

### 插件内无法自证的 8 项注册

`registerToolPkg` 在宿主**独立的临时 JS engine** 里执行，插件自己的任何上下文都读不到它的注册结果（实测 `registerCalls=0`，而 `/butler` 确实被宿主列出）。所以 selftest 只把 `lifecycle` 计入通过，其余 8 项标为「未知」并给出核验方法，不伪装成通过：

- `/butler` 在 `operit2 plugin commands` 里 → `command` 已注册（**已实测成立**）
- 侧边栏 / 工具箱出现入口 → `sidebar` / `toolbox` / `ui` 已注册
- 开关打开后 inputTokens 下降 → `promptFinalize` 已注册

## 四、任务书里做不到的（宿主 API 限制）

1. **摘要「带着原文重跑一次」做不到** — ToolPkg 2.0.0 没有任何 summary 重跑接口（无 regenerate / rerun；`Tools.Chat.continue` 只能重发消息）。降级为「把原文关键片段补回摘要」，界面如实提示原因。
2. **折叠后「可点击展开」做不到** — stream transform 的 `replacement` 只能做纯文本替换，钩子拿不到正文，无法插入可交互控件。
3. **打码「前后长度一致」做不到** — `replacement` 只支持 `$0` / `$1` / `$<name>`，没有长度函数。
4. **`kinds` 字面量未坐实** — 类型里是裸 `string[]`，注释只说 markdown / thinking / both。实现按 `markdown` / `thinking` 两个值校验。
5. **`placement` 语义无法用宿主代码核实** — 本机找不到 Worldbook 实现（25 个缓存包无 worldbook，`regex_scripts` / `findRegex` / `placement` 全树 0 命中）。按任务书字面执行：`placement 3` 忽略、`placement 0` 拒绝。

## 五、已知坑（下次改之前先看）

1. **UI 引擎与 main 引擎是两份模块实例**。管理页改配置必须走 `ToolPkg.ipc.call`，不能 `require('../main')`——否则钩子读不到，表现为「开关保存了但功能不生效」。
2. **`application_on_foreground` 每次都读盘**，会把 UI 刚改的开关冲掉。已加 rev 保护：磁盘 rev 低于 IPC 推来的 rev 就丢弃。
3. **`registerToolPkg` 里不能做未 await 的异步写盘**。函数一返回宿主就销毁临时 engine，写盘会被丢弃（实测 `registry.json` 始终不存在）。注册报告已改到 `onAppStart` 里 await 落盘。
4. **重新导入同名同版本包不会重新执行注册**。改完代码要 `plugin disable` → `plugin enable`（或重启）才会生效。
5. **UI 上下文里 `Tools` 是否可用未坐实**。文档只明文证实 `ToolPkg` 可用；管理页读写文件走 `storage.js`（用 `ToolPkg.getSpaceDataDir()` + `Tools.Files`），真机上若开关保存失败，先查这里。

## 六、命令

```
/butler selftest     自检
/butler list         列开关与规则表
/butler mode <slim|summaryGuard|thinkFold|mask|regexImport> [on|off]
/butler aitest       用样例试跑瘦身与守卫，输出前后字符数
```

## 七、发布

**尚未发布。** 按任务书第七条，本轮只做本地构建 / 打包 / 安装，没推 GitHub、没建 Release、没执行任何 market 命令。等你真机检查通过后再定。
