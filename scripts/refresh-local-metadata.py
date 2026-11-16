"""Merge metadata from newly added files without rebuilding curated references."""

import argparse, pathlib, json, zipfile, xml.etree.ElementTree as E, re
from datetime import datetime, timezone
from pypdf import PdfReader


def write(path, value):
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n")
    tmp.replace(path)


def isbn(value):
    s = re.sub(r"[^0-9Xx]", "", value).upper()
    if (
        len(s) == 13
        and s.startswith(("978", "979"))
        and sum(int(v) * (1 if i % 2 == 0 else 3) for i, v in enumerate(s)) % 10 == 0
    ):
        return s
    if (
        len(s) == 10
        and sum((10 if v == "X" else int(v)) * (10 - i) for i, v in enumerate(s)) % 11
        == 0
    ):
        return s
    return None


def main():
    p = argparse.ArgumentParser()
    p.add_argument(
        "--root", type=pathlib.Path, default=pathlib.Path(__file__).resolve().parents[2]
    )
    p.add_argument("--since-manifest", type=pathlib.Path, required=True)
    args = p.parse_args()
    root = args.root.resolve()
    app = root / "catalogo-web"
    manifest = json.loads((root / "_catalogo/downloads.json").read_text())["items"]
    before = {
        r["path"]: r.get("sha256")
        for r in json.loads(args.since_manifest.read_text())["items"]
    }
    changed = {r["id"] for r in manifest if before.get(r["path"]) != r.get("sha256")}
    books = {
        b["id"]: b
        for b in json.loads((root / "_catalogo/biblioteca-unificada.json").read_text())[
            "books"
        ]
    }
    index = json.loads((app / "data/metadata.json").read_text())
    localfile = app / "data/metadata-local-files.json"
    local = json.loads(localfile.read_text())
    stamp = datetime.now(timezone.utc).isoformat()
    local = [r for r in local if r["bookId"] not in changed]
    positions = {}
    for r in manifest:
        id = r["id"]
        position = positions.get(id, 0)
        positions[id] = position + 1
        if id not in changed:
            continue
        file = root / r["path"]
        fmt = file.suffix[1:].upper()
        url = "/api/files/" + id + "?index=" + str(position)
        fields = {}
        version = None
        pagecount = None
        creators = []
        contributors = []
        if fmt == "EPUB":
            with zipfile.ZipFile(file) as z:
                opf = (
                    E.fromstring(z.read("META-INF/container.xml"))
                    .find(".//{*}rootfile")
                    .get("full-path")
                )
                doc = E.fromstring(z.read(opf))
                meta = doc.find("{*}metadata")
                fields = {
                    k: [e.text or "" for e in meta.findall("{*}" + k)]
                    for k in [
                        "title",
                        "creator",
                        "contributor",
                        "publisher",
                        "language",
                        "date",
                        "identifier",
                        "subject",
                        "rights",
                    ]
                }
                version = doc.get("version")
                for el in meta:
                    if not el.tag.endswith(("creator", "contributor")) or not el.text:
                        continue
                    role = el.get("{http://www.idpf.org/2007/opf}role") or next(
                        (
                            e.text
                            for e in meta
                            if el.get("id")
                            and e.get("refines") == "#" + el.get("id")
                            and e.get("property") == "role"
                        ),
                        None,
                    )
                    if role:
                        contributors.append({"name": el.text, "role": role})
        elif fmt == "PDF":
            d = PdfReader(file)
            m = d.metadata or {}
            edition = r.get("editionMetadata")
            edition = edition if isinstance(edition, dict) else {}
            fields = {
                "title": [str(m.get("/Title") or r.get("title") or books[id]["title"])],
                "creator": str(
                    m.get("/Author") or r.get("author") or books[id]["author"]
                ).split("; "),
                "publisher": [edition.get("publisher") or ""],
                "language": [r.get("language") or ""],
                "date": [str(edition.get("year") or "")],
                "identifier": [edition.get("isbn") or ""],
                "subject": [],
                "rights": [],
            }
            pagecount = len(d.pages)
        else:
            continue
        sourceid = "file-" + r["sha256"][:20]
        source = {
            "id": sourceid,
            "url": url,
            "label": "Arquivo " + fmt + " no acervo",
            "kind": "local-file",
            "checkedAt": stamp,
            "fields": [k for k, v in fields.items() if any(v)],
            "matchMethod": "SHA-256 e créditos do arquivo local",
        }
        existing = (
            index.get(id)
            or books[id].get("metadata")
            or {
                "recordType": "book",
                "work": {
                    "title": books[id]["title"],
                    "authors": [s.strip() for s in books[id]["author"].split(";")],
                    "subjects": books[id].get("category", "").split(";"),
                },
                "editions": [],
                "sources": [],
                "gaps": [],
                "identityNotes": [],
            }
        )
        existing["checkedAt"] = stamp
        existing["editions"] = [
            e for e in existing.get("editions", []) if e.get("fileHash") != r["sha256"]
        ]
        existing["sources"] = [
            s for s in existing.get("sources", []) if s.get("id") != sourceid
        ]
        existing["sources"].append(source)
        e = {
            "scope": "local",
            "title": next(iter(fields.get("title", [])), r.get("title")),
            "authors": fields.get("creator") or [books[id]["author"]],
            "format": fmt,
            "languages": list(
                dict.fromkeys([r.get("language") or "pt"] + fields.get("language", []))
            ),
            "sourceIds": [sourceid],
            "fileHash": r["sha256"],
            "filePath": r["path"],
        }
        if fields.get("publisher") and fields["publisher"][0]:
            e["publisher"] = fields["publisher"][0]
        if fields.get("date") and fields["date"][0]:
            e["publicationDate"] = fields["date"][0]
        if pagecount:
            e["pageCount"] = pagecount
        valid = list(
            dict.fromkeys(v for x in fields.get("identifier", []) if (v := isbn(x)))
        )
        if valid:
            e["isbn13"] = [v for v in valid if len(v) == 13]
            e["isbn10"] = [v for v in valid if len(v) == 10]
        for role, key in [("trl", "translators"), ("ill", "illustrators")]:
            names = [x["name"] for x in contributors if x["role"] == role]
            if names:
                e[key] = names
        q = r.get("quality") or {}
        if q.get("conversionKind") == "pdf-to-epub":
            e["editionName"] = (
                "Conversão pessoal do PDF — "
                + (
                    "páginas visuais"
                    if q.get("layout") == "image-pages"
                    else "texto e páginas originais"
                )
                + (
                    " — parte " + str(q["part"]) + "/" + str(q["totalParts"])
                    if q.get("totalParts", 1) > 1
                    else ""
                )
            )
        if q.get("conversionKind") == "zip-ocr-transcription":
            e["editionName"] = "Transcrição OCR parcial, sem imagens"
        existing["editions"].append(e)
        index[id] = existing
        local.append(
            {
                "bookId": id,
                "fileHash": r["sha256"],
                "filePath": r["path"],
                "sourceUrl": url,
                "format": fmt,
                "language": r.get("language"),
                "edition": r.get("edition"),
                "metadata": fields,
                "contributors": contributors,
                "epubVersion": version,
                "pageCount": pagecount,
                "isbnCandidates": valid,
            }
        )
    write(app / "data/metadata.json", index)
    write(localfile, local)
    print(
        json.dumps(
            {
                "updatedBooks": len(changed),
                "localFiles": len(local),
                "newManifestFiles": sum(
                    before.get(r["path"]) != r.get("sha256") for r in manifest
                ),
            }
        )
    )


if __name__ == "__main__":
    main()
