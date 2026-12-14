"""Fetch bounded, resumable public RDS ranges for x/i slot verification."""
import concurrent.futures as cf
from pathlib import Path
import random,sys,time,subprocess,os,hashlib
tissue=sys.argv[1]
Mi=1<<20
last=time.monotonic()+int(os.environ.get('DURATION','1900'))
out=Path('rds')
out.mkdir(exist_ok=True)
etag,size={'Striatum':('6b06aeab-1dc4d746f',7991030895),'Thalamus':('6b06adc6-f8261210',4163244560)}[tissue]
url=f'https://dbftp.genomics.cn/pub/SciRAID/stomics/STDS0000395/obj_{tissue}.rds'
def fetch(i):
 dest=out/f'{tissue}.{i}'
 hdr=Path(f'{i}.hdr')
 tmp=Path(f'{i}.tmp')
 while time.monotonic()<last:
  current=dest.stat().st_size if dest.exists() else 0
  if current==2*Mi:break
  a=i*Mi+current;b=(i+2)*Mi-1
  tmp.unlink(missing_ok=True)
  p=subprocess.run(['curl','--connect-timeout','28','--max-time',str(round(min(310,last-time.monotonic())+1)),'-fsSL','-D',str(hdr),'-o',str(tmp),'-r',f'{a}-{b}','--max-filesize',str(b-a+1),'-w','%{http_code} %{speed_download} %{time_total}',url],capture_output=True)
  if tmp.exists() and tmp.stat().st_size:
   headers=hdr.read_text().lower()
   assert f'content-range: bytes {a}-{b}/{size}' in headers and f'etag: "{etag}"' in headers and tmp.stat().st_size<=b-a+1,headers[:180]
   with dest.open('ab') as f:f.write(tmp.read_bytes())
   print(dest,dest.stat().st_size,p.stdout,flush=True)
  else:
   print('Retry',i,p.stderr[:80],p.stdout,flush=True)
   time.sleep(random.uniform(2,6))
 if dest.exists() and dest.stat().st_size==2*Mi:
  print('Complete',dest,hashlib.sha256(dest.read_bytes()).hexdigest(),flush=True)
  return True
 return False
if __name__=='__main__':
 with cf.ThreadPoolExecutor(4) as pool:
  results=list(pool.map(fetch,map(int,sys.argv[2:])))
 if not all(results):sys.exit(1)
