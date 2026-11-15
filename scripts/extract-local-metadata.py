import pathlib,json,zipfile,xml.etree.ElementTree as E
from pypdf import PdfReader
root=pathlib.Path.cwd().parent;items=json.load(open(root/'_catalogo/downloads.json'))['items'];records=[];positions={}
for item in items:
 id=item['id'];index=positions.get(id,0);positions[id]=index+1;p=root/item['path'];row={'bookId':id,'fileHash':item['sha256'],'filePath':item['path'],'sourceUrl':'/api/files/'+id+'?index='+str(index),'format':p.suffix[1:].upper(),'language':item.get('language'),'edition':item.get('edition'),'isbnCandidates':[],'license':item.get('license'),'licenseUrl':item.get('licenseUrl')}
 try:
  if p.suffix.lower()=='.epub':
   with zipfile.ZipFile(p) as z:
    op=E.fromstring(z.read('META-INF/container.xml')).find('.//{*}rootfile').get('full-path');doc=E.fromstring(z.read(op));meta=doc.find('{*}metadata');row['metadata']={k:[e.text or '' for e in meta.findall('{*}'+k)] for k in ['title','creator','contributor','publisher','language','date','identifier','subject','rights']};row['contributors']=[{'name':e.text,'role':e.get('{http://www.idpf.org/2007/opf}role') or 'contributor'} for e in meta.findall('{*}contributor')];row['epubVersion']=doc.get('version')
  elif p.suffix.lower()=='.pdf':
   pdf=PdfReader(p);meta=pdf.metadata or {};row['metadata']={'title':[str(meta.get('/Title') or '')],'creator':[str(meta.get('/Author') or '')],'publisher':[],'language':[str(pdf.root_object.get('/Lang') or meta.get('/Language') or '')],'identifier':[],'date':[],'subject':[str(meta.get('/Subject') or '')]};row['pageCount']=len(pdf.pages)
  else:row['metadata']={}
 except Exception as error:row['error']=str(error)[:150]
 records.append(row)
pathlib.Path('data/metadata-local-files.json').write_text(json.dumps(records,ensure_ascii=False,indent=2));print('Local metadata extracted:',len(records),'errors:',sum('error' in r for r in records))
