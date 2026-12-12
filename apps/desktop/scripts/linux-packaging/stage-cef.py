"""Bundle Chromium from the SDK downloaded for this target."""
import json
import os
from pathlib import Path
import platform
import shutil
import sys
import tarfile

root = Path(__file__).resolve().parents[4]
target = sys.argv[1]
release = root / 'apps/desktop/src-tauri/target' / ('debug' if target == 'debug' else Path(target) / 'release')
sdk = Path(os.environ['CEF_PATH'])
arch = platform.machine() if target == 'debug' else target.split('-')[0]
metadata = list(sdk.rglob(f'cef_linux_{arch}/archive.json'))
if (sdk / 'archive.json').is_file():
    metadata.append(sdk / 'archive.json')
if len(metadata) != 1:
    raise RuntimeError(f'expected one {arch} CEF SDK under {sdk}, found {metadata}')
runtime = metadata[0].parent
archive = json.loads(metadata[0].read_text())['name']
archives = list(sdk.rglob(archive))
if len(archives) != 1:
    raise RuntimeError(f'expected one matching CEF archive under {sdk}')

# download-cef flattens Release and Resources, but discards the license.
license_file = release / 'LICENSE.txt'
with tarfile.open(archives[0], mode='r|bz2') as source:
    for member in source:
        if member.name == archive.removesuffix('.tar.bz2') + '/LICENSE.txt' and member.isfile():
            license_file.write_bytes(source.extractfile(member).read())
            break
    else:
        raise RuntimeError('missing license in CEF archive')

# linuxdeploy resolves libcef from the executable's $ORIGIN before reading bundle files.
if not (release / 'libcef.so').is_file():
    shutil.copy2(runtime / 'libcef.so', release / 'libcef.so')
names = ['CREDITS.html', 'libcef.so', 'resources.pak', 'icudtl.dat',
         'chrome_100_percent.pak', 'chrome_200_percent.pak', 'v8_context_snapshot.bin']
for optional in ('libEGL.so', 'libGLESv2.so', 'libvk_swiftshader.so', 'libvulkan.so.1',
                 'vk_swiftshader_icd.json', 'snapshot_blob.bin'):
    if (runtime / optional).is_file():
        names.append(optional)
if not any((runtime / 'locales').glob('*.pak')):
    raise RuntimeError('CEF locales missing')
paths = {name: runtime / name for name in names}
# Tauri passes this config through the environment. Listing every locale can exceed Linux's argument limit.
paths['locales'] = runtime / 'locales'
paths['LICENSE.txt'] = license_file
paths['carbon-helper'] = release / 'carbon-helper'
files = {'/usr/lib/carbon/cef/' + name: str(path.resolve(strict=True)) for name, path in paths.items()}
config = {'bundle': {'linux': {kind: {'files': files} for kind in ('appimage', 'deb', 'rpm')}}}
(release / 'cef-package.conf.json').write_text(json.dumps(config, indent=2) + '\n')
