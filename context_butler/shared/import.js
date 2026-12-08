'use strict';

/*
 * Context Butler — 角色卡正则导入
 *
 * 定位：本插件自己的「显示层规则表」，不重复宿主 Worldbook 的模型侧导入。
 *
 * 支持的输入形态：
 *   1. 角色卡 JSON：data.extensions.regex_scripts
 *   2. 角色卡 JSON：extensions.regex_scripts
 *   3. 裸规则数组：[{...}, {...}]
 *   4. 包装对象：{ "regex_scripts": [...] }
 *   5. 单条规则：{ "findRegex": "...", ... }
 *
 * 整批校验后追加并分配新 ID；非法规则明确报错，**不静默丢弃、不部分导入**。
 * placement 规则（按任务书字面）：
 *   - 忽略 slash-command placement (3)
 *   - 拒绝 placement (0)
 * 说明：宿主 Worldbook 的实现在本机找不到（25 个缓存包无 worldbook，
 * regex_scripts / findRegex / placement 全树 0 命中），因此这两条按任务书字面执行。
 */

var regex = require('./regex');

var SLASH_COMMAND_PLACEMENT = 3;
var REJECTED_PLACEMENT = 0;

function parseInput(text) {
  var raw = typeof text === 'string' ? text.trim() : '';
  if (!raw) return { ok: false, error: '内容为空' };
  var data;
  try {
    data = JSON.parse(raw);
  } catch (cause) {
    return { ok: false, error: '不是合法 JSON：' + (cause && cause.message ? cause.message : String(cause)) };
  }
  return { ok: true, data: data };
}

/** 从任意输入形态里定位规则数组 */
function locateRules(data) {
  if (Array.isArray(data)) return { ok: true, list: data, from: '裸规则数组' };
  if (!data || typeof data !== 'object') return { ok: false, error: '既不是数组也不是对象' };

  if (data.data && typeof data.data === 'object') {
    var ext1 = data.data.extensions;
    if (ext1 && Array.isArray(ext1.regex_scripts)) {
      return { ok: true, list: ext1.regex_scripts, from: 'data.extensions.regex_scripts' };
    }
  }
  if (data.extensions && Array.isArray(data.extensions.regex_scripts)) {
    return { ok: true, list: data.extensions.regex_scripts, from: 'extensions.regex_scripts' };
  }
  if (Array.isArray(data.regex_scripts)) {
    return { ok: true, list: data.regex_scripts, from: 'regex_scripts' };
  }
  // 单条规则
  if (typeof data.findRegex === 'string' || typeof data.pattern === 'string' || typeof data.scriptName === 'string') {
    return { ok: true, list: [data], from: '单条规则' };
  }
  return {
    ok: false,
    error: '找不到规则：需要 data.extensions.regex_scripts / extensions.regex_scripts / 裸数组 / {regex_scripts:[]} / 单条规则',
  };
}

/** 解析 SillyTavern 的 findRegex（形如 /pattern/flags） */
function splitFindRegex(findRegex) {
  var src = String(findRegex || '');
  if (src.length > 1 && src.charAt(0) === '/') {
    var last = src.lastIndexOf('/');
    if (last > 0) {
      return { pattern: src.slice(1, last), flags: src.slice(last + 1) };
    }
  }
  return { pattern: src, flags: '' };
}

