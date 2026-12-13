"""Build the read-only raw panel used for spatial ST ROI summaries.

Run with Python 3.11+, NumPy, h5py and SciPy. Pass the official T420.h5ad,
T430.h5ad, T479.h5ad and T512.h5ad files as positional arguments, or use
--api-dir PATH [--download] for validated MCCSTA public data. T503 needs
no download (the verified local shards contain the whole catalog). T462 has
per-source totals in its manifest. An omitted H5AD intentionally leaves
the corresponding section in summary-only mode. No MSI inputs are read.
"""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import runpy
from urllib.request import Request, urlopen

import h5py
import numpy as np
from scipy import sparse

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / 'comparison/data'
SUMMARY = DATA / 'layer-analysis'
SHARED = runpy.run_path(str(ROOT / 'scripts/build-st-layer-data.py'))
PANEL = """HTR1A HTR1B HTR1D HTR1E HTR1F HTR2A HTR2B HTR2C HTR3A HTR3B HTR4 HTR5A HTR6 HTR7
DRD1 DRD2 DRD3 DRD4 DRD5 ADRA1A ADRA1B ADRA1D ADRA2A ADRA2B ADRA2C ADRB1 ADRB2 ADRB3
TH TPH1 TPH2 DDC DBH MAOA MAOB COMT SLC6A2 SLC6A3 SLC6A4 SLC18A2
SLC17A7 GAD1 GAD2 PVALB SST VIP GFAP AQP4 MBP CX3CR1
HTR3C HTR3E RORB CUX1 CUX2 SATB2 BCL11B TLE4 FOXP2 RELN LAMP5 SLC17A6 CAMK2A SNAP25 RBFOX3 SYT1
SLC32A1 TBR1 SYT6 CRYM FEZF2 FOXP1 PLP1 MOG MOBP MAG OLIG1 OLIG2 SOX10 CNP PDGFRA CSPG4
ALDH1L1 SLC1A3 AIF1 P2RY12 CLDN5 PECAM1 KDR CCN2 CPLX3""".split()
API_URL = 'https://db.genomics.cn/stomics/api/explore/api/data'
OPTIONAL = ['T420', 'T430', 'T479', 'T512']


def encode(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(',', ':')).encode()


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read_shards(section, catalog):
    """Use all T503 genes, including genes outside the visible panel."""
    root = DATA / 't503'
    manifest = json.loads((root / 'manifest.js').read_text().split('=', 1)[1].strip().rstrip(';'))
    n = len(section['x'])
    if (manifest['section'] != 'T503' or manifest['nBins'] != n or
            manifest['sourceSha256'] != SHARED['SOURCE_SHA256']['T503'] or
            manifest['nGenes'] != len(catalog) or sha(encode(catalog)) != manifest['catalogSha256']):
        raise ValueError('T503 source and packaged catalog differ')
    totals = np.zeros(n, dtype=np.int64)
    ordered = []
    for name, stamp in sorted(manifest['chunks'].items()):
        data = (root / name).read_bytes()
        if len(data) != stamp['bytes'] or sha(data) != stamp['sha256']:
            raise ValueError(f'Corrupt T503 shard {name}')
        chunk = json.loads(gzip.decompress(data))
        if chunk['section'] != 'T503' or chunk['n'] != n:
            raise ValueError('Wrong section or spatial count')
        for gene, record in chunk['genes'].items():
            ordered.append(gene)
            delta = np.asarray(record['deltaIndices'], dtype=np.int64)
            values = np.asarray(record['values'], dtype=np.int64)
            if (len(delta) != len(values) or (len(delta) and delta[0] < 0)
                    or np.any(delta[1:] <= 0) or np.any(values <= 0)):
                raise ValueError(f'Invalid counts for {gene}')
            indices = np.cumsum(delta)
            totals[indices] += values
            if gene in section['genes']:
                vector = np.zeros(n, dtype=np.int64)
                vector[indices] = values
                np.testing.assert_array_equal(vector, section['genes'][gene])
    if ordered != catalog or totals.sum() != 172964194:
        raise ValueError('Unexpected T503 catalog or RNA total')
    return totals, {}


