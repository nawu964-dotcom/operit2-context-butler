'use strict';

/*
 * Context Butler — 存储层
 * 用 ToolPkg.getSpaceDataDir() / getLocalDataDir() + Tools.Files 读写 JSON，
 * 与已验证的气泡插件同一套写法。
 */

var model = require('./model');

var cachedDir = '';

function baseDir() {
  var candidates = [];
  try {
    if (typeof ToolPkg !== 'undefined' && ToolPkg && typeof ToolPkg.getSpaceDataDir === 'function') {
      var s = ToolPkg.getSpaceDataDir();
      if (typeof s === 'string' && s.trim()) candidates.push(s);
    }
  } catch (e) {}
  try {
    if (typeof ToolPkg !== 'undefined' && ToolPkg && typeof ToolPkg.getLocalDataDir === 'function') {
      var l = ToolPkg.getLocalDataDir();
      if (typeof l === 'string' && l.trim()) candidates.push(l);
    }
  } catch (e2) {}
  for (var i = 0; i < candidates.length; i++) {
    var v = candidates[i].replace(/[\\/]+$/, '');
    if (v) return v;
  }
  return '';
}

async function resolveDir() {
  if (cachedDir) return cachedDir;
  var base = baseDir();
  if (!base) throw new Error('拿不到插件数据目录');
  var dir = base + '/' + model.DIR_NAME;
  try {
    await Tools.Files.mkdir(dir, true);
  } catch (e) {}
  cachedDir = dir;
  return dir;
}

/**
 * Tools.Files.read 返回 FileContentData 对象（{path, content, size}），
 * 不能直接 String()，必须统一兜住。
 */
async function readText(path) {
  var raw = await Tools.Files.read(path);
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'string') return raw;
  var obj = raw;
  if (typeof obj.content === 'string') return obj.content;
  if (typeof obj.text === 'string') return obj.text;
  var text = String(raw);
  var firstBreak = text.indexOf('\n');
  if (firstBreak > 0 && text.indexOf('{') > firstBreak) return text.slice(firstBreak + 1);
  return text;
}

async function writeText(path, text) {
  await Tools.Files.write(path, text);
}

async function loadData() {
  try {
    var dir = await resolveDir();
    var text = (await readText(dir + '/' + model.DATA_FILE)).trim();
    if (!text) return model.defaultData();
    return model.normalizeData(JSON.parse(text));
  } catch (e) {
    return model.defaultData();
  }
}

async function saveData(data) {
  var dir = await resolveDir();
  var payload = model.normalizeData(data);

  var onDisk = 0;
  try {
    var text = (await readText(dir + '/' + model.DATA_FILE)).trim();
    if (text) onDisk = Number(JSON.parse(text).rev) || 0;
  } catch (e) {
    onDisk = 0;
  }
  payload.rev = Math.max(payload.rev, onDisk) + 1;

  try {
    await writeText(dir + '/' + model.SNAPSHOT_FILE, JSON.stringify(payload, null, 2));
  } catch (e2) {}

  await writeText(dir + '/' + model.DATA_FILE, JSON.stringify(payload, null, 2));
  return payload;
}

async function appendLog(line) {
  try {
    var dir = await resolveDir();
    var path = dir + '/' + model.LOG_FILE;
    var old = '';
    try {
      old = await readText(path);
    } catch (e) {
      old = '';
    }
    var lines = old ? old.split('\n') : [];
    lines.push(new Date().toISOString() + '  ' + line);
    if (lines.length > 40) lines = lines.slice(lines.length - 40);
    await writeText(path, lines.join('\n'));
  } catch (e3) {}
}

async function readLog() {
  try {
    var dir = await resolveDir();
    return await readText(dir + '/' + model.LOG_FILE);
  } catch (e) {
    return '';
  }
}

module.exports = {
  resolveDir: resolveDir,
  readText: readText,
  writeText: writeText,
  loadData: loadData,
  saveData: saveData,
  appendLog: appendLog,
  readLog: readLog,
};
