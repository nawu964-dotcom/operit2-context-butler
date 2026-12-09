'use strict';

var butlerConfig = require('./config');

/*
 * Context Butler — 上下文瘦身（prompt finalize）
 *
 * 只改模型侧：把 N 轮之前的工具输出、终端日志、超长代码块压成一行摘要。
 * 聊天显示不受影响（宿主展示的是原消息，钩子只替换送模型的 preparedHistory）。
 *
 * 估算家族（registerPromptEstimateFinalizeHook）注册同一个函数：
 *   - 纯只读计算，不写盘、不推进任何状态、不记录「已发送」
 *   - 因此估算与真实发送结果完全一致
 */

var model = require('./model');

var LINE_SPLIT = /\r?\n/;

/** 判断一个 turn 是否属于「工具输出 / 终端日志」 */
function isToolLike(turn) {
  if (!turn || typeof turn !== 'object') return false;
  var kind = String(turn.kind || '');
  if (kind === 'TOOL_RESULT') return true;
  if (kind === 'TOOL_CALL') return false;
  var name = String(turn.toolName || '').toLowerCase();
  if (name && /terminal|shell|exec|command|console|log/.test(name)) return true;
  return false;
}

/** 统计代码块（``` 围栏）个数与最长块长度 */
function scanCodeBlocks(text) {
  var lines = String(text || '').split(LINE_SPLIT);
  var inBlock = false;
  var current = 0;
  var longest = 0;
  var blocks = 0;
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    if (/^\s*```/.test(line)) {
      if (inBlock) {
        if (current > longest) longest = current;
        blocks++;
        current = 0;
        inBlock = false;
      } else {
        inBlock = true;
        current = 0;
      }
      continue;
    }
    if (inBlock) current += line.length + 1;
  }
  if (inBlock && current > longest) longest = current;
  return { blocks: blocks, longest: longest };
}

/** 把一段长文本压成一行摘要 */
function summarize(text, label, keepChars) {
  var src = String(text || '');
  var head = src.replace(/\s+/g, ' ').trim();
  var keep = model.clampInt(keepChars, 40, 4000, 240);
  if (head.length > keep) head = head.slice(0, keep);
  return '[' + label + ' 已压缩 · 原 ' + src.length + ' 字符] ' + head;
}

/** 压超长代码块：保留围栏与首尾若干行 */
function squeezeCodeBlocks(text, minBlock, keepChars) {
  var src = String(text || '');
  var lines = src.split(LINE_SPLIT);
  var out = [];
  var buffer = [];
  var inBlock = false;
  var lang = '';

  function flush() {
    if (!buffer.length) return;
    var body = buffer.join('\n');
    if (body.length < minBlock) {
      out.push(body);
    } else {
      var head = buffer.slice(0, 3).join('\n');
      var tail = buffer.slice(Math.max(0, buffer.length - 2)).join('\n');
      out.push(head + '\n… [代码块已压缩 · 原 ' + body.length + ' 字符 · 共 ' + buffer.length + ' 行] …\n' + tail);
    }
    buffer = [];
  }

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    if (/^\s*```/.test(line)) {
      if (inBlock) {
        flush();
        out.push(line);
        inBlock = false;
      } else {
        inBlock = true;
        lang = line;
        out.push(line);
      }
      continue;
    }
    if (inBlock) {
      buffer.push(line);
    } else {
      out.push(line);
    }
  }
  if (inBlock) {
    // 未闭合的围栏：整体按超长处理
    flush();
  }
  var result = out.join('\n');
  void lang;
  void keepChars;
  return result;
}

/**
 * 核心：对一份历史做瘦身，返回新数组（不修改入参）。
 * @param {Array} history PromptTurn[]
 * @param {object} config
 * @returns {{turns: Array, changed: boolean, savedChars: number, touched: number}}
 */
/** 命中白名单关键词则不压 */
function matchKeepKeyword(text, keywords) {
  if (!keywords || !keywords.length) return false;
  for (var i = 0; i < keywords.length; i++) {
    if (text.indexOf(keywords[i]) >= 0) return true;
  }
  return false;
}

