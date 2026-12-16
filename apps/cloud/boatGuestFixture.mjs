import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function guestPath(dir, arch = "x86_64") {
  if (process.platform === "linux" && process.arch === "x64" && arch === "x86_64") return process.env.PATH;
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "uname"), `#!/bin/sh
case "$1" in
  -m) echo "${arch}" ;;
  -s) echo Linux ;;
  *) exit 1 ;;
esac`, { mode: 0o700 });
  if (process.platform === "darwin") {
    writeFileSync(join(bin, "mv"), `#!/bin/sh
case "$1" in
  -T|-fT) shift; exec python3 -I -c 'import os,sys; os.replace(*sys.argv[1:])' "$@" ;;
  *) exec /bin/mv "$@" ;;
esac`, { mode: 0o700 });
  }
  return bin + ":" + process.env.PATH;
}
