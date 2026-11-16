"""Create offline EPUBs with reflowable text and every original PDF page.

uv run --with pymupdf python scripts/convert-pdfs.py --make-plan data/pdf-epub-plan.json
uv run --with pymupdf python scripts/convert-pdfs.py --plan data/pdf-epub-plan.json --workers 5

Source PDFs are never rewritten. Each source is hashed, all EPUB resources are
validated, and only complete source conversions enter the downloads manifest.
Large documents are divided into balanced parts. OCR stays local to this Mac.
"""

import argparse, concurrent.futures, hashlib, html, json, math, os, pathlib, re, tempfile, zipfile
from datetime import datetime, timezone
from urllib.parse import unquote, urlsplit
import xml.etree.ElementTree as ET

os.environ.setdefault("OMP_THREAD_LIMIT", "1")
os.environ.setdefault("OMP_NUM_THREADS", "1")
import pymupdf as pdf

VERSION = "pdf-epub-2"
CSS = """body{font-family:serif;line-height:1.55;margin:1em;color:#161616;background:#fff}p{margin:.55em 0;text-align:left}h1,h2{line-height:1.25}img{max-width:100%;height:auto}.source{font:small sans-serif;text-align:right;margin:1em 0 .25em}.verse{white-space:pre-line}.facsimile{margin:0;text-align:center}.facsimile img{width:100%;max-height:calc(100vh - 3em)}.source + .facsimile img{max-height:calc(100vh - 8em)}.note{font:small sans-serif;border-left:3px solid #d5b168;padding:.8em;background:#f5f6f6}"""


