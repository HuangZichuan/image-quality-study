#!/usr/bin/env python3
"""Build the CLIC2020 20-content web study assets.

Selects 20 CLIC2020 contents (10 mobile + 10 professional), matches PICO and
PULSE at 5 log-spaced bpp targets per content, re-encodes the display images as
near-lossless WebP (q=100), and writes manifest.json + demo manifests.

Design notes live in 03_Projects/PICO/2026-12-15-clic20-design.md. Source data
is NOT in the repo; pass --src if it lives elsewhere.

Usage:
  python3 tools/build_clic20.py [--src ../../../..] [--web .]
"""
import argparse
import io
import json
import math
import os
import sys
from pathlib import Path

from PIL import Image

# --- selected 20 contents (doc order: 6 mob portrait, 4 mob landscape,
#     6 prof portrait, 3 prof landscape, 1 prof square) ---------------------
MOBILE = [
    "6b1a11db98c6eb1dbd2192201dade5e4",
    "2f997f58b6f4a3301941f5bb543c3b7f",
    "370fbecad58ace69f6dbca19a6957014",
    "e58eeecc69309177f30808d671d08a55",
    "6f05b342c398f3310f9d97a29a31037b",
    "bf5c2516006cade6a0369cf28395f80d",
    "937c4977c0e2fb4ca5ff26e7f9b63702",
    "9b5705c33365f295bb607d380dd53994",
    "d78b363974ac79908b79012f48de715d",
    "c1665c556bd2ac16fa7337bc12842980",
]
PROFESSIONAL = [
    "84b3901233efc1ee31d52fb30bfd0e9c",
    "6bb37f3b828386461d1de3ee5f90576a",
    "7a663d483f843a589bc41698ce3257e7",
    "7b15bd76c8b0d936178672036648c8e6",
    "2aa4494e6e844cfe6b42212568410073",
    "26f350af0f6ee2fb314606ebc2b56e56",
    "e569c0814762e9c6b072b875e89680f7",
    "80518befd628a47b67fcd9dc9afc50f0",
    "2549da5a85cad05e36b910c942bf373b",
    "df90d2ed9e78b5c9752ea4418fa09e86",
]
# two ACR sessions balanced across split/orientation (10 contents each)
SESSION_1 = {0, 1, 2, 6, 7, 10, 11, 12, 16, 17}
DEMO_ACR = [0, 10]              # 2 contents x (PICO L1, PULSE L1, REF) = 6 stimuli
DEMO_PAIRWISE = [0, 6, 10, 3, 8, 13]  # 6 contents x 1 pair (L1) = 6 pairs
LEVELS = ["L1", "L2", "L3", "L4", "L5"]

WEBP_QUALITY = 95
WEBP_METHOD = 4


def parse_pico(sid: str, src: Path):
    d = src / "pico" / sid
    if not d.is_dir():
        raise SystemExit(f"missing PICO dir: {d}")
    out = []
    for name in os.listdir(d):
        if not name.startswith("method_pico@bpp=") or not name.endswith(".png"):
            continue
        bpp = float(name.split("bpp=")[1][:-4])
        out.append({"bpp": bpp, "path": d / name})
    out.sort(key=lambda x: x["bpp"])
    return out


def parse_pulse(sid: str, src: Path):
    base = src / "liujunle--clic_reconstruction" / "pulse" / "master"
    split = None
    for cand in ("clic2020_mobile_test", "clic2020_professional_test"):
        p = base / cand / "qp0" / "reconstructions" / f"{sid}.png"
        if p.exists():
            split = cand
            break
    if split is None:
        raise SystemExit(f"missing PULSE for {sid}")
    out = []
    for qp in range(8):
        qdir = base / split / f"qp{qp}"
        img_path = qdir / "reconstructions" / f"{sid}.png"
        metrics = json.loads((qdir / "metrics.json").read_text())
        bpp = None
        for entry in metrics.get("images", []):
            if os.path.basename(entry.get("image", "")) == f"{sid}.png":
                bpp = float(entry["bpp"])
                break
        if bpp is None or not img_path.exists():
            raise SystemExit(f"missing PULSE qp{qp} for {sid}")
        out.append({"bpp": bpp, "qp": qp, "path": img_path})
    out.sort(key=lambda x: x["bpp"])
    return split, out


