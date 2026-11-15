"""Acquire official OpenStax originals; keep provenance and validate actual PDF payloads."""
import concurrent.futures as cf, hashlib, json, pathlib, re, subprocess, time
import requests
ROOT=pathlib.Path(__file__).resolve().parents[2]
OUT=ROOT/'_catalogo'/'zero-offline'; OUT.mkdir(exist_ok=True)
BOOKS=json.load(open(ROOT/'_catalogo/biblioteca-unificada.json'))['books']
def get(url):
 for attempt in range(3):
  try:
   r=requests.get(url,timeout=(20,180));r.raise_for_status();return r
  except Exception:
   if attempt==2:raise
   time.sleep(2)
def one(b):
 slug=b['sources'][0]['url'].split('/books/')[1].split('/')[0]
 data=get('https://openstax.org/apps/cms/api/v2/pages/?type=books.Book&slug='+slug).json()
 detail=get(data['items'][0]['meta']['detail_url']).json()
 url=detail['pdf_url']; rel=pathlib.Path('livros/Biblioteca Zero/Originais')/('OpenStax - '+b['title']+'.pdf'); dest=ROOT/rel;dest.parent.mkdir(parents=True,exist_ok=True)
 if not dest.exists():
  r=get(url)
  if not r.content.startswith(b'%PDF-'):raise ValueError('Not a PDF: '+url)
  tmp=dest.with_suffix('.pdf.part');tmp.write_bytes(r.content);tmp.replace(dest)
 info=subprocess.run(['pdfinfo',str(dest)],capture_output=True,text=True,check=True).stdout
 pages=int(re.search(r'^Pages:\s*(\d+)',info,re.M)[1]); sha=hashlib.sha256(dest.read_bytes()).hexdigest()
 record={'id':b['id'],'path':str(rel),'sourceUrl':url,'sourcePage':detail['meta']['html_url'],'source':'OpenStax — original oficial','license':detail['license_name']+' '+detail['license_version'],'licenseUrl':detail['license_url'],'language':'en','sha256':sha,'bytes':dest.stat().st_size,'edition':b['title'],'quality':{'validatedPdf':True,'pages':pages,'originalPublisherFile':True},'downloadedAt':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime())}
 (OUT/(b['id']+'.json')).write_text(json.dumps(record,ensure_ascii=False,indent=2)+'\n')
 print(b['id'],pages,round(dest.stat().st_size/1e6,1),'MB',flush=True)
 return record
if __name__=='__main__':
 jobs=[b for b in BOOKS if b['id'].startswith('zero-') and int(b['id'].split('-')[1])<=17]
 with cf.ThreadPoolExecutor(max_workers=3) as pool:
  futures={pool.submit(one,b):b for b in jobs}
  for f in cf.as_completed(futures):
   try:f.result()
   except Exception as e:print('ERROR',futures[f]['id'],str(e),flush=True)
