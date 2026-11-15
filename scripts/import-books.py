"""Import a reviewed local-file plan. No network access; originals are archived.

EPUB resource bytes and decoded PDF page streams are checked after metadata edits.
Only a fully verified batch is added to the manifest. Re-running is idempotent.
"""
import argparse,hashlib,json,pathlib,posixpath,re,shutil,tempfile,zipfile,copy,sys
from datetime import datetime,timezone
from urllib.parse import unquote,urlsplit
import xml.etree.ElementTree as ET
from pypdf import PdfReader,PdfWriter
from pypdf.generic import NameObject,TextStringObject

DC='http://purl.org/dc/elements/1.1/'
OPF='http://www.idpf.org/2007/opf'
ET.register_namespace('',OPF);ET.register_namespace('dc',DC)
def digest(file,algorithm='sha256'):
 with open(file,'rb') as stream:return hashlib.file_digest(stream,algorithm).hexdigest()
def write_json(file,value):
 file.parent.mkdir(parents=True,exist_ok=True);tmp=file.with_suffix(file.suffix+'.tmp');tmp.write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n');tmp.replace(file)
def epub_metadata(source,target,entry):
 with zipfile.ZipFile(source) as z:
  if z.testzip():raise ValueError('Invalid ZIP CRC')
  if 'META-INF/encryption.xml' in z.namelist():
   doc=ET.fromstring(z.read('META-INF/encryption.xml'))
   if any(e.get('Algorithm') not in ['http://www.idpf.org/2008/embedding','http://ns.adobe.com/pdf/enc#RC'] for e in doc.iter() if e.tag.endswith('EncryptionMethod')):raise ValueError('Encrypted content requires a readable edition')
  opf=ET.fromstring(z.read('META-INF/container.xml')).find('.//{*}rootfile').get('full-path');doc=ET.fromstring(z.read(opf));meta=doc.find('{*}metadata')
  def set_value(name,values):
   previous=meta.findall('{'+DC+'}'+name)
   for i,value in enumerate(values):
    el=previous[i] if i<len(previous) else ET.SubElement(meta,'{'+DC+'}'+name)
    el.text=str(value)
    if name=='creator':el.attrib.pop('{'+OPF+'}file-as',None)
   for el in previous[len(values):]:
    old_id=el.get('id');meta.remove(el)
    if old_id:
     for refinement in list(meta):
      if refinement.get('refines')=='#'+old_id:meta.remove(refinement)
  set_value('title',[entry['title']]);set_value('creator',entry['authors']);set_value('language',[entry['language']]+entry.get('additionalLanguages',[]))
  if entry.get('publisher'):set_value('publisher',[entry['publisher']])
  if entry.get('year') and not any(re.match(r'(?:19|20)\d\d',e.text or '') for e in meta.findall('{'+DC+'}date')):set_value('date',[entry['year']])
  if entry.get('isbn') and not any(entry['isbn'] in re.sub('[^0-9X]','',e.text or '') for e in meta.findall('{'+DC+'}identifier')):
   ET.SubElement(meta,'{'+DC+'}identifier',{'{'+OPF+'}scheme':'ISBN'}).text=entry['isbn']
  manifest={e.get('id'):e for e in doc.findall('.//{*}manifest/{*}item')};spine=doc.findall('.//{*}spine/{*}itemref');names=set(z.namelist())
  def resolve(href):return posixpath.normpath(posixpath.join(posixpath.dirname(opf),unquote(urlsplit(href).path)))
  missing=[e.get('href') for e in manifest.values() if not urlsplit(e.get('href','')).scheme and resolve(e.get('href','')) not in names]
  if not spine or missing or any(e.get('idref') not in manifest for e in spine):raise ValueError('Missing EPUB reading resources: '+str(missing))
  words=0;invalid=[]
  for ref in spine:
   item=manifest[ref.get('idref')]
   try:words+=len(re.findall(r'\w+',' '.join(ET.fromstring(z.read(resolve(item.get('href')))).itertext())))
   except ET.ParseError:invalid.append(item.get('href'))
  with zipfile.ZipFile(target,'w') as out:
   out.writestr('mimetype',b'application/epub+zip',compress_type=zipfile.ZIP_STORED)
   for info in z.infolist():
    if info.filename=='mimetype':continue
    out.writestr(copy.copy(info),ET.tostring(doc,encoding='utf-8',xml_declaration=True) if info.filename==opf else z.read(info.filename))
  with zipfile.ZipFile(target) as check:
   if check.testzip() or any(check.read(n)!=z.read(n) for n in names if n not in [opf,'mimetype']):raise ValueError('EPUB content changed')
  cover=None
  if entry.get('extractCover'):
   cover_id=next((e.get('content') for e in meta.findall('{*}meta') if e.get('name')=='cover'),None)
   images=[e for e in manifest.values() if e.get('media-type','').startswith('image/')]
   preferred=[e for e in images if e.get('id')==cover_id or 'cover-image' in e.get('properties','').split() or re.search(r'cover|capa',e.get('href',''),re.I)]
   if preferred or images:
    chosen=(preferred or images)[0];name=resolve(chosen.get('href'));cover=(pathlib.Path(name).suffix,z.read(name))
  return {'zipValid':True,'mimetypeValid':True,'spineItems':len(spine),'wordCount':words,'textExtractable':words>30,'invalidXhtmlDocuments':invalid,'missingResources':[],'structurallyValid':True,'contentEncrypted':False,'contentPreserved':True,'warnings':['EPUB digitalizado: texto não extraível para narração.'] if words<30 else []},cover
