"""Offline originals and EPUBs for the openly licensed Kuphaldt textbooks; official Hesperian PDFs."""
import concurrent.futures as cf, hashlib, json, pathlib, re, runpy, time
from urllib.parse import urljoin, urlparse
from bs4 import BeautifulSoup, Comment
from ebooklib import epub
from pypdf import PdfReader,PdfWriter
base=runpy.run_path(str(pathlib.Path(__file__).with_name('prepare-zero.py')))
ROOT,OUT,get=base['ROOT'],base['OUT'],base['get']
CACHE=ROOT/'_catalogo/zero-originais';CACHE.mkdir(exist_ok=True)
def cached(url,folder):
 folder.mkdir(parents=True,exist_ok=True);p=folder/(hashlib.sha256(url.encode()).hexdigest()+pathlib.Path(urlparse(url).path).suffix)
 if not p.exists():p.write_bytes(get(url).content)
 return p
def record(id,rel,url,coverage='complete',language='en',**extra):
 p=ROOT/rel
 r={'id':id,'path':str(rel),'sourceUrl':url,'language':language,'coverage':coverage,'sha256':hashlib.sha256(p.read_bytes()).hexdigest(),'bytes':p.stat().st_size,'downloadedAt':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime()),**extra}
 suffix=hashlib.sha256(str(rel).encode()).hexdigest()[:10]
 (OUT/(id+'-'+suffix+'.json')).write_text(json.dumps(r,ensure_ascii=False,indent=2)+'\n');return r
