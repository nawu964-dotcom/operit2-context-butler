'use strict';

/*
 * Context Butler — 入口
 *
 * 注册（全部在运行时通过 ToolPkg 调用，manifest 不声明这些）：
 *   - registerUiRoute            管理页
 *   - registerNavigationEntry    侧边栏 + 工具箱
 *   - registerAppLifecycleHook   onAppStart（真正执行动作，不只写日志）
 *   - registerCoreCommand        /butler
 *   - registerPromptFinalizeHook         上下文瘦身（真实发送）
 *   - registerPromptEstimateFinalizeHook 上下文瘦身（估算家族，同一函数）
 *   - registerSummaryGenerateHook        摘要守卫
 *   - registerMessageStreamTransform     思维链折叠 + 导入规则
 */

var model = require('./shared/model');
var storage = require('./shared/storage');
var slim = require('./shared/slim');
var guard = require('./shared/guard');
var stream = require('./shared/stream');
var regex = require('./shared/regex');
var importer = require('./shared/import');
var builtins = require('./shared/builtins');
var uiPage = require('./ui/page');

var TITLE = { zh: '上下文管家', en: 'Context Butler' };
var PAGE_ROUTE = 'toolpkg:com.bluefish.context_butler:ui:page';
var ICON = 'Settings';
var ORDER = 24;

// 注册状态必须放在跨模块实例可见的位置：
// 宿主执行 /butler 命令时的 main.js 实例，未必是当初调用 registerToolPkg 的那个实例，
// 放在模块局部变量里会导致自检永远读到「未注册」。
var REG_KEY = '__operit_context_butler_registry__';

function sharedRegistry() {
  try {
    var g = typeof globalThis !== 'undefined' ? globalThis : null;
    if (!g) return null;
    if (!g[REG_KEY] || typeof g[REG_KEY] !== 'object') {
      g[REG_KEY] = {
        ui: false,
        sidebar: false,
        toolbox: false,
        lifecycle: false,
        command: false,
        promptFinalize: false,
        promptEstimate: false,
        summary: false,
        stream: false,
        errors: [],
        instances: 0,
        registerCalls: 0,
        shared: true,
      };
    }
    return g[REG_KEY];
  } catch (e) {
    return null;
  }
}

var localRegistry = {
  ui: false,
  sidebar: false,
  toolbox: false,
  lifecycle: false,
  command: false,
  promptFinalize: false,
  promptEstimate: false,
  summary: false,
  stream: false,
  errors: [],
  instances: 1,
  registerCalls: 0,
  shared: false,
};

var _shared = sharedRegistry();
if (_shared) {
  _shared.instances = (_shared.instances || 0) + 1;
}

var registered = _shared || localRegistry;

function safeRegister(name, fn) {
  try {
    fn();
    registered[name] = true;
  } catch (cause) {
    registered.errors.push(name + ': ' + (cause && cause.message ? cause.message : String(cause)));
  }
}

/** 把磁盘配置灌进三个钩子模块的内存态 */
// IPC 从 UI 引擎推来的配置 rev。磁盘读回的 rev 低于它时一律丢弃，
// 否则 application_on_foreground 的异步读盘会把 UI 刚改的开关冲掉。
var pushedRev = -1;

function applyConfig(data, source) {
  if (!data) return;
  if (source === 'ipc') {
    pushedRev = Math.max(pushedRev, Number(data.rev) || 0);
  }
  slim.setConfig(data.config);
  guard.setConfig(data.config);
  stream.setState(data.config, data.rules);
}

/** 从磁盘读回；只有磁盘不比内存旧时才覆盖内存态 */
function applyFromDisk(data) {
  var rev = Number(data && data.rev) || 0;
  if (pushedRev >= 0 && rev < pushedRev) return false;
  applyConfig(data, 'disk');
  return true;
}

async function refreshConfig() {
  var data = await storage.loadData();
  applyFromDisk(data);
  return data;
}

/* ---------------- onAppStart：必须真正执行动作 ---------------- */

