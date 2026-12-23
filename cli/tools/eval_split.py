#!/usr/bin/env python
"""断句回归基准脚本：fresh payload vs 用户校对 golden 句单（可复算、可当回归闸门）。

由一次性评估产物 eval/_eval.py 提升而来：口径不变（IoU 贪心配对、规范化 token、
SequenceMatcher 词级 diff、偏差 = fresh − golden），输出收敛为回归摘要；头部内嵌
1.mp4 基线常量并逐项对比，--check 时任一指标越过验收红线 → 退出码 1。

用法（仓库根目录，golden 夹具备份在 cli/tests/fixtures/golden-1mp4.sentences.json）：
    cd cli && .venv/bin/python tools/eval_split.py \
        --fresh ../eval/_fresh.json --golden ../eval/1.sentences.json
    cd cli && .venv/bin/python tools/eval_split.py \
        --fresh ../eval/_fresh-defense.json --golden ../eval/1.sentences.json --check

基线（2026-12-22，eval/eval-report.md：1.mp4，faster-whisper-small int8/cpu、
默认参数、防线开启前的一次真实解析）：全局词级相似度 **0.993**（fresh 133 词 vs
GT 135 词）、干净子集 start 中位|偏差| **250ms** / end 中位|·| **75ms**、
fresh **33** 句（IoU 配对 30 对）。

口径：
- 配对：全部 (fresh, golden) 组合按时间重叠 IoU 降序贪心，取 IoU>0 且互不重复的配对；
  文本与边界统计均以 IoU 配对为基准（时间上真实对应的句子）。
- 文本：规范化（小写、去标点保留词内撇号、压空白）后按 token 序列 diff；
  全局词级相似度 = 两份句单全部 token 按序拼接的 SequenceMatcher.ratio。
- 偏差 = fresh − golden（负 = 解析早于校对）；「干净子集」= 文本规范化一致的配对
  （剔除识别层词错位/漏词造成的结构性离群），基线中位数字出自干净子集。
- 幻觉段扫描：fresh 中「词数==1 且 confidence < LOW_CONF_MAX_PROB(0.3)」的句，
  低置信孤立词段防线开启后应为 0（见 split.py 防线与 eval-report.md「防线后复测」）。
"""

from __future__ import annotations

import argparse
import difflib
import json
import statistics
import string
import sys
from pathlib import Path

LOW_CONF_MAX_PROB = 0.3  # 与 split.py 防线阈值一致（幻觉段扫描用）

# 1.mp4 基线（2026-12-22，防线开启前那次真实解析，见 eval/eval-report.md 基线一节）
BASELINE = {
    "fresh_sentences": 33,        # fresh 句数（防线前，含 2 个 "Then" 幻觉段）
    "paired": 30,                 # IoU 配对数（GT 30 句全覆盖）
    "global_similarity": 0.993,   # 全局词级相似度（fresh 133 词 vs GT 135 词）
    "clean_start_median_ms": 250,  # 干净子集 start 中位|偏差|
    "clean_end_median_ms": 75,    # 干净子集 end 中位|偏差|
}
# 防线后复测验收红线（eval-report.md「防线后复测」）：句数 33→≤31（幻觉段消除）、
# 相似度不退、边界中位不劣化
EXPECTATIONS = {
    "max_fresh_sentences": 31,
    "min_global_similarity": BASELINE["global_similarity"],
    "max_clean_start_median_ms": BASELINE["clean_start_median_ms"],
    "max_clean_end_median_ms": BASELINE["clean_end_median_ms"],
    "max_low_conf_single_word": 0,  # 幻觉单词段应清零
}

_KEEP = string.punctuation.replace("'", "")


def norm_tokens(text: str) -> list[str]:
    t = text.lower()
    t = "".join(ch if ch not in _KEEP else " " for ch in t)
    return t.split()


def norm_text(text: str) -> str:
    return " ".join(norm_tokens(text))


