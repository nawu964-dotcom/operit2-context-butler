'use strict';

/*
 * Context Butler — 显示侧流式变换（registerMessageStreamTransform）
 *
 * 宿主契约（toolpkg.d.ts 原文）：
 *   - "Prepares a native program without receiving or retaining generated text."
 *     → 钩子拿不到正文，只拿 context 元数据；真正替换在 Rust 侧
 *   - 返回 TextTransformBatch：programs（去重后的规则管线池）+ messagePrograms
 *     （为每个输入 context 按序选一个 program 下标）
 *   - "Accepts immediate or asynchronous preparation, never per-chunk callbacks."
 *
 * 「同一 context 必须返回同一结果」：类型里没有这句注释，但宿主会缓存 program，
 * 所以本实现保证确定性 —— 同一个 config + 同一个 context 永远产出同一个 program 下标，
 * 不依赖时间、随机数或任何可变状态。
 *
 * 关于 markdownOnly：类型里不存在该字段；`kinds` 的语义就是「选 markdown / thinking / 两者」，
 * 因此「只改显示不动存储」是靠 kinds 语义 + 钩子本身只作用于显示层实现的。
 */

var builtins = require('./builtins');
var butlerConfig = require('./config');

/**
 * 由当前配置与用户规则算出「规则管线」。
 * 纯函数，输出只取决于入参 → 确定性。
 */
function buildProgram(config, userRules) {
  var rules = builtins.buildRules(config, userRules);
  return { rules: rules };
}

/**
 * 钩子处理函数。
 * @param {object} event MessageStreamTransformEvent
 * @returns {{programs: Array, messagePrograms: number[]}|null}
 */
async function handleStreamTransform(event) {
  try {
    var payload = (event && event.eventPayload) || {};
    var messages = Array.isArray(payload.messages) ? payload.messages : [];
    if (!messages.length) return null;

    // 关键：钩子运行在独立 engine，模块内存态永远是初始值，必须自己读盘
    var state = (await butlerConfig.currentState()) || handleStreamTransform._state || {};
    var config = state.config;
    if (!config) return null;

    // 三类显示层功能全关 → 整批拒绝（返回 null = declines the entire batch）
    var anyOn = !!(config.thinkFold || config.regexImport);
    if (!anyOn) return null;

    var program = buildProgram(config, state.rules);
    if (!program.rules.length) return null;

    // 所有 context 共用同一个 program（确定性：下标恒为 0）
    var messagePrograms = [];
    for (var i = 0; i < messages.length; i++) {
      messagePrograms.push(0);
    }

    // 诊断：内存记录会随模块重新 require 而丢失，
    // 所以必须 await 落盘，否则永远无法区分
    // 「钩子没跑」与「跑了但 Rust 没应用」。
    // 诊断：把完整 batch 原样落盘，便于对照宿主到底收到了什么。
    try {
      var storage = require('./storage');
      var batchPreview = { programs: [{ rules: program.rules }], messagePrograms: messagePrograms };
      await storage.appendLog(
        'display: msgs=' + messages.length +
          ' senders=' + messages.map(function (m) { return String(m.sender || '?') + '@' + String(m.depth); }).join(',') +
          ' rules=' + program.rules.length +
          ' json=' + JSON.stringify(batchPreview).slice(0, 220)
      );
    } catch (e0) {}

    return {
      programs: [program],
      messagePrograms: messagePrograms,
    };
  } catch (cause) {
    return null;
  }
}

handleStreamTransform._state = { config: null, rules: [] };

function setState(config, rules) {
  handleStreamTransform._state = {
    config: config || null,
    rules: Array.isArray(rules) ? rules : [],
  };
}

function readDiag() {
  return handleStreamTransform._diag || { n: 0, last: '' };
}

function readState() {
  return handleStreamTransform._state;
}

module.exports = {
  handleStreamTransform: handleStreamTransform,
  buildProgram: buildProgram,
  setState: setState,
  readState: readState,
  readDiag: readDiag,
};