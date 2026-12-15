#!/usr/bin/env python3
"""Aggregate study logs (``*.jsonl``) into analysis-ready CSV tables.

The protocol of every session is auto-detected from its ``session_start``
event, so ACR and pairwise sessions can share the same ``logs/`` folder.
Only non-practice trials are analysed; hidden repeats are kept (they are how
intra-subject consistency is measured).  If a trial was re-answered after
Backspace, the last answer wins.

Outputs (default ``./results/analysis/``):

  sessions.csv                  one row per session file
  acr_ratings.csv               long table, one row per accepted rating
  acr_mos.csv                   MOS + 95% CI per stimulus
  acr_by_codec.csv              mean rating per codec
  acr_content_codec.csv         content x codec mean rating matrix
  acr_subjects.csv              per-subject mean + z-score outlier flag
  acr_repeat_consistency.csv    intra-subject agreement on hidden repeats
  pairwise_trials.csv           long table, one row per accepted comparison
  pairwise_pairs.csv            pair-level win / loss / tie counts
  pairwise_ratings.csv          stimulus-level win rate (+ Elo if graph connected)
  pairwise_content_codec.csv    content x codec win-rate matrix
  pairwise_codec_ratings.csv    codec-level Bradley-Terry strength + Elo + CI

Elo identifiability
-------------------
Bradley-Terry / Elo needs a *connected* comparison graph.  The default
study design pairs only same-content, same-rate stimuli, so the stimulus
graph splits into one component per content and a *global* stimulus-level
Elo is not identified.  In that case ``pairwise_ratings.csv`` keeps the
(identifiable) win rate and leaves Elo blank, and ``pairwise_codec_ratings.csv``
gives the codec-level Elo, which is what ranking codecs / BD-rate needs.
Use a design with cross-content pairs (Mabyduck-style random pairing) if you
need one global per-stimulus Elo.

Usage::

    python3 summarize.py
    python3 summarize.py --log-dir logs --out-dir results/analysis
    python3 summarize.py --complete-only          # drop interrupted sessions
    python3 summarize.py --bootstrap 300 --seed 0
"""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import pandas as pd

try:  # t distribution for small-sample CIs; fall back to 1.96 if unavailable
    from scipy.stats import t as _student_t
except Exception:  # pragma: no cover
    _student_t = None

ELO_SCALE = 400.0 / np.log(10.0)  # 173.7178: Bradley-Terry logit -> Elo points
BT_PRIOR = 2.0  # weak Gamma prior: keeps Elo finite when a codec wins 100%


# --------------------------------------------------------------------------- #
# reading sessions
# --------------------------------------------------------------------------- #


@dataclass
class Session:
    path: Path
    protocol: str = ""
    subject: str = ""
    meta: dict = field(default_factory=dict)
    n_trials: int = 0
    completed: bool | None = None
    shown: dict[int, dict] = field(default_factory=dict)
    responses: dict[int, dict] = field(default_factory=dict)

    @property
    def n_responses(self) -> int:
        return sum(
            1
            for trial in self.responses
            if trial in self.shown and not self.shown[trial].get("practice")
        )


def _read_events(path: Path):
    with open(path, encoding="utf-8") as handle:
        for lineno, line in enumerate(handle, 1):
            line = line.strip()
            if not line:
                continue
            try:
                yield json.loads(line)
            except json.JSONDecodeError:
                print(f"警告：{path.name}:{lineno} 不是合法 JSON，已跳过", file=sys.stderr)


def parse_session(path: Path) -> Session:
    session = Session(path=path)
    for record in _read_events(path):
        event = record.get("event")
        if event == "session_start":
            session.protocol = str(record.get("protocol", ""))
            session.subject = str(record.get("subject", "unknown"))
            session.meta = record.get("meta", {}) or {}
            session.n_trials = int(record.get("n_trials", 0))
        elif event == "trial_shown":
            session.shown[int(record["trial"])] = record
        elif event == "response":
            session.responses[int(record["trial"])] = record  # last answer wins
        elif event == "session_end":
            session.completed = bool(record.get("completed", False))
    return session


