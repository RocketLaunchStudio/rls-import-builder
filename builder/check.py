#!/usr/bin/env python3
"""Checks a built Storybook before it may be hosted in the Lab, and lists its items. Nothing here runs the library.

  python3 -I check.py <built.tar> <out folder>

Writes <out>/sb/ (the files the Lab may host), <out>/items.json (one item per component, its stories as states) and
<out>/report.json (what was dropped and why, sizes, each file's SHA-256). Fails on a link, a path leaving the folder,
a file over 95 MB or a whole build over 400 MB. Drops, and names, files the Lab will not serve: a type it does not
know, a hidden file, or a path its content route refuses (functions/_lib/lab.mjs contentKey: at most 8 segments under
the collection, of which the shelf folder and `sb` take 2).

Environment: SOURCE (owner/name), REF (the tag), SHELF (the shelf name).
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import sys
import tarfile
from pathlib import Path, PurePosixPath

SEGMENT_RE = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9._@+-]{0,159}$")
MAX_SEGMENTS = 6
MAX_FILE = 95_000_000
MAX_TOTAL = 400_000_000
TYPES = {"html", "htm", "css", "js", "mjs", "json", "txt", "md", "svg", "png", "jpg", "jpeg", "webp", "gif", "avif",
         "ico", "mp4", "webm", "mp3", "m4a", "wav", "vtt", "woff", "woff2", "ttf", "otf", "wasm"}
SHELF_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,40}$")

# Loaded first in iframe.html: the sandbox's opaque origin makes storage and cookies throw, which stops libraries that
# touch them at start. In memory only; nothing is kept across reloads (spike W1).
SHIM = """<script>(function(){function mem(){var d={};return{getItem:function(k){return Object.prototype.hasOwnProperty.call(d,k)?d[k]:null},setItem:function(k,v){d[k]=String(v)},removeItem:function(k){delete d[k]},clear:function(){d={}},key:function(i){return Object.keys(d)[i]||null},get length(){return Object.keys(d).length}}}
["localStorage","sessionStorage"].forEach(function(n){try{window[n].getItem("x")}catch(e){try{Object.defineProperty(window,n,{value:mem(),configurable:true})}catch(_){}}});
try{document.cookie}catch(e){try{var c="";Object.defineProperty(document,"cookie",{get:function(){return c},set:function(){},configurable:true})}catch(_){}}})();</script>"""


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:80] or "item"


def items_from_index(index: dict, shelf: str) -> list[dict]:
    """One item per component title, its stories as states, in the order Storybook lists them."""
    entries = index.get("entries") or index.get("stories") or {}
    by_title: dict[str, list[dict]] = {}
    for e in entries.values():
        if e.get("type", "story") != "story":
            continue
        by_title.setdefault(e["title"], []).append(e)
    last = {t: t.split("/")[-1].strip() for t in by_title}
    counts: dict[str, int] = {}
    for t in by_title:
        counts[slug(last[t])] = counts.get(slug(last[t]), 0) + 1
    out, seen = [], set()
    for title, stories in by_title.items():
        s = slug(last[title]) if counts[slug(last[title])] == 1 else slug(title)
        while s in seen:
            s += "-2"
        seen.add(s)
        out.append({
            "id": f"{shelf}--{s}", "title": last[title], "group": " / ".join(p.strip() for p in title.split("/")[:-1]),
            "entry": stories[0].get("importPath", ""),
            "states": [{"id": st["id"], "name": st.get("name") or st["id"],
                        "src": f"sb/iframe.html?id={st['id']}&viewMode=story"} for st in stories],
        })
    return out


def main(tar_path: str, out_dir: str) -> int:
    shelf, source, ref = os.environ["SHELF"], os.environ["SOURCE"], os.environ["REF"]
    if not SHELF_RE.match(shelf):
        raise SystemExit("bad shelf")
    out = Path(out_dir)
    sb = out / "sb"
    sb.mkdir(parents=True)
    dropped, files, total = [], {}, 0
    with tarfile.open(tar_path) as tar:
        for m in tar.getmembers():
            name = m.name.removeprefix("./")
            if m.isdir() or not name:
                continue
            if not m.isfile():
                raise SystemExit(f"refused: {name} is a link or device, not a plain file")
            p = PurePosixPath(name)
            if p.is_absolute() or ".." in p.parts:
                raise SystemExit(f"refused: {name} leaves the folder")
            if m.size > MAX_FILE:
                raise SystemExit(f"refused: {name} is {m.size} bytes, over the Lab's {MAX_FILE}")
            ext = p.suffix.lower().lstrip(".")
            why = ("a hidden file" if any(s.startswith(".") for s in p.parts) else
                   f"more than {MAX_SEGMENTS} folders deep" if len(p.parts) > MAX_SEGMENTS else
                   "a name the Lab's content route refuses" if not all(SEGMENT_RE.match(s) for s in p.parts) else
                   f"a type the Lab does not serve (.{ext})" if ext not in TYPES else "")
            if why:
                dropped.append({"path": name, "why": why, "bytes": m.size})
                continue
            total += m.size
            if total > MAX_TOTAL:
                raise SystemExit(f"refused: the build is over {MAX_TOTAL} bytes")
            fh = tar.extractfile(m)
            if fh is None:
                raise SystemExit(f"refused: {name} cannot be read")
            data = fh.read()
            if name == "iframe.html":
                text = data.decode("utf-8")
                at = re.search(r"<head[^>]*>", text, re.I)
                if not at:
                    raise SystemExit("refused: iframe.html has no <head>")
                data = (text[:at.end()] + SHIM + text[at.end():]).encode("utf-8")
            dest = sb.joinpath(*p.parts)
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(data)
            files[f"sb/{name}"] = {"sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)}
    if "sb/iframe.html" not in files:
        raise SystemExit("refused: no iframe.html")
    index_name = "sb/index.json" if "sb/index.json" in files else "sb/stories.json"
    if index_name not in files:
        raise SystemExit("refused: no index.json or stories.json")
    index = json.loads((out / index_name).read_text())
    items = items_from_index(index, shelf)
    (out / "items.json").write_text(json.dumps({"schema": "import-items v1", "shelf": shelf, "source": source, "ref": ref,
                                                "storybook": index.get("v"), "items": items}, indent=1))
    report = {"schema": "import-check v1", "shelf": shelf, "source": source, "ref": ref, "files": files,
              "kept": len(files), "bytes": sum(f["bytes"] for f in files.values()), "dropped": dropped,
              "items": len(items), "states": sum(len(i["states"]) for i in items)}
    (out / "report.json").write_text(json.dumps(report, indent=1))
    print(f"check: {len(files)} files kept ({report['bytes']:,} bytes), {len(dropped)} dropped, "
          f"{len(items)} items with {report['states']} states")
    for d in dropped[:30]:
        print(f"  dropped {d['path']}: {d['why']}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1], sys.argv[2]))
