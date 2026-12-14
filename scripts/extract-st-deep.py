"""Extract verified T450/T451/T452/T454 thalamic RNA counts from STDS0000395 (Python 3.11+, NumPy).

    python scripts/extract-st-deep.py --deep MCCSTA_T462_integrated_package.zip \
        --rds obj_Thalamus.rds --out-dir /tmp/six

The local RDS can be read in place. Only the byte ranges pinned below are used.
Their SHA-256 checksums are not a whole-file hash. The partial gzip does not
provide an end-to-end CRC. The first range contains the beginning of the XDR
Seurat assays[[1]]@counts dgCMatrix i (gene indices). A separate DEFLATE
restart supplies Dim, Dimnames and the beginning of x (raw counts). Decode
twice to exclude any dependency on the unavailable 32 KiB history. Reconstruct
column boundaries independently from the audited nFeature_RNA and verify them
against the sorted row-index resets and the known part of the RDS p slot.
Check every full count vector against nCount_RNA before selecting genes.
"""
import argparse
import csv
import gzip
import hashlib
import io
import json
from pathlib import Path
import runpy
from zipfile import ZipFile
import zlib

import numpy as np

HERE = Path(__file__).resolve().parent
URL = 'https://dbftp.genomics.cn/pub/SciRAID/stomics/STDS0000395/obj_Thalamus.rds'
PREFIX = (0, 25165824, '3b5171645ec20f5abe5af28c9b095922a3d15531512e7f1b7ee5dcdc0a4c568c')
MATRIX = (257949696, 14680064, 'fb40ada1f8c7374e65091c80b9566c2d0f5ed2a48f662960fee2d33aeb33083b')
RESTART = 73385  # byte-aligned dynamic Huffman block within MATRIX
TOTAL_BYTES = 4163244560
SECTIONS = {
    'T450': (363, 2153439, 6890973),
    'T451': (586, 1949635, 4397387),
    'T452': (846, 3713040, 9696861),
    'T454': (1121, 5090761, 13293590),
}


def check(ok, message):
    if not ok:
        raise ValueError(message)


def read_range(stream, region):
    start, size, digest = region
    stream.seek(start)
    data = stream.read(size)
    check(len(data) == size and hashlib.sha256(data).hexdigest() == digest,
          f'Unexpected compressed data at {start}')
    return data


def metadata(path, source):
    _, member, digest = source
    with ZipFile(path) as archive:
        raw = archive.read(member)
    check(hashlib.sha256(raw).hexdigest() == digest, 'Unexpected thalamic metadata')
    with gzip.open(io.BytesIO(raw), 'rt', encoding='utf-8-sig') as stream:
        rows = list(csv.DictReader(stream, delimiter='\t'))
    ids = [r['bin_id'] for r in rows]
    totals = np.array([int(float(r['nCount_RNA'])) for r in rows])
    features = np.array([int(r['nFeature_RNA']) for r in rows])
    check(len(rows) == len(set(ids)) == 30563 and np.all(totals >= features)
          and np.all(features > 0), 'Invalid bin metadata')
    return ids, totals, np.r_[0, features.cumsum()]


def string_vector(data, pos, expected):
    def u(i):
        return int.from_bytes(data[i:i+4], 'big')
    check(u(pos) == 16 and u(pos+4) == len(expected), 'Invalid XDR STRSXP')
    pos += 8
    for text in expected:
        size = u(pos+4)
        check(u(pos) & 255 == 9 and data[pos+8:pos+8+size] == text.encode(),
              f'Unexpected ordered ID at {pos}')
        pos += 8 + size
    return pos


