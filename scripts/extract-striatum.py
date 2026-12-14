"""Validate 97-gene panels by exact reconstruction of public RNA/counts columns.

Use from the repository root, Python 3.11+ and NumPy:
  python scripts/extract-striatum.py --deep MCCSTA_T462_integrated_package.zip \
      --rds obj_Striatum.rds --out-dir panels
For range files, --rds can instead point to the directory containing
Striatum.<first MiB>, each containing a two-MiB interval.
Each compressed range is pinned by SHA-256. This checks neither the
complete RDS digest nor its gzip CRC. Use extract-st-deep-full.py to
check the complete RDS digest and independently verify the panels.

A DEFLATE back-reference depends on the initial 32 KiB dictionary only via
exact byte copies. Reading with 00, ff, and the two bytes of the dictionary
index identifies every such dependency. For RNA/counts@i a gene index is
smaller than 65536, forcing its first two bytes to zero. Other dictionary
bytes must have a unique solution under strict ordering within each column.
For RNA/counts@x unknown bytes set to zero bound each positive integral
double from below (also bounded by one). Equality of the sum of these lower
bounds to the independently audited column total forces *every* value in
that column. Its known bytes determine the shared dictionary. All selected
elements must then decode unambiguously and satisfy all column checks.
"""

import argparse
from hashlib import sha256
from pathlib import Path
import json
import runpy
from struct import pack
import zlib
import numpy as np
from solve_i import recover_i

SCRIPTS = Path(__file__).resolve().parent
CFG = runpy.run_path(str(SCRIPTS / "pack-st-six.py"))
EX = runpy.run_path(str(SCRIPTS / "extract-st-deep-full.py"))
check = EX["check"]
# Offset and end MiB (exclusive), restart byte and bit, digest of compressed interval.
RANGES = {
    0: (12, 0, 0, "ae3b31b1852f72778c1ed1be48cf356e6bb09e5539fe9f6b8885b935e1cc3c2c"),
    226: (240, 154838, 3, "3b2fd85c31fd9ae5a245febb31a01a13417695f12ff058dfa6ceabe106b53a78"),
    234: (254, 111598, 1, "96e562e8107e92e7683032619b8b1bcaa4ef7a6a86ad912a63e7bf90ee33cebd"),
    248: (270, 69622, 3, "6766830e6df444d8bf52ddfbb26ece6b3b46afcd7e21feae9a4a62494dbb730a"),
    294: (310, 1715, 0, "3a9ff281ecebef09e891684992c1bfe75ce62607fdfd346f8e351b9481d8ea48"),
    316: (332, 9764, 1, "3c4aef4028304a4a87472da6a7c95da0e7f69e29e3082680de7ff9fd5d44f79b"),
    334: (342, 23429, 1, "5ad03101886aa31ce1ee79293a81667134c32e3f132696e3113477582cde04dd"),
    426: (436, 126746, 3, "069f3df2aab5d61532398f9021ded71d9d94b19bd2020dc25d11d95413baae5c"),
    430: (438, 97308, 0, "f26d7834109ddc8ed996ce4d21b9c39e1fa112eee1605df2092a3c5c56212a39"),
    434: (450, 107781, 1, "751837a162634d0faa82878916347bbe4fa16d61e6e9a42e63eb5da9d1a920b9"),
    454: (462, 120421, 4, "37a3a7fcda1334a43bf57d798449e11a115de7f9380d93f93c0e6156f2ef2dac"),
    460: (470, 213997, 1, "7c2e410dd81bb5ec9a7c6668f32211496047a8716b8b06b939fa24d05d756206"),
}
# i and x descriptors: range, bytes to first complete element, global
# nonzero offset identified by matching column lengths and count totals.
TARGETS = {
    "T432": ((0, 112, 0), (334, 7542841, 0)),
    "T450": ((226, 2, 139370127), (426, 0, 133844078)),
    "T451": ((234, 1, 144108744), (430, 6, 140336120)),
    "T452": ((234, 1, 144108744), (434, 7, 146641289)),
    "T454": ((248, 0, 152364375), (434, 7, 146641289)),
    "T460": ((294, 1, 180124359), (454, 7, 180348330)),
    "T468": ((316, 0, 193688847), (460, 7, 189324309)),
    "T469": ((316, 0, 193688847), (460, 7, 189324309)),
    "T470": ((316, 0, 193688847), (460, 7, 189324309)),
    "T474": ((316, 0, 193688847), (460, 7, 189324309)),
}


