"""Export 97-gene panels from the original STDS0000395 RNA assay for independent local review."""
from pathlib import Path
import runpy, gzip, sys,json,hashlib
import numpy as np
from struct import unpack,pack
reader=runpy.run_path('scripts/extract-st-deep-full.py')
cfg=runpy.run_path('scripts/pack-st-six.py')
match=reader['match']
slot=reader['slot']
name=sys.argv[1]
rds=Path('obj_'+name+'.rds')
out=Path('results')
out.mkdir(exist_ok=True)
data=json.loads(Path('comparison/data/t462/manifest.js').read_text().split('=',1)[1].strip().rstrip(';'))
genes=next(s['genes'] for s in data['sources'] if s['id']==name)
targets=reader['TARGETS'][name]
def number(stream):
    return unpack('>I',stream.read(4))[0]
def text(stream):
    assert number(stream)&255==9
    return stream.read(number(stream)).decode()
with gzip.open(rds,'rb') as stream:
    match(stream,reader['HEADER'])
    nnz=number(stream)
    idx=np.frombuffer(stream.read(4*nnz),dtype='>i4')
    match(stream,slot(b'p',13,0)[:-4])
    n=number(stream)-1
    ptr=np.frombuffer(stream.read(4*(n+1)),dtype='>i4').astype(np.int64)
    assert ptr[0]==0 and ptr[-1]==nnz and np.all(np.diff(ptr)>0)
    match(stream,slot(b'Dim',13,2)+pack('>2I',len(genes),n))
    match(stream,slot(b'Dimnames',19,2))
    reader['match_names'](stream,genes)
    match(stream,pack('>2I',16,n))
    ids=[text(stream) for j in range(n)]
    assert len(set(ids))==n
    match(stream,slot(b'x',14,nnz))
    sums=[]
    selected={}
    panel=cfg['GENES']
    rows=np.array([genes.index(g) for g in panel])
    for j,ident in enumerate(ids):
        a,b=ptr[j:j+2]
        i=idx[a:b]
        x=np.frombuffer(stream.read(8*(b-a)),dtype='>f8')
        assert i[0]>=0 and i[-1]<len(genes) and np.all(i[1:]>i[:-1])
        assert x.size==b-a and np.all(x>0) and np.all(np.isfinite(x)) and np.array_equal(x,np.floor(x))
        sums.append(int(x.sum()))
        if ident.split('_')[0] in targets:
            v=np.zeros(len(genes),dtype=np.int64)
            v[i]=x
            selected[j]=v[rows]
    print('Counts verified',nnz,n,'uncompressed',stream.tell())
features=np.diff(ptr).tolist()
qc=cfg['sha'](cfg['encode']([ids,sums,features]))
print('QC digest',qc)
(out/(name+'.qc')).write_text(qc)
for sid,expected in targets.items():
    take=[j for j in selected if ids[j].startswith(sid+'_')]
    assert (len(take),sum(features[j] for j in take),sum(sums[j] for j in take))==expected
    counts=np.stack([selected[j] for j in take],axis=1)
    o=dict(id=name,section=sid,sourceUrl=reader['BASE']+rds.name,binIds=[ids[j] for j in take],
           nCounts=[sums[j] for j in take],nFeatures=[features[j] for j in take],genes=dict(zip(panel,counts.tolist())))
    digest=cfg['sha'](cfg['encode'](o,sort_keys=True))
    assert cfg['PANEL_SHA256'].get((sid,name),digest)==digest
    print(name,sid,digest)
    (out/(sid+'-'+name+'.json.gz')).write_bytes(gzip.compress(cfg['encode'](o),mtime=0))
