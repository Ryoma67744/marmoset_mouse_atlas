"""Build the six anatomical references or the additional review sections. No MSI data is read.

Python 3.11+ (standard library for packing, see the extraction scripts
for their dependencies). Run from the repository root with public sources:

    python scripts/pack-st-six.py --api-dir /tmp/six --download-only
    python scripts/pack-st-six.py --review --api-dir /tmp/six --download-only
    python scripts/verify-st-cortex.py --api-dir /tmp/six --cache-dir /tmp/cortex \
        --h5ad-dir /tmp/h5ad --output /tmp/six --download
    python scripts/extract-st-deep.py --deep MCCSTA_T462_integrated_package.zip \
        --rds obj_Thalamus.rds --out-dir /tmp/six
    python scripts/extract-st-thalamus-ranges.py --deep MCCSTA_T462_integrated_package.zip \
        --ranges obj_Thalamus.rds --out-dir /tmp/six
    python scripts/extract-striatum.py --deep MCCSTA_T462_integrated_package.zip \
        --rds obj_Striatum.rds --out-dir /tmp/six
    python scripts/pack-st-six.py --cortex MCCSTA_full_audit_and_extracted_data_20261117.zip \
        --deep MCCSTA_T462_integrated_package.zip --api-dir /tmp/six

Repeat the final command with --review for the 11 additional sections.
Use extract-st-deep-full.py as an alternative to the three range readers
when processing the complete, digest-verified RDS files.
The viewer response hashes identify display panels, not raw expression
files. Only independently verified source panels carry rawCounts.
Bin IDs use section_x_y (derived for cortex, audited for subcortex).
"""
import argparse
import csv
import gzip
import hashlib
import io
import json
from pathlib import Path
from urllib.request import Request, urlopen
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
API = 'https://db.genomics.cn/stomics/api/explore/api/data'
# Number of bins per source in packing order. Do not infer new enrollments
# from the larger atlas or from neighboring section numbers.
BINS = {
    'T506': (6844, 0, 0), 'T511': (6257, 0, 0),
    'T474': (7992, 637, 447), 'T460': (8218, 2246, 603),
    'T454': (8165, 1121, 1840), 'T451': (8056, 586, 1266),
}
# Counts before quarantining ambiguous coordinates (Cortex, Thalamus, Striatum).
REVIEW_BINS = {
    'T499': (7768, 0, 0),
    'T471': (8131, 1377, 0),
    'T470': (7700, 1584, 194),
    'T469': (7844, 0, 180),
    'T468': (8059, 0, 162),
    'T452': (8399, 846, 1309),
    'T432': (5363, 0, 1328),
    'T450': (8190, 363, 1426),
    'T425': (5272, 0, 0),
    'T423': (5055, 0, 0),
    'T421': (4873, 0, 0),
}
CONFLICTS = {'T470': 5, 'T452': 7, 'T450': 7}
MISSING = {'T469': {'HTR3C'}, 'T421': {'HTR3C'}}
# Canonicalized JSON from the public viewer. A revision requires re-audit.
VIEWER_SHA256 = {
    'T506': '2492353d87bf1debd186a02018e65d9257a5d4c1884fcc71e3d7494f3134aea1',
    'T511': 'c23037611c86624264b5baf337518314137e70d3b636553722c935633dc86715',
    'T474': 'dc3def7a1da946bc951134ae78151134bf4714481ad8938fd47c1436e51146af',
    'T460': '275bf09a635966c40512719edf2924bc72f6b00ec85c89a57daae05bdcad8a59',
    'T454': '7c573842978036feac2e7fd3e94dc21a806135c81688b1da39943f757e29afe1',
    'T451': '984f5061d23d8f003af3446984fddd19a2a2629c2574db73100ec1fc709fed35',
    'T499': '9ca9b2b9be7d57645f19dc9c8285526b917da34b87efed9e16df64516e227d15',
    'T471': '7850bfae4b7367c0c8ffac95c954f133a5906c2960166e742a104f9ad7ae0288',
    'T470': 'bc3f78770e9b27a9fee0e6fee3f1e51e3ba125b9b026f3ebfa5485baa9cdb340',
    'T469': '3e802775ca8cf6e0a48a36d3f5055fb3113e50dfe5be7966b044c0dd6463b263',
    'T468': 'b02b11253bc08e2de540d8d01ba8bdeb81d8b77af21437b484d148d5a1010826',
    'T452': '712f76555449858684cd37993473b70ae59ab350e9ae6e58692e8ff229f42aa2',
    'T432': 'e46dea4d7b00eaba27d46368fe85560259ca91058b858a9cb2c0f812d0ff892a',
    'T450': '99c4e8c7ff75e82b6aa4c6298652ea1a3b7ee42062977ec3d7ffc0572fb4a4f5',
    'T425': '30306159b099804790d21fd872249a0c3fb1778f3e93900e9d4f659e53ad2c3f',
    'T423': '4bb4743ae4bc6bf9478f3e6b89e4e68f6ba2c120728d8b0118a6075b27d96f0c',
    'T421': '63b6cd94dded41cad88442281fdfb9ec68b2970352e31ba49713f4d20342b20a',
}
# Hashes cover canonical JSON exports including ordered bin IDs and QC.
# The cortical files additionally describe the extent of H5AD verification.
PANEL_SHA256 = {
    ('T421', 'Cortex'): '999159c80cf2f9af81a5c3245e737210421699662508212345a3273992ec8456',
    ('T423', 'Cortex'): 'c816876696abbe4a46f990bcd79386d9f73a8aa4c9f03092c31c63bea9725fbd',
    ('T425', 'Cortex'): '8a145eb5baff61bce8a377de8c10af5f9a8c68134ac8090a8b5695541a4669e4',
    ('T499', 'Cortex'): 'a529564ab8d3e04b29d0cbae4c96f9deea096dfdbba280ccbab035761e448da4',
    ('T506', 'Cortex'): 'bdd35f28fa668d95b537c27a7c7e2f2dd6717b8f784c9e9cc11b9f6703f3fa31',
    ('T511', 'Cortex'): 'c46ab6a209da84bc93cb728524070585f174771ceeb74d21eb717a6c2f4e3962',
    ('T432', 'Striatum'): '494225750cb60649965424876fdadde86e5843a9e62ea65f44f6b26191be0e08',
    ('T450', 'Striatum'): 'a68c7456bc582e720def3673938c6aa970a34b46bb5bf6b6bf1ea1b79dd688d1',
    ('T451', 'Striatum'): 'dd94aaa57b5ddbe3de8b23e9f35bcc808b448840f06dab2c5d96838bd8ae2a1d',
    ('T452', 'Striatum'): '54d6dbcf49ebd5886061ed5e8448fd452e7bc9e0185807965a95dfec2054d0c2',
    ('T454', 'Striatum'): '33384f85634653f22a5afb4309b11562ecc56954b7cfe3a042439a71dfb20fe2',
    ('T460', 'Striatum'): '0c233029aa5e2c38c0247e5837ab3de31ef20fd22aa891c8da4defeceff1a2c3',
    ('T468', 'Striatum'): '769bdd0380b0d93af1004c92d4db1d6bd81798575b11c460a9c156878c708880',
    ('T469', 'Striatum'): '5d26eeb130896d8f4bc61ead67878d21c25349ec80ba37479731fef5d875d83d',
    ('T470', 'Striatum'): '14115cf1315e7878c2959d51981b1ac0ee2643a5414a4d777ff853a73eef25fa',
    ('T474', 'Striatum'): '8f460a59e089e688a4e7cce4a3659bed59d998a8e5bb141160b6b19206adb743',
    ('T450', 'Thalamus'): 'f47daaec76fe8a8f80d2181b53f705bbb4056b9be4c4207a50dbf84d9f85518e',
    ('T451', 'Thalamus'): 'c644e577b0b52d002f42597ff7aef3ea0944938ae699dea003b375560f42cab9',
    ('T452', 'Thalamus'): 'df6b2b5c4a6ce0d0ccc2e572afe68e27f9b873e938d4f84e0852831366b1e742',
    ('T454', 'Thalamus'): '7cd8872bf1006dfbe24b2ae2e4b66ffca4d670c0763884604e5039a174ae53fc',
    ('T460', 'Thalamus'): 'fea874640e4c1d31ad2636c9b40e17537738046dd1b5828dfeefc64dd3c9fd54',
    ('T470', 'Thalamus'): 'eda6b3dc0a2ad11a44f66765d17be213a1030ed9a00b2e9833d2339ea074d8ef',
    ('T471', 'Thalamus'): '84fbee9352be68db8f983a77b3253f1418854e9fd58010bc05e35a9a85013374',
    ('T474', 'Thalamus'): '1875496be1519ffbd0854ddf473b28aa16e4af951a545bd5ddf26c8a378515bb',
}
SOURCES = {
    'Cortex': ('皮質', 'observations/MCCSTA_Bin200_all_sections_observations.csv.gz',
               '1798b1897b5e311dcbf12982fa1bae16fc764dde15b5d65626b71e75e1933f19'),
    'Thalamus': ('視床', 'MCCSTA_T462_integrated/all_subcortical_metadata/Thalamus_metadata.tsv.gz',
                 'e6fd876b879d79dc90129eb821d446599788b29c5f5f67044348f70db4987d45'),
    'Striatum': ('線条体', 'MCCSTA_T462_integrated/all_subcortical_metadata/Striatum_metadata.tsv.gz',
                 '390d8710ff4d949ee9f625a04a8357b56d3937dd1fce089c872e60320c803f01'),
}
# Initial genes first, followed by the ROI presets and supplemental markers.
GENES = """HTR1A HTR2A DRD1 DRD2 ADRA1A ADRB2 SLC17A7 GAD1 GAD2 CHRM1 CHRNA4 SST VIP NPY PVALB
GRIA1 GRIN1 GABRA1 TH TPH2 HTR1B HTR1D HTR1E HTR1F HTR2B HTR2C HTR3A HTR3B HTR3C HTR3E HTR4 HTR5A
HTR6 HTR7 DDC SLC6A4 SLC18A2 MAOA MAOB RORB CUX1 CUX2 SATB2 BCL11B TLE4 FOXP2 RELN LAMP5 SLC17A6
CAMK2A SNAP25 RBFOX3 SYT1 SLC32A1 TBR1 SYT6 CRYM FEZF2 FOXP1 MBP PLP1 MOG MOBP MAG OLIG1 OLIG2
SOX10 CNP PDGFRA CSPG4 AQP4 ALDH1L1 GFAP SLC1A3 AIF1 P2RY12 CX3CR1 CLDN5 PECAM1 KDR CCN2 CPLX3
DRD3 DRD4 DRD5 ADRA1B ADRA1D ADRA2A ADRA2B ADRA2C ADRB1 ADRB3 TPH1 DBH COMT SLC6A2 SLC6A3""".split()