def match_levels(sid: str, src: Path):
    pico = parse_pico(sid, src)
    split, pulse = parse_pulse(sid, src)
    lo = max(min(x["bpp"] for x in pico), min(x["bpp"] for x in pulse))
    hi = min(max(x["bpp"] for x in pico), max(x["bpp"] for x in pulse))
    if hi <= lo:
        raise SystemExit(f"empty common bpp range for {sid}")
    levels = []
    for i, name in enumerate(LEVELS):
        target = lo * ((hi / lo) ** (i / 4.0))
        p = min(pico, key=lambda x: abs(x["bpp"] - target))
        q = min(pulse, key=lambda x: abs(x["bpp"] - target))
        levels.append({
            "level": name,
            "target_bpp": round(target, 6),
            "pico": p,
            "pulse": q,
            "pico_err": abs(p["bpp"] - target) / target,
            "pulse_err": abs(q["bpp"] - target) / target,
        })
    return split, levels


def encode_webp(src_path: Path, dst_path: Path):
    dst_path.parent.mkdir(parents=True, exist_ok=True)
    im = Image.open(src_path).convert("RGB")
    im.save(dst_path, "WEBP", quality=WEBP_QUALITY, method=WEBP_METHOD)
    return im.size, dst_path.stat().st_size


def content_entry(idx, sid, split, src, web, do_encode):
    all_sids = MOBILE + PROFESSIONAL
    is_mobile = idx < len(MOBILE)
    full_split = "mobile" if is_mobile else "professional"
    sess = 1 if idx in SESSION_1 else 2
    prefix = f"samples/session{sess}"
    _, levels = match_levels(sid, src)

    # reference (GT)
    gt_src = src / "clic2020_test" / f"{sid}.png"
    if not gt_src.exists():
        raise SystemExit(f"missing GT: {gt_src}")
    gt_rel = f"{prefix}/GT/{sid}.webp"
    if do_encode:
        size, gt_bytes = encode_webp(gt_src, web / gt_rel)
    else:
        size = Image.open(gt_src).size
        gt_bytes = (web / gt_rel).stat().st_size

    stimuli = []
    for lv in levels:
        for codec, info in (("PICO", lv["pico"]), ("PULSE", lv["pulse"])):
            rel = f"{prefix}/{codec}/{sid}_{lv['level']}.webp"
            if do_encode:
                encode_webp(info["path"], web / rel)
            nbytes = (web / rel).stat().st_size
            stimuli.append({
                "id": f"{sid}__{codec}__{lv['level']}",
                "codec": codec,
                "rate": lv["level"],
                "bpp": round(info["bpp"], 6),
                "path": rel,
                "size": nbytes,
                "_pulse_qp": info.get("qp"),
            })
    stimuli.append({
        "id": f"{sid}__REF__reference",
        "codec": "REF",
        "rate": "reference",
        "bpp": None,
        "path": gt_rel,
        "size": gt_bytes,
        "is_reference": True,
    })

    levels_meta = [{
        "level": lv["level"],
        "target_bpp": lv["target_bpp"],
        "pico_bpp": round(lv["pico"]["bpp"], 6),
        "pulse_bpp": round(lv["pulse"]["bpp"], 6),
        "pulse_qp": lv["pulse"]["qp"],
        "pico_err": round(lv["pico_err"], 3),
        "pulse_err": round(lv["pulse_err"], 3),
    } for lv in levels]

    return {
        "id": sid,
        "split": full_split,
        "session": sess,
        "width": size[0],
        "height": size[1],
        "reference": gt_rel,
        "levels": levels_meta,
        "stimuli": stimuli,
    }


def strip_priv(entry):
    """Remove builder-private keys before writing manifest."""
    out = dict(entry)
    out["stimuli"] = [{k: v for k, v in s.items() if not k.startswith("_")} for s in entry["stimuli"]]
    return out


