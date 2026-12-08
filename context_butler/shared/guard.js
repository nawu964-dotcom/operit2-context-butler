'use strict';

var butlerConfig = require('./config');

/*
 * Context Butler — 摘要守卫（summary generate / after_generate_summary）
 *
 * 任务书原文要求「带着原文重跑一次」，但宿主 API 2.0.0 没有任何 summary 重跑接口
 * （ToolPkg 无 regenerate/rerun；Tools.Chat 的 continue 只能重发消息，不是重生成摘要）。
 * 因此本实现按用户确认的降级方案：
 *   - 检测 summaryResult 是否丢了「必保关键词 / 数字 / 文件路径」
 *   - 丢了就把原文里的关键片段补回摘要（append，不重跑、不烧额度）
 *   - 界面如实提示原因
 * 钩子只改写 summaryResult，不改写 chatHistory / preparedHistory。
 */

var model = require('./model');

var PATH_RE = /(?:[A-Za-z]:)?(?:\/[\w.\-]+){2,}|(?:[\w\-]+\/){2,}[\w.\-]+/g;
var NUMBER_RE = /(?:^|[^\w.])(\d{2,}(?:[.,]\d+)?)(?![\w.])/g;
var DECISION_RE = /(?:决定|决策|结论|方案|采用|改用|定为|确认|选择|约定|禁止|必须|不要|改为|切换到|回滚)/g;

/** 从文本里抽取候选「必须保住」的片段 */
function extractKeys(text, config) {
  var src = String(text || '');
  var keys = [];

  var kws = Array.isArray(config.guardKeywords) ? config.guardKeywords : [];
  for (var i = 0; i < kws.length; i++) {
    var kw = String(kws[i] || '').trim();
    if (kw && src.indexOf(kw) >= 0) keys.push({ type: 'keyword', value: kw });
  }

  if (config.guardAutoPaths !== false) {
    var paths = src.match(PATH_RE) || [];
    for (var p = 0; p < paths.length && p < 20; p++) {
      keys.push({ type: 'path', value: paths[p] });
    }
  }

  if (config.guardAutoNumbers !== false) {
    var nums = src.match(NUMBER_RE) || [];
    var seen = {};
    for (var n = 0; n < nums.length && n < 30; n++) {
      var raw = nums[n];
      // NUMBER_RE 用了前置非词字符 + 捕获组，这里只取捕获组
      var num = raw.replace(/^[^\w.]/, '');
      if (!num || seen[num]) continue;
      seen[num] = true;
      keys.push({ type: 'number', value: num });
    }
  }

  if (config.guardAutoNumbers !== false) {
    var decs = src.match(DECISION_RE) || [];
    for (var d = 0; d < decs.length && d < 12; d++) {
      keys.push({ type: 'decision', value: decs[d] });
    }
  }

  // 去重
  var uniq = [];
  var map = {};
  for (var k = 0; k < keys.length; k++) {
    var item = keys[k];
    var sig = item.type + '::' + item.value;
    if (map[sig]) continue;
    map[sig] = true;
    uniq.push(item);
  }
  return uniq;
}

/** 找出摘要里丢掉的片段 */
function findMissing(sourceText, summaryText, config) {
  var keys = extractKeys(sourceText, config);
  var summary = String(summaryText || '');
  var missing = [];
  for (var i = 0; i < keys.length; i++) {
    if (summary.indexOf(keys[i].value) < 0) missing.push(keys[i]);
  }
  return { keys: keys, missing: missing };
}

/** 把原文压成「关键片段清单」，用于补回摘要 */
function buildPatch(missing, sourceText, keepChars) {
  if (!missing.length) return '';
  var keep = model.clampInt(keepChars, 40, 4000, 240);
  var lines = [];
  var used = 0;
  for (var i = 0; i < missing.length; i++) {
    var item = missing[i];
    var label =
      item.type === 'path'
        ? '路径'
        : item.type === 'number'
        ? '数字'
        : item.type === 'decision'
        ? '决策'
        : '关键词';
    var line = '- [' + label + '] ' + item.value;
    if (used + line.length > keep) break;
    lines.push(line);
    used += line.length + 1;
  }
  void sourceText;
  if (!lines.length) return '';
  return '【上下文管家 · 摘要守卫补回】\n' + lines.join('\n');
}

