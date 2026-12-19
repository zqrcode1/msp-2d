"""
同步版本号：把 docs/version.json 的 version 写进 js/ui/update.js 的 GAME_VERSION。

【为什么需要】
  版本号现在有两份：
    1. docs/version.json  —— 官网 / 更新源（Pages 上那份）
    2. js/ui/update.js 的 GAME_VERSION —— 游戏里比对的「当前版本」
  两份必须一致，否则游戏永远显示「有新版本」（或者永远检测不到）。
  之前发 v1.0.1 / v1.0.2 时只改了 version.json，忘了 update.js，
  结果游戏一直显示 v1.0.0 —— 用户实测发现了。

  这个脚本让「只改 version.json」成为唯一真相，
  打包前跑一下就把两边对齐。

用法：
  python sync_version.py
  python sync_version.py --check     # 只检查不修改（CI 用）
"""

import io
import json
import re
import sys

sys.stdout.reconfigure(encoding="utf-8")

ROOT = r"D:\MAOMAO\Desktop\pycode\MSP-2D"
VERSION_JSON = ROOT + r"\docs\version.json"
UPDATE_JS = ROOT + r"\js\ui\update.js"

PATTERN = re.compile(r"(export const GAME_VERSION = ')([^']+)(';)")


def main():
    check_only = "--check" in sys.argv

    # 读 version.json
    with io.open(VERSION_JSON, "r", encoding="utf-8") as f:
        data = json.load(f)
    latest = data.get("version", "")
    if not latest:
        print("  ❌ docs/version.json 里没有 version 字段")
        return 1

    # 读 update.js
    with io.open(UPDATE_JS, "r", encoding="utf-8") as f:
        src = f.read()

    m = PATTERN.search(src)
    if not m:
        print("  ❌ 在 update.js 里找不到 GAME_VERSION")
        return 1

    current = m.group(2)

    print("  docs/version.json  version = %s" % latest)
    print("  js/ui/update.js    GAME_VERSION = %s" % current)

    if current == latest:
        print()
        print("  ✅ 已经一致，无需修改")
        return 0

    if check_only:
        print()
        print("  ❌ 不一致（--check 模式不修改）")
        return 1

    # 写回
    new_src = src[:m.start(2)] + latest + src[m.end(2):]
    with io.open(UPDATE_JS, "w", encoding="utf-8") as f:
        f.write(new_src)

    print()
    print("  ✅ GAME_VERSION: %s -> %s" % (current, latest))

    # 验证
    with io.open(UPDATE_JS, "r", encoding="utf-8") as f:
        after = PATTERN.search(f.read())
    assert after and after.group(2) == latest, "写回后校验失败"
    print("  ✅ 已写回并校验")
    return 0


if __name__ == "__main__":
    sys.exit(main())
