#!/usr/bin/env python3
"""Merge the CSVs that participants send back into combined analysis tables.

Each participant exports exactly one CSV at the root of their study copy
(``result_<name>_<protocol>_<stamp>.csv``); after collecting the returned files,
put them in the inbox folder (default ``results/participant/``)
from ``export_csv.py``; this script ingests any number of them and rebuilds
the same tables that ``summarize.py`` produces from raw logs, so the final
statistics code lives in one place.

Usage::

    python3 merge_results.py                          # 读 results/participant/，写 results/merged/
    python3 app/merge_results.py --inbox results/participant --out results/merged
    python3 merge_results.py --allow-duplicates       # 同名被试也合并（加 #2 后缀）

The input folder may contain ``.csv`` exports and/or raw ``.jsonl`` logs; files
are searched recursively, so a folder with one sub-folder per participant works
too.
"""

from __future__ import annotations

import argparse
import csv
import sys
from pathlib import Path

import pandas as pd

import export_csv as exporter
import summarize as stats

NUMERIC_COLUMNS = (
    "trial",
    "rating",
    "rt_ms",
    "n_trials",
    "n_responses",
)


def _text(row: dict, key: str) -> str:
    value = row.get(key, "")
    return "" if value is None else str(value).strip()


def _number(row: dict, key: str):
    value = _text(row, key)
    if value == "":
        return None
    try:
        return float(value)
    except ValueError:
        return None


def read_rows(path: Path) -> list[dict]:
    suffix = path.suffix.lower()
    if suffix == ".csv":
        with open(path, encoding="utf-8-sig", newline="") as handle:
            return [dict(row) for row in csv.DictReader(handle)]
    if suffix == ".jsonl":
        rows, _info = exporter.session_rows(path)
        return rows
    raise ValueError(f"不支持的文件类型：{path.name}")


def discover_inputs(inbox: Path, explicit: list[str]) -> list[Path]:
    if explicit:
        paths = [Path(item) for item in explicit]
    else:
        paths = sorted(inbox.rglob("*.csv")) + sorted(inbox.rglob("*.jsonl"))
    return [path for path in paths if path.is_file()]


