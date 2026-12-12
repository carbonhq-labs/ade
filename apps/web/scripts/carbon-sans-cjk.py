"""Build Carbon Sans JP, SC and TC from Noto Sans CJK, for the site, docs and app.

Geist, which Carbon Sans comes from, has no Chinese or Japanese. These three
companion families carry them, one per language because Han unification gives
Japanese and Chinese the same code points with different shapes.

Each family is cut into Google Fonts' frequency slices, so a page of Japanese
fetches a few hundred kilobytes rather than ten megabytes.

Run from apps/web:
  uv run --with 'fonttools[woff]' --no-project python scripts/carbon-sans-cjk.py
"""

import re
import shutil
import unicodedata
import urllib.request
import zipfile
from concurrent.futures import ProcessPoolExecutor
from io import BytesIO
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

WEB = Path(__file__).resolve().parent.parent
REPO = WEB.parents[1]
CACHE = Path("/tmp/carbon-sans-cjk-sources")
RAW = "https://raw.githubusercontent.com"

LANGS = {
    "JP": "japanese_default",
    "SC": "simplified-chinese_default",
    "TC": "traditional-chinese_default",
}

# Leftovers Google's slicing does not place are cut this many to a file, which
# keeps each about the size of one of Google's own slices.
REST_SLICE = 250

WEB_OUT = WEB / "public/fonts/carbon-sans-cjk"
DESKTOP_OUT = REPO / "apps/desktop/src/assets/fonts/cjk"
CARBON_SANS = WEB / "public/fonts/carbon-sans-variable/CarbonSansVariable.ttf"
DOWNLOAD = WEB / "public/fonts/carbon-sans-variable/CarbonSansCJK.zip"
# Fixed, like CarbonSansVariable.zip's, so a rebuild of the same fonts is byte-identical.
ZIP_DATE = (2026, 12, 3, 0, 0, 0)

LANG_RULES = """
/* Tagged text takes its own language's shapes. Untagged text follows the
   order each surface sets on :root from the reader's languages. */
:lang(ja) {
  --carbon-sans-cjk: "Carbon Sans JP", "Carbon Sans SC", "Carbon Sans TC";
}
:lang(zh) {
  --carbon-sans-cjk: "Carbon Sans SC", "Carbon Sans TC", "Carbon Sans JP";
}
:lang(zh-Hant), :lang(zh-TW), :lang(zh-HK), :lang(zh-MO) {
  --carbon-sans-cjk: "Carbon Sans TC", "Carbon Sans SC", "Carbon Sans JP";
}
"""


def fetch(url: str, path: Path) -> Path:
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        print(f"fetching {url}")
        with urllib.request.urlopen(url) as response:
            path.write_bytes(response.read())
    return path


def sources(lang: str) -> tuple[Path, Path]:
    font = fetch(
        f"{RAW}/google/fonts/main/ofl/notosans{lang.lower()}/NotoSans{lang}%5Bwght%5D.ttf",
        CACHE / f"NotoSans{lang}.ttf",
    )
    slices = fetch(
        f"{RAW}/googlefonts/nam-files/main/slices/{LANGS[lang]}.txt",
        CACHE / f"{LANGS[lang]}.txt",
    )
    return font, slices


def read_slices(path: Path) -> list[list[int]]:
    """Google lists the rarest slice first, so the common ones end up last in
    the CSS, where a browser looks first."""
    slices, current = [], None
    for line in path.read_text().splitlines():
        if line.startswith("subsets {"):
            current = []
        elif line.startswith("}") and current is not None:
            slices.append(current)
            current = None
        elif current is not None and (m := re.match(r"\s*codepoints:\s*(\d+)", line)):
            current.append(int(m.group(1)))
    return slices


def renamed(source: Path, lang: str) -> bytes:
    """The OFL reserves "Source" and Noto is Google's name, so the derivative
    carries Carbon's. The copyright line stays, as the licence requires."""
    # Keeping head.modified makes a rebuild of the same sources byte-identical.
    font = TTFont(source, recalcTimestamp=False)
    name = font["name"]
    name.removeNames(nameID=7)
    for record in name.names:
        text = record.toUnicode()
        text = text.replace(f"Noto Sans {lang}", f"Carbon Sans {lang}")
        text = text.replace(f"NotoSans{lang}", f"CarbonSans{lang}")
        if record.nameID == 3:
            text = f"Carbon;CarbonSans{lang}-Thin"
        record.string = text
    out = BytesIO()
    font.save(out)
    return out.getvalue()