async function onAppStart(event) {
  var eventName = (event && event.eventName) || 'unknown';
  var trace = [];
  var migrated = false;
  try {
    // 1) 读原始值，判断是否需要迁移
    var dir = await storage.resolveDir();
    var rawRev = 0;
    var rawRuleCount = 0;
    try {
      var rawText = (await storage.readText(dir + '/' + model.DATA_FILE)).trim();
      if (rawText) {
        var parsed = JSON.parse(rawText);
        rawRev = Number(parsed.rev) || 0;
        rawRuleCount = Array.isArray(parsed.rules) ? parsed.rules.length : 0;
      }
    } catch (e) {
      rawRev = 0;
    }

    // 2) 归一化 + 灌进钩子内存态（这是真正起作用的动作）
    var data = await storage.loadData();
    applyFromDisk(data);

    // 3) 归一化结果与磁盘不一致 → 回写
    if (rawRev === 0 && data.rev === 0) {
      // 首次启动：落一份默认档，保证目录与文件真实存在
      await storage.saveData(data);
      migrated = true;
      trace.push('首次落盘');
    } else if (rawRuleCount !== data.rules.length) {
      await storage.saveData(data);
      migrated = true;
      trace.push('规则数迁移:' + rawRuleCount + '->' + data.rules.length);
    }

    // 4) 预编译全部规则，尽早暴露坏规则
    var allRules = builtins.buildRules(data.config, data.rules);
    var bad = 0;
    for (var i = 0; i < allRules.length; i++) {
      var check = regex.validateRule(allRules[i]);
      if (!check.ok) bad++;
    }
    trace.push('规则=' + allRules.length + (bad ? ' 坏=' + bad : ''));
    trace.push(
      '开关 slim=' + (data.config.slim ? 1 : 0) +
        ' guard=' + (data.config.summaryGuard ? 1 : 0) +
        ' fold=' + (data.config.thinkFold ? 1 : 0) +
        ' regex=' + (data.config.regexImport ? 1 : 0)
    );

    var reportOk = await writeRegistryReport({ event: eventName });
    trace.push('注册报告=' + (reportOk ? '已写' : '写失败'));

    await storage.appendLog(eventName + '  ok  ' + trace.join(' ') + (migrated ? '  migrated' : ''));
    return { ok: true, migrated: migrated, rules: allRules.length, badRules: bad, report: reportOk };
  } catch (cause) {
    var message = cause && cause.message ? cause.message : String(cause);
    await storage.appendLog(eventName + '  error  ' + message);
    return { ok: false, reason: message };
  }
}

/* ---------------- /butler 命令 ---------------- */

