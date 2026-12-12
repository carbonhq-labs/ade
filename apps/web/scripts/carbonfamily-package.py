import gzip
import io
import json
import tarfile
from pathlib import Path

FONT = Path(__file__).resolve().parents[1] / "public/fonts/carbon-sans-variable"
NAME = "carbonfamily"
VERSION = "1.0.0"
WEB_FONT = "CarbonSansVariable.woff2"

manifest = {
    "name": NAME,
    "version": VERSION,
    "description": "Carbon Sans Variable, an open-source typeface by Carbon.",
    "license": "OFL-1.1",
    "homepage": "https://carbonhq.sh/font",
    "style": "./style.css",
    "exports": {"./style.css": "./style.css", f"./{WEB_FONT}": f"./{WEB_FONT}"},
}
stylesheet = f'''@font-face {{
  font-family: "Carbon Sans Variable";
  src: url("./{WEB_FONT}") format("woff2");
  font-weight: 100 900;
  font-style: normal;
  font-display: swap;
}}
'''
files = {
    "package.json": (json.dumps(manifest, indent=2) + "\n").encode(),
    "style.css": stylesheet.encode(),
    WEB_FONT: (FONT / WEB_FONT).read_bytes(),
    "OFL.txt": (FONT / "OFL.txt").read_bytes(),
}

with (FONT / f"{NAME}-{VERSION}.tgz").open("wb") as file:
    with gzip.GzipFile(filename="", fileobj=file, mode="wb", mtime=0) as compressed:
        with tarfile.open(fileobj=compressed, mode="w") as archive:
            for name, contents in files.items():
                entry = tarfile.TarInfo(f"package/{name}")
                entry.size = len(contents)
                archive.addfile(entry, io.BytesIO(contents))
