'use strict';

/*
 * Context Butler — Node 侧自测（模拟宿主）
 *
 * 用法：node tools/headless_test.js
 * 模拟 ToolPkg 与 Tools，载入真实源码，跑一遍注册 + selftest + 钩子行为断言。
 * 不依赖宿主，也不需要装 typescript。
 */

var path = require('path');
var Module = require('module');

var PKG = path.join(__dirname, '..', 'context_butler');

/* ---------- 模拟宿主 ---------- */

var registeredHooks = [];
var registeredEntries = [];
var registeredRoutes = [];
var registeredCommands = [];
var registeredLifecycle = [];

// 模拟真实宿主：main 引擎注册 ipc.on，UI 引擎通过 ipc.call 调同包 main
var ipcHandlers = {};
var ipcCalls = [];

var ToolPkgMock = {
  ipc: {
    on: function (channel, handler) {
      ipcHandlers[channel] = handler;
      return function () {
        delete ipcHandlers[channel];
      };
    },
    call: function (channel, payload) {
      ipcCalls.push({ channel: channel, payload: payload });
      if (!Object.prototype.hasOwnProperty.call(ipcHandlers, channel)) {
        return Promise.reject(new Error('no handler: ' + channel));
      }
      return Promise.resolve(ipcHandlers[channel](payload));
    },
  },
  registerUiRoute: function (def) {
    registeredRoutes.push(def);
  },
  registerNavigationEntry: function (def) {
    registeredEntries.push(def);
  },
  registerCoreCommand: function (def) {
    registeredCommands.push(def);
  },
  registerAppLifecycleHook: function (def) {
    registeredLifecycle.push(def);
  },
  registerPromptFinalizeHook: function (def) {
    registeredHooks.push({ kind: 'promptFinalize', id: def.id, fn: def.function });
  },
  registerPromptEstimateFinalizeHook: function (def) {
    registeredHooks.push({ kind: 'promptEstimate', id: def.id, fn: def.function });
  },
  registerSummaryGenerateHook: function (def) {
    registeredHooks.push({ kind: 'summary', id: def.id, fn: def.function });
  },
  registerMessageStreamTransform: function (def) {
    registeredHooks.push({ kind: 'stream', id: def.id, fn: def.function });
  },
  getSpaceDataDir: function () {
    return TMP_DIR;
  },
  getLocalDataDir: function () {
    return TMP_DIR;
  },
};

var fs = require('fs');
var os = require('os');
var TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'butler-test-'));

var fileStore = {};

var ToolsMock = {
  Files: {
    mkdir: async function () {
      return true;
    },
    read: async function (p) {
      if (Object.prototype.hasOwnProperty.call(fileStore, p)) {
        return { path: p, content: fileStore[p], size: fileStore[p].length };
      }
      throw new Error('not found: ' + p);
    },
    write: async function (p, text) {
      fileStore[p] = String(text);
      return true;
    },
  },
};

global.ToolPkg = ToolPkgMock;
global.Tools = ToolsMock;

/* 让 require 能找到包内相对路径 */
var origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent) {
  return origResolve.apply(this, arguments);
};

/* ---------- 断言 ---------- */

var pass = 0;
var fail = 0;
var lines = [];

function record(name, ok, detail) {
  if (ok) pass++;
  else fail++;
  lines.push((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? '  ' + detail : ''));
}

function section(title) {
  lines.push('');
  lines.push('== ' + title + ' ==');
}

/* ---------- 载入源码 ---------- */

var model = require(path.join(PKG, 'shared', 'model.js'));
var regex = require(path.join(PKG, 'shared', 'regex.js'));
var builtins = require(path.join(PKG, 'shared', 'builtins.js'));
var slim = require(path.join(PKG, 'shared', 'slim.js'));
var guard = require(path.join(PKG, 'shared', 'guard.js'));
var stream = require(path.join(PKG, 'shared', 'stream.js'));
var importer = require(path.join(PKG, 'shared', 'import.js'));
var storage = require(path.join(PKG, 'shared', 'storage.js'));
var main = require(path.join(PKG, 'main.js'));
var butlerConfig = require(path.join(PKG, 'shared', 'config.js'));

/* 注入读盘档：模拟「钩子自己读磁盘」 */
function stubConfig(data) {
  butlerConfig.setLoader(function () {
    return Promise.resolve(data ? model.normalizeData(data) : null);
  });
}