def session_from_rows(rows: list[dict], path: Path) -> stats.Session:
    if not rows:
        raise ValueError("空文件")
    first = rows[0]
    protocol = _text(first, "protocol")
    subject = _text(first, "subject") or path.stem
    if protocol not in ("acr", "pairwise"):
        raise ValueError(f"未知协议 {protocol!r}")

    completed_text = _text(first, "completed").lower()
    completed = None if completed_text == "" else completed_text in ("1", "true", "yes")
    n_trials = _number(first, "n_trials")

    shown: dict[int, dict] = {}
    responses: dict[int, dict] = {}
    for row in rows:
        trial = _number(row, "trial")
        if trial is None:
            continue
        trial_number = int(trial)
        shown[trial_number] = {
            "practice": False,
            "repeat": _text(row, "repeat") in ("1", "true", "yes"),
            "stimulus": _text(row, "stimulus"),
            "content": _text(row, "content"),
            "codec": _text(row, "codec"),
            "rate": _text(row, "rate"),
            "a": _text(row, "a"),
            "b": _text(row, "b"),
            "a_codec": _text(row, "a_codec"),
            "b_codec": _text(row, "b_codec"),
            "left": _text(row, "left"),
            "right": _text(row, "right"),
        }
        if protocol == "acr":
            rating = _number(row, "rating")
            if rating is None:
                continue
            responses[trial_number] = {"rating": rating, "rt_ms": _number(row, "rt_ms")}
        else:
            winner = _text(row, "winner") or None
            responses[trial_number] = {
                "choice": _text(row, "choice"),
                "winner": winner,
                "rt_ms": _number(row, "rt_ms"),
            }

    return stats.Session(
        path=path,
        protocol=protocol,
        subject=subject,
        meta={
            "age": _text(first, "age"),
            "gender": _text(first, "gender"),
            "vision": _text(first, "vision"),
            "color_vision": _text(first, "color_vision"),
            "display": _text(first, "display"),
            "notes": _text(first, "notes"),
        },
        n_trials=int(n_trials) if n_trials is not None else len(shown),
        completed=completed,
        shown=shown,
        responses=responses,
    )


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="合并被试回传的 CSV")
    parser.add_argument("--inbox", default="results/participant", help="回传 CSV 所在文件夹")
    parser.add_argument("--out", default="results/merged", help="合并结果的输出目录")
    parser.add_argument("--files", nargs="*", default=None, help="显式指定若干文件（跳过 --inbox）")
    parser.add_argument("--allow-duplicates", action="store_true", help="同名被试不跳过，加 #2 后缀")
    parser.add_argument("--bootstrap", type=int, default=300)
    parser.add_argument("--bt-prior", type=float, default=stats.BT_PRIOR)
    parser.add_argument("--seed", type=int, default=0)
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    inbox = Path(args.inbox)
    files = discover_inputs(inbox, args.files)
    if not files:
        print(f"{inbox} 下没有找到 .csv / .jsonl 结果文件", file=sys.stderr)
        return 1

    sessions: list[stats.Session] = []
    seen: dict[tuple[str, str], Path] = {}
    skipped: list[tuple[Path, str]] = []
    problems: list[str] = []

    for path in files:
        try:
            rows = read_rows(path)
            session = session_from_rows(rows, path)
        except (OSError, ValueError, KeyError) as exc:
            skipped.append((path, str(exc)))
            continue
        key = (session.subject, session.protocol)
        if key in seen:
            if args.allow_duplicates:
                session.subject = f"{session.subject}#{len(sessions) + 1}"
                key = (session.subject, session.protocol)
            else:
                problems.append(f"重复被试 {session.subject!r}（{session.protocol}）：保留 {seen[key].name}，跳过 {path.name}")
                continue
        seen[key] = path
        sessions.append(session)

    if not sessions:
        print("没有可用会话：全部文件解析失败或被跳过。", file=sys.stderr)
        for path, reason in skipped:
            print(f"  {path.name}: {reason}", file=sys.stderr)
        return 1

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    tables: dict[str, pd.DataFrame] = {"sessions.csv": stats.sessions_table(sessions)}
    tables.update(stats.acr_tables(stats.acr_rows(sessions)))
    tables.update(
        stats.pairwise_tables(
            stats.pairwise_rows(sessions),
            bootstrap=args.bootstrap,
            seed=args.seed,
            prior=args.bt_prior,
        )
    )

    written = []
    for name, frame in tables.items():
        if frame is None or frame.empty:
            continue
        frame.to_csv(out_dir / name, index=False, encoding="utf-8-sig")
        written.append((name, len(frame)))

    print(f"合并 {len(sessions)} 个会话，写出 {len(written)} 个 CSV 到 {out_dir}/：")
    for name, count in written:
        print(f"  {name:<30} {count:>6} 行")

    print("\n会话清单：")
    table = tables["sessions.csv"]
    for row in table.itertuples(index=False):
        flag = "完成" if row.completed else "未完成"
        print(f"  {row.subject:<20} {row.protocol:<9} {flag}  {row.n_responses}/{row.n_trials}  行={Path(row.file).name}")

    if problems:
        print("\n注意：")
        for problem in problems:
            print(f"  - {problem}")
    if skipped:
        print("\n无法读取：")
        for path, reason in skipped:
            print(f"  - {path.name}: {reason}")

    # quick QC: sessions far below the expected number of trials
    short = [
        session
        for session in sessions
        if session.n_trials and session.n_responses < 0.8 * session.n_trials
    ]
    if short:
        print("\n作答明显不完整（<80%）的会话：")
        for session in short:
            print(f"  - {session.subject} ({session.protocol}) {session.n_responses}/{session.n_trials}")

    if "pairwise_codec_ratings.csv" in tables:
        print("\npairwise —— codec 级 Elo：")
        for row in tables["pairwise_codec_ratings.csv"].itertuples(index=False):
            print(
                f"  #{row.rank:<2} {row.codec:<12} Elo={row.elo:8.1f} "
                f"[{row.elo_ci_low:.1f}, {row.elo_ci_high:.1f}] win_rate={row.win_rate:.2f} n={row.n}"
            )
    if "acr_mos.csv" in tables and not tables["acr_mos.csv"].empty:
        mos = tables["acr_mos.csv"]
        print("\nACR —— codec 平均 MOS：")
        for codec, frame in mos.groupby("codec"):
            weighted = (frame["mos"] * frame["n"]).sum() / frame["n"].sum()
            print(f"  {codec:<12} MOS={weighted:.2f}  刺激数={len(frame)}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