def encode(obj, *, sort_keys=False):
    return json.dumps(obj, ensure_ascii=False, allow_nan=False, sort_keys=sort_keys,
                      separators=(',', ':')).encode()


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read_audits(cortex, deep, targets=None):
    result = {sid: {s: [] for s in SOURCES} for sid in (targets or BINS)}
    for source, (_, path, digest) in SOURCES.items():
        cortical = source == 'Cortex'
        with ZipFile(cortex if cortical else deep) as archive:
            blob = archive.read(path)
        if sha(blob) != digest:
            raise ValueError(f'{source}: unexpected audit revision')
        with gzip.open(io.BytesIO(blob), 'rt', encoding='utf-8-sig') as stream:
            for row in csv.DictReader(stream, delimiter=',' if cortical else '\t'):
                sid = row['sample' if cortical else 'orig.ident']
                if sid not in result:
                    continue
                x = int(float(row['x']))
                y = int(float(row['y']))
                total = int(float(row['nCounts_RNA' if cortical else 'nCount_RNA']))
                features = int(row['nFeature_RNA'])
                if cortical:
                    if row['orientation'] != 'coronal':
                        raise ValueError(f'{sid}: incorrect plane')
                elif row['bin_id'] != f'{sid}_{x}_{y}':
                    raise ValueError(f'{sid}: subcortical bin ID mismatch')
                if not 0 < features <= total:
                    raise ValueError(f'{sid}: invalid library information')
                layer = row['annotation'] if cortical else 'None'
                result[sid][source].append((x, y, row['region'], layer, total, features))
    return result