def load_sessions(log_dir: Path, complete_only: bool = False) -> list[Session]:
    sessions: list[Session] = []
    for path in sorted(log_dir.glob("*.jsonl")):
        session = parse_session(path)
        if not session.protocol:  # empty or unrelated file
            continue
        if complete_only and not session.completed:
            continue
        sessions.append(session)
    return sessions


# --------------------------------------------------------------------------- #
# long tables
# --------------------------------------------------------------------------- #


def acr_rows(sessions: list[Session]) -> pd.DataFrame:
    rows = []
    for session in sessions:
        if session.protocol != "acr":
            continue
        for trial, response in sorted(session.responses.items()):
            shown = session.shown.get(trial)
            if shown is None or shown.get("practice"):
                continue
            rows.append(
                {
                    "file": session.path.name,
                    "subject": session.subject,
                    "trial": trial,
                    "stimulus": shown["stimulus"],
                    "content": shown["content"],
                    "codec": shown["codec"],
                    "rate": shown["rate"],
                    "repeat": bool(shown.get("repeat", False)),
                    "rating": float(response["rating"]),
                    "rt_ms": float(response.get("rt_ms") or np.nan),
                }
            )
    return pd.DataFrame(rows)


def _codec_from_id(stimulus: str) -> str:
    parts = str(stimulus).split("__")
    return parts[1] if len(parts) >= 2 else "?"


def pairwise_rows(sessions: list[Session]) -> pd.DataFrame:
    rows = []
    for session in sessions:
        if session.protocol != "pairwise":
            continue
        for trial, response in sorted(session.responses.items()):
            shown = session.shown.get(trial)
            if shown is None or shown.get("practice"):
                continue
            rows.append(
                {
                    "file": session.path.name,
                    "subject": session.subject,
                    "trial": trial,
                    "content": shown["content"],
                    "rate": shown.get("rate", "single"),
                    "a": shown["a"],
                    "b": shown["b"],
                    "a_codec": shown.get("a_codec") or _codec_from_id(shown["a"]),
                    "b_codec": shown.get("b_codec") or _codec_from_id(shown["b"]),
                    "left": shown["left"],
                    "right": shown["right"],
                    "choice": response.get("choice", ""),
                    "winner": response.get("winner"),
                    "repeat": bool(shown.get("repeat", False)),
                    "rt_ms": float(response.get("rt_ms") or np.nan),
                }
            )
    return pd.DataFrame(rows)


# --------------------------------------------------------------------------- #
# ACR statistics
# --------------------------------------------------------------------------- #


def _t_crit(dof):
    dof = np.maximum(np.asarray(dof, dtype=float), 1.0)
    if _student_t is not None:
        return _student_t.ppf(0.975, dof)
    return np.full(dof.shape, 1.96)


def _repeat_consistency(ratings: pd.DataFrame) -> pd.DataFrame:
    rows = []
    for subject, frame in ratings.groupby("subject"):
        ranges = [
            float(np.max(group["rating"].to_numpy()) - np.min(group["rating"].to_numpy()))
            for _, group in frame.groupby("stimulus")
            if len(group) >= 2
        ]
        rows.append(
            {
                "subject": subject,
                "repeated_stimuli": len(ranges),
                "mean_rating_range": float(np.mean(ranges)) if ranges else np.nan,
            }
        )
    return pd.DataFrame(rows)


