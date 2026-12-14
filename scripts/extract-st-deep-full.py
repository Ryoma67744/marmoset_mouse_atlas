"""Verify complete local STDS0000395 RDS files and extract audited region panels.

    python scripts/extract-st-deep-full.py --deep MCCSTA_T462_integrated_package.zip \
        --rds-dir /local/STDS0000395 --out-dir /tmp/six

Python 3.11+ and NumPy. No downloads. Input names are obj_Thalamus.rds and
obj_Striatum.rds. Use --source Thalamus or --source Striatum for just one.
Read the original RNA/counts dgCMatrix column by column. Match the complete
compressed file against the T462 reference digest before reading counts.
The XDR layout is specific to the two pinned Seurat exports. No R code runs.
Output panel JSON needs separate review and inclusion in pack-st-six.py's
PANEL_SHA256 allowlist. Never treat bins outside the panels as observed zeros.
"""
import argparse
import csv
import gzip
import hashlib
import io
import json
from pathlib import Path
import runpy
from struct import pack
from zipfile import ZipFile

import numpy as np

HERE = Path(__file__).resolve().parent
BASE = 'https://dbftp.genomics.cn/pub/SciRAID/stomics/STDS0000395/'
# Sample -> bin count, RNA/counts nonzeros, summed counts (metadata).
TARGETS = {
    'Thalamus': {
        'T474': (637, 2833855, 7114067),
        'T460': (2246, 11162775, 29178902),
        'T454': (1121, 5090761, 13293590),
        'T450': (363, 2153439, 6890973),
        'T451': (586, 1949635, 4397387),
        'T452': (846, 3713040, 9696861),
        'T470': (1584, 8600955, 23756149),
        'T471': (1377, 9884583, 41578343),
    },
    'Striatum': {
        'T460': (603, 3135331, 9394929),
        'T454': (1840, 9955569, 29739709),
        'T451': (1266, 3589313, 7332698),
        'T432': (1328, 6043795, 16330745),
        'T450': (1426, 6100768, 16113120),
        'T452': (1309, 4428276, 9287542),
        'T468': (162, 596329, 1463772),
        'T469': (180, 357408, 664684),
        'T470': (194, 989096, 2680351),
        'T474': (447, 1857865, 4599436),
    },
}

# XDR v3, UTF-8, Seurat S4 object, assays[[1]]@counts, i integer slot.
HEADER = bytes.fromhex(
    '580a000000030004040100030500000000055554462d3800010319'
    '00000402000000010004000900000006617373617973000002130000000300010319'
    '00000402000000010004000900000006636f756e747300010319'
    '00000402000000010004000900000001690000000d'
)


def check(ok, message):
    if not ok:
        raise ValueError(message)


def read_metadata(path, audit):
    _, member, digest = audit
    with ZipFile(path) as archive:
        raw = archive.read(member)
    check(hashlib.sha256(raw).hexdigest() == digest, f'Unexpected {member} revision')
    with gzip.open(io.BytesIO(raw), 'rt', encoding='utf-8-sig') as stream:
        rows = list(csv.DictReader(stream, delimiter='\t'))
    ids = [r['bin_id'] for r in rows]
    check(len(set(ids)) == len(ids), 'Duplicate bin ID')
    for r in rows:
        coord = f"{r['orig.ident']}_{int(float(r['x']))}_{int(float(r['y']))}"
        check(r['bin_id'] == coord, 'Bin ID does not match coordinates')
    totals = np.array([int(float(r['nCount_RNA'])) for r in rows], dtype=np.int64)
    features = np.array([int(r['nFeature_RNA']) for r in rows], dtype=np.int64)
    check(np.all((features > 0) & (totals >= features)), 'Invalid audited counts')
    return ids, totals, features


def slot(name, kind, length):
    return pack('>4I', 1026, 1, 0x40009, len(name)) + name + pack('>2I', kind, length)


def match(stream, expected):
    if stream.read(len(expected)) != expected:
        raise ValueError(f'Unexpected RDS content at XDR offset {stream.tell()-len(expected)}')


def match_names(stream, names):
    match(stream, pack('>2I', 16, len(names)))
    for name in names:
        flags, size = np.frombuffer(stream.read(8), dtype='>u4').tolist()
        check(flags & 255 == 9 and size == len(name.encode()), 'Invalid XDR string header')
        match(stream, name.encode())