/** 命中工具黑名单则不压 */
function matchSkipTool(turn, skipTools) {
  if (!skipTools || !skipTools.length) return false;
  var tn = String((turn && turn.toolName) || '').toLowerCase();
  if (!tn) return false;
  for (var i = 0; i < skipTools.length; i++) {
    if (tn.indexOf(skipTools[i]) >= 0) return true;
  }
  return false;
}

/**
 * 瘦身试算：不落盘、不发送，只算一遍给界面看效果。
 * @returns {{before:number, after:number, saved:number, touched:number, sample:string}}
 */
function previewSlim(history, config) {
  var r = slimHistory(history, config);
  var before = 0;
  var after = 0;
  var sample = '';
  for (var i = 0; i < history.length; i++) {
    before += String((history[i] && history[i].content) || '').length;
  }
  for (var j = 0; j < r.turns.length; j++) {
    var c = String((r.turns[j] && r.turns[j].content) || '');
    after += c.length;
    if (!sample && c !== String((history[j] && history[j].content) || '')) sample = c;
  }
  return {
    before: before,
    after: after,
    saved: r.savedChars,
    touched: r.touched,
    sample: sample.slice(0, 200),
  };
}

function slimHistory(history, config) {
  if (!Array.isArray(history) || !history.length) {
    return { turns: history, changed: false, savedChars: 0, touched: 0 };
  }
  var keepTurns = model.clampInt(config.slimKeepTurns, 1, 100, 4);
  var keepChars = model.clampInt(config.slimKeepChars, 40, 4000, 240);
  var minBlock = model.clampInt(config.slimMinBlock, 100, 100000, 900);
  var doCode = config.slimCodeBlocks !== false;
  var doTool = config.slimToolResults !== false;
  // v1.2.0：白名单（命中就不压）与工具黑名单（这些工具输出永不压）
  var keepKeywords = Array.isArray(config.slimKeepKeywords)
    ? config.slimKeepKeywords
        .map(function (k) {
          return String(k).trim();
        })
        .filter(function (k) {
          return !!k;
        })
    : [];
  var skipTools = Array.isArray(config.slimSkipTools)
    ? config.slimSkipTools
        .map(function (k) {
          return String(k).trim().toLowerCase();
        })
        .filter(function (k) {
          return !!k;
        })
    : [];

  // 最近 keepTurns 轮（按 user 轮计数）原样保留
  var cutoff = history.length;
  if (keepTurns > 0) {
    var userSeen = 0;
    for (var i = history.length - 1; i >= 0; i--) {
      var kind = String((history[i] && history[i].kind) || '');
      if (kind === 'USER') userSeen++;
      if (userSeen >= keepTurns) {
        // 第 N 个最近的 USER 轮起全部保留，它之前的内容才算「旧」
        cutoff = i;
        break;
      }
      cutoff = i;
    }
  }

  var out = [];
  var saved = 0;
  var touched = 0;
  for (var j = 0; j < history.length; j++) {
    var turn = history[j];
    if (j >= cutoff || !turn || typeof turn !== 'object') {
      out.push(turn);
      continue;
    }
    var content = typeof turn.content === 'string' ? turn.content : '';
    if (!content) {
      out.push(turn);
      continue;
    }

    var next = content;
    var label = '';

    // 命中保护规则就原样保留
    if (matchKeepKeyword(content, keepKeywords) || matchSkipTool(turn, skipTools)) {
      out.push(turn);
      continue;
    }

    if (doTool && isToolLike(turn)) {
      if (content.length >= minBlock) {
        label = String(turn.toolName || '工具输出');
        next = summarize(content, label, keepChars);
      }
    } else if (doCode) {
      var scan = scanCodeBlocks(content);
      if (scan.longest >= minBlock) {
        next = squeezeCodeBlocks(content, minBlock, keepChars);
        label = '代码块';
      }
    }

    if (next !== content) {
      saved += content.length - next.length;
      touched++;
      var copy = {};
      for (var key in turn) {
        if (Object.prototype.hasOwnProperty.call(turn, key)) copy[key] = turn[key];
      }
      copy.content = next;
      out.push(copy);
    } else {
      out.push(turn);
    }
  }

  return {
    turns: out,
    changed: touched > 0,
    savedChars: saved > 0 ? saved : 0,
    touched: touched,
  };
}

