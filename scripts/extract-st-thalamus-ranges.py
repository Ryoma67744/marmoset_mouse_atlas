"""Recover measured T460, T470, T471 and T474 thalamic counts from pinned public RDS ranges.

Python 3.11+, NumPy. From scripts/ run
    python extract-st-thalamus-ranges.py --deep MCCSTA_T462_integrated_package.zip \
        --ranges /local/rds --out-dir /tmp/panels
Input may be a directory of Thalamus.N (two MiB starting at N MiB) or the
original obj_Thalamus.rds. Thalamus.0 supplies the first 1,024 header bytes.
Source is STDS0000395, 4,163,244,560 bytes, ETag
6b06adc6-f8261210. SHA-256 below covers only the header and ranges, not a
whole-file checksum or a gzip CRC. The sparse column offsets were located
using contiguous runs of nFeature_RNA and nCount_RNA. Check all targeted
columns, the audited IDs, and the exact XDR dimensions and feature order.
This does not use imputed, normalized, or integrated expression matrices.
"""

import argparse
import hashlib
import io
import json
from pathlib import Path
import runpy
import zlib

import numpy as np
from solve_i import recover_i, checked

HERE = Path(__file__).resolve().parent
MiB = 1 << 20
# first MiB (inclusive), last MiB (exclusive), DEFLATE restart byte & bit,
# leading decoded bytes before first aligned element, offset in sparse slot, hash.
# Consecutive T470 and T471 columns share the same compressed intervals.
MIDDLE = (
    (
        190,
        230,
        399260,
        1,
        1,
        116972835,
        "e1324d9a0a08e3341bea8bf9fefaa4a934252b0af353b5ca8c2b8e920046f888",
    ),
    (
        322,
        344,
        294823,
        1,
        7,
        110716260,
        "87c53966519c2da4ba61b69d68a3eeff24dc9ea1f7634a200c046c08382406da",
    ),
)
RANGES = {
    "T470": MIDDLE,
    "T471": MIDDLE,
    "T460": (
        (
            78,
            102,
            73822,
            2,
            1,
            47994904,
            "e8a525f96d33dda418a21c4e83cdc232803b7754cbff7dc6730c1315812ce1ec",
        ),
        (
            274,
            290,
            236140,
            2,
            7,
            39614953,
            "dd7fc7fb14af05c813e34dfd5fdecce06b3053b664bde6b8b836a2c1253326ef",
        ),
    ),
    "T474": (
        (
            236,
            252,
            81146,
            1,
            2,
            144974591,
            "72e2b2e04258cbf1410ba1600ce2fd53cb66eb754f06f32d14ee7a6f2372163c",
        ),
        (
            336,
            354,
            89864,
            0,
            7,
            130934765,
            "7175dda61163ab58b473301dfc7cd403571f8be46ef7d0aa5f1d31d166ba0213",
        ),
    ),
}


def header(path, ptr, ex):
    prefix = path / "Thalamus.0" if path.is_dir() else path
    with prefix.open("rb") as f:
        compressed = f.read(1024)
    checked(
        hashlib.sha256(compressed).hexdigest()
        == "31ae13b4fb8448c963c4f23b67721dd0d93e94c5842b2b18cae2db80b5e84ff4",
        "Unexpected RDS header",
    )
    raw = zlib.decompressobj(31).decompress(compressed)
    checked(
        raw.startswith(ex["HEADER"] + ex["pack"](">I", ptr[-1])),
        "Unexpected assay/counts or sparse index size",
    )


def compressed(path, spec):
    start, stop, restart, bit, _, _, digest = spec
    if path.is_dir():
        buf = b"".join((path / f"Thalamus.{i}").read_bytes() for i in range(start, stop, 2))
    else:
        with path.open("rb") as stream:
            stream.seek(start * MiB)
            buf = stream.read((stop - start) * MiB)
    checked(hashlib.sha256(buf).hexdigest() == digest, "Unexpected Thalamus RDS byte range")
    b = np.frombuffer(buf, dtype=np.uint8, offset=restart)
    return ((b[:-2] >> bit) | (b[1:-1] << (8 - bit))).tobytes()


def decode(block, history):
    decoder = zlib.decompressobj(-15, zdict=history)
    result = decoder.decompress(block)
    checked(not decoder.eof and not decoder.unconsumed_tail, "Unexpected DEFLATE terminator")
    return result


