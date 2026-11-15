"""Validate acquired files, preserve the existing manifest, and build self-contained offline packages."""
import pathlib,json,hashlib,zipfile,xml.etree.ElementTree as ET,subprocess,html,datetime,shutil
from urllib.parse import quote,urljoin
ROOT=pathlib.Path(__file__).resolve().parents[2];APP=ROOT/'catalogo-web';CAT=ROOT/'_catalogo';catalog=json.load(open(CAT/'biblioteca-curadoria.preparacao.json'));books={b['id']:b for b in catalog['books']};records=[]
for source in sorted((CAT/'zero-offline').glob('*.json')):
 r=json.load(open(source));p=ROOT/r['path'];assert p.exists(),p
 sha=hashlib.sha256(p.read_bytes()).hexdigest();assert sha==r['sha256'],p
 if p.suffix=='.pdf':subprocess.run(['pdfinfo',str(p)],stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,check=True)
 elif p.suffix=='.epub':
  with zipfile.ZipFile(p) as z:
   assert z.testzip() is None
   for name in z.namelist():
    if name.endswith(('.xhtml','.opf','.ncx')):
     root=ET.fromstring(z.read(name))
     for img in root.iter():
      if img.tag.split('}')[-1]=='img' and img.get('src') and not img.get('src').startswith('data:'):
       target=pathlib.PurePosixPath(name).parent/img.get('src');assert str(target) in z.namelist(),(name,target)
 records.append(r)
assert len({r['path'] for r in records})==len(records),'Duplicate file paths'
manifest=CAT/'downloads.json';backup=CAT/'downloads.antes-biblioteca-zero-offline.json'
if not backup.exists():shutil.copy2(manifest,backup)
d=json.load(open(manifest));prior=d['items'];paths={r['path'] for r in records};extra=CAT/'manifesto-autorizado.json'
if extra.exists():records_to_merge=[*records,json.load(open(extra))]
else:records_to_merge=records
newpaths={r['path'] for r in records_to_merge}
# Preserve every original download entry byte-for-byte in its object representation.
merged=[r for r in prior if r['path'] not in newpaths]+records_to_merge
for r in json.load(open(backup))['items']:assert r in merged,('Existing entry changed',r['path'])
d['items']=merged;d['updatedAt']=datetime.datetime.now(datetime.timezone.utc).isoformat();temp=manifest.with_suffix('.json.tmp');temp.write_text(json.dumps(d,ensure_ascii=False,indent=2)+'\n');temp.replace(manifest)
OUT=CAT/'pacotes';OUT.mkdir(exist_ok=True)
README='''Biblioteca Zero — cópia offline pessoal\n\n1. Extraia o ZIP. Abra INDEX.html no Mac para consultar o catálogo sem internet.\n2. Xteink: copie os arquivos da pasta EPUB. PDFs não estão marcados como compatíveis com Xteink.\n3. KOReader: copie os arquivos EPUB e/ou PDF. Os PDFs originais preservam diagramas e fórmulas.\n4. Guarde uma segunda cópia deste pacote em outro disco. SHA256SUMS.txt permite verificar integridade.\n5. Consulte versões, idioma, cobertura e direitos em FONTES.json. Referências sem arquivo ficam em PENDENCIAS.json.\n\nA tradução de Onde não há médico preservada é de 2009. É uma referência histórica, e não substitui orientação clínica atual.\nO Novo Onde não há médico está em desenvolvimento: apenas os capítulos publicados em português estão reunidos.\nOs materiais técnicos permanecem fora da timeline de leitura.\n'''
packages=[]
for kind,label in [('epub','EPUB · Xteink e KOReader'),('all','Todos os arquivos · EPUB + PDF')]:
 selected=[r for r in records if kind=='all' or r['path'].endswith('.epub')]
 if not selected:continue
 target=OUT/('biblioteca-zero-'+kind+'.zip');tmp=target.with_suffix('.zip.tmp');entries=[];checks=[]
 with zipfile.ZipFile(tmp,'w',compression=zipfile.ZIP_STORED,allowZip64=True) as z:
  for r in selected:
   p=ROOT/r['path'];dest=p.parent.name+'/'+p.name;dest=('EPUB' if p.suffix=='.epub' else 'PDF')+'/'+p.name;z.write(p,dest);checks.append(r['sha256']+'  '+dest);b=books[r['id']];entries.append({'id':r['id'],'title':b['title'],'file':dest,'language':r.get('language','en'),'coverage':r.get('coverage','complete'),'bytes':p.stat().st_size})
  rows=''.join('<tr><td>'+html.escape(e['title'])+'</td><td>'+html.escape(e['language'])+'</td><td>'+html.escape({'complete':'Completo','chapters':'Capítulos publicados','selection':'Seleção de documentos'}[e['coverage']])+'</td><td><a href="'+quote(e['file'])+'">'+html.escape(pathlib.Path(e['file']).name)+'</a></td></tr>' for e in entries)
  page='<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Biblioteca Zero offline</title><style>body{font:16px system-ui;max-width:1100px;margin:40px auto;padding:20px;color:#183b35;background:#f6f8f4}h1{font:40px Georgia}table{border-collapse:collapse;width:100%;background:white}td,th{padding:13px;text-align:left;border-bottom:1px solid #ccd7cb}a{color:#245d47}input{padding:12px;font:inherit;width:95%;margin:20px 0}@media(max-width:600px){table{font-size:12px}td,th{padding:7px}}</style><h1>Biblioteca Zero.</h1><p>Arquivos locais para estudar sem conexão. Consulte LEIA-ME.txt e FONTES.json para formatos, versões e origem.</p><input placeholder="Buscar no acervo" aria-label="Buscar no acervo" oninput="document.querySelectorAll(\'tbody tr\').forEach(row=>row.hidden=!row.innerText.toLowerCase().includes(this.value.toLowerCase()))"><table><thead><tr><th>Referência</th><th>Idioma</th><th>Cobertura</th><th>Arquivo</th></tr></thead><tbody>'+rows+'</tbody></table></html>'
  z.writestr('INDEX.html',page);z.writestr('LEIA-ME.txt',README);z.writestr('FONTES.json',json.dumps(selected,ensure_ascii=False,indent=2));z.writestr('SHA256SUMS.txt','\n'.join(checks)+'\n');pending=[{'id':b['id'],'title':b['title'],'sources':b['sources'],'description':b['description']} for b in books.values() if b['volume']=='technical' and b['id'] not in {r['id'] for r in records}];z.writestr('PENDENCIAS.json',json.dumps(pending,ensure_ascii=False,indent=2))
 with zipfile.ZipFile(tmp) as z:assert z.testzip() is None
 tmp.replace(target);packages.append({'name':kind,'label':label,'bytes':target.stat().st_size,'files':len(selected),'resources':len({r['id'] for r in selected})});print(kind,packages[-1],flush=True)
summary={'bundles':packages,'preparedAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'referencesWithFiles':len({r['id'] for r in records}),'totalFiles':len(records),'pendingReferences':len(pending)}
(APP/'data/zero-offline-packages.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2)+'\n');print(summary,flush=True)
