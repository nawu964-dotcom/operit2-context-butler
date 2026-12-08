'use strict';

/*
 * Context Butler — 配置模型与默认值
 * 五个功能各自独立开关，默认全关（任务书八：默认全关）。
 * 纯函数，无副作用；归一化保证坏档不会让插件崩。
 */

var DIR_NAME = 'context_butler';
var DATA_FILE = 'data.json';
var LOG_FILE = 'butler.log';
var SNAPSHOT_FILE = 'data.snapshot.json';

var FEATURES = [
  {
    id: 'slim',
    title: '上下文瘦身',
    desc: '把 N 轮之前的工具输出、终端日志、超长代码块压成一行摘要，只改模型侧，聊天显示保持原样。',
  },
  {
    id: 'summaryGuard',
    title: '摘要守卫',
    desc: '摘要生成后检查关键决策 / 数字 / 文件路径是否丢失，丢失则把原文关键片段补回摘要。',
  },
  {
    id: 'thinkFold',
    title: '思维链折叠',
    desc: '把 <think> / <thinking> 类内容在显示侧折叠成一行标记，不动存储、不动模型历史。',
  },
  {
    id: 'regexImport',
    title: '角色卡正则导入',
    desc: '导入角色卡里的正则规则作为本插件自己的显示层规则表，可增删改、排序、测试、导出。',
  },
];

function defaultConfig() {
  return {
    slim: false,
    summaryGuard: false,
    thinkFold: false,
    regexImport: false,

    // 上下文瘦身
    slimKeepTurns: 4, // 保留最近 N 轮不压缩
    slimKeepChars: 240, // 摘要里保留的字符数
    slimMinBlock: 900, // 单块超过多少字符才压
    slimCodeBlocks: true, // 是否压超长代码块
    slimToolResults: true, // 是否压工具输出 / 终端日志

    // 摘要守卫
    guardKeywords: [], // 必保关键词（用户配置）
    guardAutoNumbers: true, // 自动保护数字
    guardAutoPaths: true, // 自动保护文件路径
    guardAppendOriginal: true, // 丢失时把原文关键片段补回摘要

    // 思维链折叠
    foldMode: 'marker', // 'marker' 折叠成一行标记 | 'hide' 直接隐藏
    foldMarker: '（已折叠思考过程）',

  };
}

function defaultData() {
  return {
    rev: 0,
    config: defaultConfig(),
    rules: [], // 自定义显示层规则（角色卡导入 / 手工添加）
    nextRuleId: 1,
    stats: {
      slimRuns: 0,
      slimCharsSaved: 0,
      guardRuns: 0,
      guardHits: 0,
      lastSlimAt: 0,
      lastGuardAt: 0,
    },
  };
}