def verify_names(raw, alt, off, ids, genes, ptr, ex):
    # A few leading p bytes require dictionary history. Compare every known
    # byte with the cumulative feature counts, then demand fully known labels.
    expected = ex["slot"](b"p", 13, len(ptr)) + ptr.astype(">i4").tobytes()
    obs = raw[off : off + len(expected)]
    other = alt[off : off + len(expected)]
    checked(
        len(obs) == len(expected) and obs == expected, "Pointer slot differs from audited features"
    )
    checked(obs[4000:] == other[4000:], "Unverified pointer tail")
    k = off + len(expected)
    checked(raw[k:] == alt[k:], "Unverified dimensions or names")
    stream = io.BytesIO(raw[k:])
    ex["match"](stream, ex["slot"](b"Dim", 13, 2) + ex["pack"](">2I", len(genes), len(ids)))
    ex["match"](stream, ex["slot"](b"Dimnames", 19, 2))
    ex["match_names"](stream, genes)
    ex["match_names"](stream, ids)
    ex["match"](stream, ex["slot"](b"x", 14, ptr[-1]))


def indices(path, spec, ids, genes, ptr, first, stop, ex):
    block = compressed(path, spec)
    raw = decode(block, bytes(32768))
    alt = decode(block, b"\xff" * 32768)
    checked(len(raw) == len(alt), "history changed length")
    align, off = spec[4:6]
    n = min((len(raw) - align) // 4, int(ptr[-1]) - off)
    if n + off == ptr[-1]:
        verify_names(raw, alt, align + 4 * n, ids, genes, ptr, ex)

    def view(buf):
        return np.frombuffer(buf, dtype=np.uint8, offset=align, count=4 * n).reshape(n, 4)

    # LZ77 copies bytes without inspecting their values. Two more fills
    # identify each original history position by its low and high byte.
    data = view(raw)
    unknown = data != view(alt)
    tags = np.arange(32768, dtype=np.uint16)
    marks = np.zeros((n, 4), dtype=np.uint16)
    for shift in (0, 8):
        recovered = view(decode(block, (tags >> shift).astype("u1").tobytes()))
        marks[unknown] |= recovered[unknown].astype("u2") << shift
    marks[unknown] += 1
    return recover_i(data, marks, len(genes), ptr, off, first, stop)


def values(path, spec, ptr, first, stop, totals):
    block = compressed(path, spec)
    alignment, off = spec[4:6]
    pos = alignment + 8 * (ptr[first] - off)
    n = int(ptr[stop] - ptr[first])
    checked(pos >= 0, "Missing preceding counts")
    raw = decode(block, bytes(32768))
    if spec[0] == 336:
        end = alignment + 8 * (ptr[-1] - off)
        checked(raw[end + 16 : end + 23] == b"factors", "Unexpected x slot end")
    x = np.frombuffer(raw, dtype=">f8", offset=pos, count=n)
    checked(
        np.all(np.isfinite(x))
        and np.all(x >= 0)
        and np.all(x == np.floor(x))
        and np.all(x < 65536),
        "Invalid numeric representation",
    )
    # Positive finite IEEE-754 values increase with their unsigned bit
    # patterns. With zero history all unknown bits are zero: a lower bound.
    # The smallest legal nonzero integer is 1. If each column sum equals
    # its audited total, no element can increase. Check that these exact
    # lower bounds also agree with the fixed bytes in the DEFLATE stream.
    result = np.maximum(x.astype(np.uint16), 1)
    target_totals = totals[first:stop]
    local = ptr[first : stop + 1] - ptr[first]
    lower_totals = np.add.reduceat(result, local[:-1])
    checked(np.all(lower_totals <= target_totals), "Invalid count lower bound")
    # Columns with exact sums determine history symbols shared with other
    # columns. Never choose between two possible counts based on proximity.
    forced = np.repeat(lower_totals == target_totals, np.diff(local))
    slot = slice(pos, pos + 8 * n)
    unknown = np.frombuffer(raw[slot], dtype="u1") != np.frombuffer(
        decode(block, b"\xff" * 32768)[slot], dtype="u1"
    )
    del x, raw
    # Assign each referenced history byte, then repeat actual decompression.
    # All occurrences of a shared dictionary position must agree. One
    # inconsistent assignment anywhere in the targeted columns fails replay.
    tags = np.arange(32768, dtype=np.uint16)
    marks = np.zeros(8 * n, dtype=np.uint16)
    for shift in (0, 8):
        trial = decode(block, (tags >> shift).astype("u1").tobytes())[slot]
        marks |= np.frombuffer(trial, dtype="u1").astype("u2") << shift
    del trial
    history = np.full(32768, -1, dtype=np.int16)
    for start in range(0, n, 250000):
        end = min(start + 250000, n)
        sl = slice(8 * start, 8 * end)
        expected = result[start:end].astype(">f8").view("u1")
        keep = unknown[sl] & np.repeat(forced[start:end], 8)
        history[marks[sl][keep]] = expected[keep]
    for start in range(0, n, 250000):
        sl = slice(8 * start, 8 * min(start + 250000, n))
        checked(np.all(history[marks[sl][unknown[sl]]] >= 0), "Unresolved RDS count byte")
    del unknown, marks
    replayed = decode(block, np.maximum(history, 0).astype("u1").tobytes())[slot]
    observed = np.frombuffer(replayed, dtype=">f8")
    checked(
        np.all(np.isfinite(observed))
        and np.all(observed >= 1)
        and np.all(observed < 65536)
        and np.all(observed == np.floor(observed))
        and np.array_equal(observed[forced], result[forced]),
        "RDS x replay differs from uniquely determined column values",
    )
    checked(
        np.array_equal(np.add.reduceat(observed, local[:-1]), target_totals), "nCount_RNA mismatch"
    )
    return observed.astype(np.uint16)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--deep", type=Path, required=True)
    parser.add_argument("--ranges", type=Path, required=True)
    parser.add_argument("--out-dir", type=Path, required=True)
    args = parser.parse_args()
    cfg = runpy.run_path(str(HERE / "pack-st-six.py"))
    ex = runpy.run_path(str(HERE / "extract-st-deep-full.py"))
    ids, totals, features = ex["read_metadata"](args.deep, cfg["SOURCES"]["Thalamus"])
    ptr = np.r_[0, features.cumsum()]
    manifest = (HERE.parent / "comparison/data/t462/manifest.js").read_text(encoding="utf8")
    genes = next(
        s["genes"]
        for s in json.loads(manifest.split("=", 1)[1].strip().rstrip(";"))["sources"]
        if s["id"] == "Thalamus"
    )
    panel = cfg["GENES"]
    checked(
        len(set(genes)) == len(genes) == 31738 and len(set(panel)) == len(panel) == 97,
        "Feature catalog mismatch",
    )
    header(args.ranges, ptr, ex)
    rows = np.full(len(genes), -1, dtype=np.int32)
    for j, name in enumerate(panel):
        rows[genes.index(name)] = j
    outputs = {}
    # Decode adjacent slices together to retain all common constraints.
    for sections in (("T460",), ("T470", "T471"), ("T474",)):
        ir, xr = RANGES[sections[0]]
        lo = next(j for j, name in enumerate(ids) if name.startswith(sections[0] + "_"))
        hi = max(j for j, name in enumerate(ids) if name.startswith(sections[-1] + "_")) + 1
        checked(
            all(name.split("_")[0] in sections for name in ids[lo:hi]),
            "Unexpected intervening sample",
        )
        all_idx = indices(args.ranges, ir, ids, genes, ptr, lo, hi, ex)
        all_counts = values(args.ranges, xr, ptr, lo, hi, totals)
        for sid in sections:
            result = build_panel(
                sid, ids, features, totals, ptr, rows, panel, all_idx, all_counts, lo, ex, cfg
            )
            outputs[f"{sid}-Thalamus.json"] = result
        del all_idx, all_counts
    args.out_dir.mkdir(parents=True, exist_ok=True)
    for filename, payload in outputs.items():
        (args.out_dir / filename).write_bytes(payload)


def build_panel(sid, ids, features, totals, ptr, rows, panel, all_idx, all_counts, lo, ex, cfg):
    take = [j for j, name in enumerate(ids) if name.startswith(sid + "_")]
    first, stop = take[0], take[-1] + 1
    checked(take == list(range(first, stop)), "Noncontiguous sample")
    checked(
        (len(take), features[take].sum(), totals[take].sum()) == ex["TARGETS"]["Thalamus"][sid],
        "Sample QC mismatch",
    )
    interval = slice(ptr[first] - ptr[lo], ptr[stop] - ptr[lo])
    idx, counts = all_idx[interval], all_counts[interval]
    output = np.zeros((len(panel), len(take)), dtype=np.uint16)
    for j, col in enumerate(take):
        left, right = ptr[col : col + 2] - ptr[first]
        selected = rows[idx[left:right]]
        keep = selected >= 0
        output[selected[keep], j] = counts[left:right][keep]
    obj = dict(
        id="Thalamus",
        section=sid,
        sourceUrl=ex["BASE"] + "obj_Thalamus.rds",
        binIds=ids[first:stop],
        nCounts=totals[take].tolist(),
        nFeatures=features[take].tolist(),
        genes=dict(zip(panel, output.tolist())),
    )
    digest = cfg["sha"](cfg["encode"](obj, sort_keys=True))
    expected = cfg["PANEL_SHA256"].get((sid, "Thalamus"))
    checked(expected is None or expected == digest, "Panel digest mismatch")
    print(
        sid,
        "verified",
        len(take),
        "bins",
        len(idx),
        "nonzero counts",
        int(counts.sum()),
        "RNA",
        digest,
        flush=True,
    )
    return cfg["encode"](obj)


if __name__ == "__main__":
    main()