def decode(prefix, segment, ids, genes, totals, ptr):
    raw = zlib.decompressobj(31).decompress(prefix)
    check(raw.startswith(b'X\n') and b'assays' in raw[:108] and b'counts' in raw[:108]
          and raw[103:108] == b'i\x00\x00\x00\r'
          and int.from_bytes(raw[108:112], 'big') == ptr[-1], 'Unexpected RNA counts header')
    idx = np.frombuffer(raw, dtype='>i4', count=(len(raw)-112)//4, offset=112)
    check(np.all((idx >= 0) & (idx < len(genes))), 'Invalid gene index')
    resets = np.flatnonzero(idx[1:] <= idx[:-1]) + 1
    check(np.array_equal(resets, ptr[1:np.searchsorted(ptr, len(idx))]),
          'Feature counts disagree with gene index resets')

    def inflate(fill):
        decoder = zlib.decompressobj(-15, zdict=bytes([fill])*32768)
        return decoder.decompress(segment[RESTART:-8])

    data = inflate(0)
    alt = inflate(255)
    check(len(data) == len(alt), 'DEFLATE history changed length')
    # Back-references copy bytes. Equality with both extreme dictionaries
    # proves that no unavailable dictionary byte contributes to this suffix.
    trusted = 0
    for end in range(len(data), 0, -1048576):
        start = max(0, end - 1048576)
        if data[start:end] != alt[start:end]:
            trusted = end
            break
    pos = data.index(b'\x01p\x00\x00\x00\r') + 6
    offsets = np.frombuffer(data, dtype='>i4', count=len(ptr), offset=pos+4)
    dim = data.index(b'Dim\x00\x00\x00\r')
    # The first potentially affected bytes are never used as indices.
    known = max(0, (trusted-pos-4+3)//4)
    check(known < len(ptr) and np.array_equal(ptr[known:], offsets[known:]),
          'RDS column pointers disagree with audited features')
    check(dim >= trusted and int.from_bytes(data[dim+11:dim+15], 'big') == len(genes)
          and int.from_bytes(data[dim+15:dim+19], 'big') == len(ids), 'Unaudited dimensions')
    pos = string_vector(data, data.index(b'Dimnames', dim)+16, genes)
    pos = string_vector(data, pos, ids)
    pos = data.index(b'\x01x\x00\x00\x00\x0e', pos)+6
    check(int.from_bytes(data[pos:pos+4], 'big') == ptr[-1], 'Unexpected x length')
    values = np.frombuffer(data, dtype='>f8', count=(len(data)-pos-4)//8, offset=pos+4)
    stop = np.searchsorted(ptr, len(values), side='right') - 1
    check(np.all(values > 0) and np.all(values <= 65535)
          and np.array_equal(values, values.astype(np.uint16)), 'Invalid nonzero count')
    observed = np.add.reduceat(values[:ptr[stop]], ptr[:stop])
    check(np.array_equal(observed, totals[:stop]), 'nCount_RNA mismatch')
    return idx, values


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--deep', type=Path, required=True)
    ap.add_argument('--rds', type=Path, required=True)
    ap.add_argument('--out-dir', type=Path, required=True)
    args = ap.parse_args()
    pack = runpy.run_path(str(HERE/'pack-st-six.py'))
    ids, totals, ptr = metadata(args.deep, pack['SOURCES']['Thalamus'])
    manifest = (HERE.parent/'comparison/data/t462/manifest.js').read_text(encoding='utf8')
    sources = json.loads(manifest.split('=', 1)[1].strip().rstrip(';'))['sources']
    genes = next(s['genes'] for s in sources if s['id'] == 'Thalamus')
    check(len(set(genes)) == len(genes) == 31738, 'Unexpected reference features')
    check(args.rds.stat().st_size == TOTAL_BYTES, 'Unexpected RDS size')
    with args.rds.open('rb') as f:
        idx, values = decode(read_range(f, PREFIX), read_range(f, MATRIX), ids, genes, totals, ptr)
    panel = pack['GENES']
    gene_row = np.full(len(genes), -1, dtype=np.int32)
    for row, name in enumerate(panel):
        gene_row[genes.index(name)] = row
    args.out_dir.mkdir(parents=True, exist_ok=True)
    for sample, expected in SECTIONS.items():
        columns = [i for i, name in enumerate(ids) if name.startswith(sample+'_')]
        panel_counts = np.zeros((len(panel), len(columns)), dtype=np.uint16)
        for j, col in enumerate(columns):
            left, right = ptr[col:col+2]
            check(right <= min(len(idx), len(values)), 'Incomplete target column')
            rows = gene_row[idx[left:right]]
            keep = rows >= 0
            panel_counts[rows[keep], j] = values[left:right][keep]
        features = np.diff(ptr)[columns]
        check((len(columns), features.sum(), totals[columns].sum()) == expected,
              f'{sample} coverage mismatch')
        obj = dict(id='Thalamus', section=sample, sourceUrl=URL,
                   binIds=[ids[i] for i in columns], nCounts=totals[columns].tolist(),
                   nFeatures=features.tolist(), genes=dict(zip(panel, panel_counts.tolist())))
        data = json.dumps(obj, ensure_ascii=False, separators=(',', ':')).encode()
        (args.out_dir/f'{sample}-Thalamus.json').write_bytes(data)
        print(sample, expected, hashlib.sha256(data).hexdigest())


if __name__ == '__main__':
    main()