def display_genes(sid):
    return [g for g in GENES if g not in MISSING.get(sid, ())]


def download(sid, directory):
    query = dict(id='MBCSTA_' + sid, embedding=[dict(name='spatial')],
                 values=dict(measures=display_genes(sid) + ['obs/nCounts_RNA', 'obs/nFeature_RNA'],
                             dimensions=['region', 'annotation']))
    req = Request(API, data=encode(query), headers={'Content-Type': 'application/json'})
    with urlopen(req, timeout=120) as response:
        body = response.read()
    if sha(encode(json.loads(body), sort_keys=True)) != VIEWER_SHA256[sid]:
        raise ValueError(f'{sid}: unexpected viewer revision')
    (directory / (sid + '-data.json')).write_bytes(body)
    if (sid, 'Cortex') in PANEL_SHA256:
        with urlopen(API.rsplit('/', 1)[0] + '/schema?id=MBCSTA_' + sid, timeout=120) as response:
            (directory / (sid + '-schema.json')).write_bytes(response.read())


def labels(column):
    names = column['categories']
    for i in column['values']:
        if type(i) is not int or not 0 <= i < len(names):
            raise ValueError('Invalid viewer annotation')
        yield names[i]


def read_viewer(sid, data, cortex, n):
    coords = data['embeddings'][0]['coordinates']
    values = data['values']
    rows = zip(coords['spatial_1'], coords['spatial_2'], labels(values['region']),
               labels(values['annotation']), values['nCounts_RNA'], values['nFeature_RNA'],
               strict=True)
    if list(rows) != cortex:
        raise ValueError(f'{sid}: viewer rows do not match the audited cortical bins')
    genes = {}
    for gene in display_genes(sid):
        sparse = values[gene]
        # A measured cortical zero is not a missing subcortical measurement.
        vector = [0] * len(cortex) + [None] * (n - len(cortex))
        seen = set()
        for i, value in zip(sparse['indices'], sparse['values'], strict=True):
            if type(i) is not int or not 0 <= i < len(cortex) or i in seen:
                raise ValueError(f'{sid} {gene}: invalid bin index')
            if type(value) not in (int, float) or not 0 <= value <= cortex[i][4] or int(value) != value:
                raise ValueError(f'{sid} {gene}: invalid display value')
            seen.add(i)
            vector[i] = int(value)
        genes[gene] = vector
    return genes