async function runSelfCheck() {
  var lines = [];
  var pass = 0;
  var fail = 0;

  function record(name, ok, detail) {
    if (ok) pass++;
    else fail++;
    lines.push((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? '  ' + detail : ''));
  }

  // 1) 注册 —— registerToolPkg 在独立临时 engine 执行，本 engine 读不到它的内存态，
  //    所以插件自己无法完整自证注册。这里只报告能被证明的部分，其余给宿主核验方法。
  //    不计入 pass/fail，避免「读不到」被误报成「未注册」。
  var report = await readRegistryReport();
  if (!report) {
    lines.push('SKIP  注册自检  无注册报告（onAppStart 尚未执行过）');
    lines.push('      核验方法：重启应用或 disable/enable 后重跑；');
    lines.push('      命令注册用「operit2 plugin commands」确认 /butler 是否在列表里');
  } else {
    var proved = [];
    var unknownList = Array.isArray(report.unknown) ? report.unknown : [];
    if (report.flags && report.flags.lifecycle === true) {
      proved.push('lifecycle');
    }
    record('注册 lifecycle（onAppStart 已执行）', proved.length === 1, '');
    lines.push(
      'SKIP  其余 ' + unknownList.length + ' 项注册  插件内无法自证（registerToolPkg 在独立临时 engine 执行）'
    );
    lines.push('      未知项：' + unknownList.join(' / '));
    lines.push('      核验方法：/butler 在「operit2 plugin commands」里 = command 已注册；');
    lines.push('      侧边栏/工具箱看「上下文管家」入口 = sidebar/toolbox/ui 已注册；');
    lines.push('      开关打开后发一条消息看 inputTokens 是否下降 = promptFinalize 已注册');
    if (report.errors && report.errors.length) {
      for (var e = 0; e < report.errors.length; e++) {
        lines.push('      注册错误：' + report.errors[e]);
      }
    }
    lines.push(
      '      注册报告：' + new Date(report.writtenAt).toISOString() +
        ' 实例数=' + (report.instances || 1) +
        ' 注册调用=' + (report.registerCalls || 0)
    );
  }

  // 2) 内置规则全部可编译
  var built = builtins.MASK_RULES;

  var fold = builtins.foldRules('marker', '（已折叠思考过程）');
  var badFold = [];
  for (var f = 0; f < fold.length; f++) {
    var fc = regex.validateRule(fold[f]);
    if (!fc.ok) badFold.push(fold[f].name + ' → ' + fc.errors.join('; '));
  }
  record('内置折叠规则可编译', badFold.length === 0, badFold.length ? badFold.join(' | ') : fold.length + ' 条');

  // 3) 已知非法写法必须被拒
  var badSamples = [
    { pattern: '(?=foo)bar', why: 'lookahead' },
    { pattern: '(?<=foo)bar', why: 'lookbehind' },
    { pattern: '(a)\\1', why: '反向引用' },
    { pattern: 'a*', why: '可匹配空串' },
    { pattern: 'x', flags: 'z', why: '非法 flag' },
  ];
  var missed = [];
  for (var s = 0; s < badSamples.length; s++) {
    var sample = badSamples[s];
    var res = regex.validateRule({ pattern: sample.pattern, replacement: '', flags: sample.flags || '', kinds: ['markdown'] });
    if (res.ok) missed.push(sample.why);
  }
  record('非法规则被拦截', missed.length === 0, missed.length ? '漏放：' + missed.join(' / ') : badSamples.length + ' 种');

  // 4) 瘦身函数行为
  var fake = [
    { kind: 'USER', content: '第一问' },
    { kind: 'TOOL_RESULT', toolName: 'terminal', content: 'x'.repeat(2000) },
    { kind: 'ASSISTANT', content: '答1' },
    { kind: 'USER', content: '第二问' },
    { kind: 'ASSISTANT', content: '答2' },
    { kind: 'USER', content: '第三问' },
    { kind: 'ASSISTANT', content: '答3' },
    { kind: 'USER', content: '第四问' },
    { kind: 'ASSISTANT', content: '答4' },
    { kind: 'USER', content: '第五问' },
    { kind: 'ASSISTANT', content: '答5' },
  ];
  var slimRes = slim.slimHistory(fake, model.defaultConfig());
  record('瘦身压缩工具输出', slimRes.changed && slimRes.savedChars > 0, '省 ' + slimRes.savedChars + ' 字符');
  var untouched = slim.slimHistory([{ kind: 'TOOL_RESULT', content: 'short' }], model.defaultConfig());
  record('短内容不误压', untouched.changed === false, '');

  // 5) 摘要守卫行为
  var gcfg = model.defaultConfig();
  gcfg.guardKeywords = ['决定'];
  var missingRes = guard.findMissing('我们决定改用方案 B，文件在 /a/b/c.txt，共 42 项', '摘要：已完成', gcfg);
  record('摘要守卫能发现丢失', missingRes.missing.length > 0, '丢 ' + missingRes.missing.length + ' 项');
  var okRes = guard.findMissing('数字 42', '摘要：数字 42', gcfg);
  record('摘要完整时不误报', okRes.missing.length === 0, '');

  // 6) 导入：整批校验
  var imp = importer.importRules(
    JSON.stringify([{ scriptName: 'A', findRegex: '/foo/g', replaceString: 'bar' }]),
    model.defaultData()
  );
  record('导入合法裸数组', imp.ok === true && imp.added.length === 1, imp.ok ? '' : imp.error);
  var impBad = importer.importRules(
    JSON.stringify([
      { scriptName: 'ok', findRegex: '/foo/g', replaceString: 'x' },
      { scriptName: 'bad', findRegex: '/(?=x)y/g', replaceString: 'z' },
    ]),
    model.defaultData()
  );
  record('非法规则整批拒绝', impBad.ok === false && !!impBad.errors, impBad.error || '');

  // 7) stream transform 确定性
  // 7) stream transform 确定性
  var cfg = model.defaultConfig();
  cfg.thinkFold = true;
  var stateRules = [];
  stream.setState(cfg, stateRules);
  var ev = { eventPayload: { chatId: 'c', messages: [{ timestamp: 1, sender: 'ai', depth: 0, isEdit: false }] } };
  // 钩子自己读盘：这里直接给它一份开着折叠的存档
  var butlerConfig = require('./shared/config');
  var prevLoader = null;
  try {
    butlerConfig.setLoader(function () {
      return Promise.resolve(model.normalizeData({ rev: 1, config: cfg, rules: stateRules }));
    });
  } catch (e) {}
  var r1 = await stream.handleStreamTransform(ev);
  var r2 = await stream.handleStreamTransform(ev);
  var same =
    r1 && r2 && r1.messagePrograms.length === r2.messagePrograms.length &&
    JSON.stringify(r1.programs) === JSON.stringify(r2.programs);
  record('stream transform 确定性', !!same, r1 ? 'program=' + r1.programs.length : '返回 null');
  stream.setState(model.defaultConfig(), []);
  try {
    butlerConfig.setLoader(function () {
      return Promise.resolve(model.normalizeData({ rev: 2, config: model.defaultConfig(), rules: [] }));
    });
  } catch (e2) {}
  var offRes = await stream.handleStreamTransform(ev);
  record('全关时拒绝整批', offRes === null, '');
  try {
    butlerConfig.setLoader(null);
  } catch (e3) {}
  void prevLoader;

  lines.push('');
  lines.push('合计：' + pass + ' 通过 / ' + fail + ' 失败');
  return { ok: fail === 0, lines: lines, pass: pass, fail: fail };
}