def stamp():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def digest(path):
    with open(path, "rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def write_json(path, value):
    path = pathlib.Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n")
    tmp.replace(path)


def clean(text):
    return re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", text)


def esc(text):
    return html.escape(clean(str(text)))


def xhtml(title, body, lang="pt-BR"):
    return (
        '<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="'
        + esc(lang)
        + '"><head><title>'
        + esc(title)
        + '</title><link rel="stylesheet" href="../style.css"/></head><body>'
        + body
        + "</body></html>"
    ).encode()


def validate_epub(path):
    with zipfile.ZipFile(path) as z:
        assert (
            z.infolist()[0].filename == "mimetype"
            and z.infolist()[0].compress_type == zipfile.ZIP_STORED
        )
        assert z.read("mimetype") == b"application/epub+zip" and z.testzip() is None
        names = set(z.namelist())
        container = ET.fromstring(z.read("META-INF/container.xml"))
        opf = container.find(".//{*}rootfile").get("full-path")
        doc = ET.fromstring(z.read(opf))
        items = {e.get("id"): e for e in doc.findall(".//{*}manifest/{*}item")}
        spine = doc.findall(".//{*}spine/{*}itemref")
        assert spine
        base = pathlib.PurePosixPath(opf).parent
        words = 0
        images = 0
        pages = 0
        for item in items.values():
            file = str(base / item.get("href"))
            assert file in names, file
            if item.get("media-type", "").startswith("image/"):
                images += 1
                data = z.read(file)
                if item.get("media-type") == "image/jpeg":
                    assert data.startswith(b"\xff\xd8")
                elif item.get("media-type") == "image/png":
                    assert data.startswith(b"\x89PNG")
                elif item.get("media-type") == "image/svg+xml":
                    assert ET.fromstring(data).tag.endswith("svg")
            if item.get("media-type") == "application/xhtml+xml":
                tree = ET.fromstring(z.read(file))
                for e in tree.iter():
                    for key in ["src", "href"]:
                        link = e.get(key, "")
                        if not link or urlsplit(link).scheme or link.startswith("#"):
                            continue
                        import posixpath

                        target = posixpath.normpath(
                            posixpath.join(
                                posixpath.dirname(file), unquote(urlsplit(link).path)
                            )
                        )
                        assert target in names, (file, link)
                if "/text/" in file:
                    for e in tree.iter():
                        if e.tag.endswith("section") and e.get("class") == "body-text":
                            words += len(" ".join(e.itertext()).split())
                            pages += 1
        assert all(ref.get("idref") in items for ref in spine)
        return {
            "validatedEpub": True,
            "structurallyValid": True,
            "zipValid": True,
            "missingResources": [],
            "spineItems": len(spine),
            "wordCount": words,
            "textExtractable": words > 30,
            "originalPageImages": images,
            "textPageSections": pages,
        }


def package_finish(
    z,
    title,
    authors,
    language,
    uid,
    files,
    linear,
    nav,
    source,
    description,
    first_image,
):
    manifests = []
    for i, (file, mime, props) in enumerate(files):
        manifests.append(
            '<item id="f'
            + str(i)
            + '" href="'
            + esc(file)
            + '" media-type="'
            + mime
            + '"'
            + (' properties="' + props + '"' if props else "")
            + "/>"
        )
    ids = {f: "f" + str(i) for i, (f, _, _) in enumerate(files)}
    navbody = (
        '<nav epub:type="toc"><h1>Sumário</h1><ol>'
        + "".join(
            '<li><a href="' + esc(href) + '">' + esc(label) + "</a></li>"
            for href, label in nav
        )
        + "</ol></nav>"
    )
    z.writestr(
        "OEBPS/nav.xhtml",
        '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Sumário</title></head><body>'
        + navbody
        + "</body></html>",
    )
    z.writestr(
        "OEBPS/toc.ncx",
        '<?xml version="1.0" encoding="utf-8"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="'
        + uid
        + '"/></head><docTitle><text>'
        + esc(title)
        + "</text></docTitle><navMap>"
        + "".join(
            '<navPoint id="n'
            + str(i)
            + '" playOrder="'
            + str(i + 1)
            + '"><navLabel><text>'
            + esc(label)
            + '</text></navLabel><content src="'
            + esc(href)
            + '"/></navPoint>'
            for i, (href, label) in enumerate(nav)
        )
        + "</navMap></ncx>",
    )
    meta = (
        '<dc:identifier id="uid">'
        + uid
        + "</dc:identifier><dc:title>"
        + esc(title)
        + "</dc:title>"
        + "".join("<dc:creator>" + esc(a) + "</dc:creator>" for a in authors)
        + "<dc:language>"
        + esc(language)
        + "</dc:language><dc:publisher>Conversão pessoal da biblioteca</dc:publisher><dc:source>"
        + esc(source)
        + "</dc:source><dc:description>"
        + esc(description)
        + '</dc:description><meta property="dcterms:modified">'
        + stamp()
        + "</meta>"
    )
    if first_image:
        meta += '<meta name="cover" content="' + ids[first_image] + '"/>'
    z.writestr(
        "OEBPS/content.opf",
        '<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
        + meta
        + "</metadata><manifest>"
        + "".join(manifests)
        + '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/></manifest><spine toc="ncx">'
        + "".join(
            '<itemref idref="'
            + ids[f]
            + '"'
            + (' linear="no"' if f not in linear else "")
            + "/>"
            for f, mime, _ in files
            if mime == "application/xhtml+xml"
        )
        + "</spine></package>",
    )


def page_asset(doc, page):
    # Keep original flat scans byte-for-byte where possible; vector PDF pages remain vector.
    annotations = list(page.annots() or [])
    if annotations:
        scale = 2000 / max(page.rect.width, page.rect.height)
        pix = page.get_pixmap(matrix=pdf.Matrix(scale, scale), alpha=False)
        return pix.tobytes("jpeg", jpg_quality=85), "jpg", "image/jpeg"
    images = page.get_image_info(xrefs=True)
    if (
        len(images) == 1
        and not page.get_text().strip()
        and not page.get_drawings()
        and not annotations
    ):
        image = images[0]
        box = pdf.Rect(image["bbox"])
        matrix = image["transform"]
        rect = page.rect
        if (
            image.get("xref", 0) > 0
            and image.get("colorspace") in [1, 3]
            and doc.xref_get_key(image["xref"], "Decode")[0] == "null"
            and doc.xref_get_key(image["xref"], "SMask")[0] == "null"
            and abs(box.x0 - rect.x0) < 1
            and abs(box.y0 - rect.y0) < 1
            and abs(box.x1 - rect.x1) < 1
            and abs(box.y1 - rect.y1) < 1
            and abs(matrix[1]) < 0.01
            and abs(matrix[2]) < 0.01
            and matrix[0] > 0
            and matrix[3] > 0
        ):
            extracted = doc.extract_image(image["xref"])
            extension = extracted["ext"]
            if extension in ["jpeg", "jpg", "png"]:
                return (
                    extracted["image"],
                    "jpg" if extension in ["jpg", "jpeg"] else "png",
                    "image/jpeg" if extension in ["jpg", "jpeg"] else "image/png",
                )
    svg = page.get_svg_image(text_as_path=True).encode("utf-8")
    svg = re.sub(
        rb"(<svg[^>]*>)",
        rb'\1<rect width="100%" height="100%" fill="#fff"/>',
        svg,
        count=1,
    )
    return svg, "svg", "image/svg+xml"


def normalized_target(source, part, total):
    parent = source.parent
    if parent.name == "Originais" and "Biblioteca Zero" in str(parent):
        parent = parent.parent / "EPUB"
    tail = " - EPUB" + (" - parte " + str(part).zfill(2) if total > 1 else "") + ".epub"
    base = source.stem
    while len((base + tail).encode()) > 235:
        base = base[:-1]
    return parent / (base + tail)


def convert_one(job, root, tools, max_edge=2000):
    root = pathlib.Path(root)
    source = root / job["path"]
    assert (
        source.resolve().is_relative_to(root.resolve())
        and source.suffix.lower() == ".pdf"
    )
    assert digest(source) == job["sourceSha256"], "Source changed before conversion"
    cache = (
        root
        / "_catalogo/conversoes/pdf-epub"
        / (job["id"] + "-" + job["sourceSha256"][:20])
    )
    cache.mkdir(parents=True, exist_ok=True)
    report_file = cache / "report.json"
    if report_file.exists():
        old = json.loads(report_file.read_text())
        if (
            old.get("version") == VERSION
            and old.get("maxEdge", 2000) == max_edge
            and old.get("status") == "complete"
            and all(
                pathlib.Path(r["stagedFile"]).is_file()
                and digest(r["stagedFile"]) == r["sha256"]
                for r in old["outputs"]
            )
        ):
            return old
    doc = pdf.open(source)
    assert not doc.is_encrypted, "Encrypted PDF"
    count = len(doc)
    assert count > 0
    comic = job["volume"] == "hq"
    technical = job["volume"] == "technical"
    sample = [
        len(doc[n].get_text().strip())
        for n in sorted(set([0, min(10, count - 1), count // 2, count - 1]))
    ]
    scanned = sum(sample) < 300
    parts = math.ceil(count / (180 if technical else 250 if comic else 320))
    chunk = math.ceil(count / parts)
    parts = math.ceil(count / chunk)
    outputs = []
    ocr_total = 0
    authors = job.get("authors") or [job["author"]]
    title = job["title"]
    lang = job.get("language") or "pt"
    ocr_lang = "eng" if lang.startswith("en") else "por+eng"
    poetry = bool(re.search(r"cord[eé]is|cordel|poesia|poemas", title, re.I))
    for part, start in enumerate(range(0, count, chunk), 1):
        end = min(start + chunk, count)
        output = cache / ("part-" + str(part).zfill(2) + ".epub")
        temp = output.with_suffix(".epub.part")
        files = [("style.css", "text/css", "")]
        linear = []
        nav = []
        first_image = None
        words = 0
        ocr_pages = 0
        native_pages = 0
        no_text = []
        page_checks = []
        parttitle = title + (
            " — Parte " + str(part) + "/" + str(parts) if parts > 1 else ""
        )
        note = (
            "Conversão pessoal de PDF. "
            + (
                "EPUB visual: páginas preservadas como imagens."
                if comic
                else "Texto extraído para leitura fluida, com acesso à imagem de cada página original. Fórmulas, tabelas e figuras devem ser consultadas nas páginas originais."
            )
            + (
                " Reconhecimento OCR automático; o texto pode conter erros."
                if scanned and not comic
                else ""
            )
        )
        with zipfile.ZipFile(
            temp, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=5
        ) as z:
            z.writestr(
                "mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED
            )
            z.writestr(
                "META-INF/container.xml",
                '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
            )
            z.writestr("OEBPS/style.css", CSS)
            for n in range(start, end):
                page = doc[n]
                number = n + 1
                name = "p" + str(number).zfill(5)
                raw, extension, mime = page_asset(doc, page)
                image = "images/" + name + "." + extension
                z.writestr(
                    "OEBPS/" + image,
                    raw,
                    compress_type=zipfile.ZIP_DEFLATED
                    if extension == "svg"
                    else zipfile.ZIP_STORED,
                )
                del raw
                files.append(
                    (image, mime, "cover-image" if first_image is None else "")
                )
                first_image = first_image or image
                group = (n - start) // 20
                chapter = "text/ch" + str(group + 1).zfill(3) + ".xhtml"
                visual = "pages/" + name + ".xhtml"
                if comic:
                    z.writestr(
                        "OEBPS/" + visual,
                        xhtml(
                            title,
                            '<main class="facsimile"><img src="../'
                            + image
                            + '" alt="Página '
                            + str(number)
                            + ' do PDF original"/></main>',
                            lang,
                        ),
                    )
                    files.append((visual, "application/xhtml+xml", ""))
                    linear.append(visual)
                    if (n - start) % 20 == 0:
                        nav.append(
                            (
                                visual,
                                "Páginas "
                                + str(number)
                                + "–"
                                + str(min(number + 19, end)),
                            )
                        )
                else:
                    text = page.get_text().strip()
                    tp = None
                    used_ocr = False
                    if (
                        (scanned or len(text) < 40)
                        and len(text) < 80
                        and (scanned or page.get_images())
                    ):
                        tp = page.get_textpage_ocr(
                            language=ocr_lang, dpi=200, full=True, tessdata=tools
                        )
                        used_ocr = True
                        ocr_pages += 1
                    blocks = page.get_text("blocks", textpage=tp, sort=False)
                    paragraphs = [
                        clean(b[4]).strip()
                        for b in blocks
                        if len(b) > 6 and b[6] == 0 and str(b[4]).strip()
                    ]
                    if not used_ocr and sum(len(p) for p in paragraphs) > 40:
                        native_pages += 1
                    if not paragraphs:
                        no_text.append(number)
                    source_norm = re.sub(r"\s+", " ", "".join(paragraphs)).strip()
                    body = []
                    for text in paragraphs:
                        text = (
                            text
                            if poetry
                            else re.sub(r"(?<=\w)-\s*\n\s*(?=\w)", "-", text).replace(
                                "\n", " "
                            )
                        )
                        body.append(
                            "<p"
                            + (' class="verse"' if poetry else "")
                            + ">"
                            + esc(text)
                            + "</p>"
                        )
                    content = (
                        '<section class="body-text" id="'
                        + name
                        + '">'
                        + "".join(body)
                        + "</section>"
                    )
                    parsed = "".join(ET.fromstring(content).itertext())
                    assert re.sub(r"[-\s]+", "", parsed) == re.sub(
                        r"[-\s]+", "", source_norm
                    ), "Text changed during XHTML generation"
                    page_checks.append(hashlib.sha256(source_norm.encode()).hexdigest())
                    words += len(parsed.split())
                    if (n - start) % 20 == 0:
                        chunk_body = []
                        nav.append(
                            (
                                chapter,
                                "Páginas "
                                + str(number)
                                + "–"
                                + str(min(number + 19, end)),
                            )
                        )
                    chunk_body.append(
                        '<div class="source" data-reader-skip="true"><a href="../'
                        + visual
                        + '">Ver página original '
                        + str(number)
                        + "</a></div>"
                        + content
                    )
                    visualbody = (
                        '<nav class="source" data-reader-skip="true"><a href="../'
                        + chapter
                        + "#"
                        + name
                        + '">Voltar ao texto · página '
                        + str(number)
                        + '</a></nav><main class="facsimile"><img src="../'
                        + image
                        + '" alt="Reprodução da página '
                        + str(number)
                        + ' do PDF original"/></main>'
                    )
                    z.writestr("OEBPS/" + visual, xhtml(title, visualbody, lang))
                    files.append((visual, "application/xhtml+xml", ""))
                    if (n - start) % 20 == 19 or n == end - 1:
                        z.writestr(
                            "OEBPS/" + chapter,
                            xhtml(parttitle, "".join(chunk_body), lang),
                        )
                        files.append((chapter, "application/xhtml+xml", ""))
                        linear.append(chapter)
                if number % 25 == 0:
                    write_json(
                        cache / "progress.json",
                        {
                            "status": "running",
                            "id": job["id"],
                            "page": number,
                            "sourcePages": count,
                            "part": part,
                            "totalParts": parts,
                            "updatedAt": stamp(),
                        },
                    )
            # The reading order lists text chapters first. Facsimiles are linked, non-linear resources.
            if not comic:
                files.sort(key=lambda item: 0 if item[0] in linear else 1)
            uid = (
                "urn:sha256:"
                + hashlib.sha256(
                    (job["sourceSha256"] + VERSION + str(part)).encode()
                ).hexdigest()
            )
            package_finish(
                z,
                parttitle,
                authors,
                lang,
                uid,
                files,
                linear,
                nav,
                job["path"] + "; SHA-256 " + job["sourceSha256"],
                note,
                first_image,
            )
        quality = validate_epub(temp)
        assert quality["originalPageImages"] == end - start
        if not comic:
            assert (
                quality["textPageSections"] == end - start
                and quality["wordCount"] >= words * 0.98
            )
        quality.update(
            {
                "conversionKind": "pdf-to-epub",
                "conversionVersion": VERSION,
                "layout": "image-pages" if comic else "text-and-original-pages",
                "originalPagesEmbedded": True,
                "sourcePages": count,
                "pageStart": start + 1,
                "pageEnd": end,
                "part": part,
                "totalParts": parts,
                "ocrPages": ocr_pages,
                "nativeTextPages": native_pages,
                "nonTextPages": no_text,
                "needsProofreading": ocr_pages > 0,
                "allPagesAccountedFor": True,
                "extractedTextDigest": hashlib.sha256(
                    "".join(page_checks).encode()
                ).hexdigest(),
                "warnings": [note],
            }
        )
        if technical:
            quality["technicalFiguresPreserved"] = True
        temp.replace(output)
        target = normalized_target(source, part, parts)
        relative = target.relative_to(root).as_posix()
        row = {
            "id": job["id"],
            "path": relative,
            "title": parttitle,
            "author": "; ".join(authors),
            "sha256": digest(output),
            "format": "EPUB",
            "sizeBytes": output.stat().st_size,
            "language": lang,
            "coverage": "part" if parts > 1 else job.get("coverage", "complete"),
            "sourceCoverage": job.get("coverage", "complete"),
            "edition": {
                "publisher": "Conversão pessoal do PDF",
                "year": str(datetime.now().year),
            },
            "editionMetadata": {
                "title": parttitle,
                "authors": authors,
                "language": lang,
                "publisher": "Conversão pessoal do PDF",
                "year": str(datetime.now().year),
            },
            "quality": quality,
            "derivedFrom": {
                "format": "PDF",
                "path": job["path"],
                "sha256": job["sourceSha256"],
                "pages": [start + 1, end],
                "method": "Tesseract OCR + PyMuPDF" if ocr_pages else "PyMuPDF",
            },
            "downloadedByUser": False,
            "importedAt": stamp(),
            "stagedFile": str(output),
        }
        for k in ["license", "licenseUrl"]:
            if job.get(k):
                row[k] = job[k]
        outputs.append(row)
        ocr_total += ocr_pages
    doc.close()
    assert digest(source) == job["sourceSha256"], "Original PDF changed"
    result = {
        "version": VERSION,
        "status": "complete",
        "id": job["id"],
        "source": job["path"],
        "sourceSha256": job["sourceSha256"],
        "sourcePages": count,
        "ocrPages": ocr_total,
        "outputs": outputs,
        "checkedAt": stamp(),
        "engine": "PyMuPDF " + pdf.VersionBind,
        "maxEdge": max_edge,
    }
    write_json(report_file, result)
    write_json(
        cache / "progress.json",
        {
            "status": "complete",
            "id": job["id"],
            "page": count,
            "sourcePages": count,
            "parts": len(outputs),
            "checkedAt": stamp(),
        },
    )
    return result


def make_plan(root, output):
    manifest = json.loads((root / "_catalogo/downloads.json").read_text())
    books = {
        b["id"]: b
        for b in json.loads((root / "_catalogo/biblioteca-unificada.json").read_text())[
            "books"
        ]
    }
    epubs = {
        r["id"]
        for r in manifest["items"]
        if r["path"].lower().endswith(".epub") and (root / r["path"]).is_file()
    }
    jobs = []
    for row in manifest["items"]:
        if not row["path"].lower().endswith(".pdf") or row["id"] in epubs:
            continue
        book = books[row["id"]]
        source = root / row["path"]
        metadata = row.get("editionMetadata")
        metadata = metadata if isinstance(metadata, dict) else {}
        authors = metadata.get("authors") or [
            s.strip() for s in (row.get("author") or book["author"]).split(";")
        ]
        jobs.append(
            {
                **row,
                "title": row.get("title") or book["title"],
                "author": row.get("author") or book["author"],
                "sourceSha256": digest(source),
                "volume": book["volume"],
                "authors": authors,
            }
        )
    write_json(output, {"version": VERSION, "createdAt": stamp(), "jobs": jobs})
    print(json.dumps({"pdfFiles": len(jobs), "books": len({j["id"] for j in jobs})}))


def publish_result(root, result):
    manifest_file = root / "_catalogo/downloads.json"
    manifest = json.loads(manifest_file.read_text())
    added = []
    for row in result["outputs"]:
        source = pathlib.Path(row["stagedFile"])
        assert digest(source) == row["sha256"]
        target = root / row["path"]
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.exists():
            assert digest(target) == row["sha256"], "Refusing to overwrite " + str(
                target
            )
        else:
            os.link(source, target)
        found = next((r for r in manifest["items"] if r["path"] == row["path"]), None)
        if found:
            assert found["sha256"] == row["sha256"]
        else:
            manifest["items"].append(
                {k: v for k, v in row.items() if k != "stagedFile"}
            )
            added.append(row["path"])
    manifest["updatedAt"] = stamp()
    write_json(manifest_file, manifest)
    return added


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--root", type=pathlib.Path, default=pathlib.Path(__file__).resolve().parents[2]
    )
    parser.add_argument("--make-plan", type=pathlib.Path)
    parser.add_argument("--plan", type=pathlib.Path)
    parser.add_argument("--workers", type=int, default=5)
    parser.add_argument(
        "--tessdata",
        type=pathlib.Path,
        default=pathlib.Path(__file__).resolve().parents[1] / ".tools/tessdata",
    )
    args = parser.parse_args()
    root = args.root.resolve()
    if args.make_plan:
        return make_plan(root, args.make_plan)
    if not args.plan:
        parser.error("--plan or --make-plan required")
    plan = json.loads(args.plan.read_text())
    assert plan["version"] == VERSION
    report = {"version": VERSION, "startedAt": stamp(), "completed": [], "failed": []}
    report_file = root / "_catalogo/conversoes/pdf-epub/batch-report.json"
    backup = root / "_catalogo/backups/downloads-before-pdf-epub.json"
    backup.parent.mkdir(parents=True, exist_ok=True)
    if not backup.exists():
        backup.write_bytes((root / "_catalogo/downloads.json").read_bytes())
    with concurrent.futures.ProcessPoolExecutor(
        max_workers=max(1, min(args.workers, 6))
    ) as pool:
        pending = {
            pool.submit(convert_one, j, str(root), str(args.tessdata.resolve())): j
            for j in plan["jobs"]
        }
        for future in concurrent.futures.as_completed(pending):
            j = pending[future]
            try:
                result = future.result()
                added = publish_result(root, result)
                report["completed"].append(
                    {k: v for k, v in result.items() if k != "outputs"}
                    | {
                        "files": [r["path"] for r in result["outputs"]],
                        "bytes": sum(r["sizeBytes"] for r in result["outputs"]),
                    }
                )
                print(
                    "CONVERTED",
                    len(report["completed"]),
                    len(plan["jobs"]),
                    j["id"],
                    result["sourcePages"],
                    "pages",
                    len(result["outputs"]),
                    "EPUBs",
                    "OCR",
                    result["ocrPages"],
                    flush=True,
                )
            except Exception as error:
                report["failed"].append(
                    {"id": j["id"], "source": j["path"], "error": str(error)}
                )
                print("FAILED", j["id"], repr(error), flush=True)
            report["updatedAt"] = stamp()
            write_json(report_file, report)
    report["finishedAt"] = stamp()
    write_json(report_file, report)
    print(
        json.dumps(
            {
                "completed": len(report["completed"]),
                "failed": len(report["failed"]),
                "epubs": sum(len(r["files"]) for r in report["completed"]),
            }
        )
    )
    if report["failed"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
