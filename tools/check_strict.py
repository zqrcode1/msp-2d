"""
检查 ES module 的严格模式错误。

背景：
  `getFoo() = value` 这种「给函数调用赋值」在非严格模式下是语法允许的
  （运行时才报错），所以 `node --check` 会放过它。
  但 ES module 默认是严格模式，浏览器加载时直接 SyntaxError，
  整个 import 链全崩 —— 表现为游戏黑屏但 UI 还在。

  Node 的 `node --check` 对 .js 按 CommonJS 检查，不启用严格模式。
  要检查严格模式必须用 .mjs 或者 --input-type=module。

用法：
  python check_strict.py
  python check_strict.py js/game/input.js
"""

import glob
import io
import os
import re
import subprocess
import sys
import tempfile

sys.stdout.reconfigure(encoding="utf-8")

ROOT = r"D:\MAOMAO\Desktop\pycode\MSP-2D"


def find_js_files():
    pats = [
        "js/**/*.js",
        "tools/**/*.mjs",
    ]
    out = []
    for p in pats:
        out.extend(glob.glob(os.path.join(ROOT, p), recursive=True))
    return [f for f in out if "node_modules" not in f]


def check_strict(path):
    """用 .mjs 扩展名跑 node --check，强制 ES module 严格模式"""
    tmp = tempfile.mktemp(suffix=".mjs")
    try:
        with io.open(path, "r", encoding="utf-8") as f:
            src = f.read()
        with io.open(tmp, "w", encoding="utf-8") as f:
            f.write(src)
        r = subprocess.run(["node", "--check", tmp],
                           capture_output=True, text=True,
                           encoding="utf-8", errors="replace")
        return r.returncode == 0, (r.stderr or "").strip()
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)


# 常见严格模式问题（静态扫描，补充 node）
#
# 【getXxx() 赋值有四种形式，必须全查】
#   这个坑踩了三次（physics.js / input.js / step.js 各一次）：
#     getXxx() = v      给函数调用赋值
#     getXxx() += v     —— 容易漏
#     getXxx() -= v     —— 最容易漏！step.js 就栽在这个
#     getXxx() *= v     —— 同理
#   node --check 不查（非严格模式允许这种写法），只在浏览器加载时炸，
#   表现为「黑屏但 UI 还在」（因为 UI 是 HTML，模块加载失败不影响它）。
PATTERNS = [
    (r"\bget\w+\(\)\s*=[^=]", "给函数调用赋值（getXxx() = ...）"),
    (r"\bget\w+\(\)\s*[+\-*/]=", "给函数调用复合赋值（getXxx() += / -= / *= ...）"),
    (r"^\s*\w+\s*=\s*[^=]", None),   # 太宽泛，跳过
    (r"\bwith\s*\(", "严格模式禁用 with"),
    (r"\bdelete\s+\w+\s*;", "严格模式禁止 delete 裸变量"),
    (r"function\s+\w+\s*\([^)]*\b(\w+)\s*,\s*\1\b", "重复参数名"),
    (r"\barguments\s*\.\s*(?:callee|caller)", "严格模式禁用 arguments.callee/caller"),
    (r"\beval\s*=", "严格模式禁止给 eval 赋值"),
]


def main():
    if len(sys.argv) > 1:
        files = sys.argv[1:]
    else:
        files = find_js_files()

    print()
    print("=" * 60)
    print("  ES module 严格模式检查")
    print("=" * 60)
    print("  检查 %d 个文件" % len(files))
    print()

    bad = 0
    for f in files:
        rel = os.path.relpath(f, ROOT)

        ok, err = check_strict(f)
        if not ok:
            # 提取关键行
            lines = [ln.strip() for ln in err.split("\n") if ln.strip()]
            msg = " ".join(lines[:4])[:200]
            print("  ❌ %s" % rel)
            print("     %s" % msg)
            bad += 1
            continue

        # 静态扫描
        with io.open(f, "r", encoding="utf-8") as fh:
            src = fh.read()
        for pat, desc in PATTERNS:
            if desc is None:
                continue
            m = re.search(pat, src, re.M)
            if m:
                line_no = src[:m.start()].count("\n") + 1
                print("  ⚠️  %s:%d  %s" % (rel, line_no, desc))
                print("       %s" % src.split("\n")[line_no - 1].strip()[:80])
                bad += 1

    print()
    if bad == 0:
        print("  ✅ 全部通过（严格模式）")
    else:
        print("  ❌ 发现 %d 个问题" % bad)
    print()
    return 0 if bad == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