def acr_tables(ratings: pd.DataFrame) -> dict[str, pd.DataFrame]:
    tables: dict[str, pd.DataFrame] = {}
    if ratings.empty:
        return tables
    tables["acr_ratings.csv"] = ratings

    grouped = ratings.groupby(["stimulus", "content", "codec", "rate"], dropna=False)
    mos = grouped.agg(
        n=("rating", "size"),
        n_subjects=("subject", "nunique"),
        mos=("rating", "mean"),
        sd=("rating", "std"),
        mean_rt_ms=("rt_ms", "mean"),
    ).reset_index()
    mos["se"] = mos["sd"] / np.sqrt(mos["n"])
    mos["ci95"] = _t_crit(mos["n"] - 1) * mos["se"]
    mos["ci95_low"] = mos["mos"] - mos["ci95"]
    mos["ci95_high"] = mos["mos"] + mos["ci95"]
    columns = [
        "stimulus",
        "content",
        "codec",
        "rate",
        "n",
        "n_subjects",
        "mos",
        "sd",
        "ci95",
        "ci95_low",
        "ci95_high",
        "mean_rt_ms",
    ]
    tables["acr_mos.csv"] = mos[columns].round(4)

    by_codec = ratings.groupby("codec").agg(
        n=("rating", "size"),
        n_subjects=("subject", "nunique"),
        mos=("rating", "mean"),
        sd=("rating", "std"),
    ).reset_index()
    by_codec["se"] = by_codec["sd"] / np.sqrt(by_codec["n"])
    by_codec["ci95"] = _t_crit(by_codec["n"] - 1) * by_codec["se"]
    tables["acr_by_codec.csv"] = by_codec.round(4)

    pivot = ratings.pivot_table(index="content", columns="codec", values="rating", aggfunc="mean")
    tables["acr_content_codec.csv"] = pivot.round(4).reset_index()

    subjects = ratings.groupby("subject").agg(
        n=("rating", "size"),
        mean=("rating", "mean"),
        sd=("rating", "std"),
    ).reset_index()
    grand = float(subjects["mean"].mean())
    spread = float(subjects["mean"].std(ddof=1)) if len(subjects) > 1 else 0.0
    subjects["zscore"] = (subjects["mean"] - grand) / spread if spread > 0 else 0.0
    subjects["outlier_flag"] = subjects["zscore"].abs() > 2.0
    tables["acr_subjects.csv"] = subjects.round(4)

    tables["acr_repeat_consistency.csv"] = _repeat_consistency(ratings)
    return tables


# --------------------------------------------------------------------------- #
# pairwise / Bradley-Terry / Elo
# --------------------------------------------------------------------------- #


def fit_bt(
    records: list[tuple[int, int, float]], n_ids: int, prior: float = BT_PRIOR
) -> np.ndarray:
    """Bradley-Terry MAP via the MM algorithm (Hunter 2004).

    ``records`` are ``(i, j, score)`` with score 1.0 = i wins, 0.5 = tie,
    0.0 = j wins.  A weak Gamma prior (``prior`` > 1) adds ``prior - 1``
    pseudo-wins and ``prior`` pseudo-comparisons per stimulus, which keeps
    the strengths finite when one codec wins every comparison (perfect
    separation), where plain MLE would diverge.  Returns normalised
    strengths (sum == 1).
    """
    counts = np.zeros((n_ids, n_ids), dtype=float)
    wins = np.zeros(n_ids, dtype=float)
    for i, j, score in records:
        counts[i, j] += 1.0
        counts[j, i] += 1.0
        wins[i] += score
        wins[j] += 1.0 - score

    prior_wins = max(prior - 1.0, 0.0)
    strengths = np.full(n_ids, 1.0 / max(n_ids, 1), dtype=float)
    for _ in range(2000):
        weights = counts / np.maximum(strengths[:, None] + strengths[None, :], 1e-12)
        np.fill_diagonal(weights, 0.0)
        denominator = weights.sum(axis=1)
        updated = (wins + prior_wins) / np.maximum(denominator + prior, 1e-12)
        total = updated.sum()
        if total <= 0:
            break
        updated /= total
        if np.max(np.abs(updated - strengths)) < 1e-9:
            return updated
        strengths = updated
    return strengths


def elo_from_strength(strengths: np.ndarray) -> np.ndarray:
    """Map BT strengths to an Elo-like scale (mean 2000, 400 points per 10x)."""
    strengths = np.maximum(np.asarray(strengths, dtype=float), 1e-300)
    log_strength = np.log(strengths)
    return 2000.0 + ELO_SCALE * (log_strength - np.mean(log_strength))


