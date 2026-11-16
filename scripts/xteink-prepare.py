"""Prepare copies for the X4 Pro. Never writes to a source book or card."""
import json,pathlib,sys,zipfile,hashlib,struct,subprocess,tempfile,math,os,shutil
from PIL import Image,ImageChops,ImageFilter
from pypdf import PdfReader

def run(plan):
 out=pathlib.Path(plan['output']);out.parent.mkdir(parents=True,exist_ok=True)
 def progress(done,total):print(json.dumps({'done':done,'total':total}),flush=True)
 if plan['kind']=='bundle':
  files=plan['files'];seen=set()
  with zipfile.ZipFile(str(out)+'.part','w',compression=zipfile.ZIP_STORED,allowZip64=True) as z:
   for n,f in enumerate(files):
    source=pathlib.Path(f['source']);assert source.is_file()
    assert hashlib.file_digest(open(source,'rb'),'sha256').hexdigest()==f['sha256'],'O arquivo mudou durante o preparo.'
    name=f['name'];assert name not in seen and '/' not in name and '\\' not in name;seen.add(name)
    z.write(source,'Biblioteca/'+name);progress(n+1,len(files))
   z.writestr('Leia primeiro.txt',plan['instructions'])
   z.writestr('manifesto.json',json.dumps([{'id':f['id'],'file':'Biblioteca/'+f['name'],'sha256':f['sha256'],'bytes':f['bytes']} for f in files],ensure_ascii=False,indent=2))
   for name,value in plan.get('configuration',{}).items():z.writestr('Primeira configuracao/.crosspoint/'+name,json.dumps(value,ensure_ascii=False,indent=2))
  with zipfile.ZipFile(str(out)+'.part') as z:
   assert z.testzip() is None
   for f in files:assert hashlib.file_digest(z.open('Biblioteca/'+f['name']),'sha256').hexdigest()==f['sha256'],'A cópia do pacote não confere.'
  os.replace(str(out)+'.part',out);return
 source=pathlib.Path(plan['source']);assert hashlib.file_digest(open(source,'rb'),'sha256').hexdigest()==plan['sourceSha256'],'O PDF mudou antes do preparo.';pdf=PdfReader(source)
 if pdf.is_encrypted:raise ValueError('PDF protegido; selecione outro arquivo.')
 if not 1<=len(pdf.pages)<=2000:raise ValueError('PDF precisa ter entre 1 e 2000 páginas.')
 pages=[plan['page']] if plan.get('preview') else list(range(1,len(pdf.pages)+1))
 assert all(1<=n<=len(pdf.pages) for n in pages)
 bitmaps=[];total=0
 # Write pages to disk individually; never hold the whole book in memory.
 with tempfile.TemporaryDirectory(prefix='xteink-pages-',dir=out.parent) as folder:
  work=pathlib.Path(folder)
  for step,page in enumerate(pages):
   prefix=work/'render'
   subprocess.run(['pdftoppm','-f',str(page),'-l',str(page),'-singlefile','-scale-to','2000','-gray','-png',str(source),str(prefix)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,timeout=45)
   with Image.open(str(prefix)+'.png') as original:
    image=original.convert('L')
    if plan.get('crop',True):
     content=ImageChops.difference(image,Image.new('L',image.size,255)).point(lambda x:255 if x>35 else 0).getbbox()
     if content:
      l,t,r,b=content;pad=max(8,round(image.width*.02));image=image.crop((max(0,l-pad),max(0,t-pad),min(image.width,r+pad),min(image.height,b+pad)))
    landscape=plan.get('layout')=='landscape';width,height=(800,480) if landscape else (480,800)
    if plan.get('layout')=='fit':
     image.thumbnail((width-16,height-16),Image.Resampling.LANCZOS);parts=[image]
    else:
     image=image.resize((width-16,max(1,round(image.height*(width-16)/image.width))),Image.Resampling.LANCZOS)
     # A small overlap avoids losing a line at the split.
     step_height=height-24;parts=[image.crop((0,y,image.width,min(image.height,y+height-16))) for y in range(0,image.height,step_height)]
    for part in parts:
     canvas=Image.new('L',(width,height),255);canvas.paste(part,((width-part.width)//2,8))
     # Avoid dithering holes through fine text; retain a tonal option for illustrations.
     mono=canvas.convert('1',dither=Image.Dither.FLOYDSTEINBERG) if plan.get('monochrome')=='images' else canvas.filter(ImageFilter.UnsharpMask(radius=.7,percent=130,threshold=3)).point(lambda x:0 if x<185 else 255,mode='1')
     if total==0:mono.convert('L').save(plan['previewImage'])
     if landscape:mono=mono.rotate(90,expand=True)
     data=mono.tobytes();assert len(data)==480*800//8
     if total>=12000:raise ValueError('A conversão ficou muito grande. Use Página inteira ou divida o PDF.')
     target=work/('page-'+str(total)+'.bin');target.write_bytes(struct.pack('<IHHBBIQ',0x00475458,480,800,0,0,len(data),0)+data);bitmaps.append(target);total+=1
   progress(step+1,len(pages))
  if total>65535:raise ValueError('Conversão excede o limite de páginas XTC.')
  table=56;offset=table+total*16
  with open(str(out)+'.part','wb') as f:
   f.write(struct.pack('<IBBHBBBBIQQQQII',0x00435458,1,0,total,0,0,0,0,0,0,table,offset,0,0,0))
   for p in bitmaps:
    size=p.stat().st_size;f.write(struct.pack('<QIHH',offset,size,480,800));offset+=size
   for p in bitmaps:f.write(p.read_bytes())
  assert hashlib.file_digest(open(source,'rb'),'sha256').hexdigest()==plan['sourceSha256'],'O PDF mudou durante o preparo.'
  os.replace(str(out)+'.part',out)
  pathlib.Path(plan['report']).write_text(json.dumps({'sourcePages':len(pdf.pages),'pages':total,'preview':bool(plan.get('preview')),'layout':plan['layout'],'width':480,'height':800,'format':'XTC','originalSha256':hashlib.file_digest(open(source,'rb'),'sha256').hexdigest()}))
if __name__=='__main__':
 try:
  if sys.argv[1]=='--check':
   assert shutil.which('pdftoppm'),'Poppler indisponível';print(json.dumps({'ready':True}))
  else:run(json.loads(pathlib.Path(sys.argv[1]).read_text()))
 except Exception as e:print(str(e),file=sys.stderr);sys.exit(1)
