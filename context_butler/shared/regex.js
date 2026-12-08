'use strict';

/*
 * Context Butler — 显示层规则校验与预览
 *
 * 宿主在 Rust 侧用 regex crate 执行规则，注释原文：
 *   "Uses Rust regex syntax; unsupported assertions and empty matches are rejected."
 * 所以本模块在 JS 侧做「尽量接近」的预校验，把必然被拒的模式挡在导入之前，
 * 避免一条坏规则导致整批消息回退为不变换。
 *
 * 不支持的特性（Rust regex crate）：
 *   - lookahead (?=)(?!) / lookbehind (?<=)(?<!)
 *   - 反向引用 \1 \k<name>
 *   - 原子组 (?>...) / 条件组 (?(1)...)
 *   - 匹配空串（宿主直接拒绝）
 *
 * ASCII 词边界必须写 (?-u:\b)；内联 flag 写 (?i) (?s) (?m)。
 * 这些都是 Rust 独有语法，JS 正则不认，所以预览前要先翻译。
 */

var UNSUPPORTED = [
  { re: /\(\?=/, why: 'lookahead (?=) 不被 Rust regex 支持' },
  { re: /\(\?!/, why: 'negative lookahead (?!) 不被 Rust regex 支持' },
  { re: /\(\?<=/, why: 'lookbehind (?<=) 不被 Rust regex 支持' },
  { re: /\(\?<!/, why: 'negative lookbehind (?<!) 不被 Rust regex 支持' },
  { re: /\(\?>/, why: '原子组 (?>...) 不被 Rust regex 支持' },
  { re: /\(\?\(/, why: '条件组 (?(...)...) 不被 Rust regex 支持' },
  { re: /\\[1-9]/, why: '反向引用 \\1..\\9 不被 Rust regex 支持' },
  { re: /\\k</, why: '命名反向引用 \\k<name> 不被 Rust regex 支持' },
  { re: /\\G/, why: '\\G 不被 Rust regex 支持' },
  { re: /\\Z/, why: '\\Z 不被 Rust regex 支持（用 \\z 或 $）' },
  { re: /\\z/, why: '\\z 不被 Rust regex 支持（用 $）' },
];

var ALLOWED_FLAGS = 'gimsu';
var ALLOWED_KINDS = ['markdown', 'thinking'];

/** 把 Rust 正则翻译成 JS 能编译的近似形式（仅用于预览与空串检测） */
function toJsPattern(pattern) {
  var src = String(pattern || '');
  var extraFlags = '';
  // (?-u:...) → (...)，并记下 ASCII 语义
  src = src.replace(/\(\?-u:/g, '(');
  src = src.replace(/\(\?u:/g, '(');
  // 内联 flag：(?i) (?s) (?m) (?x)
  src = src.replace(/\(\?([ismx]+)\)/g, function (_, flags) {
    if (flags.indexOf('i') >= 0) extraFlags += 'i';
    if (flags.indexOf('m') >= 0) extraFlags += 'm';
    if (flags.indexOf('s') >= 0) extraFlags += 's';
    return '';
  });
  // 分组内联 flag：(?i:...) → (?:...)
  src = src.replace(/\(\?[ismx]+:/g, '(?:');
  // Rust 命名组 (?P<name>...) → JS (?<name>...)
  src = src.replace(/\(\?P</g, '(?<');
  // Rust 的 \z / \Z 已在 UNSUPPORTED 里报错，这里仅防编译崩
  src = src.replace(/\\z/g, '$').replace(/\\Z/g, '$');
  return { source: src, extraFlags: extraFlags };
}

function mergeFlags(base, extra) {
  var out = '';
  var all = String(base || '') + String(extra || '');
  for (var i = 0; i < all.length; i++) {
    var c = all.charAt(i);
    if (out.indexOf(c) < 0) out += c;
  }
  return out;
}

/**
 * 校验一条显示层规则。
 * @returns {{ok: boolean, errors: string[], warnings: string[]}}
 */
function validateRule(rule) {
  var errors = [];
  var warnings = [];
  if (!rule || typeof rule !== 'object') {
    return { ok: false, errors: ['规则不是对象'], warnings: warnings };
  }

  var pattern = typeof rule.pattern === 'string' ? rule.pattern : '';
  if (!pattern) {
    errors.push('pattern 不能为空');
  } else {
    for (var i = 0; i < UNSUPPORTED.length; i++) {
      if (UNSUPPORTED[i].re.test(pattern)) {
        errors.push(UNSUPPORTED[i].why);
      }
    }
    // (?-u:...) 内不允许非 ASCII 字面量
    var inline = pattern.match(/\(\?-u:([^)]*)\)/g);
    if (inline) {
      for (var j = 0; j < inline.length; j++) {
        if (/[^\x00-\x7F]/.test(inline[j])) {
          errors.push('(?-u:...) 内不能出现非 ASCII 字符：' + inline[j]);
        }
      }
    }
    // 裸 \b 提醒（Unicode 边界会误伤中文）
    if (/\\b/.test(pattern) && !/\(\?-u:\\b\)/.test(pattern)) {
      warnings.push('裸 \\b 是 Unicode 词边界，中文场景建议改成 (?-u:\\b)');
    }

    // 翻译成 JS 做语法与空串检测
    var translated = toJsPattern(pattern);
    var flags = String(rule.flags || '').replace(/[^gimsu]/g, '');
    var jsFlags = mergeFlags(flags, translated.extraFlags);
    // 空串检测不能用 g（g 会改变 lastIndex 语义但不影响 test 空串），直接试
    try {
      var probe = new RegExp(translated.source, jsFlags.replace(/g/g, ''));
      if (probe.test('')) {
        errors.push('模式能匹配空串，宿主会直接拒绝（请给量词加下界，如 {1,} / +）');
      }
    } catch (cause) {
      errors.push(
        '语法无法通过（Rust 侧大概率也会拒）：' + (cause && cause.message ? cause.message : String(cause))
      );
    }
  }

  var rawFlags = typeof rule.flags === 'string' ? rule.flags : '';
  for (var f = 0; f < rawFlags.length; f++) {
    if (ALLOWED_FLAGS.indexOf(rawFlags.charAt(f)) < 0) {
      errors.push('flags 含非法字符 "' + rawFlags.charAt(f) + '"（只允许 g i m s u）');
    }
  }

  var kinds = Array.isArray(rule.kinds) ? rule.kinds : [];
  if (!kinds.length) warnings.push('kinds 为空，规则可能不生效');
  for (var k = 0; k < kinds.length; k++) {
    if (ALLOWED_KINDS.indexOf(String(kinds[k])) < 0) {
      errors.push('kinds 含非法值 "' + kinds[k] + '"（只允许 markdown / thinking）');
    }
  }

  var replacement = typeof rule.replacement === 'string' ? rule.replacement : '';
  if (/\$\{/.test(replacement)) {
    errors.push('replacement 不支持 ${...}（只支持 $0 / $1 / $<name>）');
  }

  if (rule.trimStrings !== undefined && !Array.isArray(rule.trimStrings)) {
    errors.push('trimStrings 必须是字符串数组');
  }

  return { ok: errors.length === 0, errors: errors, warnings: warnings };
}

/**
 * JS 侧试运行，供管理页「测试」按钮预览效果。
 * 近似预览，真正执行在宿主 Rust 侧。
 */
function previewRule(rule, sample) {
  var check = validateRule(rule);
  if (!check.ok) return { ok: false, errors: check.errors, output: '' };
  var text = typeof sample === 'string' ? sample : '';
  if (!text) return { ok: true, errors: [], output: '' };

  var translated = toJsPattern(rule.pattern);
  var flags = mergeFlags(String(rule.flags || '').replace(/[^gimsu]/g, ''), translated.extraFlags);
  try {
    var re = new RegExp(translated.source, flags);
    var out = text.replace(re, rule.replacement || '');
    if (Array.isArray(rule.trimStrings)) {
      for (var i = 0; i < rule.trimStrings.length; i++) {
        var t = rule.trimStrings[i];
        if (t) out = out.split(t).join('');
      }
    }
    return { ok: true, errors: [], output: out };
  } catch (cause) {
    return {
      ok: false,
      errors: ['预览失败（宿主 Rust 侧行为可能不同）：' + (cause && cause.message ? cause.message : String(cause))],
      output: '',
    };
  }
}

module.exports = {
  validateRule: validateRule,
  previewRule: previewRule,
  toJsPattern: toJsPattern,
  mergeFlags: mergeFlags,
  ALLOWED_FLAGS: ALLOWED_FLAGS,
  ALLOWED_KINDS: ALLOWED_KINDS,
};