def categorical(values):
    names = list(dict.fromkeys(values))
    codes = {name: i for i, name in enumerate(names)}
    return dict(categories=names, values=[codes[value] for value in values])


def attach_panel(source, sid, bins, display, directory):
    """Keep source-local verified integers separate from spatial display values."""
    name = source['id']
    expected = PANEL_SHA256.get((sid, name))
    if not expected:
        return
    panel = json.loads((directory / f'{sid}-{name}.json').read_bytes())
    if sha(encode(panel, sort_keys=True)) != expected:
        raise ValueError(f'{sid} {name}: unexpected panel revision')
    # Authenticate the original unfiltered IDs and library QC first. Masks
    # apply to retained bins only, including for a source with collisions.
    full_ids = [f'{sid}_{r[0]}_{r[1]}' for r in bins]
    panel_genes = display_genes(sid) if name == 'Cortex' else GENES
    if (panel['section'] != sid or panel['id'] != name
            or panel['binIds'] != full_ids or panel['nCounts'] != [b[4] for b in bins]
            or panel['nFeatures'] != [b[5] for b in bins] or set(panel['genes']) != set(panel_genes)):
        raise ValueError(f'{sid} {name}: mismatched panel bins, QC or genes')
    counts = {gene: panel['genes'][gene] for gene in panel_genes}
    for row, column in zip(bins, zip(*counts.values(), strict=True), strict=True):
        if any(type(v) is not int or v < 0 for v in column):
            raise ValueError(f'{sid} {name}: expected non-negative integer RNA counts')
        if sum(column) > row[4] or sum(v > 0 for v in column) > row[5]:
            raise ValueError(f'{sid} {name}: gene panel exceeds library totals')
    if full_ids != source['binIds']:
        positions = {k: i for i, k in enumerate(full_ids)}
        keep = [positions[key] for key in source['binIds']]
        if source['nCounts'] != [bins[i][4] for i in keep]:
            raise ValueError(f'{sid} {name}: filtered library mismatch')
        counts = {gene: [vector[i] for i in keep] for gene, vector in counts.items()}
    # Retain a deep measurement even if the cortical assay lacks that gene.
    if name == 'Cortex':
        if any(counts[g] != display[g][:source['n']] for g in counts):
            raise ValueError(f'{sid}: cortical display and verified RNA counts differ')
        for key in ('h5adUrl', 'sampleBins', 'nGenes', 'matrixSha256', 'h5adSampleSha256'):
            source[key] = panel[key]
        verified = ('Viewer全遺伝子の総カウント・検出数を全binでH5ADと照合。'
                    f'Xの全遺伝子値は先頭{panel["sampleBins"]}/{len(bins)} binで照合。')
    else:
        verified = f'RDSのRNA countsを抽出。対象{source["label"]}の全binでID・総カウント・検出数を照合。'
        if len(full_ids) != source['n']:
            verified += f'重複座標の{len(full_ids)-source["n"]}件を除外。'
    source.update(rawCounts=counts, rawGenes=list(counts), sha256=expected,
                  sha256Scope='検証済みパネルJSON（キー順で正規化、bin ID・QCを含む）',
                  url=panel['sourceUrl'], verifiedBy=verified)