def _bootstrap_elo(
    records: list[tuple[int, int, float]], n_ids: int, reps: int, seed: int, prior: float
) -> tuple[np.ndarray, np.ndarray]:
    rng = np.random.default_rng(seed)
    samples = np.empty((reps, n_ids), dtype=float)
    size = len(records)
    for index in range(reps):
        pick = rng.integers(0, size, size=size)
        resampled = [records[i] for i in pick]
        samples[index] = elo_from_strength(fit_bt(resampled, n_ids, prior))
    low, high = np.percentile(samples, [2.5, 97.5], axis=0)
    return low, high


def _elo_with_ci(
    records: list[tuple[int, int, float]], n_ids: int, bootstrap: int, seed: int, prior: float
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    strengths = fit_bt(records, n_ids, prior)
    elo = elo_from_strength(strengths)
    if bootstrap and bootstrap > 0:
        elo_low, elo_high = _bootstrap_elo(records, n_ids, bootstrap, seed, prior)
    else:
        elo_low, elo_high = elo, elo
    return strengths, elo, elo_low, elo_high


def _components(records: list[tuple[int, int, float]], n_ids: int) -> tuple[list[int], int]:
    """Connected components of the comparison graph (union-find)."""
    parent = list(range(n_ids))

    def find(node: int) -> int:
        while parent[node] != node:
            parent[node] = parent[parent[node]]
            node = parent[node]
        return node

    for i, j, _score in records:
        root_i, root_j = find(i), find(j)
        if root_i != root_j:
            parent[root_i] = root_j

    labels: dict[int, int] = {}
    component = []
    for node in range(n_ids):
        root = find(node)
        labels.setdefault(root, len(labels))
        component.append(labels[root])
    return component, len(labels)


def _score(row) -> float:
    if row.winner == row.a:
        return 1.0
    if row.winner == row.b:
        return 0.0
    return 0.5


def _codec_table(
    trials: pd.DataFrame,
    bootstrap: int,
    seed: int,
    prior: float,
) -> pd.DataFrame:
    codec_ids = sorted({c for c in set(trials["a_codec"]) | set(trials["b_codec"]) if c and c != "?"})
    if len(codec_ids) < 2:
        return pd.DataFrame()
    codec_index = {codec: position for position, codec in enumerate(codec_ids)}
    stats = {codec: {"n": 0, "wins": 0, "losses": 0, "ties": 0} for codec in codec_ids}
    records: list[tuple[int, int, float]] = []
    for row in trials.itertuples(index=False):
        codec_a, codec_b = row.a_codec, row.b_codec
        if codec_a == codec_b or codec_a not in codec_index or codec_b not in codec_index:
            continue
        stats[codec_a]["n"] += 1
        stats[codec_b]["n"] += 1
        if row.winner == row.a:
            stats[codec_a]["wins"] += 1
            stats[codec_b]["losses"] += 1
        elif row.winner == row.b:
            stats[codec_b]["wins"] += 1
            stats[codec_a]["losses"] += 1
        else:
            stats[codec_a]["ties"] += 1
            stats[codec_b]["ties"] += 1
        records.append((codec_index[codec_a], codec_index[codec_b], _score(row)))
    if not records:
        return pd.DataFrame()

    _component, n_components = _components(records, len(codec_ids))
    strengths, elo, elo_low, elo_high = _elo_with_ci(
        records, len(codec_ids), bootstrap, seed, prior
    )
    rows = []
    for codec in codec_ids:
        entry = stats[codec]
        compared = entry["n"]
        rows.append(
            {
                "codec": codec,
                "n": compared,
                "wins": entry["wins"],
                "losses": entry["losses"],
                "ties": entry["ties"],
                "win_rate": (entry["wins"] + 0.5 * entry["ties"]) / compared
                if compared
                else np.nan,
                "bt_strength": float(strengths[codec_index[codec]]),
                "elo": float(elo[codec_index[codec]]),
                "elo_ci_low": float(elo_low[codec_index[codec]]),
                "elo_ci_high": float(elo_high[codec_index[codec]]),
                "graph_connected": n_components == 1,
            }
        )
    frame = pd.DataFrame(rows)
    frame["rank"] = frame["elo"].rank(ascending=False, method="min").astype(int)
    return frame.sort_values("rank").round(4)


def pairwise_tables(
    trials: pd.DataFrame, bootstrap: int = 300, seed: int = 0, prior: float = BT_PRIOR
) -> dict[str, pd.DataFrame]:
    tables: dict[str, pd.DataFrame] = {}
    if trials.empty:
        return tables
    tables["pairwise_trials.csv"] = trials

    ids = sorted(set(trials["a"]) | set(trials["b"]))
    index = {stimulus: position for position, stimulus in enumerate(ids)}
    n_ids = len(ids)

    records: list[tuple[int, int, float]] = []
    content_of: dict[str, str] = {}
    codec_of: dict[str, str] = {}
    for row in trials.itertuples(index=False):
        records.append((index[row.a], index[row.b], _score(row)))
        content_of.setdefault(row.a, row.content)
        content_of.setdefault(row.b, row.content)
        codec_of.setdefault(row.a, row.a_codec)
        codec_of.setdefault(row.b, row.b_codec)

    pair_rows = []
    for (a, b), frame in trials.groupby(["a", "b"], sort=True):
        wins_a = int((frame["winner"] == a).sum())
        wins_b = int((frame["winner"] == b).sum())
        ties = len(frame) - wins_a - wins_b
        pair_rows.append(
            {
                "a": a,
                "b": b,
                "n": len(frame),
                "a_wins": wins_a,
                "b_wins": wins_b,
                "ties": ties,
                "a_win_rate": (wins_a + 0.5 * ties) / len(frame),
            }
        )
    tables["pairwise_pairs.csv"] = pd.DataFrame(pair_rows).round(4)

    per_stimulus = {stimulus: {"n": 0, "wins": 0, "losses": 0, "ties": 0} for stimulus in ids}
    for row in trials.itertuples(index=False):
        a, b = row.a, row.b
        per_stimulus[a]["n"] += 1
        per_stimulus[b]["n"] += 1
        if row.winner == a:
            per_stimulus[a]["wins"] += 1
            per_stimulus[b]["losses"] += 1
        elif row.winner == b:
            per_stimulus[b]["wins"] += 1
            per_stimulus[a]["losses"] += 1
        else:
            per_stimulus[a]["ties"] += 1
            per_stimulus[b]["ties"] += 1

    component, n_components = _components(records, n_ids)
    connected = n_components == 1
    if connected:
        strengths, elo, elo_low, elo_high = _elo_with_ci(records, n_ids, bootstrap, seed, prior)
    else:  # global stimulus Elo is not identified; keep it blank
        strengths = np.full(n_ids, np.nan)
        elo = np.full(n_ids, np.nan)
        elo_low = np.full(n_ids, np.nan)
        elo_high = np.full(n_ids, np.nan)

    rating_rows = []
    for stimulus in ids:
        entry = per_stimulus[stimulus]
        compared = entry["n"]
        rating_rows.append(
            {
                "stimulus": stimulus,
                "content": content_of.get(stimulus, "?"),
                "codec": codec_of.get(stimulus, _codec_from_id(stimulus)),
                "component": component[index[stimulus]],
                "n": compared,
                "wins": entry["wins"],
                "losses": entry["losses"],
                "ties": entry["ties"],
                "win_rate": (entry["wins"] + 0.5 * entry["ties"]) / compared
                if compared
                else np.nan,
                "bt_strength": float(strengths[index[stimulus]]),
                "elo": float(elo[index[stimulus]]),
                "elo_ci_low": float(elo_low[index[stimulus]]),
                "elo_ci_high": float(elo_high[index[stimulus]]),
            }
        )
    ratings = pd.DataFrame(rating_rows)
    ratings["rank"] = (
        ratings["elo"].rank(ascending=False, method="min")
        if connected
        else ratings["win_rate"].rank(ascending=False, method="min")
    ).astype(int)
    ratings = ratings.sort_values("rank")
    tables["pairwise_ratings.csv"] = ratings.round(4)

    pivot = ratings.pivot_table(index="content", columns="codec", values="win_rate", aggfunc="mean")
    tables["pairwise_content_codec.csv"] = pivot.round(4).reset_index()

    codec_table = _codec_table(trials, bootstrap, seed, prior)
    if not codec_table.empty:
        tables["pairwise_codec_ratings.csv"] = codec_table
    return tables


# --------------------------------------------------------------------------- #
# main
# --------------------------------------------------------------------------- #


def sessions_table(sessions: list[Session]) -> pd.DataFrame:
    rows = [
        {
            "file": session.path.name,
            "protocol": session.protocol,
            "subject": session.subject,
            "n_trials": session.n_trials,
            "n_responses": session.n_responses,
            "completed": session.completed,
        }
        for session in sessions
    ]
    return pd.DataFrame(rows)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Aggregate study logs into CSV tables")
    parser.add_argument("--log-dir", default="logs")
    parser.add_argument("--out-dir", default="results/analysis")
    parser.add_argument("--complete-only", action="store_true", help="只统计正常结束的会话")
    parser.add_argument("--bootstrap", type=int, default=300, help="Elo 的 bootstrap 次数")
    parser.add_argument(
        "--bt-prior", type=float, default=BT_PRIOR, help="BT 弱先验强度（越大越保守）"
    )
    parser.add_argument("--seed", type=int, default=0)
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    log_dir = Path(args.log_dir)
    if not log_dir.is_dir():
        print(f"找不到日志目录：{log_dir}", file=sys.stderr)
        return 2
    sessions = load_sessions(log_dir, complete_only=args.complete_only)
    if not sessions:
        print(
            f"{log_dir} 下没有可分析的会话（先运行一次 acr_study.py / pairwise_study.py）",
            file=sys.stderr,
        )
        return 1

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    tables: dict[str, pd.DataFrame] = {"sessions.csv": sessions_table(sessions)}
    tables.update(acr_tables(acr_rows(sessions)))
    tables.update(
        pairwise_tables(
            pairwise_rows(sessions),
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

    print(f"写出 {len(written)} 个 CSV 到 {out_dir}/：")
    for name, count in written:
        print(f"  {name:<30} {count:>6} 行")

    protocols = sessions_table(sessions)["protocol"].value_counts().to_dict()
    print(f"\n会话：{len(sessions)} 个  {protocols}")

    if "acr_mos.csv" in tables:
        mos = tables["acr_mos.csv"]
        if not mos.empty:
            print("\nACR —— MOS 最高 / 最低的 3 个刺激：")
            for frame in (mos.nlargest(3, "mos"), mos.nsmallest(3, "mos")):
                for row in frame.itertuples(index=False):
                    print(f"  {row.stimulus:<40} MOS={row.mos:.2f} ± {row.ci95:.2f} (n={row.n})")

    if "pairwise_codec_ratings.csv" in tables:
        print("\npairwise —— codec 级 Elo：")
        for row in tables["pairwise_codec_ratings.csv"].itertuples(index=False):
            print(
                f"  #{row.rank:<2} {row.codec:<12} Elo={row.elo:8.1f} "
                f"[{row.elo_ci_low:.1f}, {row.elo_ci_high:.1f}] win_rate={row.win_rate:.2f} n={row.n}"
            )

    if "pairwise_ratings.csv" in tables:
        ratings = tables["pairwise_ratings.csv"]
        if ratings["elo"].isna().any():
            print(
                "\n注意：刺激级比较图不连通（默认设计里每个 content 自成一个分量），"
                "刺激级 Elo 不可识别，已置空。\n"
                "      请用 codec 级结果（pairwise_codec_ratings.csv）或每个 content 的 "
                "win rate（pairwise_content_codec.csv）。"
            )
        elif not ratings.empty:
            print("\npairwise —— 刺激级 Elo 前 3 / 后 3：")
            for row in pd.concat([ratings.head(3), ratings.tail(3)]).itertuples(index=False):
                print(
                    f"  #{row.rank:<3} {row.stimulus:<40} Elo={row.elo:7.1f} "
                    f"[{row.elo_ci_low:.1f}, {row.elo_ci_high:.1f}] win_rate={row.win_rate:.2f}"
                )

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
