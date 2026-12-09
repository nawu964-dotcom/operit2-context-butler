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

    // 瘦身白名单 / 黑名单
    slimKeepKeywords: [], // 命中这些关键词的内容不压
    slimSkipTools: [], // 这些工具的输出永不压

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
      // v1.2.0 新增明细
      lastSlimKind: '',
      lastSlimTouched: 0,
      lastGuardOutcome: '',
      lastGuardMissing: [],
      daily: {}, // { '2026-12-09': { slimRuns, slimCharsSaved, guardRuns, guardHits } }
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
  // 毫秒时间戳字段必须放宽上限：旧代码用 1e12 统一截断，
  // 而 1e12 对应的时间是 2001-09-09，于是「最近瘦身」永远显示 2001 年。
  var TIME_FIELDS = { lastSlimAt: 1, lastGuardAt: 1 };
  for (var s in base.stats) {
    if (typeof base.stats[s] === 'number') {
      var upper = TIME_FIELDS[s] ? 1e14 : 1e12;
      var v = clampInt(stats[s], 0, upper, 0);
      // 自愈：旧版本把时间戳截成 1e12（=2001-09-09），
      // 这种值没意义，直接清零而不是继续显示 2001 年。
      if (TIME_FIELDS[s] && v === 1e12) v = 0;
      base.stats[s] = v;
    } else if (typeof base.stats[s] === 'string') {
      base.stats[s] = typeof stats[s] === 'string' ? stats[s] : '';
    } else if (Array.isArray(base.stats[s])) {
      base.stats[s] = Array.isArray(stats[s])
        ? stats[s].map(function (v) {
            return String(v);
          })
        : [];
    }
  }
  // 按天明细：只保留合法日期键，最多 60 天
  base.stats.daily = {};
  var dailyRaw = stats.daily && typeof stats.daily === 'object' ? stats.daily : {};
  var days = Object.keys(dailyRaw).sort().slice(-60);
  for (var di = 0; di < days.length; di++) {
    var day = days[di];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    var rec = dailyRaw[day] || {};
    base.stats.daily[day] = {
      slimRuns: clampInt(rec.slimRuns, 0, 1e9, 0),
      slimCharsSaved: clampInt(rec.slimCharsSaved, 0, 1e12, 0),
      guardRuns: clampInt(rec.guardRuns, 0, 1e9, 0),
      guardHits: clampInt(rec.guardHits, 0, 1e9, 0),
    };
  }
  base.rev = clampInt(raw.rev, 0, 1e12, 0);
  return base;
}

/**
 * 安全的时间格式化。
 *
 * 宿主 JS 引擎实测存在 bug：new Date(ts).toLocaleString() 返回「9/9/2001」，年份错成 2001。
 * 因此不依赖 Date 的任何本地化方法：先试 Date 的 getter，年份不合理就用纯数学从时间戳直接算。
 */

function pad2(n) {
  n = Math.floor(Number(n) || 0);
  return n < 10 ? '0' + n : String(n);
}

/** 从毫秒时间戳直接算出 UTC+8 各字段（不经 Date） */
function civilFromMs(ms) {
  var t = Math.floor(Number(ms) / 1000) + 8 * 3600;
  var days = Math.floor(t / 86400);
  var secOfDay = t - days * 86400;

  var year = 1970;
  for (;;) {
    var leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    var ydays = leap ? 366 : 365;
    if (days < ydays) break;
    days -= ydays;
    year++;
  }
  var leapY = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  var mdays = [31, leapY ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  var month = 0;
  while (month < 12 && days >= mdays[month]) {
    days -= mdays[month];
    month++;
  }
  return {
    year: year,
    month: month + 1,
    day: days + 1,
    hour: Math.floor(secOfDay / 3600),
    minute: Math.floor((secOfDay % 3600) / 60),
    second: secOfDay % 60,
  };
}

/** 把毫秒时间戳格式化为 YYYY-MM-DD HH:mm:ss（不会因引擎 bug 出错） */
function formatTime(ms) {
  var num = Number(ms);
  if (!num || num <= 0) return '-';

  // 引擎可能只坏一部分（实测只错年份），所以必须整组字段与纯数学结果对一致才能信。
  var truth = civilFromMs(num);
  try {
    var d = new Date(num);
    var y = d.getFullYear();
    var mo = d.getMonth() + 1;
    var da = d.getDate();
    var hh = d.getHours();
    var mi = d.getMinutes();
    var se = d.getSeconds();
    var sane =
      typeof y === 'number' && y >= 2000 && y <= 2100 &&
      y === truth.year && mo === truth.month && da === truth.day;
    // 时分秒可能因真实时区与 UTC+8 不同而差异，不参与判定
    if (sane) {
      return (
        y + '-' + pad2(mo) + '-' + pad2(da) +
        ' ' + pad2(hh) + ':' + pad2(mi) + ':' + pad2(se)
      );
    }
  } catch (e) {}

  var c = civilFromMs(num);
  return (
    c.year + '-' + pad2(c.month) + '-' + pad2(c.day) +
    ' ' + pad2(c.hour) + ':' + pad2(c.minute) + ':' + pad2(c.second)
  );
}

/* ---------------- 统计小工具 ---------------- */

/** 本地日期 YYYY-MM-DD */
function todayKey(now) {
  var d = now instanceof Date ? now : new Date(now === undefined ? Date.now() : now);
  var m = d.getMonth() + 1;
  var day = d.getDate();
  return d.getFullYear() + '-' + (m < 10 ? '0' + m : m) + '-' + (day < 10 ? '0' + day : day);
}

/** 在 stats 上累加一次瘦身（总计 + 当天） */
function bumpSlimStats(stats, savedChars, kind, touched) {
  var st = stats || {};
  st.slimRuns = (st.slimRuns || 0) + 1;
  st.slimCharsSaved = (st.slimCharsSaved || 0) + (savedChars || 0);
  st.lastSlimAt = Date.now();
  st.lastSlimKind = kind || '';
  st.lastSlimTouched = touched || 0;
  var key = todayKey();
  st.daily = st.daily || {};
  var d = st.daily[key] || { slimRuns: 0, slimCharsSaved: 0, guardRuns: 0, guardHits: 0 };
  d.slimRuns = (d.slimRuns || 0) + 1;
  d.slimCharsSaved = (d.slimCharsSaved || 0) + (savedChars || 0);
  st.daily[key] = d;
  return st;
}

/** 在 stats 上累加一次守卫（总计 + 当天） */
function bumpGuardStats(stats, hit, missing) {
  var st = stats || {};
  st.guardRuns = (st.guardRuns || 0) + 1;
  if (hit) st.guardHits = (st.guardHits || 0) + 1;
  st.lastGuardAt = Date.now();
  st.lastGuardOutcome = hit ? 'patched' : 'ok';
  st.lastGuardMissing = Array.isArray(missing) ? missing.slice(0, 8) : [];
  var key = todayKey();
  st.daily = st.daily || {};
  var d = st.daily[key] || { slimRuns: 0, slimCharsSaved: 0, guardRuns: 0, guardHits: 0 };
  d.guardRuns = (d.guardRuns || 0) + 1;
  if (hit) d.guardHits = (d.guardHits || 0) + 1;
  st.daily[key] = d;
  return st;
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
  todayKey: todayKey,
  formatTime: formatTime,
  civilFromMs: civilFromMs,
  pad2: pad2,
  bumpSlimStats: bumpSlimStats,
  bumpGuardStats: bumpGuardStats,
  diffPatch: diffPatch,
  mergePatch: mergePatch,
  sameJson: sameJson,
};