async function onCoreCommand(event) {
  var payload = (event && event.eventPayload) || {};
  var argv = Array.isArray(payload.args)
    ? payload.args.map(String)
    : [];
  var action = (argv[0] || 'selftest').trim() || 'selftest';

  if (action === 'selftest') {
    await refreshConfig();
    var result = await runSelfCheck();
    return { stdout: result.lines.join('\n'), json: { ok: result.ok, pass: result.pass, fail: result.fail } };
  }

  if (action === 'list') {
    var data = await refreshConfig();
    var lines = [];
    lines.push('开关：');
    for (var i = 0; i < model.FEATURES.length; i++) {
      var feat = model.FEATURES[i];
      lines.push('  ' + (data.config[feat.id] ? '[开]' : '[关]') + ' ' + feat.title);
    }
    lines.push('');
    lines.push('规则表（' + data.rules.length + ' 条）：');
    for (var r = 0; r < data.rules.length; r++) {
      var rule = data.rules[r];
      lines.push(
        '  ' + (r + 1) + '. #' + rule.id + ' ' + rule.name +
          (rule.enabled === false ? ' [停用]' : '') +
          '  /' + rule.pattern + '/' + (rule.flags || '')
      );
    }
    var stats = data.stats || {};
    lines.push('');
    lines.push('瘦身：' + (stats.slimRuns || 0) + ' 次，省 ' + (stats.slimCharsSaved || 0) + ' 字符');
    lines.push('守卫：' + (stats.guardRuns || 0) + ' 次，命中 ' + (stats.guardHits || 0) + ' 次');
    var today = model.todayKey();
    var dRec = (stats.daily && stats.daily[today]) || null;
    if (dRec) {
      lines.push(
        '今天：瘦身 ' + (dRec.slimRuns || 0) + ' 次 / 省 ' + (dRec.slimCharsSaved || 0) +
          ' 字符，守卫 ' + (dRec.guardRuns || 0) + ' 次 / 命中 ' + (dRec.guardHits || 0) + ' 次'
      );
    }
    if (stats.lastSlimAt) {
      lines.push('最近瘦身：' + model.formatTime(stats.lastSlimAt) +
        (stats.lastSlimKind ? '（' + stats.lastSlimKind + '）' : ''));
    }
    return { stdout: lines.join('\n'), json: { ok: true, rules: data.rules.length, stats: stats } };
  }

  if (action === 'stats') {
    var sd = await storage.loadData();
    var st = sd.stats || {};
    var out = [];
    out.push('=== 总计 ===');
    out.push('瘦身：' + (st.slimRuns || 0) + ' 次，省 ' + (st.slimCharsSaved || 0) + ' 字符');
    out.push('守卫：' + (st.guardRuns || 0) + ' 次，命中 ' + (st.guardHits || 0) + ' 次');
    if (st.lastSlimAt) out.push('最近瘦身：' + model.formatTime(st.lastSlimAt) + '  ' + (st.lastSlimKind || ''));
    if (st.lastGuardAt) out.push('最近守卫：' + model.formatTime(st.lastGuardAt) + '  ' + (st.lastGuardOutcome || ''));
    if (Array.isArray(st.lastGuardMissing) && st.lastGuardMissing.length) {
      out.push('  上次丢失：' + st.lastGuardMissing.join('、'));
    }
    var daily = st.daily || {};
    var keys = Object.keys(daily).sort().slice(-7);
    if (keys.length) {
      out.push('');
      out.push('=== 最近 7 天 ===');
      for (var dk = 0; dk < keys.length; dk++) {
        var rec = daily[keys[dk]] || {};
        out.push(
          keys[dk] + '  瘦身 ' + (rec.slimRuns || 0) + ' 次 / 省 ' + (rec.slimCharsSaved || 0) +
            '  守卫 ' + (rec.guardRuns || 0) + ' / 命中 ' + (rec.guardHits || 0)
        );
      }
    }
    return { stdout: out.join(String.fromCharCode(10)), json: { ok: true, stats: st } };
  }

  if (action === 'export') {
    var ed = await storage.loadData();
    var payload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      config: ed.config,
      rules: ed.rules,
    };
    return { stdout: JSON.stringify(payload, null, 2), json: { ok: true, count: ed.rules.length } };
  }

  if (action === 'reset') {
    var rd = await storage.loadData();
    var fresh = model.defaultData();
    fresh.rev = Number(rd.rev) + 1;
    var rsaved = await storage.saveData(fresh);
    applyConfig(rsaved);
    return {
      stdout: '已重置：四项开关全关，规则表清空，统计清零。rev=' + rsaved.rev,
      json: { ok: true, rev: rsaved.rev },
    };
  }

  if (action === 'diag') {
    var dg = await storage.loadData();
    var cfgD = dg.config || {};
    var dl = [];
    dl.push('=== 诊断 ===');
    // 1) 读盘链路
    dl.push('读盘：' + (dg ? 'ok（rev=' + dg.rev + '）' : '失败'));
    // 2) 规则字段白名单
    var built = builtins.buildRules(cfgD, dg.rules || []);
    var badFields = [];
    var NATIVE = 'flags,kinds,pattern,replacement,trimStrings';
    for (var bi = 0; bi < built.length; bi++) {
      if (Object.keys(built[bi]).sort().join(',') !== NATIVE) badFields.push(bi);
    }
    dl.push('下发规则：' + built.length + ' 条，字段越界 ' + badFields.length + ' 条' + (badFields.length ? '  ⚠ 会导致发送失败' : ''));
    // 3) kinds 合法性
    var badKinds = [];
    for (var bj = 0; bj < built.length; bj++) {
      var ks = built[bj].kinds || [];
      for (var bk = 0; bk < ks.length; bk++) {
        if (ks[bk] !== 'markdown' && ks[bk] !== 'thinking') badKinds.push(ks[bk]);
      }
    }
    dl.push('kinds 合法性：' + (badKinds.length ? '⚠ ' + badKinds.join(',') : 'ok'));
    // 4) 正则可编译
    var badRe = [];
    for (var br = 0; br < built.length; br++) {
      var chk = regex.validateRule(built[br]);
      if (!chk.ok) badRe.push(chk.errors.join(';'));
    }
    dl.push('正则可编译：' + (badRe.length ? '⚠ ' + badRe.slice(0, 3).join(' | ') : 'ok'));
    return { stdout: dl.join(String.fromCharCode(10)), json: { ok: badFields.length === 0 && badRe.length === 0 } };
  }

  if (action === 'mode') {
    var want = String(argv[1] || '').trim();
    if (!want) {
      return { stderr: '用法：/butler mode <slim|summaryGuard|thinkFold|regexImport> [on|off]', json: { ok: false } };
    }
    var known = model.FEATURES.some(function (f) {
      return f.id === want;
    });
    if (!known) {
      return { stderr: '未知功能：' + want + '（可选 slim|summaryGuard|thinkFold|regexImport）', json: { ok: false } };
    }
    var d = await storage.loadData();
    var before = d.config[want];
    var target = argv[2] ? String(argv[2]).toLowerCase() === 'on' : !before;
    d.config[want] = target;
    var saved = await storage.saveData(d);
    applyConfig(saved);
    return {
      stdout: want + '：' + (before ? '开' : '关') + ' → ' + (target ? '开' : '关') + '（回读一致：' + (saved.config[want] === target) + '）',
      json: { ok: saved.config[want] === target, feature: want, enabled: target },
    };
  }

  if (action === 'aitest') {
    // 用一条真实历史跑一遍瘦身与守卫，输出前后字符数对比（不落盘、不动真实对话）
    var cfg = await refreshConfig();
    var sample = [
      { kind: 'USER', content: '帮我看看日志' },
      { kind: 'TOOL_RESULT', toolName: 'terminal', content: ('line of log output\n').repeat(120) },
      { kind: 'ASSISTANT', content: '日志里有 42 个错误，文件在 /var/log/app.log，决定先修内存泄漏。' },
      { kind: 'USER', content: '好' },
      { kind: 'ASSISTANT', content: '已修复' },
    ];
    // 演示固定用 keepTurns=1，保证样例里的工具输出一定落在保留窗口之外；
    // 真实阈值仍然取你当前的设置，只用于打印说明。
    var demoCfg = {};
    for (var dk in cfg.config) {
      if (Object.prototype.hasOwnProperty.call(cfg.config, dk)) demoCfg[dk] = cfg.config[dk];
    }
    demoCfg.slimKeepTurns = 1;
    var beforeChars = sample.reduce(function (acc, t) {
      return acc + String(t.content || '').length;
    }, 0);
    var after = slim.slimHistory(sample, demoCfg);
    var afterChars = after.turns.reduce(function (acc, t) {
      return acc + String(t.content || '').length;
    }, 0);
    var lines2 = [];
    lines2.push('瘦身：' + beforeChars + ' → ' + afterChars + ' 字符（省 ' + after.savedChars + '，命中 ' + after.touched + ' 条）');
    lines2.push('（演示固定保留最近 1 轮；你当前的保留轮数为 ' + cfg.config.slimKeepTurns + '，最小块阈值 ' + cfg.config.slimMinBlock + ' 字符）');
    var g = guard.findMissing(
      '日志里有 42 个错误，文件在 /var/log/app.log，决定先修内存泄漏。',
      '摘要：已处理日志问题。',
      cfg.config
    );
    lines2.push('守卫：发现丢失 ' + g.missing.length + ' 项（' + g.missing.slice(0, 6).map(function (m) { return m.type + ':' + m.value; }).join(' / ') + '）');
    lines2.push('注：宿主 API 2.0.0 无 summary 重跑接口，守卫按「补回原文片段」实现。');
    return { stdout: lines2.join('\n'), json: { ok: true, before: beforeChars, after: afterChars } };
  }

  return {
    stderr: '用法：/butler [selftest|list|mode <功能> [on|off]|aitest]',
    json: { ok: false },
  };
}