def read_source(path, section, catalog):
    """Verify H5AD identity, coordinates, annotations, libraries and panel."""
    audit, genes, means, detections = SHARED['summarize'](path, section, catalog)
    published = json.loads((SUMMARY / (section['id'].lower() + '.json')).read_text())
    if audit['groups'] != published['groups'] or genes != published['genes']:
        raise ValueError('Gene or group order changed')
    output = means.astype('<f8').tobytes() + detections.astype('<u2').tobytes()
    if sha(output) != published['dataSha256']:
        raise ValueError('Rebuilt H5AD summary differs from the published reference')
    extra = [g for g in PANEL if g in genes and g not in section['genes']]
    with h5py.File(path, 'r') as handle:
        totals = handle['obs/nCounts_RNA'][:]
        x = handle['X']
        matrix = sparse.csr_matrix((x['data'][:], x['indices'][:], x['indptr'][:]),
                                   shape=tuple(x.attrs['shape']))
        dense = matrix[:, [genes.index(g) for g in extra]].toarray()
    return totals, {gene: dense[:, i] for i, gene in enumerate(extra)}


def download(sid, path):
    section, catalog = SHARED['read_viewer'](ROOT / 'comparison/bootstrap.js', sid)
    panel = list(dict.fromkeys([*section['genes'], *(g for g in PANEL if g in catalog)]))
    payload = dict(id='MBCSTA_' + sid, embedding=[dict(name='spatial')],
                   values=dict(measures=panel + ['obs/nCounts_RNA', 'obs/nFeature_RNA'],
                               dimensions=['region', 'annotation']))
    request = Request(API_URL, data=encode(payload), headers={'Content-Type': 'application/json'})
    with urlopen(request, timeout=120) as response:
        path.write_bytes(response.read())


def read_api(path, section, catalog):
    """Check every public panel column against the SHA-bound H5AD summaries.

    This workflow is strictly build-time. Never treat an unverified viewer
    response as a raw expression vector when calculating ROI measurements.
    """
    sid = section['id']
    published = json.loads((SUMMARY / (sid.lower() + '.json')).read_text())
    b = (SUMMARY / published['dataFile']).read_bytes()
    if (published['sourceSha256'] != SHARED['SOURCE_SHA256'][sid]
            or sha(b) != published['dataSha256'] or published['section'] != sid):
        raise ValueError(f'{sid}: expected the published H5AD summary')
    shape = (len(published['genes']), len(published['groups']))
    cells = shape[0] * shape[1]
    means = np.frombuffer(b, '<f8', count=cells).reshape(shape)
    detected = np.frombuffer(b, '<u2', offset=8*cells).reshape(shape)
    data = json.loads(path.read_bytes())
    coords = data['embeddings'][0]['coordinates']
    for name, axis in [('spatial_1', 'x'), ('spatial_2', 'y')]:
        np.testing.assert_array_equal(coords[name], section[axis])
    values = data['values']
    for name, field in [('annotation', 'layer'), ('region', 'region')]:
        col, original = values[name], section[field]
        np.testing.assert_array_equal(np.array(col['categories'])[col['values']],
                                      np.array(original['categories'])[original['values']])
    totals = np.array(values['nCounts_RNA'])
    features = np.array(values['nFeature_RNA'])
    if (totals.shape != (len(section['x']),) or features.shape != totals.shape
            or np.any(totals <= 0) or np.any(features <= 0) or np.any(features > totals)
            or not np.array_equal(totals, totals.astype('<u4'))):
        raise ValueError(f'{sid}: invalid bin library size')
    panel = list(dict.fromkeys([*section['genes'], *(g for g in PANEL if g in catalog)]))
    groups = []
    for i, name in enumerate(published['groups']):
        label = section['layer' if name.startswith('L') else 'region']
        select = np.array(label['categories'])[label['values']] == name
        if select.sum() != published['counts'][i]:
            raise ValueError(f'{sid}: wrong denominator for {name}')
        groups.append(select)
    extra = {}
    for gene in panel:
        sparse_values = values[gene]
        at = np.array(sparse_values['indices'], dtype=int)
        counts = np.asarray(sparse_values['values'])
        if (not np.array_equal(at, sparse_values['indices']) or len(set(at)) != len(at)
                or np.any(at < 0) or np.any(at >= len(totals)) or len(at) != len(counts)
                or np.any(counts < 0) or not np.array_equal(counts, counts.astype('<u2'))
                or np.any(counts > totals[at])):
            raise ValueError(f'{sid}: invalid sparse vector for {gene}')
        vector = np.zeros(len(totals), dtype='<u2')
        vector[at] = counts
        if gene in section['genes']:
            np.testing.assert_array_equal(vector, section['genes'][gene])
        else:
            extra[gene] = vector
        pos = published['genes'].index(gene)
        cp10k = vector * (10000.0 / totals)
        np.testing.assert_array_equal([np.count_nonzero(vector[g]) for g in groups], detected[pos])
        np.testing.assert_allclose([cp10k[g].mean() for g in groups], means[pos],
                                   rtol=0, atol=1e-9, err_msg=f'{sid}: {gene}')
    return totals, extra