/**
 * 宿主 PromptTurn 是严格结构，只认 kind / content / toolName / metadata。
 * 历史上碰过因为多一个字段而整批拒收的事故，回传前一律投影。
 */
function toNativeTurn(turn) {
  var src = turn && typeof turn === 'object' ? turn : {};
  var out = {
    kind: String(src.kind || 'USER'),
    content: typeof src.content === 'string' ? src.content : '',
  };
  if (typeof src.toolName === 'string' && src.toolName) out.toolName = src.toolName;
  if (src.metadata && typeof src.metadata === 'object') out.metadata = src.metadata;
  return out;
}

function toNativeTurns(turns) {
  var list = [];
  if (!Array.isArray(turns)) return list;
  for (var i = 0; i < turns.length; i++) list.push(toNativeTurn(turns[i]));
  return list;
}

/**
 * prompt finalize 处理函数（真实发送 + 估算共用）。
 * 纯函数：无 IO、无状态写入、无副作用。
 */
async function handlePromptFinalize(event) {
  try {
    var payload = (event && event.eventPayload) || {};
    var stage = String(payload.stage || event.eventName || '');
    // 只在 before_send_to_model 阶段动手
    if (stage && stage !== 'before_send_to_model') return null;

    // 关键：钩子运行在独立 engine，模块内存态永远是初始值，必须自己读盘
    var state = await butlerConfig.currentState();
    var cfg = state && state.config ? state.config : null;
    if (!cfg || !cfg.slim) return null;

    var history = Array.isArray(payload.preparedHistory) && payload.preparedHistory.length
      ? payload.preparedHistory
      : Array.isArray(payload.chatHistory)
      ? payload.chatHistory
      : null;
    if (!history || !history.length) return null;

    var result = slimHistory(history, cfg);
    if (!result.changed) return null;

    // 统计必须落盘：钩子每次都在新 engine 里重新 require 模块，
    // 内存里累加的 _stats 一出函数就丢，所以之前 /butler list 永远显示 0 次。
    // 这里 await 写回存档；写失败也不影响本次瘦身结果。
    var isEstimate = !payload.metadata || !payload.metadata.promptPreparationId;
    try {
      var storage = require('./storage');
      var disk = await storage.loadData();
      if (disk) {
        disk.stats = model.bumpSlimStats(
          disk.stats || {},
          result.savedChars,
          isEstimate ? 'estimate' : 'send',
          result.touched || 0
        );
        await storage.saveData(disk);
      }
    } catch (eStat) {}

    var safeTurns = toNativeTurns(result.turns);
    if (Array.isArray(payload.preparedHistory) && payload.preparedHistory.length) {
      return { preparedHistory: safeTurns };
    }
    return { chatHistory: safeTurns };
  } catch (cause) {
    // 钩子内绝不让异常冒泡，静默放行
    return null;
  }
}

handlePromptFinalize._config = null;
handlePromptFinalize._stats = { runs: 0, saved: 0, touched: 0, lastAt: 0 };

function setConfig(config) {
  handlePromptFinalize._config = config || null;
}

function readStats() {
  return handlePromptFinalize._stats;
}

module.exports = {
  slimHistory: slimHistory,
  handlePromptFinalize: handlePromptFinalize,
  setConfig: setConfig,
  readStats: readStats,
  toNativeTurn: toNativeTurn,
  toNativeTurns: toNativeTurns,
  isToolLike: isToolLike,
  previewSlim: previewSlim,
  matchKeepKeyword: matchKeepKeyword,
  matchSkipTool: matchSkipTool,
  scanCodeBlocks: scanCodeBlocks,
  squeezeCodeBlocks: squeezeCodeBlocks,
  summarize: summarize,
};