/**
 * summary 钩子处理函数。
 * 只在 after_generate_summary 阶段动手。
 */
async function handleSummaryGenerate(event) {
  try {
    var payload = (event && event.eventPayload) || {};
    var stage = String(payload.stage || event.eventName || '');
    if (stage && stage !== 'after_generate_summary') return null;

    // 关键：钩子运行在独立 engine，模块内存态永远是初始值，必须自己读盘
    var cfg = (await butlerConfig.currentConfig()) || null;
    if (!cfg || !cfg.summaryGuard) return null;

    var summary = typeof payload.summaryResult === 'string' ? payload.summaryResult : '';
    if (!summary) return null;

    // 原文来源：preparedHistory 优先，其次 chatHistory
    var history = Array.isArray(payload.preparedHistory) && payload.preparedHistory.length
      ? payload.preparedHistory
      : Array.isArray(payload.chatHistory)
      ? payload.chatHistory
      : [];
    if (!history.length) return null;

    var parts = [];
    for (var i = 0; i < history.length; i++) {
      var turn = history[i];
      if (!turn || typeof turn.content !== 'string') continue;
      var kind = String(turn.kind || '');
      if (kind === 'SYSTEM') continue;
      parts.push(turn.content);
    }
    var source = parts.join('\n');
    if (!source) return null;

    var result = findMissing(source, summary, cfg);

    // 统计落盘：钩子每次都在新 engine 里 require 模块，
    // 内存 _stats 一出函数就丢，必须写回存档才能在 /butler list 里看到。
    async function bumpGuard(hit) {
      try {
        var storage = require('./storage');
        var disk = await storage.loadData();
        if (!disk) return;
        var st = disk.stats || {};
        st.guardRuns = (st.guardRuns || 0) + 1;
        if (hit) st.guardHits = (st.guardHits || 0) + 1;
        st.lastGuardAt = Date.now();
        st.lastGuardOutcome = hit ? 'patched' : 'ok';
        disk.stats = st;
        await storage.saveData(disk);
      } catch (e) {}
    }

    var stats = handleSummaryGenerate._stats;
    stats.runs = (stats.runs || 0) + 1;
    stats.lastAt = Date.now();

    if (!result.missing.length) {
      stats.lastOutcome = 'ok';
      await bumpGuard(false);
      return null;
    }

    stats.hits = (stats.hits || 0) + 1;
    await bumpGuard(true);
    stats.lastOutcome = 'patched';
    stats.lastMissing = result.missing.slice(0, 12).map(function (m) {
      return m.type + ':' + m.value;
    });

    // 任务书要求重跑，宿主不支持 → 如实记录原因，界面展示
    stats.lastReason = '宿主 API 2.0.0 未提供 summary 重跑接口，改为把原文关键片段补回摘要';

    if (cfg.guardAppendOriginal === false) return null;

    var patch = buildPatch(result.missing, source, cfg.slimKeepChars);
    if (!patch) return null;

    return { summaryResult: summary + '\n\n' + patch };
  } catch (cause) {
    return null;
  }
}

handleSummaryGenerate._config = null;
handleSummaryGenerate._stats = { runs: 0, hits: 0, lastAt: 0, lastOutcome: '', lastMissing: [], lastReason: '' };

function setConfig(config) {
  handleSummaryGenerate._config = config || null;
}

function readStats() {
  return handleSummaryGenerate._stats;
}

module.exports = {
  handleSummaryGenerate: handleSummaryGenerate,
  extractKeys: extractKeys,
  findMissing: findMissing,
  buildPatch: buildPatch,
  setConfig: setConfig,
  readStats: readStats,
};