def pack(sid, path, out):
    section, catalog = SHARED['read_viewer'](ROOT / 'comparison/bootstrap.js', sid)
    if sid == 'T503':
        totals, extra = read_shards(section, catalog)
        source = 'local-T503-shards'
    elif path.suffix == '.json':
        totals, extra = read_api(path, section, catalog)
        source = API_URL
    else:
        totals, extra = read_source(path, section, catalog)
        source = SHARED['SOURCE_ROOT'] + sid + '.h5ad'
    if np.any(totals <= 0) or not np.array_equal(totals, totals.astype('<u4')):
        raise ValueError('Invalid library size')
    payload = totals.astype('<u4').tobytes()
    # Dense uint16 columns compress well and avoid duplicating the initial 20 genes.
    for gene, counts in extra.items():
        if not np.array_equal(counts, counts.astype('<u2')) or np.any(counts > totals):
            raise ValueError(f'Out-of-range panel values for {gene}')
        payload += counts.astype('<u2').tobytes()
    if extra:
        payload = gzip.compress(payload, mtime=0)
    digest = sha(payload)
    filename = 'roi-' + sid.lower() + '-' + digest[:16] + ('.bin.gz' if extra else '.bin')
    (out / filename).write_bytes(payload)
    print(sid, len(totals), 'bins,', len(extra), 'extra genes,', len(payload), 'bytes')
    return dict(source=source, sourceSha256=SHARED['SOURCE_SHA256'][sid], n=len(totals),
                coordinatesSha256=sha(encode([section['x'], section['y']])),
                initial=list(section['genes']), extra=list(extra),
                file=filename, bytes=len(payload), sha256=digest)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('h5ad', type=Path, nargs='*')
    parser.add_argument('--output', type=Path, default=SUMMARY)
    parser.add_argument('--api-dir', type=Path)
    parser.add_argument('--download', action='store_true')
    options = parser.parse_args()
    if (options.download and not options.api_dir) or (options.api_dir and options.h5ad):
        parser.error('Choose --api-dir PATH [--download] or positional H5AD files')
    paths = {p.stem: p for p in options.h5ad}
    if len(paths) != len(options.h5ad) or not set(paths).issubset(OPTIONAL):
        parser.error('Supply each optional H5AD at most once')
    if options.api_dir:
        paths = {sid: options.api_dir / (sid + '.json') for sid in OPTIONAL}
        if options.download:
            options.api_dir.mkdir(parents=True, exist_ok=True)
            for sid, path in paths.items():
                download(sid, path)
    paths['T503'] = None
    options.output.mkdir(parents=True, exist_ok=True)
    assets = {sid: pack(sid, path, options.output) for sid, path in sorted(paths.items())}
    (options.output / 'roi-panel-v1.json').write_bytes(encode(assets) + b'\n')


if __name__ == '__main__':
    main()