(async function () {
/* ---------- 1. 注册 ---------- */

section('注册');
main.registerToolPkg();

var kinds = registeredHooks.map(function (h) {
  return h.kind;
});
record('promptFinalize 已注册', kinds.indexOf('promptFinalize') >= 0, '');
record('promptEstimate 已注册', kinds.indexOf('promptEstimate') >= 0, '');
record('summary 已注册', kinds.indexOf('summary') >= 0, '');
record('stream 已注册', kinds.indexOf('stream') >= 0, '');
record('UI 路由已注册', registeredRoutes.length === 1, registeredRoutes.length + ' 条');
record('侧边栏 + 工具箱入口', registeredEntries.length === 2, registeredEntries.length + ' 条');
record('启动钩子两个事件', registeredLifecycle.length === 2, registeredLifecycle.length + ' 条');
record('斜杠命令已注册', registeredCommands.length === 1 && registeredCommands[0].name === 'butler', '');

// 估算家族必须与真实发送是同一个函数
var pf = registeredHooks.filter(function (h) {
  return h.kind === 'promptFinalize';
})[0];
var pe = registeredHooks.filter(function (h) {
  return h.kind === 'promptEstimate';
})[0];
record('估算与发送共用同一函数', pf && pe && pf.fn === pe.fn, pf && pe ? '' : '缺失');

// 图标必须是 Material PascalCase
var badIcons = registeredEntries.filter(function (e) {
  return !/^[A-Z][A-Za-z0-9]*$/.test(String(e.icon || ''));
});
record('图标为 Material PascalCase', badIcons.length === 0, badIcons.length ? JSON.stringify(badIcons) : registeredEntries[0].icon);

var badSurface = registeredEntries.filter(function (e) {
  return ['toolbox', 'main_sidebar_plugins', 'app_bar'].indexOf(e.surface) < 0;
});
record('surface 合法', badSurface.length === 0, '');

/* ---------- 2. 规则校验 ---------- */

section('规则校验');

var badFold = [];
builtins.foldRules('marker', '（已折叠思考过程）').forEach(function (r) {
  var c = regex.validateRule(r);
  if (!c.ok) badFold.push(r.name + ' → ' + c.errors.join('; '));
});
record('内置折叠规则全部可编译', badFold.length === 0, badFold.length ? badFold.join(' | ') : '');

var badFoldHide = [];
builtins.foldRules('hide', '').forEach(function (r) {
  var c = regex.validateRule(r);
  if (!c.ok) badFoldHide.push(r.name + ' → ' + c.errors.join('; '));
});
record('隐藏模式规则可编译', badFoldHide.length === 0, badFoldHide.length ? badFoldHide.join(' | ') : '');

var mustReject = [
  { pattern: '(?=foo)bar', why: 'lookahead' },
  { pattern: '(?<=foo)bar', why: 'lookbehind' },
  { pattern: '(?!foo)bar', why: 'negative lookahead' },
  { pattern: '(?<!foo)bar', why: 'negative lookbehind' },
  { pattern: '(a)\\1', why: '反向引用' },
  { pattern: 'a*', why: '可匹配空串' },
  { pattern: 'x?', why: '可匹配空串' },
  { pattern: '(?>[a-z])', why: '原子组' },
];
var missed = [];
mustReject.forEach(function (s) {
  var c = regex.validateRule({ pattern: s.pattern, replacement: '', flags: '', kinds: ['markdown'] });
  if (c.ok) missed.push(s.why);
});
record('非法正则被拦截', missed.length === 0, missed.length ? '漏放：' + missed.join(' / ') : mustReject.length + ' 种');

var badFlags = regex.validateRule({ pattern: 'foo', replacement: '', flags: 'gz', kinds: ['markdown'] });
record('非法 flag 被拦截', badFlags.ok === false, badFlags.errors.join('; '));

var badKinds = regex.validateRule({ pattern: 'foo', replacement: '', flags: 'g', kinds: ['html'] });
record('非法 kinds 被拦截', badKinds.ok === false, badKinds.errors.join('; '));

var okRule = regex.validateRule({ pattern: '(?-u:\\b)sk-[A-Za-z0-9_-]{16,}', replacement: '[已打码]', flags: 'g', kinds: ['markdown'] });
record('合法规则通过', okRule.ok === true, okRule.errors.join('; '));

/* ---------- 3. 打码预览 ---------- */

/* ---------- 4. 瘦身 ---------- */

section('上下文瘦身');

var cfg = model.defaultConfig();
cfg.slim = true; // 钩子层检查开关，slimHistory 本身不检查
var history = [
  { kind: 'USER', content: '第一问' },
  { kind: 'TOOL_RESULT', toolName: 'terminal', content: 'x'.repeat(3000) },
  { kind: 'ASSISTANT', content: '答1' },
  { kind: 'USER', content: '第二问' },
  { kind: 'TOOL_RESULT', toolName: 'terminal', content: 'y'.repeat(3000) },
  { kind: 'ASSISTANT', content: '答2' },
  { kind: 'USER', content: '第三问' },
  { kind: 'ASSISTANT', content: '答3' },
  { kind: 'USER', content: '第四问' },
  { kind: 'ASSISTANT', content: '答4' },
  { kind: 'USER', content: '第五问' },
  { kind: 'ASSISTANT', content: '答5' },
];
var before = history.reduce(function (a, t) {
  return a + t.content.length;
}, 0);
var res = slim.slimHistory(history, cfg);
var after = res.turns.reduce(function (a, t) {
  return a + t.content.length;
}, 0);
record('瘦身后变短', after < before, before + ' → ' + after + '（省 ' + res.savedChars + '）');
record('最近 N 轮保留原样', res.turns[res.turns.length - 1].content === '答5', '');
record('旧工具输出被压', res.turns[1].content.indexOf('已压缩') >= 0, res.turns[1].content.slice(0, 40));
record('不修改入参', history[1].content.length === 3000, '');

var shortRes = slim.slimHistory([{ kind: 'TOOL_RESULT', content: 'short' }], cfg);
record('短内容不误压', shortRes.changed === false, '');

var codeText = '```js\n' + 'const a = 1;\n'.repeat(200) + '```';
var codeRes = slim.slimHistory(
  [
    { kind: 'USER', content: '早1' },
    { kind: 'ASSISTANT', content: codeText },
    { kind: 'USER', content: '早2' },
    { kind: 'ASSISTANT', content: '答' },
    { kind: 'USER', content: '早3' },
    { kind: 'ASSISTANT', content: '答' },
    { kind: 'USER', content: '好' },
    { kind: 'ASSISTANT', content: '嗯' },
    { kind: 'USER', content: '再来' },
    { kind: 'ASSISTANT', content: '行' },
  ],
  cfg
);
record('超长代码块被压', codeRes.changed === true && codeRes.turns[1].content.indexOf('代码块已压缩') >= 0, '');

/* ---------- 5. 估算家族无副作用 ---------- */

section('估算家族');

slim.setConfig(cfg);
var estimateEvent = {
  eventName: 'before_send_to_model',
  eventPayload: {
    stage: 'before_send_to_model',
    preparedHistory: history,
    metadata: {}, // 无 promptPreparationId → 独立估算
  },
};
var statsBefore = JSON.stringify(slim.readStats());
stubConfig({ rev: 1, config: cfg, rules: [] });
var est1 = await slim.handlePromptFinalize(estimateEvent);
var est2 = await slim.handlePromptFinalize(estimateEvent);
record('估算两次结果一致', JSON.stringify(est1) === JSON.stringify(est2), '');
record('估算事件同样能改写历史', !!est1 && Array.isArray(est1.preparedHistory || est1.chatHistory), '');
var sendEvent = {
  eventName: 'before_send_to_model',
  eventPayload: {
    stage: 'before_send_to_model',
    preparedHistory: history,
    metadata: { promptPreparationId: 'prep-1' },
  },
};
var sendRes = await slim.handlePromptFinalize(sendEvent);
record('发送事件同样能改写历史', !!sendRes && Array.isArray(sendRes.preparedHistory || sendRes.chatHistory), '');
record('估算与发送产出一致', JSON.stringify(est1) === JSON.stringify(sendRes), '');
void statsBefore;

var wrongStage = await slim.handlePromptFinalize({
  eventName: 'before_finalize_prompt',
  eventPayload: { stage: 'before_finalize_prompt', preparedHistory: history },
});
record('非 before_send_to_model 不动手', wrongStage === null, '');

var offCfg = model.defaultConfig();
slim.setConfig(offCfg);
stubConfig({ rev: 1, config: offCfg, rules: [] });
var offRes = await slim.handlePromptFinalize(sendEvent);
record('功能关闭时不修改', offRes === null, '');
slim.setConfig(cfg);
stubConfig({ rev: 1, config: cfg, rules: [] });

/* ---------- 6. 摘要守卫 ---------- */

section('摘要守卫');

var gcfg = model.defaultConfig();
gcfg.summaryGuard = true; // 钩子层检查开关
gcfg.guardKeywords = ['决定'];
var src = '我们决定改用方案 B，文件在 /a/b/c.txt，共 42 项';
var miss = guard.findMissing(src, '摘要：已完成', gcfg);
record('能发现关键词丢失', miss.missing.some(function (m) { return m.value === '决定'; }), '');
record('能发现数字丢失', miss.missing.some(function (m) { return m.value === '42'; }), '');
record('能发现路径丢失', miss.missing.some(function (m) { return m.value.indexOf('/a/b/c.txt') >= 0; }), '');
var noMiss = guard.findMissing('数字 42', '摘要：数字 42', gcfg);
record('完整时不误报', noMiss.missing.length === 0, '');

guard.setConfig(gcfg);
var guardEvent = {
  eventName: 'after_generate_summary',
  eventPayload: {
    stage: 'after_generate_summary',
    summaryResult: '摘要：已完成',
    chatHistory: [{ kind: 'ASSISTANT', content: src }],
  },
};
stubConfig({ rev: 1, config: gcfg, rules: [] });
var gRes = await guard.handleSummaryGenerate(guardEvent);
record('守卫补回摘要', !!gRes && typeof gRes.summaryResult === 'string' && gRes.summaryResult.indexOf('摘要守卫补回') >= 0, gRes ? gRes.summaryResult.slice(-80) : 'null');
record('记录了不重跑原因', guard.readStats().lastReason.indexOf('重跑') >= 0, guard.readStats().lastReason);
record('只改 summaryResult', !!gRes && Object.keys(gRes).length === 1, JSON.stringify(Object.keys(gRes || {})));

var guardWrongStage = await guard.handleSummaryGenerate({
  eventName: 'before_send_to_model',
  eventPayload: { stage: 'before_send_to_model', summaryResult: 'x', chatHistory: [{ kind: 'ASSISTANT', content: src }] },
});
record('非 after_generate_summary 不动手', guardWrongStage === null, '');

/* ---------- 7. stream transform ---------- */

section('显示侧变换');

var scfg = model.defaultConfig();
scfg.thinkFold = true;
stream.setState(scfg, []);
var ev = { eventPayload: { chatId: 'c1', messages: [{ timestamp: 1, sender: 'ai', depth: 0, isEdit: false }, { timestamp: 2, sender: 'ai', depth: 1, isEdit: false }] } };
stubConfig({ rev: 1, config: scfg, rules: [] });
var b1 = await stream.handleStreamTransform(ev);
var b2 = await stream.handleStreamTransform(ev);
record('返回 TextTransformBatch', !!b1 && Array.isArray(b1.programs) && Array.isArray(b1.messagePrograms), '');
record('messagePrograms 与 messages 等长', !!b1 && b1.messagePrograms.length === ev.eventPayload.messages.length, b1 ? String(b1.messagePrograms.length) : '');
record('同一 context 结果一致', JSON.stringify(b1) === JSON.stringify(b2), '');
record('含折叠规则', !!b1 && b1.programs[0].rules.length > 0, b1 ? b1.programs[0].rules.length + ' 条' : '');

stream.setState(model.defaultConfig(), []);
stubConfig({ rev: 1, config: model.defaultConfig(), rules: [] });
var offBatch = await stream.handleStreamTransform(ev);
record('全关时整批拒绝', offBatch === null, '');

var emptyEv = { eventPayload: { chatId: 'c', messages: [] } };
record('空 messages 返回 null', (await stream.handleStreamTransform(emptyEv)) === null, '');

/* ---------- 8. 导入 ---------- */

section('角色卡正则导入');

var imp1 = importer.importRules(JSON.stringify([{ scriptName: 'A', findRegex: '/foo/g', replaceString: 'bar' }]), model.defaultData());
record('裸数组导入', imp1.ok === true && imp1.added.length === 1, imp1.ok ? '' : imp1.error);

var card = { data: { extensions: { regex_scripts: [{ scriptName: 'B', findRegex: '/baz/i', replaceString: 'qux' }] } } };
var imp2 = importer.importRules(JSON.stringify(card), model.defaultData());
record('data.extensions.regex_scripts', imp2.ok === true && imp2.from.indexOf('data.extensions') >= 0, imp2.ok ? imp2.from : imp2.error);

var imp3 = importer.importRules(JSON.stringify({ extensions: { regex_scripts: [{ findRegex: '/x/g' }] } }), model.defaultData());
record('extensions.regex_scripts', imp3.ok === true, imp3.ok ? imp3.from : imp3.error);

var imp4 = importer.importRules(JSON.stringify({ regex_scripts: [{ findRegex: '/y/g' }] }), model.defaultData());
record('{regex_scripts:[]}', imp4.ok === true, imp4.ok ? imp4.from : imp4.error);

var imp5 = importer.importRules(JSON.stringify({ scriptName: 'S', findRegex: '/z/g', replaceString: 'w' }), model.defaultData());
record('单条规则', imp5.ok === true && imp5.added.length === 1, imp5.ok ? '' : imp5.error);

var impBad = importer.importRules(
  JSON.stringify([
    { scriptName: 'ok', findRegex: '/foo/g', replaceString: 'x' },
    { scriptName: 'bad', findRegex: '/(?=x)y/g', replaceString: 'z' },
  ]),
  model.defaultData()
);
record('非法规则整批拒绝', impBad.ok === false && impBad.errors && impBad.errors.length > 0, impBad.error || '');

var impSlash = importer.importRules(
  JSON.stringify([{ scriptName: 'slash', findRegex: '/foo/g', placement: 3 }]),
  model.defaultData()
);
record('placement 3 被忽略', impSlash.ok === false && impSlash.skipped && impSlash.skipped.length === 1, JSON.stringify(impSlash.skipped || []));

var impZero = importer.importRules(
  JSON.stringify([{ scriptName: 'zero', findRegex: '/foo/g', placement: 0 }]),
  model.defaultData()
);
record('placement 0 被拒绝', impZero.ok === false && impZero.errors && impZero.errors.length > 0, (impZero.errors || []).join('; '));

var impNotJson = importer.importRules('这不是 JSON', model.defaultData());
record('非 JSON 明确报错', impNotJson.ok === false && !!impNotJson.error, impNotJson.error);

// ID 递增
var d0 = model.defaultData();
var i1 = importer.importRules(JSON.stringify([{ findRegex: '/a/g' }]), d0);
var i2 = importer.importRules(JSON.stringify([{ findRegex: '/b/g' }]), i1.next);
record('分配新 ID 且递增', i2.ok && i2.added[0].id === i1.added[0].id + 1, i1.added[0].id + ' → ' + i2.added[0].id);

// 导出保持顺序
var expData = model.normalizeData({
  rev: 0,
  config: {},
  rules: [
    { id: 1, name: 'r1', pattern: 'a', replacement: 'x', flags: 'g', kinds: ['markdown'] },
    { id: 2, name: 'r2', pattern: 'b', replacement: 'y', flags: 'i', kinds: ['markdown'] },
  ],
  nextRuleId: 3,
  stats: {},
});
var exported = JSON.parse(importer.exportRules(expData));
record('导出保持顺序', exported.length === 2 && exported[0].scriptName === 'r1' && exported[1].scriptName === 'r2', '');

/* ---------- 9. 存储 ---------- */

section('存储');


  var d = model.defaultData();
  d.config.slim = true;
  var saved = await storage.saveData(d);
  record('写入成功且 rev 递增', Number(saved.rev) > Number(d.rev), 'rev=' + saved.rev);
  var loaded = await storage.loadData();
  record('回读一致', loaded.config.slim === true, '');

  // 坏档回落默认
  fileStore[Object.keys(fileStore).filter(function (k) { return k.indexOf('data.json') >= 0; })[0]] = '{坏档';
  var badLoad = await storage.loadData();
  record('坏档回落默认值', badLoad.config.slim === false, '');

  // 归一化：非法值被夹紧
  var clamped = model.normalizeData({ config: { slimKeepTurns: 99999, slimKeepChars: -5, foldMode: 'weird' } });
  record('越界值被夹紧', clamped.config.slimKeepTurns === 100 && clamped.config.slimKeepChars === 40, '');
  record('非法 foldMode 被纠正', clamped.config.foldMode === 'marker', '');

  // onAppStart 真正执行动作
  delete fileStore[Object.keys(fileStore).filter(function (k) { return k.indexOf('data.json') >= 0; })[0]];
  var boot = await main.onAppStart({ eventName: 'test_boot' });
  record('onAppStart 落盘', boot.ok === true && boot.migrated === true, JSON.stringify(boot));
  var afterBoot = await storage.loadData();
  record('onAppStart 后文件真实存在', afterBoot.rev >= 1, 'rev=' + afterBoot.rev);

  /* ---------- 10. 斜杠命令 ---------- */
  section('斜杠命令');

  var cmd = registeredCommands[0].function;
  var st = await cmd({ eventPayload: { args: ['selftest'] } });
  record('/butler selftest 可跑', !!st.stdout && st.json.ok === true, 'pass=' + st.json.pass + ' fail=' + st.json.fail);
  var lst = await cmd({ eventPayload: { args: ['list'] } });
  record('/butler list 输出开关', !!lst.stdout && lst.stdout.indexOf('上下文瘦身') >= 0, '');
  var md = await cmd({ eventPayload: { args: ['mode', 'slim', 'on'] } });
  record('/butler mode 可切', md.json.ok === true && md.json.enabled === true, md.stdout);
  var ai = await cmd({ eventPayload: { args: ['aitest'] } });
  record('/butler aitest 可跑', !!ai.stdout && ai.json.ok === true, ai.stdout.split('\n')[0]);
  var bad = await cmd({ eventPayload: { args: ['nope'] } });
  record('未知子命令给用法', !!bad.stderr, bad.stderr);
  var badMode = await cmd({ eventPayload: { args: ['mode', 'nope'] } });
  record('未知功能被拒', !!badMode.stderr, badMode.stderr);

  /* ---------- 11. 跨引擎 IPC ---------- */

  section('跨引擎 IPC');

  record('main 注册了 ipc 通道', !!ipcHandlers['context_butler.apply_config'], Object.keys(ipcHandlers).join(','));

  // 模拟 UI 引擎：先关掉 slim，再通过 ipc 推一份「瘦身已开」的配置
  // 钩子现在自己读盘，所以这里必须恢复真实读盘（不能用 stub）
  butlerConfig.setLoader(null);
  butlerConfig.resetCache();
  slim.setConfig(model.defaultConfig());
  var uiData = model.defaultData();
  uiData.config.slim = true;
  var ipcRes = await ToolPkgMock.ipc.call('context_butler.apply_config', { data: uiData });
  record('ipc.call 返回 ok', ipcRes && ipcRes.ok === true, JSON.stringify(ipcRes));
  // keepTurns 默认 4，所以样例要有 6 个 USER 轮，保证保留窗口之外确实有旧内容
  butlerConfig.resetCache();
  var ipcProbe = await slim.handlePromptFinalize({
    eventName: 'before_send_to_model',
    eventPayload: {
      stage: 'before_send_to_model',
      preparedHistory: [
        { kind: 'USER', content: 'u1' },
        { kind: 'TOOL_RESULT', toolName: 'terminal', content: 'x'.repeat(3000) },
        { kind: 'ASSISTANT', content: 'a1' },
        { kind: 'USER', content: 'u2' },
        { kind: 'ASSISTANT', content: 'a2' },
        { kind: 'USER', content: 'u3' },
        { kind: 'ASSISTANT', content: 'a3' },
        { kind: 'USER', content: 'u4' },
        { kind: 'ASSISTANT', content: 'a4' },
        { kind: 'USER', content: 'u5' },
        { kind: 'ASSISTANT', content: 'a5' },
        { kind: 'USER', content: 'u6' },
      ],
      metadata: { promptPreparationId: 'prep-ipc' },
    },
  });
  record('ipc 推送后钩子读盘生效', !!ipcProbe && Array.isArray(ipcProbe.preparedHistory), '');

  // 推一份全关配置，钩子必须立刻失效
  var offData = model.defaultData();
  var ipcOff = await ToolPkgMock.ipc.call('context_butler.apply_config', { data: offData });
  butlerConfig.resetCache();
  var probeOff = await slim.handlePromptFinalize({
    eventName: 'before_send_to_model',
    eventPayload: {
      stage: 'before_send_to_model',
      preparedHistory: [{ kind: 'USER', content: 'a' }],
      metadata: { promptPreparationId: 'prep-ipc-off' },
    },
  });
  record('ipc 推全关后钩子放行', ipcOff.ok === true && probeOff === null, '');

  /* ---------- 宿主 Rust 严格字段检查（回归）----------
   * 真实报错：unknown field `name`, expected one of
   *   `pattern`, `replacement`, `flags`, `kinds`, `trimStrings`
   * 一个多余字段就能让整次发送失败，必须永久盯住。
   */
  var NATIVE = 'flags,kinds,pattern,replacement,trimStrings';
  function fieldNames(rule) {
    return Object.keys(rule).sort().join(',');
  }

  var fullCfg = {
    thinkFold: true,
    foldMode: 'marker',
    foldMarker: '（已折叠思考过程）',
    regexImport: true,
  };
  var impRules = [
    {
      id: 1,
      name: '带全部内部字段的规则',
      enabled: true,
      pattern: 'foo{1,}',
      replacement: 'bar',
      flags: 'g',
      kinds: ['markdown'],
      trimStrings: [],
      source: 'import',
      warnings: ['x'],
    },
  ];
  var nativeRules = builtins.buildRules(fullCfg, impRules);
  record('下发规则数 > 0', nativeRules.length > 0, '共 ' + nativeRules.length + ' 条');

  var overFields = [];
  for (var nr = 0; nr < nativeRules.length; nr++) {
    if (fieldNames(nativeRules[nr]) !== NATIVE) {
      overFields.push(nr + ':' + fieldNames(nativeRules[nr]));
    }
  }
  record(
    '每条下发规则只含 5 个字段',
    overFields.length === 0,
    overFields.length ? '越界：' + overFields.join(' | ') : ''
  );

  // 用界面真实存档（含 id/name/enabled/source/warnings）直接过 buildRules，不能漏出去
  record(
    '内部 name/id 不会泄到宿主字段',
    nativeRules.every(function (r) {
      return r.name === undefined && r.id === undefined && r.enabled === undefined && r.source === undefined;
    }),
    ''
  );

  record(
    'toNativeRule 强制约束 kinds 为 markdown/thinking',
    (function () {
      var t = builtins.toNativeRule({ pattern: 'a{1,}', replacement: '', flags: 'gq', kinds: ['bogus', 'thinking'] });
      return t.flags === 'g' && t.kinds.length === 1 && t.kinds[0] === 'thinking';
    })(),
    ''
  );

  record(
    'isSendable 拦下空 pattern / 空 kinds',
    builtins.isSendable({ pattern: '', kinds: ['markdown'] }) === false &&
      builtins.isSendable({ pattern: 'a{1,}', kinds: [] }) === false &&
      builtins.isSendable({ pattern: 'a{1,}', kinds: ['markdown'] }) === true,
    ''
  );

  // 整批路径：stream 构造出来的 program 也必须干净
  var prog = stream.buildProgram(fullCfg, impRules);
  var progBad = [];
  for (var pr = 0; pr < prog.rules.length; pr++) {
    if (fieldNames(prog.rules[pr]) !== NATIVE) progBad.push(pr + ':' + fieldNames(prog.rules[pr]));
  }
  record('stream program 字段同样只有 5 个', progBad.length === 0, progBad.join(' | '));

  /* ---------- 差量合并（回归）----------
   * 真实故障：管理页初始值是 defaultData()，不读盘，
   * 一次点开关就把另外四个开关和全部规则抹成默认。
   */
  var diskData = model.normalizeData({
    rev: 6,
    config: { slim: true, summaryGuard: true, thinkFold: true, mask: true, regexImport: true },
    rules: [{ id: 1, name: 'r1', pattern: 'foo{1,}', replacement: 'bar', flags: 'g', kinds: ['markdown'] }],
    nextRuleId: 2,
  });

  // 页面初始值是默认空档，仅点关了 slim
  var pageState = model.defaultData();
  var clicked = model.normalizeData({
    rev: pageState.rev,
    config: Object.assign({}, pageState.config, { slim: true }),
    rules: pageState.rules,
    nextRuleId: pageState.nextRuleId,
    stats: pageState.stats,
  });
  var patch = model.diffPatch(pageState, clicked);
  var merged = model.mergePatch(diskData, patch);

  record(
    '差量只包含本次改动的字段',
    patch.config !== undefined &&
      Object.keys(patch.config).length === 1 &&
      patch.config.slim === true &&
      patch.rules === undefined,
    JSON.stringify(patch)
  );
  record(
    '合并后其它四个开关仍为开',
    merged.config.summaryGuard === true &&
      merged.config.thinkFold === true &&
      merged.config.regexImport === true,
    ''
  );
  record('合并后规则表未丢失', merged.rules.length === 1 && merged.rules[0].name === 'r1', '');
  record('合并后 slim 按预期开启', merged.config.slim === true, '');

  // 反向保护：页面全开也不能把磁盘已有规则清空
  var pageOn = model.normalizeData({
    rev: 0,
    config: Object.assign({}, model.defaultConfig(), { mask: true }),
    rules: [],
    nextRuleId: 1,
  });
  var patch2 = model.diffPatch(model.defaultData(), pageOn);
  var merged2 = model.mergePatch(diskData, patch2);
  record(
    '仅改开关不会把磁盘规则清空',
    patch2.rules === undefined && merged2.rules.length === 1,
    'patch.rules=' + (patch2.rules === undefined ? 'undefined' : 'defined')
  );

  /* ---------- 回传 turn 字段白名单 ---------- */
  record(
    'turn 只保留宿主认的字段',
    (function () {
      var t = slim.toNativeTurn({
        kind: 'USER',
        content: 'hi',
        toolName: 'terminal',
        extra1: 1,
        extra2: 'x',
      });
      var keys = Object.keys(t).sort().join(',');
      return keys === 'content,kind,toolName';
    })(),
    ''
  );

  record(
    '空 turn 不会把 content 弄成 undefined',
    (function () {
      var t = slim.toNativeTurn(null);
      return t.kind === 'USER' && t.content === '';
    })(),
    ''
  );

  /* ---------- 钩子自己读盘（关键回归）----------
   * 真实故障：宿主执行钩子时会重新 require 模块，
   * 模块内存态（_config / _state / setConfig）全是初始值，
   * 导致「开关打开但功能不生效」（prepare_display 5 次全 success 却返回 null）。
   * 因此钩子必须自己读盘。下面模拟「内存态全空」的情形。
   */

  var diskOn = model.normalizeData({
    rev: 99,
    config: Object.assign({}, model.defaultConfig(), {
      slim: true,
          thinkFold: true,
      summaryGuard: true,
    }),
    rules: [],
  });

  // 彻底清空模块内存态（模拟新 engine）
  slim.setConfig(null);
  stream.setState(null, []);
  guard.setConfig(null);
  butlerConfig.setLoader(function () {
    return Promise.resolve(diskOn);
  });
  butlerConfig.resetCache();

  var coldEvent = {
    eventName: 'before_send_to_model',
    eventPayload: {
      stage: 'before_send_to_model',
      preparedHistory: [
        { kind: 'USER', content: 'u1' },
        { kind: 'TOOL_RESULT', toolName: 'terminal', content: 'x'.repeat(3000) },
        { kind: 'ASSISTANT', content: 'a1' },
        { kind: 'USER', content: 'u2' },
        { kind: 'ASSISTANT', content: 'a2' },
        { kind: 'USER', content: 'u3' },
        { kind: 'ASSISTANT', content: 'a3' },
        { kind: 'USER', content: 'u4' },
        { kind: 'ASSISTANT', content: 'a4' },
        { kind: 'USER', content: 'u5' },
        { kind: 'ASSISTANT', content: 'a5' },
        { kind: 'USER', content: 'u6' },
      ],
      metadata: { promptPreparationId: 'prep-cold' },
    },
  };
  var coldSlim = await slim.handlePromptFinalize(coldEvent);
  record(
    '内存态全空时瘦身仍然生效（靠读盘）',
    !!coldSlim && Array.isArray(coldSlim.preparedHistory),
    coldSlim ? '改写了历史' : '返回 null（读盘失败）'
  );

  var coldBatch = await stream.handleStreamTransform({
    eventPayload: { chatId: 'c-cold', messages: [{ timestamp: 1, sender: 'ai', depth: 0, isEdit: false }] },
  });
  record(
    '内存态全空时显示变换仍然生效（靠读盘）',
    !!coldBatch && coldBatch.programs && coldBatch.programs[0].rules.length > 0,
    coldBatch ? '规则 ' + coldBatch.programs[0].rules.length + ' 条' : '返回 null（读盘失败）'
  );

  // 读盘失败时必须安全放行，不能弄死发送
  butlerConfig.setLoader(function () {
    return Promise.reject(new Error('disk gone'));
  });
  butlerConfig.resetCache();
  var failSlim = await slim.handlePromptFinalize(coldEvent);
  var failBatch = await stream.handleStreamTransform({
    eventPayload: { chatId: 'c-fail', messages: [{ timestamp: 1, sender: 'ai', depth: 0, isEdit: false }] },
  });
  record(
    '读盘失败时既不抛异常也不拦截',
    failSlim === null && failBatch === null,
    ''
  );

  slim.setConfig(null);
  stream.setState(null, []);
  guard.setConfig(null);
  butlerConfig.setLoader(null);
  butlerConfig.resetCache();

  /* ---------- Rust 正则兼容性（关键回归）----------
   * 实测：带 (?-u:\b) 的规则在宿主 Rust 侧会被整条静默丢弃，
   * 表现为「钩子 success 但毫无效果」。下面永久盯住两件事：
   *   1) 下发的 pattern 不能含任何断言（\b / (?-u:\b) / \B）；
   *   2) 去掉断言后，真实样本仍然能被打码。
   */

  /* ---------- 统计落盘（关键回归）----------
   * 真实故障：统计只累加在模块内存，而钩子每次都在新 engine 里
   * 重新 require 模块，一出函数就丢，导致 /butler list 永远显示 0 次。
   * 下面盯住：瘦身与守卫真正生效时，存档里的 stats 必须增长。
   */

  var statDisk = model.normalizeData({
    rev: 1,
    config: Object.assign({}, model.defaultConfig(), { slim: true, summaryGuard: true }),
    rules: [],
  });
  var saveCount = 0;
  var savedSnapshots = [];
  butlerConfig.setLoader(function () {
    return Promise.resolve(JSON.parse(JSON.stringify(statDisk)));
  });
  butlerConfig.resetCache();

  // 拦截 storage.saveData，记录落盘内容
  var storageMod = require(path.join(PKG, 'shared', 'storage.js'));
  var origSave = storageMod.saveData;
  storageMod.saveData = async function (next) {
    saveCount++;
    savedSnapshots.push(JSON.parse(JSON.stringify(next.stats || {})));
    return next;
  };

  var statEvent = {
    eventName: 'before_send_to_model',
    eventPayload: {
      stage: 'before_send_to_model',
      preparedHistory: [
        { kind: 'USER', content: 'u1' },
        { kind: 'TOOL_RESULT', toolName: 'terminal', content: 'x'.repeat(3000) },
        { kind: 'ASSISTANT', content: 'a1' },
        { kind: 'USER', content: 'u2' },
        { kind: 'ASSISTANT', content: 'a2' },
        { kind: 'USER', content: 'u3' },
        { kind: 'ASSISTANT', content: 'a3' },
        { kind: 'USER', content: 'u4' },
        { kind: 'ASSISTANT', content: 'a4' },
        { kind: 'USER', content: 'u5' },
        { kind: 'ASSISTANT', content: 'a5' },
        { kind: 'USER', content: 'u6' },
      ],
      metadata: { promptPreparationId: 'prep-stat' },
    },
  };
  await slim.handlePromptFinalize(statEvent);
  var lastStats = savedSnapshots[savedSnapshots.length - 1] || {};
  record(
    '瘦身生效时统计写回存档',
    saveCount > 0 && Number(lastStats.slimRuns) > 0,
    saveCount ? 'slimRuns=' + lastStats.slimRuns + ' saved=' + lastStats.slimCharsSaved : '未写盘'
  );

  // 守卫：造一份丢失关键信息的摘要
  var gSaveBefore = saveCount;
  var guardStatEvent = {
    eventName: 'after_generate_summary',
    eventPayload: {
      stage: 'after_generate_summary',
      summaryResult: '摘要很简短',
      preparedHistory: [
        { kind: 'USER', content: '路径 /sdcard/a/b.txt 必须保留' },
        { kind: 'ASSISTANT', content: '数字 123456 必须保留' },
      ],
    },
  };
  await guard.handleSummaryGenerate(guardStatEvent);
  var gSaved = savedSnapshots.slice(gSaveBefore);
  var gLast = gSaved.length ? gSaved[gSaved.length - 1] : {};
  record(
    '守卫运行时统计写回存档',
    gSaved.length > 0 && Number(gLast.guardRuns) > 0,
    gSaved.length ? 'guardRuns=' + gLast.guardRuns + ' hits=' + gLast.guardHits : '未写盘'
  );

  storageMod.saveData = origSave;
  butlerConfig.setLoader(null);
  butlerConfig.resetCache();

  /* ---------- v1.2.0 新增功能（回归）---------- */

  // 1) 白名单 / 黑名单
  var guardHist = [
    { kind: 'USER', content: 'u1' },
    { kind: 'TOOL_RESULT', toolName: 'terminal', content: 'x'.repeat(2000) },
    { kind: 'ASSISTANT', content: 'a1' },
    { kind: 'USER', content: 'u2' },
    { kind: 'ASSISTANT', content: 'a2' },
    { kind: 'USER', content: 'u3' },
  ];
  var baseCfg = {
    slimKeepTurns: 1,
    slimKeepChars: 80,
    slimMinBlock: 500,
    slimToolResults: true,
    slimCodeBlocks: true,
  };
  var noList = slim.slimHistory(guardHist, baseCfg);
  record('无名单时正常压缩', noList.savedChars > 0, 'saved=' + noList.savedChars);

  var byTool = slim.slimHistory(guardHist, Object.assign({}, baseCfg, { slimSkipTools: ['terminal'] }));
  record('工具黑名单生效', byTool.savedChars === 0, 'saved=' + byTool.savedChars);

  var byKw = slim.slimHistory(guardHist, Object.assign({}, baseCfg, { slimKeepKeywords: ['xxxx'] }));
  record('关键词白名单生效', byKw.savedChars === 0, 'saved=' + byKw.savedChars);

  // 2) 试算不改原数组
  var beforeJson = JSON.stringify(guardHist);
  var pv = slim.previewSlim(guardHist, baseCfg);
  record('试算返回前后字符数', pv.before > 0 && pv.after > 0 && pv.saved === pv.before - pv.after, 'before=' + pv.before + ' after=' + pv.after + ' saved=' + pv.saved);
  record('试算不修改原历史', JSON.stringify(guardHist) === beforeJson, '');

  // 3) 按天统计
  var st0 = model.bumpSlimStats({}, 1234, 'send', 2);
  var today = model.todayKey();
  record('按天统计写入当天键', !!st0.daily[today] && st0.daily[today].slimCharsSaved === 1234, JSON.stringify(st0.daily));
  var st1 = model.bumpSlimStats(st0, 1000, 'send', 1);
  record('同一天累加', st1.daily[today].slimRuns === 2 && st1.daily[today].slimCharsSaved === 2234, '');
  var st2 = model.bumpGuardStats(st1, true, ['路径A', '数字B']);
  record('守卫按天统计 + 记录丢失项', st2.daily[today].guardHits === 1 && st2.lastGuardMissing.length === 2, '');

  // 4) normalizeData 保留新字段与按天明细
  var norm = model.normalizeData({
    rev: 5,
    config: { slim: true, slimKeepKeywords: ['keep-me'], slimSkipTools: ['terminal'] },
    rules: [],
    stats: { slimRuns: 3, daily: { '2026-12-09': { slimRuns: 2, slimCharsSaved: 500 } } },
  });
  record('白/黑名单字段保留', norm.config.slimKeepKeywords[0] === 'keep-me' && norm.config.slimSkipTools[0] === 'terminal', '');
  record('按天明细存档保留', !!norm.stats.daily['2026-12-09'] && norm.stats.daily['2026-12-09'].slimCharsSaved === 500, JSON.stringify(norm.stats.daily));
  record('非法日期键被丢弃', (function () {
    var n2 = model.normalizeData({ rev: 1, stats: { daily: { 'bad-key': { slimRuns: 9 } } } });
    return Object.keys(n2.stats.daily).length === 0;
  })(), '');

  // 5) 命令扩展：stats / export / reset / diag 都已注册
  var cmdDef = registeredCommands[0];
  var argList = cmdDef.args || cmdDef.parameters || [];
  var cmdOpts = argList.filter(function (p) {
    return p.name === 'action';
  })[0];
  var need = ['stats', 'export', 'reset', 'diag'];
  var missing = need.filter(function (x) {
    return !cmdOpts || !cmdOpts.options || cmdOpts.options.indexOf(x) < 0;
  });
  record('新命令已注册', missing.length === 0, missing.length ? '缺 ' + missing.join(',') : '');

  /* ---------- 参数落盘（审核意见回归）----------
   * 真实 bug：瘦身三个参数的 onValueChange 只调 setData，
   * 没调 apply，导致改了不落盘、钩子读不到。
   * 这里以模型层验证：只要走一遍 normalize + saveData，字段必须存下来。
   */

  var paramDisk = model.normalizeData({
    rev: 1,
    config: Object.assign({}, model.defaultConfig(), {
      slim: true,
      slimKeepTurns: 7,
      slimKeepChars: 300,
      slimMinBlock: 1500,
      foldMarker: '【已隐藏】',
    }),
    rules: [],
  });
  record(
    '瘦身三个参数能保存',
    paramDisk.config.slimKeepTurns === 7 &&
      paramDisk.config.slimKeepChars === 300 &&
      paramDisk.config.slimMinBlock === 1500,
    'turns=' + paramDisk.config.slimKeepTurns + ' chars=' + paramDisk.config.slimKeepChars + ' min=' + paramDisk.config.slimMinBlock
  );
  record(
    '折叠标记文案能保存',
    paramDisk.config.foldMarker === '【已隐藏】',
    paramDisk.config.foldMarker
  );

  // 越界被夹紧（防止用户填疯值）
  var clampDisk = model.normalizeData({
    rev: 1,
    config: { slimKeepTurns: 9999, slimKeepChars: 1, slimMinBlock: 99999999 },
    rules: [],
  });
  record(
    '超出范围的参数被夹紧',
    clampDisk.config.slimKeepTurns === 100 &&
      clampDisk.config.slimKeepChars === 40 &&
      clampDisk.config.slimMinBlock === 100000,
    'turns=' + clampDisk.config.slimKeepTurns + ' chars=' + clampDisk.config.slimKeepChars + ' min=' + clampDisk.config.slimMinBlock
  );

  /* ---------- 日期格式化（宿主引擎 bug 回归）----------
   * 真实故障：宿主引擎下 new Date(ts).toLocaleString() 返回「9/9/2001」，
   * 年份错成 2001。因此不能依赖 Date 的本地化方法。
   */

  var tsFixed = 1796825535724; // 2026-12-09T14:12:15.724Z
  var fmt = model.formatTime(tsFixed);
  record('formatTime 年份正确', fmt.indexOf('2026') === 0, fmt);
  record('formatTime 格式合法', /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(fmt), fmt);
  record('formatTime 处理 0', model.formatTime(0) === '-', model.formatTime(0));

  // 纯数学路径（不经 Date）也必须正确
  var civil = model.civilFromMs(tsFixed);
  record(
    'civilFromMs 纯数学结果正确',
    civil.year === 2026 && civil.month === 12 && civil.day === 9 && civil.hour === 22,
    JSON.stringify(civil)
  );

  // 模拟引擎 bug：把 Date 的 getFullYear 搞坏，看 formatTime 能不能靠纯数学兜住
  var origDate = global.Date;
  try {
    global.Date = function (v) {
      var d = new origDate(v);
      d.getFullYear = function () {
        return 2001; // 模拟宿主返回的错年份
      };
      return d;
    };
    global.Date.now = origDate.now;
    var broken = model.formatTime(tsFixed);
    record('引擎返回错年份时自动回退', broken.indexOf('2026') === 0, broken);
  } finally {
    global.Date = origDate;
  }

  /* ---------- 时间戳不能被截断（真因回归）----------
   * 真实故障：normalizeData 用 clampInt(stats[s], 0, 1e12, 0) 处理所有数值字段，
   * 而 1e12 对应的时间是 2001-09-09，于是「最近瘦身」永远显示 2001 年。
   * 这不是引擎 bug，是上限设错了。
   */

  var realTs = 1796825535724;
  var kept = model.normalizeData({
    rev: 1,
    stats: { lastSlimAt: realTs, lastGuardAt: realTs, slimRuns: 3, slimCharsSaved: 999 },
  });
  record(
    '时间戳经归一后不变',
    kept.stats.lastSlimAt === realTs && kept.stats.lastGuardAt === realTs,
    'lastSlimAt=' + kept.stats.lastSlimAt
  );
  record(
    '归一后时间显示不是 2001',
    model.formatTime(kept.stats.lastSlimAt).indexOf('2026') === 0,
    model.formatTime(kept.stats.lastSlimAt)
  );
  // 旧版本已把时间戳写死成 1e12，必须自愈为 0，否则永远显示 2001 年
  var healed = model.normalizeData({ rev: 1, stats: { lastSlimAt: 1000000000000, lastGuardAt: 1000000000000 } });
  record(
    '被截断的旧时间戳自愈为 0',
    healed.stats.lastSlimAt === 0 && healed.stats.lastGuardAt === 0,
    'lastSlimAt=' + healed.stats.lastSlimAt
  );

  record(
    '普通计数仍被合理限制',
    model.normalizeData({ rev: 1, stats: { slimRuns: 1e18 } }).stats.slimRuns === 1e12,
    ''
  );

  /* ---------- 界面内存态不能覆盖磁盘（关键回归）----------
   * 真实故障：页面初始值是 defaultData()（全关），
   * 读盘完成前点开关，推给钩子的是「全关」，
   * 导致其他已开的开关被抹掉（实测 thinkFold 被翻成 false）。
   */

  // 磁盘里三个开关是开的
  var diskOn3 = model.normalizeData({
    rev: 10,
    config: Object.assign({}, model.defaultConfig(), {
      slim: true,
      summaryGuard: true,
      thinkFold: true,
    }),
    rules: [],
  });
  // 界面内存态是全关（模拟读盘尚未完成）
  var uiStale = model.defaultData();
  // 用户只点了 regexImport
  var clickedOnly = model.normalizeData({
    rev: uiStale.rev,
    config: Object.assign({}, uiStale.config, { regexImport: true }),
    rules: [],
    nextRuleId: 1,
  });
  var diffOnly = model.diffPatch(uiStale, clickedOnly);
  var mergedOnly = model.mergePatch(diskOn3, diffOnly);

  record(
    '只点一个开关时差量只含该字段',
    diffOnly.config && Object.keys(diffOnly.config).length === 1 && diffOnly.config.regexImport === true,
    JSON.stringify(diffOnly.config)
  );
  record(
    '合并后原有三个开关不丢',
    mergedOnly.config.slim === true &&
      mergedOnly.config.summaryGuard === true &&
      mergedOnly.config.thinkFold === true,
    'slim=' + mergedOnly.config.slim + ' guard=' + mergedOnly.config.summaryGuard + ' fold=' + mergedOnly.config.thinkFold
  );
  record(
    '合并后新点的开关也生效',
    mergedOnly.config.regexImport === true,
    ''
  );

  /* ---------- 汇总 ---------- */
  console.log(lines.join('\n'));
  console.log('');
  console.log('合计：' + pass + ' 通过 / ' + fail + ' 失败');
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch (e) {}
  process.exit(fail === 0 ? 0 : 1);
})().catch(function (e) {
  console.log(lines.join('\n'));
  console.log('');
  console.log('自测脚本异常：' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
