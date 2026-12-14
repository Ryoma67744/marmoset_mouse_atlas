"""Verify cortical Viewer integers and export the section's 96- or 97-gene panel.

Python 3.11+, NumPy and h5py. Supply <section>.h5ad from STDS0000395 and the
<section>-data.json and <section>-schema.json Viewer responses.
Example, after obtaining the independent panel responses with pack-st-six.py:

    python scripts/verify-st-cortex.py --api-dir /tmp/six --cache-dir /tmp/cortex \
        --h5ad-dir /tmp/h5ad --output /tmp/six --section T506 --section T511 --download

--download retrieves missing Viewer batches sequentially. Omit for offline use.
The original audit used HDF5 range reads. Only metadata, row pointers and the
specified prefix of X are checked against H5AD. Full-matrix hashes describe
Viewer values, NOT the entire H5AD file. A prefix is not a random sample.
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

PACK = runpy.run_path(str(Path(__file__).with_name('pack-st-six.py')))
encode, sha = PACK['encode'], PACK['sha']
API = 'https://db.genomics.cn/stomics/api/explore/api/'
SOURCE = 'https://ftp.cngb.org/pub/SciRAID/stomics/STDS0000395/'
# Number of complete H5AD rows read, then SHA-256 over dense Viewer values
# in schema gene order, each gene in spatial bin order, little-endian uint32.
CHECKS = {
    'T506': (46, 'd6348f2177e43347bd13f336bff3b17b50eb0c63d4e5cf103ede138d7385204d'),
    'T511': (10, 'dafefe3c95c1201e9894a8dd64d463c7ef0ed90626220a77d47b55168675ce43'),
    'T499': (18, 'fae91b7ecb89b2005a8fa56b9609ed80a7e05d8c2dad3a69091614c047a217d9'),
    'T421': (10, '55499d94f6abf39776e0fdb484e8b9aedc387595dd2ed860e0ad7cb5fcec3ab1'),
    'T423': (10, '1a774cae2d0caae1a849bbe7464e6a95342a4eec2aad837b348c890b0e7075be'),
    'T425': (10, 'e1d42142afb1d1e9d744af6d2347b2b9907124df85ae7e2864357af6ecc84b42'),
}


def require(valid, message):
    if not valid:
        raise ValueError(message)


def coordinates(response):
    obj = response['embeddings'][0]['coordinates']
    return np.column_stack((obj['spatial_1'], obj['spatial_2']))


def read_batches(args, sid, catalog, xy):
    for start in (0, *range(500, len(catalog), 1000)):
        genes = catalog[start:start + (500 if start == 0 else 1000)]
        cache = args.cache_dir / f'{sid}__{start:05d}.gz'
        if not cache.exists() and args.download:
            query = dict(id='MBCSTA_' + sid, embedding=[dict(name='spatial')],
                         values=dict(measures=genes, dimensions=[]))
            request = Request(API + 'data', data=encode(query),
                              headers={'Content-Type': 'application/json'})
            with urlopen(request, timeout=120) as stream:
                raw = stream.read()
            batch = json.loads(raw)
        else:
            raw = None
            batch = json.loads(gzip.decompress(cache.read_bytes()))
        values = batch['values']
        require(set(values) == set(genes) and np.array_equal(xy, coordinates(batch)),
                f'{sid} batch {start}: gene or coordinate mismatch')
        for g in genes:
            yield g, values[g]
        if raw is not None:
            cache.write_bytes(gzip.compress(raw, compresslevel=1, mtime=0))


def h5ad_sample(handle, sid, genes, xy, panel, ids, rows):
    x = handle['X']
    require(x.attrs['encoding-type'] == 'csr_matrix' and
            tuple(x.attrs['shape']) == (len(ids), len(genes)), 'Unexpected X layout')
    equal = np.testing.assert_array_equal
    equal(handle['obsm/spatial'][:], xy)
    equal(handle['obs/_index'].asstr()[:], ids)
    equal(handle['var/_index'].asstr()[:], genes)
    for key in ('region', 'annotation'):
        field = handle['obs'][key]
        codes = field['codes'][:]
        labels = np.where(codes < 0, 'None', field['categories'].asstr()[:][codes])
        equal(labels, list(PACK['labels'](panel[key])))
    for key in ('nCounts_RNA', 'nFeature_RNA'):
        equal(handle['obs'][key][:], panel[key])
    ptr = x['indptr'][:]
    equal(np.diff(ptr), panel['nFeature_RNA'])
    require(ptr[0] == 0 and ptr[-1] == len(x['data']) == len(x['indices']),
            f'{sid}: invalid CSR pointers')
    data = x['data'][:ptr[rows]]
    idx = x['indices'][:ptr[rows]]
    require(data.dtype.kind in 'iu' and 0 < data.min() <= data.max() < 2**32 and
            idx.dtype.kind in 'iu' and idx.min() >= 0 and idx.max() < len(genes),
            f'{sid}: invalid counts or indices')
    sample = np.zeros((rows, len(genes)), dtype='<u4')
    for j in range(rows):
        part = slice(ptr[j], ptr[j + 1])
        sample[j, idx[part]] = data[part]
    equal(np.count_nonzero(sample, axis=1), panel['nFeature_RNA'][:rows])
    equal(sample.sum(axis=1), panel['nCounts_RNA'][:rows])
    return sample


def verify(args, sid):
    rows, expected = CHECKS[sid]
    obj = json.loads((args.api_dir / f'{sid}-data.json').read_bytes())
    digest = sha(encode(obj, sort_keys=True))
    require(digest == PACK['VIEWER_SHA256'][sid], f'{sid}: unexpected panel snapshot')
    schema = json.loads((args.api_dir / f'{sid}-schema.json').read_bytes())
    genes, panel, xy = schema['var'], obj['values'], coordinates(obj)
    selected = PACK['display_genes'](sid)
    require(schema['id'] == 'MBCSTA_' + sid and len(set(genes)) == len(genes)
            and all(genes) and set(selected) <= set(genes), f'{sid}: bad catalog')
    ids = [f'{sid}_{int(x)}_{int(y)}' for x, y in xy]
    require(len(set(ids)) == len(ids), f'{sid}: duplicate bin IDs')
    with h5py.File(args.h5ad_dir / f'{sid}.h5ad', 'r') as handle:
        sample = h5ad_sample(handle, sid, genes, xy, panel, ids, rows)

    matrix = hashlib.sha256()
    counts = np.zeros(len(ids), dtype=np.int64)
    features = np.zeros_like(counts)
    vectors = {}
    for j, (gene, value) in enumerate(read_batches(args, sid, genes, xy)):
        idx, raw = np.asarray(value['indices']), np.asarray(value['values'])
        require(idx.ndim == raw.ndim == 1 and idx.size == raw.size and
                (not idx.size or (idx.dtype.kind in 'iu' and idx[0] >= 0 and
                 idx[-1] < len(ids) and (idx[1:] > idx[:-1]).all() and
                 raw.dtype.kind in 'iuf' and raw.min() > 0 and raw.max() < 2**32
                 and np.array_equal(raw, raw.astype('<u4')))), f'{sid} {gene}: bad vector')
        vector = np.zeros(len(ids), dtype='<u4')
        if idx.size:
            vector[idx] = raw
            features[idx] += 1
        matrix.update(vector.tobytes())
        counts += vector
        require(np.array_equal(vector[:rows], sample[:, j]), f'{sid} {gene}: H5AD mismatch')
        if gene in selected:
            require(panel[gene] == value, f'{sid} {gene}: independent panel mismatch')
            vectors[gene] = vector.tolist()
    np.testing.assert_array_equal(counts, panel['nCounts_RNA'])
    np.testing.assert_array_equal(features, panel['nFeature_RNA'])
    require(matrix.hexdigest() == expected, f'{sid}: unexpected full Viewer matrix')
    result = dict(id='Cortex', section=sid, sourceUrl=API + 'data', binIds=ids,
                  nCounts=counts.tolist(), nFeatures=features.tolist(),
                  genes={g: vectors[g] for g in selected}, h5adUrl=SOURCE + sid + '.h5ad',
                  sampleBins=rows, nGenes=len(genes), matrixSha256=matrix.hexdigest(),
                  h5adSampleSha256=sha(sample.tobytes()), panelSha256=digest,
                  schemaSha256=sha(encode(genes)))
    blob = encode(result, sort_keys=True)
    (args.output / f'{sid}-Cortex.json').write_bytes(blob)
    print(sid, len(ids), len(genes), len(vectors), rows, sha(blob), flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('api-dir', 'h5ad-dir', 'cache-dir', 'output'):
        parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--download', action='store_true')
    parser.add_argument('--section', choices=CHECKS, action='append',
                        help='Select a section to verify. Repeat for several sections.')
    args = parser.parse_args()
    args.cache_dir.mkdir(parents=True, exist_ok=True)
    args.output.mkdir(parents=True, exist_ok=True)
    for section in args.section or CHECKS:
        verify(args, section)