/* ---------------- IPC：UI 引擎与 main 引擎是两份模块实例，必须显式跨引擎 ---------------- */

var IPC_APPLY = 'context_butler.apply_config';
var IPC_RELOAD = 'context_butler.reload_config';

function registerIpc() {
  try {
    if (typeof ToolPkg === 'undefined' || !ToolPkg || !ToolPkg.ipc || typeof ToolPkg.ipc.on !== 'function') {
      return false;
    }
    // UI 引擎把改好的配置推过来：这里才是钩子真正读取的那份内存态
    ToolPkg.ipc.on(IPC_APPLY, function (payload) {
      var data = payload && payload.data ? payload.data : payload;
      var normalized = model.normalizeData(data);
      applyConfig(normalized, 'ipc');
      return { ok: true, rev: normalized.rev };
    });
    // UI 引擎请求重新读盘
    ToolPkg.ipc.on(IPC_RELOAD, function () {
      return refreshConfig();
    });
    return true;
  } catch (cause) {
    registered.errors.push('ipc: ' + (cause && cause.message ? cause.message : String(cause)));
    return false;
  }
}

/* ---------------- 注册报告落盘 ----------------
 * registerToolPkg 在独立的临时 engine 里执行，plugin exec 跑命令是另一个 engine，
 * 内存里的 registered 读不到（实测 注册调用=0）。所以注册完把结果写盘，selftest 从磁盘读。
 */

