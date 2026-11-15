import json,pathlib,subprocess,tempfile,unittest,zipfile,xml.etree.ElementTree as ET,sys
from pypdf import PdfWriter,PdfReader
SCRIPT=pathlib.Path(__file__).with_name('import-books.py')

class ImportBooksTest(unittest.TestCase):
 def test_import_corrects_metadata_preserves_content_and_archives_identical_originals(self):
  with tempfile.TemporaryDirectory() as folder:
   root=pathlib.Path(folder);(root/'_catalogo').mkdir();(root/'incoming').mkdir()
   opf=b'<package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Wrong</dc:title><dc:creator>Unknown</dc:creator><dc:language>en</dc:language></metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>'
   source=root/'incoming/a.epub';content=b'<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Texto original, sem qualquer mudanca.</p></body></html>'
   with zipfile.ZipFile(source,'w') as z:
    z.writestr('mimetype','application/epub+zip');z.writestr('META-INF/container.xml','<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>');z.writestr('book.opf',opf);z.writestr('c.xhtml',content)
   original=source.read_bytes();(root/'incoming/b.epub').write_bytes(original)
   pdf=root/'incoming/p.pdf';w=PdfWriter();w.add_blank_page(300,500);w.add_metadata({'/Title':'Wrong'});w.xmp_metadata=b'<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title><rdf:Alt><rdf:li xml:lang="x-default">Wrong</rdf:li></rdf:Alt></dc:title></rdf:Description></rdf:RDF></x:xmpmeta>';w.write(pdf)
   entries=[{'source':str(root/'incoming'/name),'id':'v1-1','target':'livros/Autoria - Livro.epub','title':'Livro','authors':['Autoria'],'language':'pt-BR','publisher':'Editora','year':'2020'} for name in ['a.epub','b.epub']]
   entries.append({'source':str(pdf),'id':'v1-2','target':'livros/Autoria - PDF.pdf','title':'PDF correto','authors':['Autoria'],'language':'pt-BR'})
   plan=root/'plan.json';plan.write_text(json.dumps({'batch':'test','entries':entries}))
   result=subprocess.run([sys.executable,str(SCRIPT),'--root',str(root),'--plan',str(plan)],capture_output=True,text=True)
   self.assertEqual(result.returncode,0,result.stderr)
   with zipfile.ZipFile(root/'livros/Autoria - Livro.epub') as z:
    self.assertEqual(z.read('c.xhtml'),content);doc=ET.fromstring(z.read('book.opf'));self.assertEqual(doc.find('.//{*}title').text,'Livro');self.assertEqual(doc.find('.//{*}language').text,'pt-BR');self.assertEqual(z.infolist()[0].filename,'mimetype');self.assertEqual(z.infolist()[0].compress_type,zipfile.ZIP_STORED)
   self.assertEqual((root/'_catalogo/originais/test/a.epub').read_bytes(),original)
   self.assertFalse(source.exists());manifest=json.loads((root/'_catalogo/downloads.json').read_text());self.assertEqual(len(manifest['items']),2)
   d=PdfReader(root/'livros/Autoria - PDF.pdf');self.assertEqual(d.metadata.title,'PDF correto');self.assertEqual(d.metadata.author,'Autoria');self.assertEqual(d.xmp_metadata.dc_title['x-default'],'PDF correto');self.assertEqual(len(d.pages),1);self.assertEqual(d.root_object['/Lang'],'pt-BR')
   again=subprocess.run([sys.executable,str(SCRIPT),'--root',str(root),'--plan',str(plan)],capture_output=True,text=True);self.assertEqual(again.returncode,0,again.stderr);self.assertEqual(len(json.loads((root/'_catalogo/downloads.json').read_text())['items']),2)

if __name__=='__main__':unittest.main()
