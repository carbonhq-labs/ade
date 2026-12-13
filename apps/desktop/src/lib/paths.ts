export const REMOTE_SCHEME = "carbon://";
export const WINDOWS_REMOTE_SCHEME = "carbon-windows://";

/// Read the owning machine's path syntax, independent of the UI's platform.
export function isWindowsPath(path: string): boolean {
  return /^[a-z]:[\\/]/i.test(path) || path.startsWith("\\\\");
}

/// `path` without Windows' `\\?\` verbatim prefix, which older servers report
/// from `canonicalize`: `\\?\C:\x` reads `C:\x`, `\\?\UNC\host\share` reads `\\host\share`.
export function stripVerbatim(path: string): string {
  if (/^\\\\\?\\UNC\\/i.test(path)) return "\\\\" + path.slice(8);
  if (/^\\\\\?\\[a-z]:/i.test(path)) return path.slice(4);
  return path;
}

/// One key per folder whichever way its server spells it, for matching paths the
/// app saved before that server stopped sending `\\?\`.
export function pathKey(path: string): string {
  const { server, path: own } = splitMachinePath(path);
  return `${server}\0${stripVerbatim(own)}`;
}

export function isAbsolutePath(path: string): boolean {
  return path.startsWith("/") || isWindowsPath(path);
}

/// Decodes the Windows-only branch of a qualified key without interpreting POSIX percent names.
export function decodeWindowsPath(path: string): string | null {
  if (!/^(?:[a-z]%3a(?:%5c|%2f)|%5c%5c)/i.test(path)) return null;
  const slash = path.indexOf("/");
  const encoded = slash < 0 ? path : path.slice(0, slash);
  try { return decodeURIComponent(encoded) + (slash < 0 ? "" : path.slice(slash)); } catch { return null; }
}

export function isRemotePath(path: string): boolean {
  return path.startsWith(REMOTE_SCHEME) || path.startsWith(WINDOWS_REMOTE_SCHEME);
}

/// Keeps encoded Windows keys distinct from literal percent names on POSIX machines.
export function splitMachinePath(path: string): { server: string; path: string } {
  if (isRemotePath(path)) {
    const windows = path.startsWith(WINDOWS_REMOTE_SCHEME);
    const scheme = windows ? WINDOWS_REMOTE_SCHEME : REMOTE_SCHEME;
    const slash = path.indexOf("/", scheme.length);
    if (slash < 0) return { server: path.slice(scheme.length), path: "/" };
    return {
      server: path.slice(scheme.length, slash),
      path: windows ? decodeWindowsPath(path.slice(slash + 1)) ?? path.slice(slash) : path.slice(slash),
    };
  }
  return { server: "local", path };
}

/// A UI-relative path on the same machine, or null outside the folder.
export function relativePath(path: string, folder: string): string | null {
  const child = splitMachinePath(path), parent = splitMachinePath(folder);
  if (child.server !== parent.server) return null;
  const windows = isWindowsPath(parent.path);
  // A server that stopped sending `\\?\` still has chats logged with it.
  const normalize = (value: string) => windows ? stripVerbatim(value).replaceAll("\\", "/") : value;
  const actual = normalize(child.path), base = normalize(parent.path).replace(/\/+$/, "");
  const compare = (value: string) => windows ? value.toLowerCase() : value;
  if (compare(actual) === compare(base)) return "";
  return compare(actual).startsWith(`${compare(base)}/`) ? actual.slice(base.length).replace(/^\/+/, "") : null;
}

export function pathBasename(path: string): string {
  path = splitMachinePath(path).path;
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts.at(-1) || path;
}
