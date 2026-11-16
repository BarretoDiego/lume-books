import unittest, tempfile, pathlib, json, zipfile, importlib.util
import pymupdf as pdf

SPEC = importlib.util.spec_from_file_location(
    "converter", pathlib.Path(__file__).with_name("convert-pdfs.py")
)
module = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(module)


class ConversionTest(unittest.TestCase):
    def fixture(self, root, image=False):
        root = pathlib.Path(root)
        source = root / "livros/livro.pdf"
        source.parent.mkdir()
        d = pdf.open()
        page = d.new_page()
        page.insert_text(
            (40, 80),
            "INTEGRIDADE: texto original para leitura em portugues.\nO livro deve manter seus paragrafos e suas imagens.\nLeitura offline em qualquer lugar, sem perder a fonte.\nAs paginas originais continuam disponiveis para consultar figuras.\nA conversao precisa preservar o conteudo para quem estiver lendo.",
            fontsize=13,
        )
        if image:
            raw = page.get_pixmap(matrix=pdf.Matrix(2, 2)).tobytes("png")
            d = pdf.open()
            p = d.new_page()
            p.insert_image(p.rect, stream=raw)
        d.save(source)
        d.close()
        return {
            "id": "v1-1",
            "path": "livros/livro.pdf",
            "sourceSha256": module.digest(source),
            "volume": 1,
            "title": "Livro de teste",
            "author": "Autoria",
            "authors": ["Autoria"],
            "language": "pt-BR",
            "coverage": "complete",
        }

    def test_native_text_and_original_page_are_preserved_and_publish_is_idempotent(
        self,
    ):
        with tempfile.TemporaryDirectory() as root:
            root = pathlib.Path(root)
            job = self.fixture(root)
            (root / "_catalogo").mkdir()
            module.write_json(
                root / "_catalogo/downloads.json",
                {"items": [{"id": "v1-1", "path": job["path"]}]},
            )
            original = (root / job["path"]).read_bytes()
            r = module.convert_one(
                job, root, str(pathlib.Path(".tools/tessdata").resolve()), 1000
            )
            row = r["outputs"][0]
            q = row["quality"]
            self.assertTrue(q["textExtractable"])
            self.assertEqual(q["originalPageImages"], 1)
            self.assertEqual(q["textPageSections"], 1)
            self.assertEqual(q["ocrPages"], 0)
            with zipfile.ZipFile(row["stagedFile"]) as z:
                self.assertIn("INTEGRIDADE", z.read("OEBPS/text/ch001.xhtml").decode())
                self.assertIn(
                    "Voltar ao texto", z.read("OEBPS/pages/p00001.xhtml").decode()
                )
            module.publish_result(root, r)
            module.publish_result(root, r)
            self.assertEqual(
                len(
                    json.loads((root / "_catalogo/downloads.json").read_text())["items"]
                ),
                2,
            )
            self.assertEqual((root / job["path"]).read_bytes(), original)
            self.assertEqual(
                module.convert_one(
                    job, root, str(pathlib.Path(".tools/tessdata").resolve()), 1000
                )["outputs"],
                r["outputs"],
            )

    def test_scanned_pdf_receives_real_ocr_and_keeps_the_page_image(self):
        if not pathlib.Path(".tools/tessdata/por.traineddata").exists():
            self.skipTest("OCR model not installed")
        with tempfile.TemporaryDirectory() as root:
            job = self.fixture(root, image=True)
            r = module.convert_one(
                job, root, str(pathlib.Path(".tools/tessdata").resolve()), 1000
            )
            q = r["outputs"][0]["quality"]
            self.assertEqual(q["ocrPages"], 1)
            self.assertTrue(q["needsProofreading"])
            self.assertTrue(q["textExtractable"])
            self.assertEqual(q["originalPageImages"], 1)

    def test_comics_preserve_every_page_without_claiming_selectable_text(self):
        with tempfile.TemporaryDirectory() as root:
            job = self.fixture(root, image=True)
            job["volume"] = "hq"
            r = module.convert_one(
                job, root, str(pathlib.Path(".tools/tessdata").resolve()), 1000
            )
            q = r["outputs"][0]["quality"]
            self.assertEqual(q["layout"], "image-pages")
            self.assertFalse(q["textExtractable"])
            self.assertEqual(q["originalPageImages"], 1)

    def test_changed_source_is_rejected(self):
        with tempfile.TemporaryDirectory() as root:
            job = self.fixture(root)
            job["sourceSha256"] = "0" * 64
            with self.assertRaisesRegex(AssertionError, "Source changed"):
                module.convert_one(job, root, ".tools/tessdata")


if __name__ == "__main__":
    unittest.main()