def read_range(path, start):
    end, byte, bit, digest = RANGES[start]
    if path.is_dir():
        raw = b"".join((path / f"Striatum.{j}").read_bytes() for j in range(start, end, 2))
    else:
        with path.open("rb") as handle:
            handle.seek(start << 20)
            raw = handle.read((end - start) << 20)
    check(
        len(raw) == (end - start) << 20 and sha256(raw).hexdigest() == digest,
        f"RDS interval mismatch at {start}–{end} MiB",
    )
    if start == 0:
        return raw
    part = np.frombuffer(raw, dtype=np.uint8, offset=byte)
    return ((part[:-1] >> bit) | (part[1:] << (8 - bit))).tobytes()


def decode(data, dictionary, limit):
    z = zlib.decompressobj(-15, zdict=dictionary)
    result = z.decompress(data, limit)
    check(not z.eof, "Unexpected end of DEFLATE data")
    return result


def header(path, ids, genes, ptr):
    if path.is_dir():
        with (path / "Striatum.0").open("rb") as stream:
            prefix = stream.read(1024)
    else:
        with path.open("rb") as stream:
            prefix = stream.read(1024)
    check(
        sha256(prefix).hexdigest()
        == "0543761e56e74320a9fc6330f136a8988bc335a1e519694f3d40eb284592c317",
        "RDS header digest mismatch",
    )
    check(
        zlib.decompressobj(31).decompress(prefix).startswith(EX["HEADER"] + pack(">I", ptr[-1])),
        "Unexpected counts@i header",
    )
    data = read_range(path, 334)
    zero = decode(data, bytes(32768), 8000000)
    alt = decode(data, bytes([255]) * 32768, 8000000)
    slot = EX["slot"]
    pos = zero.index(slot(b"p", 13, len(ptr)))
    tail = (
        slot(b"p", 13, len(ptr))
        + ptr.astype(">i4").tobytes()
        + slot(b"Dim", 13, 2)
        + pack(">II", len(genes), len(ids))
        + slot(b"Dimnames", 19, 2)
    )
    for names in (genes, ids):
        tail += pack(">II", 16, len(names)) + b"".join(
            pack(">II", 0x40009, len(n.encode())) + n.encode() for n in names
        )
    tail += slot(b"x", 14, ptr[-1])
    # Test the entire pointer vector against the audited length sums. A
    # small prefix depends on dictionary zeros and is verified independently
    # by the exact row resets when recovering the initial columns.
    check(zero[pos : pos + len(tail)] == tail, "Observed RDS slot mismatch")
    first = len(slot(b"p", 13, len(ptr))) + 4 * EX["TARGETS"]["Striatum"]["T432"][0]
    check(
        zero[pos + first : pos + len(tail)] == alt[pos + first : pos + len(tail)] == tail[first:],
        "RDS pointers, dimensions, ordered gene/bin IDs or x size differ",
    )
    # T432 starts at i[0]. Verify its reset positions directly from the
    # gzip stream, including when only a later section was selected.
    n_cols = EX["TARGETS"]["Striatum"]["T432"][0]
    start = len(EX["HEADER"]) + 4
    stop = start + 4 * ptr[n_cols]
    first_i = zlib.decompressobj(31).decompress(read_range(path, 0), int(stop))
    check(len(first_i) == stop, "Incomplete initial column data")
    observed = np.frombuffer(first_i, dtype=">u4", offset=start)
    check(
        observed.max() < len(genes)
        and np.array_equal(np.flatnonzero(observed[1:] <= observed[:-1]) + 1, ptr[1:n_cols]),
        "Initial column pointers disagree with observed gene resets",
    )
    return pos + len(tail)