def isolate_conflicts(sid, by_source):
    # A source's own bin ID must be unique. If more than one source has
    # the same coordinate, retain ALL records for audit but use NONE in ROIs.
    locations = {}
    for source, bins in by_source.items():
        for x, y, region, layer, total, features in bins:
            point = locations.setdefault((x, y), {})
            if source in point:
                raise ValueError(f'{sid} {source}: duplicate native ID')
            point[source] = dict(source=source, binId=f'{sid}_{x}_{y}', region=region,
                                 layer=layer, nCounts=total, nFeatures=features)
    conflicts = {xy: entries for xy, entries in locations.items() if len(entries) > 1}
    if len(conflicts) != CONFLICTS.get(sid, 0):
        raise ValueError(f'{sid}: unexpected number of cross-source conflicts')
    return [dict(x=x, y=y, records=list(entries.values()))
            for (x, y), entries in sorted(conflicts.items())]


def pack(sid, by_source, response, directory):
    expected = REVIEW_BINS.get(sid) or BINS[sid]
    if tuple(len(by_source[s]) for s in SOURCES) != expected:
        raise ValueError(f'{sid}: source bin counts changed')
    # Validate the complete upstream order before dropping any positions.
    data = json.loads(response)
    if sha(encode(data, sort_keys=True)) != VIEWER_SHA256[sid]:
        raise ValueError(f'{sid}: unexpected viewer revision')
    genes = read_viewer(sid, data, by_source['Cortex'], sum(expected))
    original = by_source
    quarantine = isolate_conflicts(sid, by_source)
    if quarantine:
        blocked = {(q['x'], q['y']) for q in quarantine}
        keep = [i for i, row in enumerate(row for name in SOURCES for row in by_source[name])
                if row[:2] not in blocked]
        genes = {g: [vector[i] for i in keep] for g, vector in genes.items()}
        by_source = {k: [row for row in values if row[:2] not in blocked]
                     for k, values in by_source.items()}
    sources, rows = [], []
    for source, (label, _, digest) in SOURCES.items():
        bins = by_source[source]
        if not bins:
            continue
        counts = [row[4] for row in bins]
        sources.append(dict(id=source, label=label, offset=len(rows), n=len(bins),
                            binIds=[f'{sid}_{row[0]}_{row[1]}' for row in bins],
                            nCounts=counts, totalCounts=sum(counts), metadataSha256=digest))
        rows.extend(bins)
    n = len(rows)
    if len({row[:2] for row in rows}) != n:
        raise ValueError(f'{sid}: unresolved duplicate coordinates across sources')
    for source in sources:
        attach_panel(source, sid, original[source['id']], genes, directory)
    return dict(id=sid, n=n, **(dict(quarantine=quarantine) if sid in REVIEW_BINS else {}),
                x=[r[0] for r in rows], y=[r[1] for r in rows],
                region=categorical([r[2] for r in rows]), layer=categorical([r[3] for r in rows]),
                sources=sources, genes=genes,
                provenance=dict(dataset='MBCSTA_' + sid, url=API,
                                paper='https://doi.org/10.1126/science.aea2673',
                                viewerCanonicalSha256=VIEWER_SHA256[sid],
                                binIds='section_x_y (derived in cortex, audited in subcortex)',
                                expression='genes: cortex viewer display only. ROI: source.rawCounts only.',
                                verification='Audited bin coordinates, annotations, total RNA and feature counts'))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cortex', type=Path)
    parser.add_argument('--deep', type=Path)
    parser.add_argument('--api-dir', required=True, type=Path)
    parser.add_argument('--download-only', action='store_true')
    parser.add_argument('--output', type=Path, default=ROOT / 'comparison')
    parser.add_argument('--review', action='store_true',
                        help='build the separate review sections instead of the original six')
    args = parser.parse_args()
    targets = REVIEW_BINS if args.review else BINS
    if args.download_only:
        args.api_dir.mkdir(parents=True, exist_ok=True)
        for sid in targets:
            download(sid, args.api_dir)
        return
    if not args.cortex or not args.deep:
        parser.error('provide --cortex and --deep archives when packing')
    metadata = read_audits(args.cortex, args.deep, targets)
    manifest, assets = {}, {}
    for sid in targets:
        path = args.api_dir / (sid + '-data.json')
        packed = pack(sid, metadata[sid], path.read_bytes(), args.api_dir)
        # Normalize gzip OS byte across Python versions and operating systems.
        blob = bytearray(gzip.compress(encode(packed), compresslevel=6, mtime=0))
        blob[9] = 255
        filename = 'extra-' + sid.lower() + '.json.gz'
        assets[filename] = blob
        manifest[sid] = dict(file=filename, bytes=len(blob), sha256=sha(blob),
                             n=packed['n'], genes=list(packed['genes']))
        raw_only = sorted({g for src in packed['sources'] for g in src.get('rawGenes', [])}
                          - set(packed['genes']))
        if raw_only:
            manifest[sid]['rawOnly'] = raw_only
        if args.review:
            manifest[sid]['quarantined'] = len(packed['quarantine'])
        print(sid, packed['n'], 'bins,', len(packed['genes']), 'display genes,', len(blob), 'bytes')
    # Rebuilding one group never removes the other group's published metadata.
    path = args.output / 'extra-manifest.js'
    prefix = b'window.MSI_ST_EXTRA = '
    if path.exists():
        raw = path.read_bytes()
        if not raw.startswith(prefix) or not raw.endswith(b';\n'):
            raise ValueError('Invalid extra manifest')
        previous = json.loads(raw[len(prefix):-2])
        other = BINS if args.review else REVIEW_BINS
        for sid in other:
            if sid in previous:
                manifest[sid] = previous[sid]
    manifest = {sid: manifest[sid] for sid in (*BINS, *REVIEW_BINS) if sid in manifest}
    out = args.output / 'data/layer-analysis'
    out.mkdir(parents=True, exist_ok=True)
    for filename, blob in assets.items():
        (out / filename).write_bytes(blob)
    path.write_bytes(prefix + encode(manifest) + b';\n')


if __name__ == '__main__':
    main()
