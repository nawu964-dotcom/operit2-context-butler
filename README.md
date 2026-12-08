# 上下文管家 · Context Butler

Operit2 的纯 hook 型上下文管理插件。不申请任何系统权限，不改聊天记录、不动存储原文，只在模型侧与显示侧做四件事。

![version](https://img.shields.io/badge/version-1.1.3-blue)
![license](https://img.shields.io/badge/license-MIT-green)
![api](https://img.shields.io/badge/ToolPkg%20API-2.0.0-orange)

---

## 下载

**[⬇ 下载 com.bluefish.context_butler-v1.1.3.toolpkg](https://github.com/nawu964-dotcom/operit2-context-butler/releases/download/v1.1.3/com.bluefish.context_butler-v1.1.3.toolpkg)**

- 大小：40465 字节
- SHA256：`70e9999603e119f324f8c50f373ad8f7ca0a26c02d7257c3697860e6b933a7d0`

装法：下载后把 `.toolpkg` 放进手机存储，在 Operit 的插件页导入即可。

---

## 四个功能

每项独立开关，**默认全关**，你自己按需打开。

### 1. 上下文瘦身

把 N 轮之前的工具输出、终端日志、超长代码块压成一行摘要。只改发给模型的内容，聊天界面显示保持原样。

可调：保留最近几轮、摘要保留多少字符、单块超过多少字符才压、是否压代码块、是否压工具输出。

实测：一次长对话省下 25 万字符。

### 2. 摘要守卫

自动摘要生成后，检查关键决策、数字、文件路径有没有在摘要里丢掉。丢了就把原文关键片段补回摘要。

可调：必保关键词（自己填）、自动保护数字、自动保护路径、丢失时是否补回原文。

### 3. 思维链折叠

把 `<think>` / `<thinking>` 类内容在显示侧折叠成一行标记。不动存储、不动模型历史。

可调：折叠成标记 / 直接隐藏、标记文案。

### 4. 角色卡正则导入

粘贴 SillyTavern 格式的 `regex_scripts`，转换成宿主能用的规则。非法规则整批拒绝并给出逐条错误位置，不会只导一半。

---

## 命令

在聊天框敲：

```
/butler selftest        跑自检
/butler list            看开关状态与统计
/butler mode <功能> [on|off]
/butler aitest          跑演示
```

功能名：`slim` / `summaryGuard` / `thinkFold` / `regexImport`

---

## 入口

侧边栏「上下文管家」与工具箱，两处都能进。管理页可开关功能、调参数、导入规则、跑规则预览、看统计。

---

## 已知限制

这些是宿主能力边界，不是 bug，写在这里免得你以为是插件坏了：

- **摘要无法重跑**。宿主 API 2.0.0 没提供 summary 重跑接口，守卫只能「把原文关键片段补回摘要」，做不到「带着原文重跑一次」。
- **折叠不能点击展开**。`replacement` 只支持纯文本替换，钩子拿不到正文，做不到可交互的折叠块。
- **打码功能已移除**。宿主 `registerMessageStreamTransform` 的 `markdown` 正文路径实测不生效（`thinking` 路径正常），最基础的 Rust regex 单条规则也零效果且无报错。密钥明文在正文里拦不住，留着只会给假安全感，所以整段删了。详见 CHANGELOG v1.1.0。
- **`kinds` 只认 `markdown` / `thinking`**。宿主类型 `MessagePartKind` 还有其他值，但变换通道只对这两种生效。

---

## 开发

```bash
node tools/headless_test.js     # 自测（89 项）
python3 build_toolpkg.py        # 打包
```

打包脚本会硬校验 `manifest.main` 指向的文件存在、包内必需 12 个文件齐全、回读 `testzip` 与 manifest 一致。固定时间戳，同源码出同字节。

### 工程结构

```
context_butler/
  manifest.json
  resources/logo.svg      插件图标（iOS 风格齿轮）
  main.js                 注册钩子、命令、IPC 通道
  shared/
    config.js             钩子读盘层（关键：钩子在独立引擎，内存态不可用）
    model.js              配置模型、FEATURES、差量合并
    slim.js               上下文瘦身
    guard.js              摘要守卫
    stream.js             显示层变换（折叠）
    builtins.js           内置规则生成 + 字段白名单投影
    regex.js              正则校验与预览
    import.js             SillyTavern 正则导入
    storage.js            存档读写
  ui/page.js              管理页
```

---

## 两条踩过的坑（留给后来人）

**1. 钩子运行在独立引擎，内存态一律不可用。**

宿主执行钩子时会重新 `require` 模块，拿到全新实例。任何靠「UI 推内存态给钩子」的设计都是假的。钩子必须自己读盘。日志特征：`stage=require_module module=shared/stream.js`。

**2. 下发规则字段必须严格白名单。**

宿主 Rust 侧严格反序列化，多一个字段就整批拒收，整次消息发送直接 `COMMAND_ERROR`。UI 用的 `name` / `id` / `enabled` 绝不能带下去。

---

## 许可证

MIT © [nawu964-dotcom](https://github.com/nawu964-dotcom)

有建议或遇到问题，欢迎在 [Issues](https://github.com/nawu964-dotcom/operit2-context-butler/issues) 提。
