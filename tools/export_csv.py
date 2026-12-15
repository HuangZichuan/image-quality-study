#!/usr/bin/env python3
"""Export one session JSONL to a single tidy CSV that a participant can send back.

The exported CSV contains one row per accepted (non-practice) trial plus the
session metadata repeated on every row, so a study organiser can merge any
number of returned CSVs without asking the participants for extra files.
Both protocols share the same column set; irrelevant cells are left empty.

Usage::

    from export_csv import export_session
    export_session(Path("logs/acr_manifest_alice_20261205_154500.jsonl"))

or from the command line::

    python3 app/export_csv.py logs/acr_manifest_alice_20261205_154500.jsonl

The CSV is written to the study folder root (next to ``manifest.json``) so the
participant sees it immediately after the session and can send it back without
browsing into sub-folders.
"""

from __future__ import annotations

import csv
import json
import sys
from pathlib import Path

COLUMNS = [
    "subject",
    "protocol",
    "age",
    "gender",
    "vision",
    "color_vision",
    "display",
    "notes",
    "completed",
    "n_trials",
    "n_responses",
    "started_at",
    "trial",
    "stimulus",
    "content",
    "codec",
    "rate",
    "repeat",
    "rating",
    "rt_ms",
    "a",
    "b",
    "a_codec",
    "b_codec",
    "left",
    "right",
    "choice",
    "winner",
]

META_COLUMNS = [
    "subject",
    "protocol",
    "age",
    "gender",
    "vision",
    "color_vision",
    "display",
    "notes",
    "completed",
    "n_trials",
    "n_responses",
    "started_at",
]


META_CODES = {
    "gender": {"男": "male", "女": "female", "其他": "other"},
    "color_vision": {"正常": "normal", "色觉异常": "deficient", "不确定": "unsure"},
}


def _meta_code(key: str, value: str) -> str:
    """Map legacy Chinese form answers to the stable English codes."""
    return META_CODES.get(key, {}).get(value, value)


def _safe(text: str) -> str:
    return "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in str(text)).strip("_") or "anon"


def read_log(log_path: Path) -> dict:
    """Parse a session JSONL into meta / shown / responses dicts."""
    log_path = Path(log_path)
    meta: dict = {}
    protocol = ""
    subject = ""
    n_trials = 0
    started_at = ""
    completed: bool | None = None
    shown: dict[int, dict] = {}
    responses: dict[int, dict] = {}

    with open(log_path, encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            try:
                record = json.loads(line)
            except json.JSONDecodeError:
                continue
            event = record.get("event")
            if event == "session_start":
                protocol = str(record.get("protocol", ""))
                subject = str(record.get("subject", ""))
                meta = record.get("meta", {}) or {}
                n_trials = int(record.get("n_trials", 0) or 0)
                started_at = str(record.get("ts", ""))
            elif event == "trial_shown":
                shown[int(record["trial"])] = record
            elif event == "response":
                responses[int(record["trial"])] = record  # last answer wins
            elif event == "session_end":
                completed = bool(record.get("completed", False))

    return {
        "protocol": protocol,
        "subject": subject,
        "meta": meta,
        "n_trials": n_trials,
        "started_at": started_at,
        "completed": completed,
        "shown": shown,
        "responses": responses,
        "path": log_path,
    }


def session_rows(log_path: Path) -> tuple[list[dict], dict]:
    """Return (rows, info) for the accepted trials of one session."""
    session = read_log(log_path)
    meta = session["meta"] or {}
    protocol = session["protocol"]
    base = {
        "subject": session["subject"] or meta.get("subject", ""),
        "protocol": protocol,
        "age": meta.get("age", ""),
        "gender": _meta_code("gender", meta.get("gender", "")),
        "vision": meta.get("vision", ""),
        "color_vision": _meta_code("color_vision", meta.get("color_vision", "")),
        "display": meta.get("display", ""),
        "notes": meta.get("notes", ""),
        "completed": "" if session["completed"] is None else int(session["completed"]),
        "n_trials": session["n_trials"],
        "n_responses": len(session["responses"]),
        "started_at": session["started_at"],
    }

    rows: list[dict] = []
    for trial, response in sorted(session["responses"].items()):
        shown = session["shown"].get(trial)
        if shown is None or shown.get("practice"):
            continue
        row = dict(base)
        row.update(
            {
                "trial": trial,
                "stimulus": shown.get("stimulus", ""),
                "content": shown.get("content", ""),
                "codec": shown.get("codec", ""),
                "rate": shown.get("rate", ""),
                "repeat": int(bool(shown.get("repeat", False))),
                "rt_ms": response.get("rt_ms", ""),
            }
        )
        if protocol == "acr":
            row["rating"] = response.get("rating", "")
        else:
            row.update(
                {
                    "a": shown.get("a", ""),
                    "b": shown.get("b", ""),
                    "a_codec": shown.get("a_codec", ""),
                    "b_codec": shown.get("b_codec", ""),
                    "left": shown.get("left", ""),
                    "right": shown.get("right", ""),
                    "choice": response.get("choice", ""),
                    "winner": response.get("winner") or "",
                }
            )
        rows.append(row)
    return rows, {k: v for k, v in base.items() if k not in ("started_at",)}


def _study_root(log_path: Path) -> Path:
    """Return the study folder: the closest parent containing manifest.json."""
    log_path = Path(log_path).resolve()
    for parent in log_path.parents:
        if (parent / "manifest.json").exists():
            return parent
    return log_path.parent.parent


def export_session(log_path: Path, out_dir: Path | None = None) -> Path:
    """Write ``<study>/result_<subject>_<protocol>_<stamp>.csv`` (study folder root)."""
    log_path = Path(log_path)
    rows, info = session_rows(log_path)
    if not rows:
        raise ValueError(f"没有可导出的作答：{log_path}")

    out_dir = Path(out_dir) if out_dir else _study_root(log_path)
    out_dir.mkdir(parents=True, exist_ok=True)

    stamp = str(rows[0].get("started_at", ""))[:19].replace(":", "").replace("T", "-").replace(" ", "-")
    if not stamp:
        stamp = "session"
    subject = info.get("subject") or "anon"
    protocol = info.get("protocol") or "study"
    target = out_dir / f"result_{_safe(subject)}_{protocol}_{stamp}.csv"

    with open(target, "w", newline="", encoding="utf-8-sig") as handle:
        writer = csv.DictWriter(handle, fieldnames=COLUMNS, extrasaction="ignore")
        writer.writeheader()
        for row in rows:
            writer.writerow({column: row.get(column, "") for column in COLUMNS})
    return target


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    if not argv:
        print("用法：python3 app/export_csv.py logs/<session>.jsonl [更多日志…]", file=sys.stderr)
        return 2
    for argument in argv:
        try:
            target = export_session(Path(argument))
        except (OSError, ValueError) as exc:
            print(f"{argument}: {exc}", file=sys.stderr)
            continue
        print(f"已导出 {target}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
