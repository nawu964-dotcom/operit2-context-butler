'use strict';

/*
 * Context Butler — 管理页（Compose DSL）
 *
 * 硬约束：
 *   - 图标只用 Material PascalCase（Settings / Check / Delete / Edit / Add ...）
 *   - 子节点必须全部传进 content
 *   - 输入框用宿主 UI.TextField，不自己拼 EditText
 *   - 48dp 只加在面板里的真按钮上，不撑高任何常驻条
 *   - 不加多余常驻按键
 *   - 状态提示几秒后自动消失
 */

var model = require('../shared/model');
var storage = require('../shared/storage');
var regex = require('../shared/regex');
var importer = require('../shared/import');
var slim = require('../shared/slim');
var guard = require('../shared/guard');

var IPC_APPLY = 'context_butler.apply_config';

var TAP = 48;
var TOAST_MS = 3000;

function Page(ctx) {
  try {
    return build(ctx);
  } catch (cause) {
    var UI = ctx.UI;
    return UI.ScrollArea({
      fillMaxSize: true,
      content: UI.Column({
        fillMaxWidth: true,
        padding: 20,
        spacing: 12,
        content: [
          UI.Text({ text: '上下文管家崩了', style: 'titleLarge' }),
          UI.Text({ text: String((cause && cause.message) || cause || '未知错误') }),
          UI.Text({ text: '把这段文字发回给作者就能定位问题。' }),
        ],
      }),
    });
  }
}