def subset_content(entry, keep_rates=None, keep_codecs=None, include_ref=False):
    out = dict(entry)
    stim = []
    for s in entry["stimuli"]:
        if s["codec"] == "REF":
            if include_ref:
                stim.append(s)
            continue
        if keep_rates is not None and s["rate"] not in keep_rates:
            continue
        if keep_codecs is not None and s["codec"] not in keep_codecs:
            continue
        stim.append(s)
    out["stimuli"] = stim
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", default=None, help="PICO project root (contains pico/, clic2020_test/, liujunle--...)")
    ap.add_argument("--web", default=None, help="web repo root (default: parent of tools/)")
    ap.add_argument("--no-encode", action="store_true", help="reuse existing WebP files; only rebuild manifests")
    args = ap.parse_args()

    here = Path(__file__).resolve()
    web = Path(args.web).resolve() if args.web else here.parents[1]
    src = Path(args.src).resolve() if args.src else here.parents[3]
    print(f"src = {src}\nweb = {web}")

    selected = MOBILE + PROFESSIONAL
    entries = []
    max_err = 0.0
    for idx, sid in enumerate(selected):
        entry = content_entry(idx, sid, None, src, web, do_encode=not args.no_encode)
        entries.append(entry)
        errs = [max(l["pico_err"], l["pulse_err"]) for l in entry["levels"]]
        max_err = max(max_err, max(errs))
        print(f"[{idx+1:2d}/20] {sid[:8]} {entry['split'][:4]} {entry['width']}x{entry['height']} "
              f"session={entry['session']} maxerr={max(errs):.3f}")

    full = {
        "name": "CLIC2020-20 (PICO vs PULSE)",
        "protocol": "any",
        "seed": 0,
        "notes": ("20 CLIC2020 contents (10 mobile, 10 professional). Codecs PICO and PULSE, "
                  "5 bpp-aligned levels L1..L5 (low->high bpp), plus REF = original (reference only). "
                  "ACR: 11 stimuli/content (PICO5 + PULSE5 + REF); session 1/2 = 10 contents each. "
                  "Pairwise: 1 pair (PICO vs PULSE) per content per level = 100 pairs."),
        "created": "2026-12-15",
        "source": "CLIC2020 test set; PICO and PULSE reconstructions",
        "contents": [strip_priv(e) for e in entries],
    }
    (web / "manifest.json").write_text(json.dumps(full, ensure_ascii=False, indent=1) + "\n")

    # Per-session manifests: ACR session 1/2 each contain only their own 10
    # contents and live entirely under samples/session{N}/.
    for s in (1, 2):
        sub = [strip_priv(e) for e in entries if e["session"] == s]
        sess_manifest = {
            "name": f"CLIC2020-20 (PICO vs PULSE) — session {s}",
            "protocol": "any",
            "seed": 0,
            "notes": (f"ACR session {s}/2: {len(sub)} CLIC2020 contents (mobile + professional), "
                      "PICO and PULSE at 5 bpp-aligned levels L1..L5, plus REF = original."),
            "created": "2026-12-15",
            "source": "CLIC2020 test set; PICO and PULSE reconstructions",
            "contents": sub,
        }
        (web / f"manifest_session{s}.json").write_text(
            json.dumps(sess_manifest, ensure_ascii=False, indent=1) + "\n")

    demo_acr_contents = [subset_content(entries[i], keep_rates={"L1"}, include_ref=True) for i in DEMO_ACR]
    demo_acr = {
        "name": "CLIC2020-20 demo (ACR, 6 stimuli)",
        "protocol": "acr",
        "seed": 0,
        "notes": "Demo: 2 contents x (PICO L1, PULSE L1, REF) = 6 stimuli; no practice, no repeats.",
        "created": "2026-12-15",
        "contents": [strip_priv(e) for e in demo_acr_contents],
    }
    (web / "demo_manifest.json").write_text(json.dumps(demo_acr, ensure_ascii=False, indent=1) + "\n")

    demo_pair_contents = [subset_content(entries[i], keep_rates={"L1"}) for i in DEMO_PAIRWISE]
    demo_pair = {
        "name": "CLIC2020-20 demo (Pairwise, 6 pairs)",
        "protocol": "pairwise",
        "seed": 0,
        "notes": "Demo: 6 contents x (PICO L1 vs PULSE L1) = 6 pairs; no practice, no repeats.",
        "created": "2026-12-15",
        "contents": [strip_priv(e) for e in demo_pair_contents],
    }
    (web / "demo_pairs_manifest.json").write_text(json.dumps(demo_pair, ensure_ascii=False, indent=1) + "\n")

    print(f"written: manifest.json ({len(entries)} contents, {sum(len(e['stimuli']) for e in entries)} stimuli), "
          f"manifest_session1.json / manifest_session2.json, "
          f"demo_manifest.json ({sum(len(e['stimuli']) for e in demo_acr_contents)} stimuli), "
          f"demo_pairs_manifest.json ({sum(len(e['stimuli']) for e in demo_pair_contents)} stimuli)")
    print(f"max matching error = {max_err:.3f}")
    total = sum((web / s["path"]).stat().st_size for e in entries for s in e["stimuli"])
    print(f"total webp bytes = {total/1024/1024:.1f} MB")


if __name__ == "__main__":
    main()