def pct(sorted_vals: list[float], p: float) -> float:
    if not sorted_vals:
        return float("nan")
    if len(sorted_vals) == 1:
        return sorted_vals[0]
    pos = (len(sorted_vals) - 1) * p / 100.0
    lo, hi = int(pos), min(int(pos) + 1, len(sorted_vals) - 1)
    frac = pos - lo
    return sorted_vals[lo] * (1 - frac) + sorted_vals[hi] * frac


def boundary_stats(vals: list[int]) -> dict:
    """边界偏差摘要（偏差 = fresh − golden，负 = 解析早于校对）。"""
    if not vals:
        return {"n": 0}
    s = sorted(abs(v) for v in vals)
    return {
        "n": len(vals),
        "mean": statistics.fmean(vals),
        "mean_abs": statistics.fmean(s),
        "median_abs": statistics.median(s),
        "p90_abs": pct(s, 90),
        "max_abs": max(s),
    }


def fmt_boundary(label: str, s: dict) -> str:
    if s.get("n", 0) == 0:
        return f"{label}: 无样本"
    return (f"{label}: n={s['n']} 均值={s['mean']:+.0f}ms |均值|={s['mean_abs']:.0f}ms "
            f"中位|·|={s['median_abs']:.0f}ms P90|·|={s['p90_abs']:.0f}ms 最大|·|={s['max_abs']:.0f}ms")


def iou_match(fresh: list[dict], gold: list[dict]) -> list[tuple[float, int, int]]:
    """时间 IoU 降序贪心配对，返回 [(iou, fresh_idx, gold_idx)]（按 gold 序）。"""
    cands = []
    for i, f in enumerate(fresh):
        for j, g in enumerate(gold):
            inter = min(f["endMs"], g["endMs"]) - max(f["startMs"], g["startMs"])
            if inter <= 0:
                continue
            union = (f["endMs"] - f["startMs"]) + (g["endMs"] - g["startMs"]) - inter
            cands.append((inter / union, i, j))
    cands.sort(key=lambda t: -t[0])
    used_i, used_j, matches = set(), set(), []
    for iou, i, j in cands:
        if i in used_i or j in used_j:
            continue
        used_i.add(i)
        used_j.add(j)
        matches.append((iou, i, j))
    matches.sort(key=lambda t: t[2])
    return matches


def evaluate(fresh: dict, gold: dict) -> dict:
    """全部口径计算 → 摘要 dict（供打印与 --check 判定）。"""
    F, G = fresh["sentences"], gold["sentences"]
    matches = iou_match(F, G)
    mi = {i for _, i, _ in matches}
    mj = {j for _, _, j in matches}
    ratios = [difflib.SequenceMatcher(a=norm_tokens(F[i]["text"]), b=norm_tokens(G[j]["text"]),
                                      autojunk=False).ratio() for _, i, j in matches]
    tok_f = [t for s in F for t in norm_tokens(s["text"])]
    tok_g = [t for s in G for t in norm_tokens(s["text"])]
    clean = [(iou, i, j) for iou, i, j in matches
             if norm_text(F[i]["text"]) == norm_text(G[j]["text"])]
    s_start = boundary_stats([F[i]["startMs"] - G[j]["startMs"] for _, i, j in matches])
    s_end = boundary_stats([F[i]["endMs"] - G[j]["endMs"] for _, i, j in matches])
    sc_start = boundary_stats([F[i]["startMs"] - G[j]["startMs"] for _, i, j in clean])
    sc_end = boundary_stats([F[i]["endMs"] - G[j]["endMs"] for _, i, j in clean])
    halluc = [(i, s) for i, s in enumerate(F)
              if len(s["text"].split()) == 1
              and s.get("confidence") is not None and s["confidence"] < LOW_CONF_MAX_PROB]
    return {
        "n_fresh": len(F),
        "n_gold": len(G),
        "n_user": sum(1 for s in G if s.get("source") == "user"),
        "paired": len(matches),
        "gold_coverage": len(mj) / len(G) if G else 0.0,
        "fresh_coverage": len(mi) / len(F) if F else 0.0,
        "exact_raw": sum(F[i]["text"] == G[j]["text"] for _, i, j in matches),
        "exact_norm": len(clean),
        "pair_mean": statistics.fmean(ratios) if ratios else float("nan"),
        "pair_median": statistics.median(ratios) if ratios else float("nan"),
        "pair_min": min(ratios) if ratios else float("nan"),
        "global_similarity": difflib.SequenceMatcher(a=tok_f, b=tok_g, autojunk=False).ratio()
        if tok_f or tok_g else 0.0,
        "n_tok_fresh": len(tok_f),
        "n_tok_gold": len(tok_g),
        "start_all": s_start,
        "end_all": s_end,
        "start_clean": sc_start,
        "end_clean": sc_end,
        "fresh_only": [(i, F[i]) for i in range(len(F)) if i not in mi],
        "gold_only": [(j, G[j]) for j in range(len(G)) if j not in mj],
        "halluc": halluc,
    }