def symbols(path, descriptor, width, lo, hi):
    start, shift, off = descriptor
    left = shift + (lo - off) * width
    stop = shift + (hi - off) * width
    check(left >= 0, "Requested column before this interval")
    data = read_range(path, start)

    if start == 0:
        check(width == 4 and off == 0 and shift == 112, "Invalid initial row descriptor")
        raw = zlib.decompressobj(31).decompress(data, int(stop))
        check(len(raw) == stop, "Incomplete initial i segment")
        view = np.frombuffer(raw, dtype="u1", offset=int(left)).reshape(-1, width)
        return view, np.zeros_like(view, dtype=np.uint16)

    def extract(dictionary):
        raw = decode(data, dictionary, int(stop))
        check(len(raw) == stop, "Incomplete interval")
        return np.frombuffer(raw, dtype=np.uint8, offset=int(left)).reshape(-1, width)

    raw = extract(bytes(32768))
    unknown = raw != extract(bytes([255]) * 32768)
    slots = np.arange(32768, dtype=np.uint16)
    tags = np.zeros_like(raw, dtype=np.uint16)
    for bits in (0, 8):
        values = extract((slots >> bits).astype(np.uint8).tobytes())
        tags[unknown] |= values[unknown].astype(np.uint16) << bits
        del values
    tags[unknown] += 1
    return raw, tags


def indices(path, desc, lo, hi, ptr, size):
    raw, tags = symbols(path, desc, 4, lo, hi)
    return recover_i(raw, tags, size, ptr, 0, 0, len(ptr) - 1)