/** 把一条 SillyTavern 规则转成本插件的规则形态（不分配 ID） */
function convertRule(raw, index) {
  var errors = [];
  if (!raw || typeof raw !== 'object') {
    return { ok: false, errors: ['第 ' + (index + 1) + ' 条不是对象'] };
  }

  // placement 过滤
  var placement = raw.placement;
  if (placement !== undefined && placement !== null) {
    var list = Array.isArray(placement) ? placement : [placement];
    var hasSlash = false;
    var hasReject = false;
    for (var i = 0; i < list.length; i++) {
      var p = Number(list[i]);
      if (p === SLASH_COMMAND_PLACEMENT) hasSlash = true;
      if (p === REJECTED_PLACEMENT) hasReject = true;
    }
    if (hasReject) {
      return { ok: false, errors: ['第 ' + (index + 1) + ' 条 placement 含 0（任务书要求拒绝）'] };
    }
    if (hasSlash && list.length === 1) {
      return { ok: true, skipped: true, reason: 'slash-command placement (3)，任务书要求忽略' };
    }
  }

  var name = typeof raw.scriptName === 'string' ? raw.scriptName : typeof raw.name === 'string' ? raw.name : '';
  var findRegex = typeof raw.findRegex === 'string' ? raw.findRegex : '';
  var pattern;
  var flags = '';
  if (findRegex) {
    var split = splitFindRegex(findRegex);
    pattern = split.pattern;
    flags = split.flags;
  } else if (typeof raw.pattern === 'string') {
    pattern = raw.pattern;
    flags = typeof raw.flags === 'string' ? raw.flags : '';
  } else {
    return { ok: false, errors: ['第 ' + (index + 1) + ' 条缺 findRegex / pattern'] };
  }

  if (!pattern) {
    return { ok: false, errors: ['第 ' + (index + 1) + ' 条 pattern 为空'] };
  }

  var replacement =
    typeof raw.replaceString === 'string'
      ? raw.replaceString
      : typeof raw.replacement === 'string'
      ? raw.replacement
      : '';

  // SillyTavern 的 trimStrings 是数组；本插件同名同义
  var trimStrings = Array.isArray(raw.trimStrings)
    ? raw.trimStrings.map(String)
    : typeof raw.trimStrings === 'string' && raw.trimStrings
    ? [raw.trimStrings]
    : [];

  // 显示层规则：markdownOnly / promptOnly 都不影响本插件的定位（只做显示层）
  var kinds = ['markdown'];
  if (raw.markdownOnly === false && raw.promptOnly !== true) {
    kinds = ['markdown', 'thinking'];
  }

  var rule = {
    name: name || '导入规则 ' + (index + 1),
    enabled: raw.disabled === true ? false : true,
    pattern: pattern,
    replacement: replacement,
    flags: String(flags || '').replace(/[^gimsu]/g, ''),
    kinds: kinds,
    trimStrings: trimStrings,
    source: 'import',
  };

  var check = regex.validateRule(rule);
  if (!check.ok) {
    var prefixed = [];
    for (var e = 0; e < check.errors.length; e++) {
      prefixed.push('第 ' + (index + 1) + ' 条：' + check.errors[e]);
    }
    return { ok: false, errors: prefixed };
  }
  rule.warnings = check.warnings;
  return { ok: true, rule: rule };
}

/**
 * 整批导入：全部校验通过才追加，任何一条非法都整批失败。
 * @param {string} text JSON 文本
 * @param {object} data 当前存档（会被复制，不原地改）
 * @returns {{ok: boolean, error?: string, errors?: string[], skipped?: string[], added?: Array, next?: object}}
 */
function importRules(text, data) {
  var parsed = parseInput(text);
  if (!parsed.ok) return { ok: false, error: parsed.error };

  var located = locateRules(parsed.data);
  if (!located.ok) return { ok: false, error: located.error };

  var list = located.list;
  if (!list.length) return { ok: false, error: '规则列表为空' };

  var converted = [];
  var skipped = [];
  var errors = [];
  for (var i = 0; i < list.length; i++) {
    var r = convertRule(list[i], i);
    if (!r.ok) {
      for (var j = 0; j < r.errors.length; j++) errors.push(r.errors[j]);
      continue;
    }
    if (r.skipped) {
      skipped.push('第 ' + (i + 1) + ' 条：' + r.reason);
      continue;
    }
    converted.push(r.rule);
  }

  // 不部分导入：有任何错误就整批失败
  if (errors.length) {
    return { ok: false, error: '共 ' + errors.length + ' 处错误，整批未导入', errors: errors, skipped: skipped };
  }
  if (!converted.length) {
    return { ok: false, error: '没有可导入的规则', skipped: skipped };
  }

  var next = {
    rev: data.rev,
    config: data.config,
    rules: (data.rules || []).slice(),
    nextRuleId: data.nextRuleId || 1,
    stats: data.stats,
  };
  for (var k = 0; k < converted.length; k++) {
    var item = converted[k];
    item.id = next.nextRuleId++;
    next.rules.push(item);
  }

  return {
    ok: true,
    from: located.from,
    added: converted,
    skipped: skipped,
    next: next,
  };
}

/** 导出为 JSON 数组，保持当前顺序 */
function exportRules(data) {
  var list = Array.isArray(data.rules) ? data.rules : [];
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var r = list[i];
    out.push({
      scriptName: r.name,
      findRegex: '/' + r.pattern + '/' + (r.flags || ''),
      replaceString: r.replacement,
      trimStrings: r.trimStrings || [],
      placement: 2,
      disabled: r.enabled === false,
      markdownOnly: true,
    });
  }
  return JSON.stringify(out, null, 2);
}

module.exports = {
  importRules: importRules,
  exportRules: exportRules,
  parseInput: parseInput,
  locateRules: locateRules,
  convertRule: convertRule,
  splitFindRegex: splitFindRegex,
  SLASH_COMMAND_PLACEMENT: SLASH_COMMAND_PLACEMENT,
  REJECTED_PLACEMENT: REJECTED_PLACEMENT,
};