def print_report(r: dict, fresh_path: Path, gold_path: Path) -> None:
    line = "=" * 72
    print(line)
    print("DictBee 断句回归基准（口径与基线见脚本 docstring；基线 = 2026-12-22 防线前）")
    print(line)
    print(f"[输入] fresh={fresh_path} ({r['n_fresh']}句)  "
          f"golden={gold_path} ({r['n_gold']}句, user校对{r['n_user']}句)")
    print(f"[配对] 时间 IoU 贪心：{r['paired']} 对"
          f"（GT 覆盖 {r['gold_coverage']:.0%}，fresh 覆盖 {r['fresh_coverage']:.0%}）")
    print(f"[文本] 全局词级相似度={r['global_similarity']:.3f}"
          f"（fresh {r['n_tok_fresh']} 词 vs golden {r['n_tok_gold']} 词）")
    print(f"       配对句相似度：均值={r['pair_mean']:.3f} 中位={r['pair_median']:.3f} "
          f"最小={r['pair_min']:.3f}")
    print(f"       逐句原文一致={r['exact_raw']}/{r['paired']}；"
          f"规范化一致={r['exact_norm']}/{r['paired']}")
    print("[边界] 偏差 = fresh − golden（负 = 解析早于校对）")
    print(f"  全部配对   start：{fmt_boundary('start', r['start_all'])}")
    print(f"  全部配对   end  ：{fmt_boundary('end  ', r['end_all'])}")
    print(f"  干净子集   start：{fmt_boundary('start', r['start_clean'])}")
    print(f"  干净子集   end  ：{fmt_boundary('end  ', r['end_clean'])}")
    print(f"[幻觉段] fresh 中「单词句且 confidence<{LOW_CONF_MAX_PROB}」= {len(r['halluc'])} 个"
          + ("（防线后应为 0）" if r["halluc"] else "（✓ 已清零）"))
    for i, s in r["halluc"]:
        print(f"    ★ fresh#{i} [{s['startMs']}-{s['endMs']}]「{s['text']}」"
              f"conf={s.get('confidence')}")
    if r["fresh_only"]:
        print(f"[fresh 独有句] {len(r['fresh_only'])} 个（IoU 未配对，多拆候选）：")
        for i, s in r["fresh_only"]:
            grp = f" 组={s.get('groupId')} {s.get('partIndex')}/{s.get('partCount')}" \
                if s.get("groupId") else ""
            print(f"    fresh#{i} [{s['startMs']}-{s['endMs']}]「{s['text']}」"
                  f"conf={s.get('confidence')}{grp}")
    if r["gold_only"]:
        print(f"[golden 独有句] {len(r['gold_only'])} 个（漏句候选）：")
        for j, s in r["gold_only"]:
            print(f"    GT#{j} [{s['startMs']}-{s['endMs']}]「{s['text']}」"
                  f"source={s.get('source')}")

    start_med = r["start_clean"].get("median_abs")
    end_med = r["end_clean"].get("median_abs")

    def verdict(ok: bool, note: str) -> str:
        return f"{'✓' if ok else '✗'} {note}"

    rows = [
        ("fresh 句数", f"{BASELINE['fresh_sentences']}", f"{r['n_fresh']}",
         verdict(r["n_fresh"] <= EXPECTATIONS["max_fresh_sentences"],
                 f"期望 ≤{EXPECTATIONS['max_fresh_sentences']}（幻觉段消除）")),
        ("IoU 配对数", f"{BASELINE['paired']}", f"{r['paired']}", "—"),
        ("全局词级相似度", f"{BASELINE['global_similarity']:.3f}",
         f"{r['global_similarity']:.3f}",
         verdict(r["global_similarity"] >= EXPECTATIONS["min_global_similarity"], "不退")),
        ("干净 start 中位|·|", f"{BASELINE['clean_start_median_ms']}ms",
         f"{start_med:.0f}ms" if start_med is not None else "无",
         verdict(start_med is not None
                 and start_med <= EXPECTATIONS["max_clean_start_median_ms"], "不劣化")),
        ("干净 end 中位|·|", f"{BASELINE['clean_end_median_ms']}ms",
         f"{end_med:.0f}ms" if end_med is not None else "无",
         verdict(end_med is not None
                 and end_med <= EXPECTATIONS["max_clean_end_median_ms"], "不劣化")),
        ("幻觉单词段", "—", f"{len(r['halluc'])}",
         verdict(len(r["halluc"]) <= EXPECTATIONS["max_low_conf_single_word"], "期望 0")),
    ]
    print(line)
    print("[基线对比] 基线 = 2026-12-22 防线开启前（eval-report.md）")
    print(f"  {'指标':<14}  {'基线':>6}  {'本次':>6}  判定")
    for name, base, cur, v in rows:
        print(f"  {name:<14}  {base:>6}  {cur:>6}  {v}")
    print(line)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        prog="eval_split",
        description="断句回归基准：fresh payload vs 用户校对 golden 句单（可复算）")
    ap.add_argument("--fresh", required=True, type=Path, help="CLI 产出的 payload JSON")
    ap.add_argument("--golden", required=True, type=Path, help="用户校对句单 JSON（基准）")
    ap.add_argument("--check", action="store_true",
                    help="回归闸门：任一指标越过验收红线 → 退出码 1")
    args = ap.parse_args(argv)
    for path, label in ((args.fresh, "fresh"), (args.golden, "golden")):
        if not path.is_file():
            print(f"错误：{label} 文件不存在：{path}", file=sys.stderr)
            return 2
    fresh = json.loads(args.fresh.read_text(encoding="utf-8"))
    gold = json.loads(args.golden.read_text(encoding="utf-8"))
    r = evaluate(fresh, gold)
    print_report(r, args.fresh, args.golden)
    if args.check:
        # 相似度按基线的记录口径取 3 位小数再比（基线 0.993 是 :.3f 显示值，
        # 精确值 2M/(n+m) 恒小于 1，直接比会因舍入位数不同误报）
        sim = round(r["global_similarity"], 3)
        problems = []
        if r["n_fresh"] > EXPECTATIONS["max_fresh_sentences"]:
            problems.append(f"句数 {r['n_fresh']} > {EXPECTATIONS['max_fresh_sentences']}")
        if sim < EXPECTATIONS["min_global_similarity"]:
            problems.append(f"相似度 {sim:.3f} < {EXPECTATIONS['min_global_similarity']:.3f}")
        start_med = r["start_clean"].get("median_abs")
        end_med = r["end_clean"].get("median_abs")
        if start_med is not None and start_med > EXPECTATIONS["max_clean_start_median_ms"]:
            problems.append(f"干净 start 中位 {start_med:.0f}ms > "
                            f"{EXPECTATIONS['max_clean_start_median_ms']}ms")
        if end_med is not None and end_med > EXPECTATIONS["max_clean_end_median_ms"]:
            problems.append(f"干净 end 中位 {end_med:.0f}ms > "
                            f"{EXPECTATIONS['max_clean_end_median_ms']}ms")
        if len(r["halluc"]) > EXPECTATIONS["max_low_conf_single_word"]:
            problems.append(f"幻觉单词段 {len(r['halluc'])} 个 > 0")
        if problems:
            print("[--check] REGRESSION：", "；".join(problems))
            return 1
        print("[--check] PASS：全部验收红线内（句数 ≤31、相似度不退、边界中位不劣化、幻觉段 0）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