function build(ctx) {
  var UI = ctx.UI;
  var tap = ctx.Modifier.defaultMinSize(TAP, TAP);

  var dataState = ctx.useState('data', model.defaultData());
  var data = dataState[0];
  var setData = dataState[1];

  var toastState = ctx.useState('toast', '');
  var toast = toastState[0];
  var setToast = toastState[1];

  var editState = ctx.useState('edit', null);
  var edit = editState[0];
  var setEdit = editState[1];

  var importState = ctx.useState('importText', '');
  var importText = importState[0];
  var setImportText = importState[1];

  var testState = ctx.useState('testSample', '这里有一段测试文本，可以放 <think>思考</think> 这样的标签。');
  var testSample = testState[0];
  var setTestSample = testState[1];

  var testOutState = ctx.useState('testOut', '');
  var testOut = testOutState[0];
  var setTestOut = testOutState[1];

  var kwState = ctx.useState('kw', '');
  var kw = kwState[0];
  var setKw = kwState[1];

  var timerRef = ctx.useRef('toastTimer', null);

  function showToast(text) {
    setToast(text);
    try {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(function () {
        setToast('');
      }, TOAST_MS);
    } catch (e) {}
  }

  /* ---------- 差量合并（防止用默认空档覆盖磁盘）---------
   * 历史缺陷：页面初始值是 defaultData()，且从不读盘，
   * 一旦在这个状态下点开关，整份存档会被写成默认值，
   * 另外四个开关与全部规则无声丢失。
   * 修法：页面挂载先读盘；写盘前把改动拆成差量，
   * 再叠到磁盘最新档上，从根上消除覆盖风险。
   */

  // 首次挂载读一次磁盘：页面看到的就是真档，不是默认值
  ctx.useEffect(
    'loadOnce',
    function () {
      var alive = true;
      storage
        .loadData()
        .then(function (fresh) {
          if (alive && fresh) setData(model.normalizeData(fresh));
        })
        .catch(function () {});
      return function () {
        alive = false;
      };
    },
    []
  );

  // 跨引擎推送：UI 引擎和 main 引擎各自一份模块实例，  // 跨引擎推送：UI 引擎和 main 引擎各自一份模块实例，
  // 钩子跑在 main 引擎里，所以必须走 ToolPkg.ipc，不能靠 require('../main')
  function pushToMain(payload) {
    try {
      if (typeof ToolPkg !== 'undefined' && ToolPkg && ToolPkg.ipc && typeof ToolPkg.ipc.call === 'function') {
        return ToolPkg.ipc.call(IPC_APPLY, { data: payload }).catch(function () {});
      }
    } catch (e) {}
    // 宿主没有 ipc 时的兜底：同引擎直接推（Node 自测环境走这条）
    try {
      require('../main').applyConfig(payload);
    } catch (e2) {}
    return Promise.resolve();
  }

  function apply(next, message) {
    var patch = model.diffPatch(data, next);
    // 没有实质改动（点了没变化的开关）就不要写盘，避免 rev 空涨
    if (!patch.config && patch.rules === undefined && patch.stats === undefined && patch.nextRuleId === undefined) {
      if (message) showToast(message);
      return;
    }
    var optimistic = model.normalizeData(next);
    setData(optimistic);
    // 先乐观推给 main 引擎，保证开关立刻生效；随后落盘并用带新 rev 的档再推一次
    pushToMain(optimistic);
    storage
      .loadData()
      .then(function (disk) {
        // 以磁盘为基底只叠本次改动，不用内存里的旧档整份覆盖
        var base = Number(disk && disk.rev) > Number(data && data.rev) ? disk : data;
        return storage.saveData(model.mergePatch(base, patch));
      })
      .then(function (saved) {
        setData(saved);
        return pushToMain(saved);
      })
      .catch(function () {});
    if (message) showToast(message);
  }

  function toggleFeature(id, value) {
    var next = model.normalizeData({
      rev: data.rev,
      config: Object.assign({}, data.config),
      rules: data.rules,
      nextRuleId: data.nextRuleId,
      stats: data.stats,
    });
    next.config[id] = value;
    var feat = model.FEATURES.filter(function (f) {
      return f.id === id;
    })[0];
    apply(next, (feat ? feat.title : id) + (value ? ' 已开启' : ' 已关闭'));
  }

  /* ---------- 卡片 ---------- */
  function card(title, children) {
    return UI.Card({
      fillMaxWidth: true,
      content: UI.Column({
        fillMaxWidth: true,
        padding: 16,
        spacing: 10,
        content: [UI.Text({ text: title, style: 'titleMedium' })].concat(children),
      }),
    });
  }

  function featureCard(feat) {
    var on = data.config[feat.id] === true;
    return card(feat.title, [
      UI.Text({ text: feat.desc, style: 'bodySmall' }),
      UI.Row({
        spacing: 10,
        verticalAlignment: 'center',
        content: [
          UI.Switch({
            checked: on,
            onCheckedChange: function (value) {
              toggleFeature(feat.id, value);
            },
          }),
          UI.Text({
            text: on ? '当前：已开启' : '当前：已关闭',
            style: 'bodyMedium',
          }),
        ],
      }),
    ]);
  }

  /* ---------- 瘦身后参数 ---------- */
  function slimExtras() {
    if (!data.config.slim) return [];
    return [
      UI.TextField({
        label: '保留最近几轮不压缩（1-100）',
        value: String(data.config.slimKeepTurns),
        onValueChange: function (v) {
          var next = model.normalizeData({
            rev: data.rev,
            config: Object.assign({}, data.config, { slimKeepTurns: Number(v) }),
            rules: data.rules,
            nextRuleId: data.nextRuleId,
            stats: data.stats,
          });
          setData(next);
        },
        singleLine: true,
        fillMaxWidth: true,
      }),
      UI.TextField({
        label: '摘要保留字符数（40-4000）',
        value: String(data.config.slimKeepChars),
        onValueChange: function (v) {
          var next = model.normalizeData({
            rev: data.rev,
            config: Object.assign({}, data.config, { slimKeepChars: Number(v) }),
            rules: data.rules,
            nextRuleId: data.nextRuleId,
            stats: data.stats,
          });
          setData(next);
        },
        singleLine: true,
        fillMaxWidth: true,
      }),
      UI.TextField({
        label: '单块超过多少字符才压（100-100000）',
        value: String(data.config.slimMinBlock),
        onValueChange: function (v) {
          var next = model.normalizeData({
            rev: data.rev,
            config: Object.assign({}, data.config, { slimMinBlock: Number(v) }),
            rules: data.rules,
            nextRuleId: data.nextRuleId,
            stats: data.stats,
          });
          setData(next);
        },
        singleLine: true,
        fillMaxWidth: true,
      }),
      UI.Row({
        spacing: 10,
        verticalAlignment: 'center',
        content: [
          UI.Switch({
            checked: data.config.slimToolResults !== false,
            onCheckedChange: function (value) {
              var next = model.normalizeData({
                rev: data.rev,
                config: Object.assign({}, data.config, { slimToolResults: value }),
                rules: data.rules,
                nextRuleId: data.nextRuleId,
                stats: data.stats,
              });
              apply(next, value ? '已压工具输出' : '不压工具输出');
            },
          }),
          UI.Text({ text: '压工具输出 / 终端日志', style: 'bodyMedium' }),
        ],
      }),
      UI.Row({
        spacing: 10,
        verticalAlignment: 'center',
        content: [
          UI.Switch({
            checked: data.config.slimCodeBlocks !== false,
            onCheckedChange: function (value) {
              var next = model.normalizeData({
                rev: data.rev,
                config: Object.assign({}, data.config, { slimCodeBlocks: value }),
                rules: data.rules,
                nextRuleId: data.nextRuleId,
                stats: data.stats,
              });
              apply(next, value ? '已压超长代码块' : '不压代码块');
            },
          }),
          UI.Text({ text: '压超长代码块', style: 'bodyMedium' }),
        ],
      }),
      UI.Text({
        text: '只改模型侧，聊天显示保持原样。',
        style: 'bodySmall',
      }),
    ];
  }

  /* ---------- 守卫参数 ---------- */
  function guardExtras() {
    if (!data.config.summaryGuard) return [];
    var kwChips = (data.config.guardKeywords || []).map(function (item, idx) {
      return UI.Surface({
        key: 'kw-' + idx,
        shape: { type: 'pill' },
        content: UI.Row({
          verticalAlignment: 'center',
          spacing: 6,
          padding: { start: 10, end: 4, top: 4, bottom: 4 },
          content: [
            UI.Text({ text: item, style: 'labelMedium' }),
            UI.IconButton({
              name: '移除必保关键词 ' + item,
              icon: UI.Icon({ name: 'Close', size: 16 }),
              onClick: function () {
                var list = (data.config.guardKeywords || []).slice();
                list.splice(idx, 1);
                var next = model.normalizeData({
                  rev: data.rev,
                  config: Object.assign({}, data.config, { guardKeywords: list }),
                  rules: data.rules,
                  nextRuleId: data.nextRuleId,
                  stats: data.stats,
                });
                apply(next, '已移除关键词');
              },
              variant: 'tertiary',
              size: 'extra-small',
            }),
          ],
        }),
      });
    });

    return [
      UI.Text({ text: '必保关键词（摘要里丢了就补回原文片段）', style: 'bodyMedium' }),
      kwChips.length ? UI.FlowRow({ spacing: 8, runSpacing: 8, fillMaxWidth: true, content: kwChips }) : null,
      UI.Row({
        spacing: 8,
        verticalAlignment: 'center',
        content: [
          UI.TextField({
            label: '加一个关键词',
            value: kw,
            onValueChange: setKw,
            singleLine: true,
            fillMaxWidth: true,
          }),
          UI.Button({
            text: '添加',
            modifier: tap,
            onClick: function () {
              var v = String(kw || '').trim();
              if (!v) {
                showToast('关键词不能为空');
                return;
              }
              var list = (data.config.guardKeywords || []).slice();
              if (list.indexOf(v) >= 0) {
                showToast('已在列表里');
                return;
              }
              list.push(v);
              var next = model.normalizeData({
                rev: data.rev,
                config: Object.assign({}, data.config, { guardKeywords: list }),
                rules: data.rules,
                nextRuleId: data.nextRuleId,
                stats: data.stats,
              });
              apply(next, '已添加关键词');
              setKw('');
            },
          }),
        ],
      }),
      UI.Row({
        spacing: 10,
        verticalAlignment: 'center',
        content: [
          UI.Switch({
            checked: data.config.guardAutoNumbers !== false,
            onCheckedChange: function (value) {
              var next = model.normalizeData({
                rev: data.rev,
                config: Object.assign({}, data.config, { guardAutoNumbers: value }),
                rules: data.rules,
                nextRuleId: data.nextRuleId,
                stats: data.stats,
              });
              apply(next, value ? '自动保护数字与决策词' : '只保护关键词');
            },
          }),
          UI.Text({ text: '自动保护数字与决策词', style: 'bodyMedium' }),
        ],
      }),
      UI.Row({
        spacing: 10,
        verticalAlignment: 'center',
        content: [
          UI.Switch({
            checked: data.config.guardAutoPaths !== false,
            onCheckedChange: function (value) {
              var next = model.normalizeData({
                rev: data.rev,
                config: Object.assign({}, data.config, { guardAutoPaths: value }),
                rules: data.rules,
                nextRuleId: data.nextRuleId,
                stats: data.stats,
              });
              apply(next, value ? '自动保护路径' : '不保护路径');
            },
          }),
          UI.Text({ text: '自动保护文件路径', style: 'bodyMedium' }),
        ],
      }),
      UI.Text({
        text: '说明：宿主 API 2.0.0 没有提供摘要重跑接口，本项按「把原文关键片段补回摘要」实现，不会额外烧额度。',
        style: 'bodySmall',
      }),
    ];
  }

  /* ---------- 折叠参数 ---------- */
  function foldExtras() {
    if (!data.config.thinkFold) return [];
    return [
      UI.Row({
        spacing: 8,
        content: [
          UI.OutlinedButton({
            content: UI.Text({ text: '折叠成一行标记' }),
            modifier: tap,
            onClick: function () {
              var next = model.normalizeData({
                rev: data.rev,
                config: Object.assign({}, data.config, { foldMode: 'marker' }),
                rules: data.rules,
                nextRuleId: data.nextRuleId,
                stats: data.stats,
              });
              apply(next, '已切换：折叠成标记');
            },
          }),
          UI.OutlinedButton({
            content: UI.Text({ text: '直接隐藏' }),
            modifier: tap,
            onClick: function () {
              var next = model.normalizeData({
                rev: data.rev,
                config: Object.assign({}, data.config, { foldMode: 'hide' }),
                rules: data.rules,
                nextRuleId: data.nextRuleId,
                stats: data.stats,
              });
              apply(next, '已切换：直接隐藏');
            },
          }),
        ],
      }),
      UI.Text({
        text: '当前：' + (data.config.foldMode === 'hide' ? '直接隐藏' : '折叠成「' + data.config.foldMarker + '」'),
        style: 'bodyMedium',
      }),
      UI.Text({
        text: '说明：显示层规则只能做纯文本替换，做不到「折叠后可点击展开」；只改显示，不动存储、不动模型历史。',
        style: 'bodySmall',
      }),
    ];
  }

  /* ---------- 规则表 ---------- */
  function saveRule(rule) {
    var check = regex.validateRule(rule);
    if (!check.ok) {
      showToast('规则不合法：' + check.errors[0]);
      return false;
    }
    var rules = data.rules.slice();
    var found = false;
    for (var i = 0; i < rules.length; i++) {
      if (rules[i].id === rule.id) {
        rules[i] = rule;
        found = true;
        break;
      }
    }
    if (!found) {
      rule.id = data.nextRuleId;
      rules.push(rule);
    }
    var next = model.normalizeData({
      rev: data.rev,
      config: data.config,
      rules: rules,
      nextRuleId: found ? data.nextRuleId : data.nextRuleId + 1,
      stats: data.stats,
    });
    apply(next, found ? '规则已更新' : '规则已添加');
    setEdit(null);
    return true;
  }

  function moveRule(index, delta) {
    var rules = data.rules.slice();
    var target = index + delta;
    if (target < 0 || target >= rules.length) return;
    var tmp = rules[index];
    rules[index] = rules[target];
    rules[target] = tmp;
    var next = model.normalizeData({
      rev: data.rev,
      config: data.config,
      rules: rules,
      nextRuleId: data.nextRuleId,
      stats: data.stats,
    });
    apply(next, '已调整顺序');
  }

  function deleteRule(id) {
    var rules = data.rules.filter(function (r) {
      return r.id !== id;
    });
    var next = model.normalizeData({
      rev: data.rev,
      config: data.config,
      rules: rules,
      nextRuleId: data.nextRuleId,
      stats: data.stats,
    });
    apply(next, '规则已删除');
  }

  function ruleRow(rule, index) {
    return UI.Card({
      key: 'rule-' + rule.id,
      fillMaxWidth: true,
      content: UI.Column({
        fillMaxWidth: true,
        padding: 12,
        spacing: 6,
        content: [
          UI.Row({
            spacing: 8,
            verticalAlignment: 'center',
            content: [
              UI.Text({ text: '#' + rule.id + ' ' + rule.name, style: 'titleSmall' }),
              UI.Spacer({ width: 6 }),
              UI.Text({
                text: rule.enabled === false ? '已停用' : '启用中',
                style: 'labelSmall',
              }),
            ],
          }),
          UI.Text({ text: '/' + rule.pattern + '/' + (rule.flags || ''), style: 'bodySmall' }),
          UI.Text({ text: '→ ' + (rule.replacement || '(空)'), style: 'bodySmall' }),
          UI.Row({
            spacing: 6,
            content: [
              UI.IconButton({
                name: '上移规则',
                icon: UI.Icon({ name: 'KeyboardArrowUp', size: 20 }),
                onClick: function () {
                  moveRule(index, -1);
                },
                variant: 'tertiary',
                size: 'small',
                modifier: tap,
              }),
              UI.IconButton({
                name: '下移规则',
                icon: UI.Icon({ name: 'KeyboardArrowDown', size: 20 }),
                onClick: function () {
                  moveRule(index, 1);
                },
                variant: 'tertiary',
                size: 'small',
                modifier: tap,
              }),
              UI.IconButton({
                name: '编辑规则',
                icon: UI.Icon({ name: 'Edit', size: 20 }),
                onClick: function () {
                  setEdit({
                    id: rule.id,
                    name: rule.name,
                    pattern: rule.pattern,
                    replacement: rule.replacement,
                    flags: rule.flags || '',
                    kinds: rule.kinds || ['markdown'],
                    trimStrings: rule.trimStrings || [],
                    enabled: rule.enabled !== false,
                  });
                },
                variant: 'tertiary',
                size: 'small',
                modifier: tap,
              }),
              UI.IconButton({
                name: '删除规则',
                icon: UI.Icon({ name: 'Delete', size: 20 }),
                onClick: function () {
                  deleteRule(rule.id);
                },
                variant: 'tertiary',
                size: 'small',
                modifier: tap,
              }),
            ],
          }),
        ],
      }),
    });
  }

  function editPanel() {
    if (!edit) return null;
    return UI.Card({
      fillMaxWidth: true,
      content: UI.Column({
        fillMaxWidth: true,
        padding: 16,
        spacing: 10,
        content: [
          UI.Text({ text: edit.id ? '编辑规则 #' + edit.id : '新建规则', style: 'titleMedium' }),
          UI.TextField({
            label: '名称',
            value: edit.name,
            onValueChange: function (v) {
              setEdit(Object.assign({}, edit, { name: v }));
            },
            singleLine: true,
            fillMaxWidth: true,
          }),
          UI.TextField({
            label: '正则（Rust 语法，禁 lookaround / 反向引用 / 空匹配）',
            value: edit.pattern,
            onValueChange: function (v) {
              setEdit(Object.assign({}, edit, { pattern: v }));
            },
            singleLine: true,
            fillMaxWidth: true,
          }),
          UI.TextField({
            label: '替换（支持 $0 / $1 / $<name>）',
            value: edit.replacement,
            onValueChange: function (v) {
              setEdit(Object.assign({}, edit, { replacement: v }));
            },
            singleLine: true,
            fillMaxWidth: true,
          }),
          UI.TextField({
            label: 'flags（只允许 g i m s u）',
            value: edit.flags,
            onValueChange: function (v) {
              setEdit(Object.assign({}, edit, { flags: v }));
            },
            singleLine: true,
            fillMaxWidth: true,
          }),
          UI.Row({
            spacing: 10,
            verticalAlignment: 'center',
            content: [
              UI.Switch({
                checked: (edit.kinds || []).indexOf('thinking') >= 0,
                onCheckedChange: function (value) {
                  var kinds = (edit.kinds || []).slice();
                  if (value && kinds.indexOf('thinking') < 0) kinds.push('thinking');
                  if (!value) kinds = kinds.filter(function (k) {
                    return k !== 'thinking';
                  });
                  if (!kinds.length) kinds = ['markdown'];
                  setEdit(Object.assign({}, edit, { kinds: kinds }));
                },
              }),
              UI.Text({ text: '同时作用于 thinking 块', style: 'bodyMedium' }),
            ],
          }),
          UI.Row({
            spacing: 8,
            content: [
              UI.Button({
                text: '保存',
                modifier: tap,
                onClick: function () {
                  saveRule({
                    id: edit.id,
                    name: String(edit.name || '未命名规则'),
                    pattern: String(edit.pattern || ''),
                    replacement: String(edit.replacement || ''),
                    flags: String(edit.flags || '').replace(/[^gimsu]/g, ''),
                    kinds: Array.isArray(edit.kinds) && edit.kinds.length ? edit.kinds : ['markdown'],
                    trimStrings: Array.isArray(edit.trimStrings) ? edit.trimStrings : [],
                    enabled: edit.enabled !== false,
                    source: 'manual',
                  });
                },
              }),
              UI.OutlinedButton({
                content: UI.Text({ text: '取消' }),
                modifier: tap,
                onClick: function () {
                  setEdit(null);
                },
              }),
            ],
          }),
        ],
      }),
    });
  }

  function ruleTableCard() {
    var rows = data.rules.map(ruleRow);
    return card('规则表（' + data.rules.length + ' 条）', [
      UI.Text({
        text: '本表是本插件自己的显示层规则，与宿主 Worldbook 的模型侧导入互不重复。',
        style: 'bodySmall',
      }),
      rows.length ? UI.Column({ spacing: 8, fillMaxWidth: true, content: rows }) : UI.Text({ text: '还没有规则。', style: 'bodyMedium' }),
      UI.Row({
        spacing: 8,
        content: [
          UI.Button({
            text: '新建规则',
            modifier: tap,
            onClick: function () {
              setEdit({
                id: 0,
                name: '',
                pattern: '',
                replacement: '',
                flags: 'g',
                kinds: ['markdown'],
                trimStrings: [],
                enabled: true,
              });
            },
          }),
          UI.OutlinedButton({
            content: UI.Text({ text: '导出 JSON' }),
            modifier: tap,
            onClick: function () {
              var text = importer.exportRules(data);
              setImportText(text);
              showToast('已导出到下方文本框，可全选复制');
            },
          }),
        ],
      }),
      editPanel(),
    ]);
  }

  function importCard() {
    return card('角色卡正则导入', [
      UI.Text({
        text: '支持 data.extensions.regex_scripts / extensions.regex_scripts / 裸数组 / {regex_scripts:[]} / 单条规则。整批校验，非法即整批拒绝，不部分导入。',
        style: 'bodySmall',
      }),
      UI.TextField({
        label: '粘贴角色卡 JSON 或规则 JSON',
        value: importText,
        onValueChange: setImportText,
        minLines: 4,
        maxLines: 12,
        fillMaxWidth: true,
      }),
      UI.Row({
        spacing: 8,
        content: [
          UI.Button({
            text: '导入',
            modifier: tap,
            onClick: function () {
              var res = importer.importRules(importText, data);
              if (!res.ok) {
                showToast('导入失败：' + (res.error || '未知错误'));
                setTestOut((res.errors || []).join('\n') || res.error || '');
                return;
              }
              apply(res.next, '已导入 ' + res.added.length + ' 条规则' + (res.skipped.length ? '，跳过 ' + res.skipped.length + ' 条' : ''));
              setImportText('');
              setTestOut(res.skipped.length ? '跳过：\n' + res.skipped.join('\n') : '');
            },
          }),
          UI.OutlinedButton({
            content: UI.Text({ text: '清空' }),
            modifier: tap,
            onClick: function () {
              setImportText('');
              setTestOut('');
            },
          }),
        ],
      }),
      testOut ? UI.Text({ text: testOut, style: 'bodySmall' }) : null,
    ]);
  }

  function testCard() {
    return card('规则测试（JS 侧近似预览）', [
      UI.TextField({
        label: '样例文本',
        value: testSample,
        onValueChange: setTestSample,
        minLines: 2,
        maxLines: 8,
        fillMaxWidth: true,
      }),
      UI.Row({
        spacing: 8,
        content: [
          UI.OutlinedButton({
            content: UI.Text({ text: '跑我的规则' }),
            modifier: tap,
            onClick: function () {
              var out = testSample;
              var errs = [];
              for (var i = 0; i < data.rules.length; i++) {
                var rule = data.rules[i];
                if (rule.enabled === false) continue;
                var r = regex.previewRule(rule, out);
                if (!r.ok) {
                  errs.push('#' + rule.id + ' ' + r.errors.join('; '));
                  continue;
                }
                out = r.output;
              }
              setTestOut((errs.length ? '错误：\n' + errs.join('\n') + '\n\n' : '') + '结果：\n' + out);
            },
          }),
        ],
      }),
      testOut ? UI.Text({ text: testOut, style: 'bodySmall' }) : null,
      UI.Text({
        text: '预览是 JS 侧近似，真正执行在宿主 Rust 侧；kinds 语义块（thinking）的整体降级预览里体现不出来。',
        style: 'bodySmall',
      }),
    ]);
  }

  function statsCard() {
    var s = data.stats || {};
    var sl = slim.readStats();
    var gd = guard.readStats();
    return card('运行统计', [
      UI.Text({
        text: '瘦身：累计 ' + (s.slimRuns || 0) + ' 次，省 ' + (s.slimCharsSaved || 0) + ' 字符',
        style: 'bodyMedium',
      }),
      UI.Text({
        text: '本次进程：' + (sl.runs || 0) + ' 次，省 ' + (sl.saved || 0) + ' 字符',
        style: 'bodySmall',
      }),
      UI.Text({
        text: '守卫：累计 ' + (s.guardRuns || 0) + ' 次，命中 ' + (s.guardHits || 0) + ' 次',
        style: 'bodyMedium',
      }),
      UI.Text({
        text: '本次进程：' + (gd.runs || 0) + ' 次，命中 ' + (gd.hits || 0) + ' 次' + (gd.lastOutcome ? '，最近：' + gd.lastOutcome : ''),
        style: 'bodySmall',
      }),
      gd.lastReason ? UI.Text({ text: gd.lastReason, style: 'bodySmall' }) : null,
      UI.OutlinedButton({
        content: UI.Text({ text: '刷新' }),
        modifier: tap,
        onClick: function () {
          storage.loadData().then(function (fresh) {
            setData(fresh);
            showToast('已刷新');
          }).catch(function () {
            showToast('刷新失败');
          });
        },
      }),
    ]);
  }

  /* ---------- 组装 ---------- */
  var children = [];
  children.push(UI.Text({ text: '上下文管家', style: 'headlineSmall' }));
  children.push(UI.Text({ text: '四个功能各自独立开关，默认全关。', style: 'bodySmall' }));

  if (toast) {
    children.push(
      UI.Surface({
        fillMaxWidth: true,
        shape: { type: 'rounded', radius: 12 },
        content: UI.Text({ text: toast, style: 'bodyMedium', modifier: ctx.Modifier.padding(12) }),
      })
    );
  }

  for (var i = 0; i < model.FEATURES.length; i++) {
    var feat = model.FEATURES[i];
    children.push(featureCard(feat));
    if (feat.id === 'slim') children = children.concat(slimExtras());
    if (feat.id === 'summaryGuard') children = children.concat(guardExtras());
    if (feat.id === 'thinkFold') children = children.concat(foldExtras());
  }

  children.push(ruleTableCard());
  children.push(importCard());
  children.push(testCard());
  children.push(statsCard());

  return UI.ScrollArea({
    fillMaxSize: true,
    content: UI.Column({
      fillMaxWidth: true,
      padding: 16,
      spacing: 12,
      content: children,
    }),
  });
}

module.exports = { Page: Page, build: build };

// 宿主可能按 default 取 screen（真实插件两种写法都存在），两种都导出
try {
  module.exports.default = Page;
} catch (e) {}