def read_counts(stream, genes, panel, ids, totals, features, sections):
    """Keep only nonzero positions for the requested genes in eligible columns."""
    check(len(set(genes)) == len(genes) and len(set(panel)) == len(panel),
          'Duplicate feature name')
    gene_rows = np.full(len(genes), -1, dtype=np.int32)
    for row, gene in enumerate(panel):
        gene_rows[genes.index(gene)] = row  # Missing genes must not silently become zero.
    ptr = np.r_[0, features.cumsum()]
    match(stream, HEADER + pack('>I', ptr[-1]))
    requested = {i for i, name in enumerate(ids) if name.split('_')[0] in sections}
    positions = {}
    for col, count in enumerate(features):
        idx = np.frombuffer(stream.read(int(count)*4), dtype='>i4')
        check(idx.size == count and idx[0] >= 0 and idx[-1] < len(genes)
              and np.all(idx[1:] > idx[:-1]), f'Invalid sparse indices in {ids[col]}')
        if col in requested:
            rows = gene_rows[idx]
            keep = np.flatnonzero(rows >= 0)
            positions[col] = (rows[keep], keep)

    match(stream, slot(b'p', 13, len(ptr)) + ptr.astype('>i4').tobytes())
    match(stream, slot(b'Dim', 13, 2) + pack('>2I', len(genes), len(ids)))
    match(stream, slot(b'Dimnames', 19, 2))
    match_names(stream, genes)
    match_names(stream, ids)
    match(stream, slot(b'x', 14, ptr[-1]))
    columns = {}
    for col, count in enumerate(features):
        x = np.frombuffer(stream.read(int(count)*8), dtype='>f8')
        check(x.size == count and np.all(x > 0) and np.all(np.isfinite(x))
              and np.array_equal(x, np.floor(x)) and x.sum() == totals[col],
              f'RNA counts do not match metadata in {ids[col]}')
        if col in requested:
            rows, keep = positions[col]
            vector = np.zeros(len(panel), dtype=np.int64)
            vector[rows] = x[keep]
            columns[col] = vector
    return columns


def extract(name, rds_dir, deep, reference, config):
    panel = config['GENES']
    ids, totals, features = read_metadata(deep, config['SOURCES'][name])
    filename = f'obj_{name}.rds'
    with (rds_dir/filename).open('rb') as raw:
        digest = hashlib.file_digest(raw, 'sha256').hexdigest()
        check(digest == reference['sha256'], f'{name} file SHA-256 mismatch')
        raw.seek(0)
        with gzip.GzipFile(fileobj=raw) as stream:
            columns = read_counts(stream, reference['genes'], panel, ids, totals,
                                   features, TARGETS[name])
    outputs = {}
    for sample, expected in TARGETS[name].items():
        take = [j for j in columns if ids[j].startswith(sample+'_')]
        check((len(take), features[take].sum(), totals[take].sum()) == expected,
              f'{sample} {name} coverage mismatch')
        counts = np.stack([columns[j] for j in take], axis=1)
        obj = dict(id=name, section=sample, sourceUrl=BASE+filename,
                   binIds=[ids[j] for j in take], nCounts=totals[take].tolist(),
                   nFeatures=features[take].tolist(), genes=dict(zip(panel, counts.tolist())))
        canonical = config['sha'](config['encode'](obj, sort_keys=True))
        known = config['PANEL_SHA256'].get((sample, name))
        check(known is None or known == canonical, f'{sample} {name} panel mismatch')
        outputs[f'{sample}-{name}.json'] = (config['encode'](obj), canonical)
    return outputs


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--deep', type=Path, required=True)
    ap.add_argument('--rds-dir', type=Path, required=True)
    ap.add_argument('--out-dir', type=Path, required=True)
    ap.add_argument('--source', choices=TARGETS)
    args = ap.parse_args()
    config = runpy.run_path(str(HERE/'pack-st-six.py'))
    manifest = (HERE.parent/'comparison/data/t462/manifest.js').read_text(encoding='utf-8')
    data = json.loads(manifest.split('=', 1)[1].strip().rstrip(';'))
    outputs = {}
    for source in ([args.source] if args.source else TARGETS):
        ref = next(s for s in data['sources'] if s['id'] == source)
        outputs.update(extract(source, args.rds_dir, args.deep, ref, config))
    args.out_dir.mkdir(parents=True, exist_ok=True)
    for filename, (payload, canonical) in outputs.items():
        (args.out_dir/filename).write_bytes(payload)
        print(filename, 'canonical SHA-256', canonical)


if __name__ == '__main__':
    main()
