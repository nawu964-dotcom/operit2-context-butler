'use strict';

/*
 * Context Butler — 内置显示层规则
 *
 * 全部满足宿主 Rust regex 约束：
 *   - 不用 lookaround、不用反向引用、不用原子组
 *   - 不匹配空串（量词都有下界）
 *   - ASCII 词边界一律写 (?-u:\b)
 *   - flags 只用 g i m s u
 *   - kinds 只用 markdown / thinking
 *
 * 打码一律替换成固定占位符（replacement 不支持按长度补齐，做不到等长）。
 */


function kindsMarkdown() {
  return ['markdown'];
}
function kindsThinking() {
  return ['thinking'];
}
function kindsBoth() {
  return ['markdown', 'thinking'];
}

/* ---------------- 思维链折叠 ----------------
 *
 * 说明：宿主规则是流式逐块应用、每个 text part 独立状态，
 * 跨块闭合标签的缓冲行为未在类型里说明。因此这里做两件事：
 *   1) thinking 语义块本身用 kinds:["thinking"] 的规则整体降级（最稳）；
 *   2) markdown 里的 <think>/<thinking> 标签用规则把标签本身换成标记。
 * 不做「整段思考内容靠正则吞掉」的写法，避免跨块状态导致漏内容。
 */

var FOLD_MARKER = '（已折叠思考过程）';
var FOLD_HIDE = '';

function foldRules(mode, marker) {
  var text = mode === 'hide' ? FOLD_HIDE : marker || FOLD_MARKER;
  var rules = [];
  if (mode === 'hide') {
    rules.push({
      name: '隐藏 thinking 语义块',
      pattern: '[\\s\\S]{1,}',
      replacement: '',
      flags: 'g',
      kinds: kindsThinking(),
    });
  } else {
    rules.push({
      name: '把 thinking 语义块压成一行标记',
      pattern: '[\\s\\S]{1,}',
      replacement: text,
      flags: 'g',
      kinds: kindsThinking(),
    });
  }
  // markdown 里残留的裸标签
  rules.push({
    name: '移除 <think> / <thinking> 开标签',
    pattern: '<think(?:ing)?>',
    replacement: text,
    flags: 'gi',
    kinds: kindsMarkdown(),
  });
  rules.push({
    name: '移除 </think> / </thinking> 闭标签',
    pattern: '</think(?:ing)?>',
    replacement: '',
    flags: 'gi',
    kinds: kindsMarkdown(),
  });
  return rules;
}

/* ---------------- 下发给宿主的精确字段白名单 ----------------
 *
 * 宿主 Rust 侧是严格反序列化：多一个字段整批拒收，直接把整次发送弄成 COMMAND_ERROR。
 * 实测报错：
 *   Invalid native transform xxx: unknown field `name`, expected one of
 *   `pattern`, `replacement`, `flags`, `kinds`, `trimStrings`
 * 所以内部怎么存（name / id / enabled / source 供界面用）都行，
 * 下发前必须经过这里投影成只含 5 个字段的对象。
 */

var NATIVE_FIELDS = ['pattern', 'replacement', 'flags', 'kinds', 'trimStrings'];

function toNativeRule(rule) {
  var src = rule && typeof rule === 'object' ? rule : {};
  var flags = String(src.flags || '').replace(/[^gimsu]/g, '');
  var kinds = Array.isArray(src.kinds) ? src.kinds : [];
  kinds = kinds
    .map(function (k) {
      return String(k);
    })
    .filter(function (k) {
      return k === 'markdown' || k === 'thinking';
    });
  if (!kinds.length) kinds = ['markdown'];
  return {
    pattern: String(src.pattern || ''),
    replacement: typeof src.replacement === 'string' ? src.replacement : '',
    flags: flags,
    kinds: kinds,
    trimStrings: Array.isArray(src.trimStrings)
      ? src.trimStrings.map(function (t) {
          return String(t);
        })
      : [],
  };
}

/** 一条规则是否能下发（不能让一条坏规则弄死整次发送） */
function isSendable(rule) {
  if (!rule || typeof rule.pattern !== 'string' || !rule.pattern) return false;
  if (!Array.isArray(rule.kinds) || !rule.kinds.length) return false;
  return true;
}

/**
 * 按当前配置产出最终规则列表（内置 + 用户自定义）。
 * @param {object} config
 * @param {Array} userRules
 */
function buildRules(config, userRules) {
  var rules = [];
  if (config && config.thinkFold) {
    rules = rules.concat(foldRules(config.foldMode, config.foldMarker));
  }
  if (config && config.regexImport && Array.isArray(userRules)) {
    for (var i = 0; i < userRules.length; i++) {
      var r = userRules[i];
      if (!r || r.enabled === false) continue;
      rules.push({
        name: r.name,
        pattern: r.pattern,
        replacement: r.replacement,
        flags: r.flags || '',
        kinds: Array.isArray(r.kinds) && r.kinds.length ? r.kinds : ['markdown'],
        trimStrings: Array.isArray(r.trimStrings) ? r.trimStrings : [],
      });
    }
  }
  // 入口投影：只保留宿主认的 5 个字段，并扔掉没法下发的条目
  var out = [];
  for (var n = 0; n < rules.length; n++) {
    var native = toNativeRule(rules[n]);
    if (!isSendable(native)) continue;
    out.push(native);
  }
  return out;
}

module.exports = {
  NATIVE_FIELDS: NATIVE_FIELDS,
  toNativeRule: toNativeRule,
  isSendable: isSendable,
  foldRules: foldRules,
  buildRules: buildRules,
};