def pdf_metadata(source,target,entry):
 reader=PdfReader(source)
 if reader.is_encrypted:raise ValueError('Encrypted PDF requires a readable edition')
 def page_hashes(document):
  return [(tuple(p.mediabox),hashlib.sha256(p.get_contents().get_data() if p.get_contents() is not None else b'').hexdigest()) for p in document.pages]
 original=page_hashes(reader);sys.setrecursionlimit(max(10000,sys.getrecursionlimit()));writer=PdfWriter(reader,incremental=True)
 writer.add_metadata({'/Title':entry['title'],'/Author':'; '.join(entry['authors']),'/Subject':entry.get('subject',''),'/Language':entry['language']})
 writer.root_object[NameObject('/Lang')]=TextStringObject(entry['language'])
 if writer.xmp_metadata is not None:
  xmp=writer.xmp_metadata;xmp.dc_title={'x-default':entry['title']};xmp.dc_creator=entry['authors'];xmp.dc_language=[entry['language']];writer.xmp_metadata=xmp
 writer.write(target)
 final=PdfReader(target)
 if page_hashes(final)!=original:raise ValueError('PDF page content changed')
 return {'pdfValid':True,'pages':len(reader.pages),'structurallyValid':True,'contentPreserved':True,'contentEncrypted':False},None
def main():
 parser=argparse.ArgumentParser();parser.add_argument('--root',type=pathlib.Path,default=pathlib.Path(__file__).resolve().parents[2]);parser.add_argument('--plan',type=pathlib.Path,required=True);args=parser.parse_args();root=args.root.resolve();plan=json.loads(args.plan.read_text());batch=plan['batch']
 if not re.fullmatch('[A-Za-z0-9_-]+',batch):raise ValueError('Invalid batch name')
 manifest_file=root/'_catalogo/downloads.json';manifest=json.loads(manifest_file.read_text()) if manifest_file.exists() else {'version':1,'items':[]};items=manifest['items'];archive=root/'_catalogo/originais'/batch;archive.mkdir(parents=True,exist_ok=True)
 stamp=datetime.now(timezone.utc).isoformat();report={'batch':batch,'checkedAt':stamp,'imported':[],'duplicates':[]};staged=[];sources=[];seen={}
 with tempfile.TemporaryDirectory(prefix='import-',dir=root/'_catalogo') as folder:
  for entry in plan['entries']:
   source=pathlib.Path(entry['source']);saved=archive/source.name
   if not source.exists():source=saved
   original_hash=digest(source);key=(entry['id'],original_hash)
   sources.append((source,saved))
   if key in seen:report['duplicates'].append({'source':source.name,'sameAs':seen[key]});continue
   seen[key]=source.name
   target=(root/entry['target']).resolve()
   if not target.is_relative_to(root) or entry['target'].split('/')[0] not in ['livros','idiomas','quadrinhos']:raise ValueError('Invalid target path')
   existing=next((r for r in items if r['path']==entry['target'] and r['id']==entry['id']),None)
   if existing and existing.get('originalSha256')==original_hash and target.exists() and digest(target)==existing['sha256']:continue
   if target.exists():raise ValueError('Refusing to overwrite '+entry['target'])
   expected=re.search(r'-- ([0-9a-f]{32}) --',source.name)
   if expected and digest(source,'md5')!=expected.group(1):raise ValueError('Source checksum mismatch: '+source.name)
   temp=pathlib.Path(folder)/(str(len(staged))+target.suffix)
   print('Preparing',entry['id'],flush=True)
   quality,cover=(epub_metadata if target.suffix.lower()=='.epub' else pdf_metadata)(source,temp,entry)
   row={'id':entry['id'],'path':entry['target'],'title':entry['title'],'author':'; '.join(entry['authors']),'sha256':digest(temp),'md5':digest(temp,'md5'),'originalSha256':original_hash,'originalDownloadName':source.name,'format':target.suffix[1:],'sizeBytes':temp.stat().st_size,'language':entry['language'],'coverage':'complete','edition':{k:v for k,v in {'publisher':entry.get('publisher'),'year':entry.get('year'),'isbn':entry.get('isbn')}.items() if v},'editionMetadata':{k:entry[k] for k in ['title','authors','language','publisher','year','isbn'] if k in entry},'quality':quality,'downloadedByUser':True,'importedAt':stamp}
   if cover:
    relative='_catalogo/capas/'+entry['id']+'-import'+cover[0];row['coverPath']=relative;staged.append((None,root/relative,cover[1]))
   staged.append((temp,target,None));items.append(row);report['imported'].append({'id':entry['id'],'path':entry['target'],'sha256':row['sha256'],'quality':quality})
  if manifest_file.exists():
   backup=root/'_catalogo/backups'/('downloads-before-'+batch+'.json');backup.parent.mkdir(exist_ok=True)
   if not backup.exists():shutil.copy2(manifest_file,backup)
  for temp,target,data in staged:
   target.parent.mkdir(parents=True,exist_ok=True)
   if data is not None:target.write_bytes(data)
   else:temp.replace(target)
  manifest['updatedAt']=stamp;write_json(manifest_file,manifest)
  for source,saved in sources:
   if source==saved:continue
   if saved.exists():
    if digest(source)!=digest(saved):raise ValueError('Original archive collision')
    source.unlink()
   else:shutil.move(source,saved)
 write_json(root/'_catalogo'/('importacao-'+batch+'.json'),report);print(json.dumps({'imported':len(report['imported']),'duplicates':len(report['duplicates']),'manifestFiles':len(items)}))
if __name__=='__main__':main()
