"""Reproduce offline ZIPs from original entry metadata and already transferred files."""
import json,pathlib,zipfile,base64,shutil,hashlib,sys
root=pathlib.Path(__file__).resolve().parents[2];dest=root/'_catalogo/pacotes';dest.mkdir(exist_ok=True)
for archive in json.load(open(sys.argv[1])):
 target=dest/archive['name'];tmp=target.with_suffix('.zip.tmp')
 with zipfile.ZipFile(tmp,'w',allowZip64=True) as z:
  for row in archive['entries']:
   info=zipfile.ZipInfo(row['filename'],tuple(row['date_time']))
   for k in ['compress_type','external_attr','internal_attr','create_system','create_version','extract_version','file_size']:setattr(info,k,row[k])
   info.extra=base64.b64decode(row['extra']);info.comment=base64.b64decode(row['comment'])
   if 'source' in row:
    with open(root/row['source'],'rb') as source,z.open(info,'w') as stream:shutil.copyfileobj(source,stream,8*1024*1024)
   else:z.writestr(info,base64.b64decode(row['data']))
 with open(tmp,'rb') as stream:actual=hashlib.file_digest(stream,'sha256').hexdigest()
 if actual!=archive['sha256']:raise ValueError('Archive checksum differs: '+archive['name'])
 tmp.replace(target);print(archive['name'],'SHA256 OK',flush=True)
