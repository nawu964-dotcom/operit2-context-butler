'use strict';

/*
 * Context Butler — 钩子读盘层
 *
 * 事故背景（2026-12-08 实测）：
 *   宿主执行每个钩子时都会重新 require 一次模块
 *   （日志：stage=require_module module=shared/stream.js from=main.js），
 *   于是拿到的是全新实例，模块里的 _state / _config 全是 null。
 *   原实现靠 UI 推送内存态生效，在钩子里永远读不到，
 *   导致「开关打开了但功能没生效」（prepare_display 5 次全 success 却返回 null）。
 *
 * 所以钩子必须自己读盘。storage.loadData 是异步的，好在宿主允许钩子返回 Promise
 * （MessageTransformHookReturn / PromptFinalizeHookReturn / SummaryGenerateHookReturn 均含 Promise）。
 *
 * 加一层极短缓存，避免同一次请求里多个钩子重复读盘；
 * 测试可 setLoader() 注入，不依赖 Tools.Files。
 */

var LOADER_TIMEOUT_MS = 300;

var _loader = null;
var _cache = null;
var _cacheAt = 0;
var _cacheLoader = null;

/** 测试注入：传 null 恢复默认读盘 */
function setLoader(fn) {
  _loader = typeof fn === 'function' ? fn : null;
  resetCache();
}

function resetCache() {
  _cache = null;
  _cacheAt = 0;
}

async function defaultLoad() {
  var storage = require('./storage');
  return await storage.loadData();
}

/**
 * 取当前存档（含 config / rules）。
 * 永不抛异常：任何失败都返回 null，钩子据此放行。
 */
async function current() {
  var now = Date.now();
  if (_cache && _cacheLoader === _loader && now - _cacheAt < LOADER_TIMEOUT_MS) {
    return _cache;
  }
  var data = null;
  try {
    data = await (_loader || defaultLoad)();
  } catch (e) {
    data = null;
  }
  _cache = data;
  _cacheAt = now;
  _cacheLoader = _loader;
  return data;
}

/** 只取 config，取不到返回 null */
async function currentConfig() {
  var data = await current();
  return data && data.config ? data.config : null;
}

/** 取 config + rules */
async function currentState() {
  var data = await current();
  if (!data) return null;
  return { config: data.config || null, rules: Array.isArray(data.rules) ? data.rules : [] };
}

module.exports = {
  setLoader: setLoader,
  resetCache: resetCache,
  current: current,
  currentConfig: currentConfig,
  currentState: currentState,
};