def circuits(vol):
 folder,label=vol;url='https://www.ibiblio.org/kuphaldt/electricCircuits/'+folder+'/index.html'
 cache=CACHE/'zero-56'/folder;soup=BeautifulSoup(get(url).content,'html.parser')
 links=[]
 for a in soup.select('a[href]'):
  target=urljoin(url,a['href']);pu=urlparse(target)
  if pu.path.endswith('.html') and pathlib.Path(pu.path).name!='index.html' and '/'+folder+'/' in pu.path and target.split('#')[0] not in [u for _,u in links]:
   links.append((a.get_text(' ',strip=True),target.split('#')[0]))
 if len(links)<5:raise ValueError('Chapter list missing '+folder)
 book=epub.EpubBook();book.set_identifier('kuphaldt-'+folder+'-offline');title='Lessons in Electric Circuits - '+label;book.set_title(title);book.set_language('en');book.add_author('Tony R. Kuphaldt')
 mapped={u:'chapter-%03d.xhtml'%i for i,(_,u) in enumerate(links)};images={};chapters=[]
 for i,(name,u) in enumerate(links):
  source=cached(u,cache);s=BeautifulSoup(source.read_bytes(),'html.parser')
  for tag in s.select('script,style,iframe,form'):tag.decompose()
  for tag in s.find_all():
   if not re.fullmatch(r'[A-Za-z_:][A-Za-z0-9_:.-]*',tag.name):
    if tag.name=='plusminus)':tag.insert_before('±')
    tag.unwrap();continue
   for attr in list(tag.attrs):
    if not re.fullmatch(r'[A-Za-z_:][A-Za-z0-9_:.-]*',attr):del tag.attrs[attr]
  for comment in s.find_all(string=lambda value:isinstance(value,Comment)):comment.extract()
  body=s.body or s;h=s.find('h1');ct=(h.get_text(' ',strip=True) if h else name) or 'Chapter '+str(i+1)
  for img in body.select('img[src]'):
   iu=urljoin(u,img['src']);ext=pathlib.Path(urlparse(iu).path).suffix.lower() or '.png';key=hashlib.sha256(iu.encode()).hexdigest()[:20]+ext
   if key not in images:
    data=cached(iu,cache/'images').read_bytes();mime={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.svg':'image/svg+xml'}.get(ext)
    if not mime:raise ValueError('Unexpected image '+iu)
    book.add_item(epub.EpubItem(uid='img'+str(len(images)),file_name='images/'+key,media_type=mime,content=data));images[key]=True
   img['src']='images/'+key
   for attr in ['srcset','width','height']:img.attrs.pop(attr,None)
  for a in body.select('a[href]'):
   if a['href'].startswith('#'):continue
   target=urljoin(u,a['href']);path=target.split('#')[0];anchor=('#'+target.split('#')[1]) if '#' in target else ''
   a['href']=mapped.get(path,path)+anchor
  chapter=epub.EpubHtml(title=ct,file_name=mapped[u],lang='en');chapter.content=re.sub(r'[\x00-\x08\x0b\x0c\x0e-\x1f]', '', str(body));chapters.append(chapter);book.add_item(chapter)
 css=epub.EpubItem(uid='style',file_name='style.css',media_type='text/css',content=b'body{line-height:1.5}img,svg{max-width:100%;height:auto}table{border-collapse:collapse;max-width:100%}td,th{padding:.25em;border:1px solid #888}pre{white-space:pre-wrap;overflow-wrap:anywhere}')
 book.add_item(css)
 for c in chapters:c.add_item(css)
 book.toc=tuple(chapters);book.spine=['nav',*chapters];book.add_item(epub.EpubNcx());book.add_item(epub.EpubNav())
 rel=pathlib.Path('livros/Biblioteca Zero/EPUB')/('Tony R. Kuphaldt - '+title+'.epub');(ROOT/rel).parent.mkdir(parents=True,exist_ok=True);epub.write_epub(str(ROOT/rel),book,{'epub3_landmark':False})
 import zipfile,xml.etree.ElementTree as ET
 with zipfile.ZipFile(ROOT/rel) as z:
  assert z.testzip() is None
  for n in z.namelist():
   if n.endswith(('.xhtml','.opf','.ncx')):ET.fromstring(z.read(n))
 record('zero-56',rel,url,license='Creative Commons — licença incluída no apêndice do volume',licenseUrl='https://www.ibiblio.org/kuphaldt/electricCircuits/',quality={'validatedEpub':True,'chapters':len(chapters),'embeddedImages':len(images),'offlineResources':True,'convertedFromOfficialHtml':True})
 pdf=next((urljoin(url,a['href']) for a in soup.select('a[href]') if a['href'].lower().endswith('.pdf')),None)
 if pdf:
  p=cached(pdf,cache);assert p.read_bytes().startswith(b'%PDF-');relpdf=pathlib.Path('livros/Biblioteca Zero/Originais')/('Tony R. Kuphaldt - '+title+'.pdf');(ROOT/relpdf).write_bytes(p.read_bytes());record('zero-56',relpdf,pdf,license='Creative Commons — licença incluída no volume',quality={'validatedPdf':True,'pages':len(PdfReader(p).pages),'originalPublisherFile':True})
 print('circuits',folder,len(chapters),'chapters',len(images),'images',flush=True)
def hesperian(spec):
 id,lang,prefix,title,coverage=spec;url='https://languages.hesperian.org/pages/'+lang+'/pdf.html';s=BeautifulSoup(get(url).content,'html.parser');links=[]
 for a in s.select('a[href]'):
  href=a['href'].replace('pt_ cgeh','pt_cgeh')
  if prefix in href and '.pdf' in href and href not in [u for _,u in links]:links.append((a.get_text(' ',strip=True),href))
 if not links:raise ValueError('No PDFs '+id)
 links.sort(key=lambda pair:0 if '_fm.pdf' in pair[1] else 1)
 cache=CACHE/id
 def part(pair):
  name,u=pair;p=cached(u,cache)
  if not p.read_bytes().startswith(b'%PDF-'):raise ValueError('Not PDF '+u)
  return name,u,p
 with cf.ThreadPoolExecutor(max_workers=3) as ex:parts=list(ex.map(part,links))
 writer=PdfWriter()
 for name,u,p in parts:writer.append(p,outline_item=name)
 writer.add_metadata({'/Title':title,'/Author':'Hesperian Health Guides','/Subject':'Capítulos oficiais reunidos para consulta offline. Fonte: '+url})
 rel=pathlib.Path('livros/Biblioteca Zero/Originais')/('Hesperian - '+title+'.pdf');dest=ROOT/rel;dest.parent.mkdir(parents=True,exist_ok=True)
 with open(dest,'wb') as f:writer.write(f)
 record(id,rel,url,coverage=coverage,language=lang,license='Uso pessoal — capítulos gratuitos fornecidos pela Hesperian; termos preservados no arquivo',sourceUrls=[u for _,u,_ in parts],quality={'validatedPdf':True,'pages':len(PdfReader(dest).pages),'officialParts':len(parts),'mergedOfficialPdfs':True})
 print('Hesperian',id,len(parts),'parts',flush=True)
if __name__=='__main__':
 jobs=[('DC','Volume I - Direct Current'),('AC','Volume II - Alternating Current'),('Semi','Volume III - Semiconductors'),('Digital','Volume IV - Digital'),('Ref','Volume V - Reference'),('Exper','Volume VI - Experiments')]
 with cf.ThreadPoolExecutor(max_workers=2) as ex:
  for f in cf.as_completed([ex.submit(circuits,j) for j in jobs]):
   try:f.result()
   except Exception as e:print('ERROR circuits',repr(e),flush=True)
 specs=[('zero-28','pt','pt_wtnd_2009','Onde não há médico - edição 2009','complete'),('zero-29','pt','pt_cgeh_2013','Guia comunitário de saúde ambiental - edição 2013','complete'),('zero-30','pt','pt_nwtnd','Novo Onde não há médico - capítulos publicados em português','chapters'),('zero-31','en','en_dent_2024','Where There Is No Dentist - edition 2024','complete'),('zero-32','en','en_hhwl_2026','Helping Health Workers Learn - edition 2026','complete')]
 for spec in specs:
  try:hesperian(spec)
  except Exception as e:print('ERROR Hesperian',spec[0],repr(e),flush=True)