function clampInt(value, min, max, fallback) {
  var n = Number(value);
  if (!isFinite(n)) return fallback;
  n = Math.floor(n);
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

function normalizeRule(raw, index) {
  if (!raw || typeof raw !== 'object') return null;
  var pattern = typeof raw.pattern === 'string' ? raw.pattern : '';
  if (!pattern) return null;
  var flags = typeof raw.flags === 'string' ? raw.flags : '';
  flags = flags.replace(/[^gimsu]/g, '');
  var kinds = Array.isArray(raw.kinds) ? raw.kinds.map(String) : ['markdown'];
  kinds = kinds.filter(function (k) {
    return k === 'markdown' || k === 'thinking';
  });
  if (!kinds.length) kinds = ['markdown'];
  return {
    id: clampInt(raw.id, 1, 1e9, index + 1),
    name: typeof raw.name === 'string' ? raw.name : '规则 ' + (index + 1),
    enabled: raw.enabled !== false,
    pattern: pattern,
    replacement: typeof raw.replacement === 'string' ? raw.replacement : '',
    flags: flags,
    kinds: kinds,
    trimStrings: Array.isArray(raw.trimStrings) ? raw.trimStrings.map(String) : [],
    source: typeof raw.source === 'string' ? raw.source : 'manual',
  };
}

function normalizeData(raw) {
  var base = defaultData();
  if (!raw || typeof raw !== 'object') return base;

  var cfg = raw.config && typeof raw.config === 'object' ? raw.config : {};
  var def = defaultConfig();
  for (var key in def) {
    if (!Object.prototype.hasOwnProperty.call(def, key)) continue;
    var value = cfg[key];
    if (typeof def[key] === 'boolean') {
      base.config[key] = value === true;
    } else if (typeof def[key] === 'number') {
      base.config[key] = clampInt(value, 0, 1e7, def[key]);
    } else if (typeof def[key] === 'string') {
      base.config[key] = typeof value === 'string' ? value : def[key];
    } else if (Array.isArray(def[key])) {
      base.config[key] = Array.isArray(value)
        ? value.map(function (v) {
            return String(v);
          })
        : [];
    }
  }
  // 阈值范围收紧
  base.config.slimKeepTurns = clampInt(base.config.slimKeepTurns, 1, 100, 4);
  base.config.slimKeepChars = clampInt(base.config.slimKeepChars, 40, 4000, 240);
  base.config.slimMinBlock = clampInt(base.config.slimMinBlock, 100, 100000, 900);
  if (base.config.foldMode !== 'hide') base.config.foldMode = 'marker';
  if (!base.config.foldMarker) base.config.foldMarker = def.foldMarker;

  var rules = Array.isArray(raw.rules) ? raw.rules : [];
  var maxId = 0;
  base.rules = [];
  for (var i = 0; i < rules.length; i++) {
    var rule = normalizeRule(rules[i], i);
    if (!rule) continue;
    if (rule.id > maxId) maxId = rule.id;
    base.rules.push(rule);
  }
  base.nextRuleId = Math.max(clampInt(raw.nextRuleId, 1, 1e9, 1), maxId + 1);

  var stats = raw.stats && typeof raw.stats === 'object' ? raw.stats : {};
  for (var s in base.stats) {
    if (typeof base.stats[s] === 'number') {
      base.stats[s] = clampInt(stats[s], 0, 1e12, 0);
    }
  }
  base.rev = clampInt(raw.rev, 0, 1e12, 0);
  return base;
}

/* ---------------- 差量合并 ----------------
 * 管理页不能拿自己内存里的旧档整份覆盖磁盘：
 * 一旦页面初始值是默认空档，一次点击就会把其他开关和全部规则写成默认。
 * 因此拆成字段级差量，再叠到磁盘最新档上。
 */

function sameJson(a, b) {
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch (e) {
    return false;
  }
}

function diffPatch(before, after) {
  var b = before && typeof before === 'object' ? before : {};
  var a = after && typeof after === 'object' ? after : {};
  var patch = {};
  if (!sameJson(b.config, a.config)) {
    patch.config = {};
    var cfgA = a.config || {};
    var cfgB = b.config || {};
    for (var k in cfgA) {
      if (!Object.prototype.hasOwnProperty.call(cfgA, k)) continue;
      if (!sameJson(cfgB[k], cfgA[k])) patch.config[k] = cfgA[k];
    }
  }
  if (!sameJson(b.rules, a.rules)) patch.rules = a.rules;
  if (!sameJson(b.stats, a.stats)) patch.stats = a.stats;
  if (Number(b.nextRuleId) !== Number(a.nextRuleId)) patch.nextRuleId = a.nextRuleId;
  return patch;
}

function mergePatch(base, patch) {
  var src = normalizeData(base);
  var p = patch && typeof patch === 'object' ? patch : {};
  return normalizeData({
    rev: src.rev,
    config: Object.assign({}, src.config, p.config || {}),
    rules: p.rules !== undefined ? p.rules : src.rules,
    nextRuleId: p.nextRuleId !== undefined ? p.nextRuleId : src.nextRuleId,
    stats: p.stats !== undefined ? p.stats : src.stats,
  });
}

module.exports = {
  DIR_NAME: DIR_NAME,
  DATA_FILE: DATA_FILE,
  LOG_FILE: LOG_FILE,
  SNAPSHOT_FILE: SNAPSHOT_FILE,
  FEATURES: FEATURES,
  defaultConfig: defaultConfig,
  defaultData: defaultData,
  normalizeData: normalizeData,
  normalizeRule: normalizeRule,
  clampInt: clampInt,
  diffPatch: diffPatch,
  mergePatch: mergePatch,
  sameJson: sameJson,
};