def cut(job: tuple[bytes, list[int], Path]) -> int:
    data, codepoints, path = job
    font = TTFont(BytesIO(data), recalcTimestamp=False)
    options = subset.Options()
    options.layout_features = ["*"]
    options.name_IDs = ["*"]
    options.name_languages = ["*"]
    options.hinting = False
    options.notdef_outline = True
    options.flavor = "woff2"
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=codepoints)
    subsetter.subset(font)
    path.parent.mkdir(parents=True, exist_ok=True)
    font.save(path)
    return path.stat().st_size


def unicode_range(codepoints: list[int]) -> str:
    runs: list[list[int]] = []
    for cp in sorted(codepoints):
        if runs and cp == runs[-1][1] + 1:
            runs[-1][1] = cp
        else:
            runs.append([cp, cp])
    return ", ".join(f"U+{a:X}" if a == b else f"U+{a:X}-{b:X}" for a, b in runs)


def face(lang: str, index: int, codepoints: list[int]) -> str:
    return (
        "@font-face {\n"
        f'  font-family: "Carbon Sans {lang}";\n'
        f'  src: url("./{lang.lower()}/{index}.woff2") format("woff2");\n'
        "  font-weight: 100 900;\n"
        "  font-style: normal;\n"
        "  font-display: swap;\n"
        f"  unicode-range: {unicode_range(codepoints)};\n"
        "}\n"
    )


def build(lang: str, pool: ProcessPoolExecutor, archive: zipfile.ZipFile) -> list[str]:
    source, slice_file = sources(lang)
    data = renamed(source, lang)
    entry = zipfile.ZipInfo(f"CarbonSansCJK/CarbonSans{lang}Variable.ttf", ZIP_DATE)
    archive.writestr(entry, data, zipfile.ZIP_DEFLATED, 9)
    # The slices leave out whatever Carbon Sans draws, so the CJK families
    # can sit anywhere in a stack without taking its Latin over. The docs need
    # that: their stack ends in system-ui, which in Safari draws CJK itself.
    latin = set(TTFont(CARBON_SANS).getBestCmap())
    cmap = set(TTFont(BytesIO(data)).getBestCmap()) - latin

    slices = [[cp for cp in s if cp in cmap] for s in read_slices(slice_file)]
    slices = [s for s in slices if s]
    # Google's slicing leaves out its Latin subset and SC's and TC's rarest
    # ideographs, about half of SC. Those are listed first, so a browser
    # reaches them last.
    sliced = {cp for s in slices for cp in s}
    rest = sorted(cmap - sliced)
    slices[:0] = [rest[i : i + REST_SLICE] for i in range(0, len(rest), REST_SLICE)]

    folder = WEB_OUT / lang.lower()
    shutil.rmtree(folder, ignore_errors=True)
    jobs = [(data, s, folder / f"{i}.woff2") for i, s in enumerate(slices)]
    sizes = list(pool.map(cut, jobs))
    cjk = sum(
        unicodedata.name(chr(cp), "").startswith(("CJK UNIFIED", "CJK COMPATIBILITY IDEOGRAPH", "HIRAGANA", "KATAKANA"))
        for cp in cmap
    )
    print(
        f"Carbon Sans {lang}: {len(cmap)} characters ({cjk} ideographs and kana), {len(slices)} slices, "
        f"{sum(sizes) / 1e6:.1f} MB, largest {max(sizes) / 1e3:.0f} KB"
    )
    return [face(lang, i, s) for i, s in enumerate(slices)]


def main() -> None:
    CACHE.mkdir(parents=True, exist_ok=True)
    css = [
        "/* Generated by apps/web/scripts/carbon-sans-cjk.py. Do not edit. */\n\n"
        "/* Carbon Sans JP, SC and TC: Noto Sans CJK, renamed and cut into\n"
        "   Google Fonts' slices. A page fetches only the slices its text uses. */\n\n"
    ]
    licence = fetch(f"{RAW}/google/fonts/main/ofl/notosansjp/OFL.txt", CACHE / "OFL.txt")
    # Whole TTFs for installing on a computer, which has no use for slices.
    with zipfile.ZipFile(DOWNLOAD, "w") as archive, ProcessPoolExecutor() as pool:
        for lang in LANGS:
            css += build(lang, pool, archive)
        archive.writestr(zipfile.ZipInfo("CarbonSansCJK/OFL.txt", ZIP_DATE), licence.read_bytes())
    css.append(LANG_RULES)

    (WEB_OUT / "carbon-sans-cjk.css").write_text("".join(css))
    shutil.copy(licence, WEB_OUT / "OFL.txt")

    # The app bundles its own copy: it must draw CJK offline. load.js is how
    # the site and docs fetch the stylesheet, which the app imports instead.
    shutil.rmtree(DESKTOP_OUT, ignore_errors=True)
    shutil.copytree(WEB_OUT, DESKTOP_OUT, ignore=shutil.ignore_patterns("load.js"))


if __name__ == "__main__":
    main()