def verify_x_offset(path, desc, lo, ptr, totals):
    """Require a unique feasible placement among the starts in this interval."""
    start, shift, off = desc
    if off == 0:
        # The x origin is given directly by the XDR header.
        return
    raw = decode(read_range(path, start), bytes(32768), 0)
    doubles = np.frombuffer(raw, dtype=">f8", offset=shift, count=(len(raw) - shift) // 8)
    check(np.all((doubles >= 0) & (doubles <= 65535)), "Invalid count segment")
    cumulative = np.zeros(len(doubles) + 1, dtype=np.int64)
    np.cumsum(np.maximum(1, np.ceil(doubles)), out=cumulative[1:], dtype=np.int64)
    del raw, doubles
    choices = np.arange(len(cumulative) - ptr[-1])
    # In each complete column, the lower bound may not exceed its audited
    # total. The lowest mean columns tend to narrow the candidate set first.
    for j in np.argsort(totals / np.diff(ptr)):
        minimum = cumulative[choices + ptr[j + 1]] - cumulative[choices + ptr[j]]
        choices = choices[minimum <= totals[j]]
        if len(choices) <= 1:
            break
    check(len(choices) == 1 and choices[0] == lo - off, "Ambiguous x placement")


def counts(path, desc, lo, hi, ptr, totals):
    verify_x_offset(path, desc, lo, ptr, totals)
    raw, tags = symbols(path, desc, 8, lo, hi)
    numbers = raw.view(">f8").reshape(-1)
    check(
        np.all(numbers >= 0) and np.all(numbers <= 65535) and np.all(numbers == np.floor(numbers)),
        "Unexpected count lower bound",
    )
    lower = np.maximum(1, numbers).astype(">f8")
    sums = np.add.reduceat(lower, ptr[:-1])
    check(np.all(sums <= totals), "Invalid column lower bound")
    forced = np.repeat(sums == totals, np.diff(ptr))
    data = lower.view("u1").reshape(-1, 8)
    dictionary = np.full(32769, -1, dtype=np.int16)
    for byte in range(8):
        q = forced & (tags[:, byte] != 0)
        dictionary[tags[q, byte]] = data[q, byte]
    result = np.array(raw, copy=True)
    for byte in range(8):
        q = tags[:, byte] != 0
        values = dictionary[tags[q, byte]]
        check(np.all(values >= 0), "Unresolved count byte")
        result[q, byte] = values
    check(np.array_equal(result[forced], data[forced]), "Count history inconsistencies")
    values = result.view(">f8").reshape(-1)
    check(
        np.all(values >= 1)
        and np.all(values <= 65535)
        and np.all(values == np.floor(values))
        and np.array_equal(np.add.reduceat(values, ptr[:-1]), totals),
        "RNA total mismatch",
    )
    return values.astype(np.int64)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--deep", type=Path, required=True)
    ap.add_argument("--rds", type=Path, required=True)
    ap.add_argument("--out-dir", type=Path, required=True)
    ap.add_argument(
        "--section",
        choices=TARGETS,
        action="append",
        help="limit extraction to one or more sections",
    )
    args = ap.parse_args()
    ids, totals, features = EX["read_metadata"](args.deep, CFG["SOURCES"]["Striatum"])
    ptr = np.r_[0, features.cumsum()]
    data = json.loads(
        (SCRIPTS.parent / "comparison/data/t462/manifest.js")
        .read_text()
        .split("=", 1)[1]
        .strip()
        .rstrip(";")
    )
    genes = next(s for s in data["sources"] if s["id"] == "Striatum")["genes"]
    x_origin = header(args.rds, ids, genes, ptr)
    panel = CFG["GENES"]
    check(
        len(genes) == len(set(genes)) and len(set(panel)) == len(panel) == 97,
        "Duplicate genes or panel size mismatch",
    )
    rows = np.full(len(genes), -1, dtype=np.int32)
    for i, gene in enumerate(panel):
        rows[genes.index(gene)] = i
    args.out_dir.mkdir(parents=True, exist_ok=True)
    shared_counts = None
    for sid, (i_slot, x_slot) in TARGETS.items():
        if args.section and sid not in args.section:
            continue
        cols = np.flatnonzero(np.char.startswith(np.array(ids), sid + "_"))
        check(
            np.all(np.diff(cols) == 1)
            and (len(cols), features[cols].sum(), totals[cols].sum())
            == EX["TARGETS"]["Striatum"][sid],
            "Column inventory mismatch",
        )
        lo, hi = ptr[cols[0]], ptr[cols[-1] + 1]
        p = ptr[cols[0] : cols[-1] + 2] - lo
        index = indices(args.rds, i_slot, lo, hi, p, len(genes))
        # Match observed index reset intervals to a *unique* run of
        # nFeature_RNA values in the complete source metadata.
        resets = np.flatnonzero(index[1:] <= index[:-1]) + 1
        observed = np.diff(resets)
        candidates = np.flatnonzero(features[: len(features) - len(observed) + 1] == observed[0])
        starts = [
            i for i in candidates if np.array_equal(features[i : i + len(observed)], observed)
        ]
        check(starts == [cols[0] + 1], "Ambiguous i placement")
        if x_slot[0] == 334:
            check(x_slot == (334, x_origin, 0), "Initial x slot mismatch")
        # T468 and T469 are short sections, so test the one contiguous
        # T468–T470 interval against all its column totals before slicing.
        # T470 by itself has a unique x placement in this range.
        if sid in ("T468", "T469", "T470"):
            span = np.flatnonzero(
                [name.split("_", 1)[0] in ("T468", "T469", "T470") for name in ids]
            )
            check(np.all(np.diff(span) == 1), "Noncontiguous T468–T470")
            begin, end = ptr[span[0]], ptr[span[-1] + 1]
            bounds = ptr[span[0] : span[-1] + 2] - begin
            check(x_slot == TARGETS["T470"][1], "Inconsistent shared x descriptors")
            if shared_counts is None:
                shared_counts = counts(args.rds, x_slot, begin, end, bounds, totals[span])
            vector = shared_counts[lo - begin : hi - begin]
        else:
            vector = counts(args.rds, x_slot, lo, hi, p, totals[cols])
        selected = np.zeros((len(panel), len(cols)), dtype=np.int64)
        for j, (left, right) in enumerate(zip(p, p[1:])):
            row = rows[index[left:right]]
            q = row >= 0
            selected[row[q], j] = vector[left:right][q]
        obj = dict(
            id="Striatum",
            section=sid,
            sourceUrl=EX["BASE"] + "obj_Striatum.rds",
            binIds=[ids[i] for i in cols],
            nCounts=totals[cols].tolist(),
            nFeatures=features[cols].tolist(),
            genes=dict(zip(panel, selected.tolist())),
        )
        digest = CFG["sha"](CFG["encode"](obj, sort_keys=True))
        check(CFG["PANEL_SHA256"][sid, "Striatum"] == digest, "Panel mismatch")
        (args.out_dir / f"{sid}-Striatum.json").write_bytes(CFG["encode"](obj))
        print(sid, len(cols), int(hi - lo), int(totals[cols].sum()), digest, flush=True)


if __name__ == "__main__":
    main()