var REG_FILE = 'registry.json';

/**
 * 写注册报告。只能在 onAppStart 里 await 调用：
 * onAppStart 由宿主真实触发并等待完成，写盘可靠（butler.log 就是这么写出来的）。
 *
 * 证据来源：本实例的 registered —— onAppStart 能被执行，说明 lifecycle 注册成功；
 * 其余注册项读本实例内存态（与 registerToolPkg 同实例时准确）。
 */
async function writeRegistryReport(extra) {
  try {
    var dir = await storage.resolveDir();
    // 只有 lifecycle 是硬证据：本函数能在 onAppStart 里执行，说明该钩子注册成功。
    // 其余注册项在 registerToolPkg 的独立临时 engine 里完成，本实例读不到它们的内存态
    // （实测 registerCalls=0 而 /butler 命令确实被宿主列出），因此一律标 null = 未知，
    // 绝不能写成 false 误导成「未注册」。
    var body = {
      writtenAt: Date.now(),
      writtenIn: 'onAppStart',
      shared: registered.shared === true,
      instances: registered.instances || 1,
      registerCalls: registered.registerCalls || 0,
      flags: {
        lifecycle: true,
      },
      unknown: [
        'ui', 'sidebar', 'toolbox', 'command',
        'promptFinalize', 'promptEstimate', 'summary', 'stream',
      ],
      errors: (registered.errors || []).slice(0, 20),
    };
    if (extra && typeof extra === 'object') {
      for (var k in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, k)) body[k] = extra[k];
      }
    }
    await storage.writeText(dir + '/' + REG_FILE, JSON.stringify(body));
    return true;
  } catch (cause) {
    return false;
  }
}

