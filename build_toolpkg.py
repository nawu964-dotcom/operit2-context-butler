#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Context Butler 打包脚本：把 context_butler/ 打成 .toolpkg（zip，deflate）。

用法：python3 build_toolpkg.py [输出目录]
产物：<输出目录>/com.bluefish.context_butler-v<version>.toolpkg
"""
import io
import json
import os
import sys
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, 'context_butler')
OUT_DIR = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, 'work')

# 不进包的条目
SKIP_NAMES = {'.DS_Store', 'Thumbs.db'}
SKIP_DIRS = {'node_modules', '.git', '__pycache__'}

# 包内路径必须与 manifest.main / UI require 的相对路径一致
# main.js  require('./shared/xxx')  -> 包内 shared/xxx.js
# page.js  require('../shared/xxx') -> 包内 shared/xxx.js
# page.js  require('../main')       -> 包内 main.js
EXPECTED = {
    'manifest.json',
    'main.js',
    'shared/model.js',
    'shared/regex.js',
    'shared/builtins.js',
    'shared/slim.js',
    'shared/guard.js',
    'shared/stream.js',
    'shared/import.js',
    'shared/storage.js',
    'shared/config.js',
    'ui/page.js',
    'resources/logo.svg',
}


def collect():
    files = []
    for root, dirs, names in os.walk(SRC):
        dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS)
        for name in sorted(names):
            if name in SKIP_NAMES or name.endswith('.pyc'):
                continue
            full = os.path.join(root, name)
            rel = os.path.relpath(full, SRC).replace(os.sep, '/')
            files.append((rel, full))
    return files


def main():
    if not os.path.isdir(SRC):
        print('ABORT 源目录不存在: ' + SRC)
        return 1

    manifest_path = os.path.join(SRC, 'manifest.json')
    with io.open(manifest_path, encoding='utf-8') as f:
        manifest = json.load(f)

    pkg_id = manifest.get('toolpkg_id')
    version = manifest.get('version')
    main_entry = manifest.get('main')
    if not pkg_id or not version or not main_entry:
        print('ABORT manifest 缺 toolpkg_id / version / main')
        return 1

    files = collect()
    rels = {rel for rel, _ in files}

    # 校验 manifest.main 指向的入口真实存在
    if main_entry not in rels:
        print('ABORT manifest.main 指向的文件不在包里: ' + main_entry)
        return 1

    missing = sorted(EXPECTED - rels)
    if missing:
        print('ABORT 包内缺文件: ' + ', '.join(missing))
        return 1

    extra = sorted(rels - EXPECTED)
    if extra:
        print('提示 包内多出文件（会一并打包）: ' + ', '.join(extra))

    os.makedirs(OUT_DIR, exist_ok=True)
    out = os.path.join(OUT_DIR, '%s-v%s.toolpkg' % (pkg_id, version))

    if os.path.exists(out):
        os.remove(out)

    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
        for rel, full in files:
            zi = zipfile.ZipInfo.from_file(full, rel)
            zi.compress_type = zipfile.ZIP_DEFLATED
            # 固定时间戳，保证可复现
            zi.date_time = (1980, 1, 1, 0, 0, 0)
            zi.external_attr = (0o644 & 0xFFFF) << 16
            with open(full, 'rb') as f:
                z.writestr(zi, f.read())

    # 回读校验
    with zipfile.ZipFile(out, 'r') as z:
        bad = z.testzip()
        if bad is not None:
            print('ABORT 归档损坏: ' + bad)
            return 1
        names = z.namelist()
        if 'manifest.json' not in names:
            print('ABORT 归档根没有 manifest.json')
            return 1
        with z.open('manifest.json') as mf:
            inner = json.load(io.TextIOWrapper(mf, encoding='utf-8'))
        if inner.get('toolpkg_id') != pkg_id:
            print('ABORT 归档内 manifest 不一致')
            return 1

    print('OK %s' % out)
    print('   文件数 %d，大小 %d 字节' % (len(files), os.path.getsize(out)))
    for rel in sorted(rels):
        print('   - ' + rel)
    return 0


if __name__ == '__main__':
    sys.exit(main())
