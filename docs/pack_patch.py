"""
MSP-2D 增量更新包打包（Python 版）

为什么用 Python 而不是 PowerShell：
  Windows PowerShell 5.1 按 GBK 读 .ps1，脚本里有中文就乱码报错。
  Python 3 指定 encoding='utf-8' 就没这个问题。

用法：
  python pack_patch.py                      默认基线 = a0fc162
  python pack_patch.py --from a0fc162
  python pack_patch.py --from a0fc162 --to HEAD --out msp2d-patch.zip
"""

import argparse
import io
import os
import subprocess
import sys
import tempfile
import zipfile

sys.stdout.reconfigure(encoding="utf-8")

GAME_DIR = r"D:\MAOMAO\Desktop\pycode\MSP-2D"
SITE_DIR = os.path.join(GAME_DIR, "docs")

# 不进增量的路径
SKIP_PREFIXES = (
    "docs/", "backups/", ".git/", "node_modules/",
)
SKIP_NAMES = {
    "savegame.json", "savegame.json.tmp",
    "ship.json", "clients.json", "shared-state.json",
}
SKIP_PATTERNS = ("__pycache__", ".pyc", ".log")


def git(*args):
    r = subprocess.run(
        ["git"] + list(args),
        cwd=GAME_DIR,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if r.returncode != 0:
        raise RuntimeError("git %s 失败: %s" % (" ".join(args), r.stderr.strip()))
    return r.stdout


def should_skip(path):
    p = path.replace("\\", "/")
    for pre in SKIP_PREFIXES:
        if p.startswith(pre):
            return True
    if os.path.basename(p) in SKIP_NAMES:
        return True
    for pat in SKIP_PATTERNS:
        if pat in p:
            return True
    return False


def sync_version():
    """
    把 docs/version.json 的版本号同步进 js/ui/update.js 的 GAME_VERSION。

    【为什么打包时要做这件事】
      版本号有两份：官网的 version.json（更新源）和游戏里的 GAME_VERSION
      （自己比对用）。漏改后者 → 游戏永远显示旧版本、「检测到新版本」弹个不停。
      v1.0.1 / v1.0.2 就是这么漏的。打包时自动对齐，省得再忘。
    """
    import io as _io
    import json as _json
    import re as _re

    vpath = os.path.join(SITE_DIR, "version.json")
    upath = os.path.join(GAME_DIR, "js", "ui", "update.js")
    if not os.path.exists(vpath) or not os.path.exists(upath):
        return
    try:
        with _io.open(vpath, "r", encoding="utf-8") as f:
            latest = _json.load(f).get("version", "")
        with _io.open(upath, "r", encoding="utf-8") as f:
            src = f.read()
        m = _re.search(r"(export const GAME_VERSION = ')([^']+)(';)", src)
        if not m or not latest:
            return
        if m.group(2) == latest:
            print("  版本号一致: %s" % latest)
            return
        old = m.group(2)
        src = src[:m.start(2)] + latest + src[m.end(2):]
        with _io.open(upath, "w", encoding="utf-8") as f:
            f.write(src)
        print("  版本号同步: GAME_VERSION %s -> %s" % (old, latest))
    except Exception as e:
        print("  ⚠️  版本号同步失败: %s" % e)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--from", dest="from_rev", default="a0fc162")
    ap.add_argument("--to", dest="to_rev", default="HEAD")
    ap.add_argument("--out", default="")
    args = ap.parse_args()

    print()
    print("=" * 48)
    print("  打包 MSP-2D 增量更新包")
    print("=" * 48)
    print("  基线: %s" % args.from_rev)
    print("  目标: %s" % args.to_rev)
    print()

    # ---- 0. 版本号对齐（更新源 version.json -> 游戏内 GAME_VERSION）----
    sync_version()
    print()

    # ---- 1. 找改动文件 ----
    raw = git("diff", "--name-status", args.from_rev, args.to_rev)
    if not raw.strip():
        print("  两个版本之间没有差异")
        return 0

    changed = []
    deleted = []

    for line in raw.split("\n"):
        line = line.rstrip("\r")
        if not line.strip():
            continue
        parts = line.split("\t")
        status = parts[0]
        if len(parts) < 2:
            continue

        if status.startswith("D"):
            path = parts[1]
            if not should_skip(path):
                deleted.append(path)
        elif status.startswith("R"):
            # 重命名：旧路径删，新路径加
            if len(parts) >= 3:
                old_p, new_p = parts[1], parts[2]
                if not should_skip(old_p):
                    deleted.append(old_p)
                if not should_skip(new_p):
                    changed.append(new_p)
        else:
            path = parts[1]
            if not should_skip(path):
                changed.append(path)

    print("  改动文件: %d 个" % len(changed))
    print("  删除文件: %d 个" % len(deleted))
    print()

    if not changed and not deleted:
        print("  没有需要打包的文件")
        return 0

    # ---- 2. 输出文件名 ----
    out_name = args.out
    if not out_name:
        short_from = args.from_rev[:8]
        short_to = "HEAD" if args.to_rev == "HEAD" else args.to_rev[:8]
        out_name = "msp2d-patch-%s..%s.zip" % (short_from, short_to)
    out_path = os.path.join(SITE_DIR, out_name)

    # ---- 3. 打包 ----
    tmp = tempfile.mkdtemp(prefix="msp2d-patch-")
    copied = 0
    missing = []

    try:
        with zipfile.ZipFile(out_path, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
            for rel in changed:
                src = os.path.join(GAME_DIR, rel)
                if not os.path.isfile(src):
                    missing.append(rel)
                    continue
                zf.write(src, rel.replace("\\", "/"))
                copied += 1

            if deleted:
                # 删除清单：让更新器知道要清理哪些旧文件
                content = "\n".join(deleted) + "\n"
                zf.writestr("_deleted.txt", content)
                print("  已写入删除清单 _deleted.txt（%d 条）" % len(deleted))

        size_kb = os.path.getsize(out_path) / 1024

        print("  已打包: %d 个文件" % copied)
        if missing:
            print("  跳过（文件不存在）: %s" % ", ".join(missing))
        print()
        print("=" * 48)
        print("  完成")
        print("  增量包: %s" % out_name)
        print("  大小: %.1f KB" % size_kb)
        print("=" * 48)
        print()
        print("  文件清单:")
        for f in changed:
            print("    + %s" % f)
        for f in deleted:
            print("    - %s" % f)
        print()

        # 和完整包对比
        full = os.path.join(SITE_DIR, "msp2d.zip")
        if os.path.exists(full):
            full_kb = os.path.getsize(full) / 1024
            print("  完整包 %.1f KB，增量包 %.1f KB，省 %.1f%%" % (
                full_kb, size_kb, (1 - size_kb / full_kb) * 100))
            print()

    finally:
        import shutil
        shutil.rmtree(tmp, ignore_errors=True)

    return 0


if __name__ == "__main__":
    sys.exit(main())