async function readRegistryReport() {
  try {
    var dir = await storage.resolveDir();
    var text = (await storage.readText(dir + '/' + REG_FILE)).trim();
    if (!text) return null;
    var parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || !parsed.flags) return null;
    return parsed;
  } catch (cause) {
    return null;
  }
}

/* ---------------- 注册 ---------------- */

function registerToolPkg() {
  registered.registerCalls = (registered.registerCalls || 0) + 1;
  registerIpc();

  safeRegister('ui', function () {
    ToolPkg.registerUiRoute({
      id: 'page',
      route: PAGE_ROUTE,
      runtime: 'compose_dsl',
      screen: uiPage.Page,
      keepAlive: true,
      title: TITLE,
    });
  });

  safeRegister('sidebar', function () {
    ToolPkg.registerNavigationEntry({
      id: 'context_butler_sidebar',
      route: PAGE_ROUTE,
      surface: 'main_sidebar_plugins',
      title: TITLE,
      icon: ICON,
      order: ORDER,
    });
  });

  safeRegister('toolbox', function () {
    ToolPkg.registerNavigationEntry({
      id: 'context_butler_toolbox',
      route: PAGE_ROUTE,
      surface: 'toolbox',
      title: TITLE,
      icon: ICON,
      order: ORDER,
    });
  });

  safeRegister('lifecycle', function () {
    ToolPkg.registerAppLifecycleHook({
      id: 'context_butler_boot',
      event: 'application_on_create',
      function: onAppStart,
    });
    ToolPkg.registerAppLifecycleHook({
      id: 'context_butler_boot_fg',
      event: 'application_on_foreground',
      function: onAppStart,
    });
  });

  safeRegister('command', function () {
    ToolPkg.registerCoreCommand({
      id: 'context_butler_cmd',
      name: 'butler',
      title: TITLE,
      description: {
        zh: '上下文管家维护：selftest 自检、list 列开关与统计、stats 详情、mode 切功能、diag 诊断、export 导出规则、reset 重置、aitest 试跑。',
        en: 'Context Butler maintenance: selftest, list, stats, mode, diag, export, reset, aitest.',
      },
      usage: '/butler [selftest|list|stats|diag|export|reset|mode <slim|summaryGuard|thinkFold|regexImport> [on|off]|aitest]',
      args: [
        { name: 'action', required: false, options: ['selftest', 'list', 'mode', 'aitest', 'stats', 'export', 'reset', 'diag'] },
      ],
      function: onCoreCommand,
    });
  });

  // 真实发送 + 估算注册同一个函数（只读、无副作用）
  safeRegister('promptFinalize', function () {
    ToolPkg.registerPromptFinalizeHook({
      id: 'context_butler_slim_send',
      function: slim.handlePromptFinalize,
    });
  });
  safeRegister('promptEstimate', function () {
    ToolPkg.registerPromptEstimateFinalizeHook({
      id: 'context_butler_slim_estimate',
      function: slim.handlePromptFinalize,
    });
  });

  safeRegister('summary', function () {
    ToolPkg.registerSummaryGenerateHook({
      id: 'context_butler_summary_guard',
      function: guard.handleSummaryGenerate,
    });
  });

  safeRegister('stream', function () {
    ToolPkg.registerMessageStreamTransform({
      id: 'context_butler_display',
      function: stream.handleStreamTransform,
    });
  });

  // 注册完立刻把磁盘配置灌进钩子，避免首次启动前钩子无配置
  refreshConfig().catch(function () {});
  // 注意：这里不能写注册报告。
  // registerToolPkg 在独立临时 engine 里执行，函数一返回宿主就销毁 engine，
  // 未 await 的异步写盘会被丢弃（实测：butler.log 由 onAppStart 写出，registry.json 始终不存在）。
  // 所以注册报告改在 onAppStart 里 await 落盘。

  return true;
}

module.exports = {
  IPC_APPLY: IPC_APPLY,
  IPC_RELOAD: IPC_RELOAD,
  registerToolPkg: registerToolPkg,
  onAppStart: onAppStart,
  onCoreCommand: onCoreCommand,
  runSelfCheck: runSelfCheck,
  refreshConfig: refreshConfig,
  applyConfig: applyConfig,
  applyFromDisk: applyFromDisk,
  _pushedRev: function () {
    return pushedRev;
  },
  registered: registered,
  PAGE_ROUTE: PAGE_ROUTE,
};
