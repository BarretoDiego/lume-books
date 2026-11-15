import concurrent.futures as cf,runpy,pathlib,hashlib,json,zipfile,xml.etree.ElementTree as ET,subprocess
base=runpy.run_path(str(pathlib.Path(__file__).with_name('prepare-zero-guides.py')));ROOT,get,record=base['ROOT'],base['get'],base['record']
jobs=[('zero-37','FAO - Smallholder Irrigation Management','https://www.fao.org/4/i1861e/i1861e.pdf','en'),('zero-33','WHO - Guidelines for Drinking-water Quality - 2017','https://iris.who.int/bitstream/handle/10665/254637/9789241549950-eng.pdf?sequence=1','en'),('zero-63','KiCad 9 - Schematic Editor','https://docs.kicad.org/9.0/en/eeschema/eeschema.pdf','en'),('zero-63','KiCad 9 - PCB Editor','https://docs.kicad.org/9.0/en/pcbnew/pcbnew.pdf','en'),('zero-63','KiCad 9 - Getting Started','https://docs.kicad.org/9.0/en/getting_started_in_kicad/getting_started_in_kicad.pdf','en')]
def one(j):
 id,title,url,lang=j
 try:
  r=get(url);assert r.content.startswith(b'%PDF-'),'Not PDF';rel=pathlib.Path('livros/Biblioteca Zero/Originais')/(title+'.pdf');p=ROOT/rel;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(r.content);info=subprocess.check_output(['pdfinfo',str(p)],text=True);record(id,rel,url,language=lang,coverage='complete' if id!='zero-63' else 'selection',license='Download oficial para consulta pessoal; termos preservados no original',quality={'validatedPdf':True,'originalPublisherFile':True});print('OK',id,title,len(r.content),flush=True)
 except Exception as e:print('ERROR',id,str(e),flush=True)
with cf.ThreadPoolExecutor(max_workers=3) as ex:list(ex.map(one,jobs))
url='https://www.marxists.org/portugues/marx/1848/ManifestoDoPartidoComunista/manifesto.epub';r=get(url);rel=pathlib.Path('livros/Karl Marx e Friedrich Engels - Manifesto do Partido Comunista.epub');p=ROOT/rel;p.write_bytes(r.content)
with zipfile.ZipFile(p) as z:
 assert z.testzip() is None
 opf=next(n for n in z.namelist() if n.endswith('.opf'));root=ET.fromstring(z.read(opf));print('MIA',[(e.tag.split('}')[-1],e.text) for e in root.iter() if e.tag.split('}')[-1] in ['title','creator']])
r={'id':'v2-157','path':str(rel),'sourceUrl':url,'sourcePage':'https://www.marxists.org/portugues/marx/1848/ManifestoDoPartidoComunista/index.htm','sha256':hashlib.sha256(p.read_bytes()).hexdigest(),'language':'pt','license':'Transcrição autorizada indicada no Marxists Internet Archive','edition':'Tradução José Barata-Moura; Editorial Avante, edição 1997. Edição digital MIA; diferente do exemplar físico Lafonte.','quality':{'validatedEpub':True,'officialAuthorizedTranscription':True}}
(ROOT/'_catalogo/manifesto-autorizado.json').write_text(json.dumps(r,ensure_ascii=False,indent=2)+'\n')
