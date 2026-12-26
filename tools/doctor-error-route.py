#!/usr/bin/env python3
"""doctor error 离线路由 POC / 快照 fixture 工具（方案 §5.2，Route B）。

纯代码按 error-code.md 标题结构路由：权威条目 = "### <码/别名…>" 标题段本身
（快速排障表/相关码引用非标题，不竞争）。前缀族枚举只含标题带前缀的条目（边界 b）。

用法:
  python3 tools/doctor-error-route.py                          # 跑 POC 查询
  python3 tools/doctor-error-route.py --emit-fixture OUT.json  # 产出标题结构 fixture(锚定 wiki 版本)
  python3 tools/doctor-error-route.py --check FIXTURE.json     # 真实文件结构 vs fixture, 漂移退出非 0
"""
import argparse
import json
import os
import sys

DEFAULT_WIKI = os.path.expanduser(
    "~/.bailian/skills/bailian-docs-llm-wiki/raw/model-api-reference/preparations/error-code.md"
)
DEFAULT_LOCK = os.path.expanduser("~/.bailian/skills/skill-lock.json")


def normalize(text):
    return text.replace("\\_", "_").strip()


def parse(path):
    entries = []
    http = None
    with open(path, encoding="utf-8") as handle:
        for lineno, line in enumerate(handle, 1):
            line = line.rstrip("\n")
            if line.startswith("## "):
                rest = line[3:].strip()
                http = int(rest) if rest.isdigit() else None
            elif line.startswith("### "):
                title = normalize(line[4:])
                aliases = [normalize(a) for a in title.split("/") if normalize(a)]
                entries.append({"aliases": aliases, "http": http, "line": lineno, "title": title})
    return entries


def build_index(entries):
    index = {}
    for entry in entries:
        for alias in entry["aliases"]:
            index.setdefault(alias.casefold(), []).append(entry)
    return index


def route_full(index, code):
    return index.get(normalize(code).casefold(), [])


def route_prefix(entries, prefix):
    target = normalize(prefix).casefold()
    matched = []
    for entry in entries:
        for alias in entry["aliases"]:
            lowered = alias.casefold()
            if lowered == target or (
                lowered.startswith(target) and len(lowered) > len(target) and lowered[len(target)] == "."
            ):
                matched.append(entry)
                break
    return matched


def route_http(entries, http):
    return [entry for entry in entries if entry["http"] == http]


def wiki_anchor(lock_path):
    try:
        with open(lock_path, encoding="utf-8") as handle:
            lock = json.load(handle)
        skills = lock.get("skills", lock)
        entry = skills.get("bailian-docs-llm-wiki", {})
        return {"contentHash": entry.get("contentHash"), "publishedAt": entry.get("publishedAt")}
    except (OSError, ValueError, AttributeError):
        return {}


def make_fixture(entries, lock_path):
    return {
        "anchor": wiki_anchor(lock_path),
        "structure": [
            {"aliases": e["aliases"], "http": e["http"], "line": e["line"]} for e in entries
        ],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--wiki", default=DEFAULT_WIKI)
    parser.add_argument("--lock", default=DEFAULT_LOCK)
    parser.add_argument("--emit-fixture", metavar="OUT")
    parser.add_argument("--check", metavar="FIXTURE")
    args = parser.parse_args()

    entries = parse(args.wiki)
    index = build_index(entries)

    if args.emit_fixture:
        with open(args.emit_fixture, "w", encoding="utf-8") as handle:
            json.dump(make_fixture(entries, args.lock), handle, ensure_ascii=False, indent=1)
        print("fixture written:", args.emit_fixture, "entries:", len(entries))
        return 0

    if args.check:
        with open(args.check, encoding="utf-8") as handle:
            expected = json.load(handle)
        actual = make_fixture(entries, args.lock)
        if expected.get("structure") != actual["structure"]:
            print("STRUCTURE DRIFT: real wiki != fixture; update fixture via explicit PR", file=sys.stderr)
            return 1
        if expected.get("anchor") != actual["anchor"]:
            print("ANCHOR DRIFT: wiki skill version changed; re-pin fixture", file=sys.stderr)
            return 1
        print("structure ok, entries:", len(entries))
        return 0

    print("entries:", len(entries))
    for code in ["Throttling.RateQuota", "AccessDenied", "Arrearage", "invalid_api_key", "Throttling.AllocationQuota"]:
        hits = route_full(index, code)
        print(f"full {code}: {len(hits)}", [(e["http"], e["line"]) for e in hits])
    for prefix in ["Throttling", "AccessDenied"]:
        print(f"prefix {prefix}: {len(route_prefix(entries, prefix))}")
    for http in [429, 403, 401]:
        print(f"http {http}: {len(route_http(entries, http))}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
