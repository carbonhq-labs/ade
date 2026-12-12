import assert from "node:assert/strict";
import { test } from "node:test";
import { linuxDownloads } from "../src/lib/linux-download.ts";

const version = "1.2.3";
const url = `https://github.com/matthieu-pm/carbonhq/releases/download/v${version}/Carbon_${version}_x86_64.AppImage`;
const entry = { url, signature: "signed-by-release" };
function fixture({ platforms = { "linux-x86_64-appimage": entry }, assets, signature = entry.signature, status = 200, prerelease = false, releaseVersion = version } = {}) {
  const published = (name, url) => ({ name, browser_download_url: url, size: 100, state: "uploaded" });
  return async address => {
    if (address.endsWith("stable.json")) return Response.json({ version, platforms });
    if (address.includes("api.github.com")) return Response.json({ tag_name: `v${releaseVersion}`, prerelease, assets: assets ?? [published(`Carbon_${version}_x86_64.AppImage`, url), published(`Carbon_${version}_x86_64.AppImage.sig`, `${url}.sig`)] });
    assert.equal(address, `${url}.sig`);
    return new Response(signature, { status });
  };
}

test("offers the manifest-selected published AppImage with its matching signature", async () => {
  assert.deepEqual(await linuxDownloads(fixture()), { x86_64: { appimage: url } });
});
test("hides downloads when Linux is absent, assets are missing or signature differs", async () => {
  for (const options of [{ platforms: {} }, { assets: [] }, { signature: "wrong" }, { status: 404 }, { prerelease: true }, { releaseVersion: "1.2.2" }]) {
    assert.deepEqual(await linuxDownloads(fixture(options)), {});
  }
});
test("rejects external URLs, another release and architecture mismatches", async () => {
  for (const changed of [url.replace("github.com", "example.com"), url.replaceAll(version, "1.2.2"), url.replace("x86_64", "aarch64")]) {
    assert.deepEqual(await linuxDownloads(fixture({ platforms: { "linux-x86_64-appimage": { ...entry, url: changed } } })), {});
  }
});
test("does not offer unsigned packages or incomplete uploads", async () => {
  assert.deepEqual(await linuxDownloads(fixture({ platforms: { "linux-x86_64-appimage": { url, signature: "" } } })), {});
  assert.deepEqual(await linuxDownloads(fixture({ assets: [{ name: `Carbon_${version}_x86_64.AppImage`, browser_download_url: url, state: "new", size: 0 }] })), {});
});
test("network errors and malformed data fail closed", async () => {
  for (const request of [async () => { throw Error("offline"); }, async () => new Response("broken"), async () => Response.json(null)]) {
    assert.deepEqual(await linuxDownloads(request), {});
  }
});
test("a missing stable manifest never offers a download", async () => {
  assert.deepEqual(await linuxDownloads(async () => new Response(null, { status: 404 })), {});
});
test("offers ARM64 independently with the exact published asset name", async () => {
  const armUrl = url.replace("x86_64", "aarch64");
  const original = fixture();
  const request = async address => {
    const response = await original(address.replaceAll("aarch64", "x86_64"));
    return new Response((await response.text()).replaceAll("x86_64", "aarch64"), { status: response.status });
  };
  assert.deepEqual(await linuxDownloads(request), { aarch64: { appimage: armUrl } });
});
test("offers independently signed Debian and RPM packages from the new manifest keys", async () => {
  const packages = {
    "linux-x86_64-deb": `Carbon_${version}_amd64.deb`,
    "linux-aarch64-rpm": `Carbon-${version}-1.aarch64.rpm`,
  };
  const platforms = Object.fromEntries(Object.entries(packages).map(([key, name]) => [key, { url: url.slice(0, url.lastIndexOf('/') + 1) + name, signature: `signature-${key}` }]));
  const assets = Object.values(platforms).flatMap(entry => [entry.url, `${entry.url}.sig`].map(address => ({ name: address.split('/').at(-1), browser_download_url: address, size: 100, state: "uploaded" })));
  const request = async address => {
    if (address.endsWith('stable.json')) return Response.json({ version, platforms });
    if (address.includes('api.github.com')) return Response.json({ tag_name: `v${version}`, assets });
    const entry = Object.values(platforms).find(entry => `${entry.url}.sig` === address);
    return new Response(entry?.signature ?? '', { status: entry ? 200 : 404 });
  };
  assert.deepEqual(await linuxDownloads(request), { x86_64: { deb: platforms['linux-x86_64-deb'].url }, aarch64: { rpm: platforms['linux-aarch64-rpm'].url } });
  const partial = async address => {
    if (address.endsWith('.rpm.sig')) throw new Error('signature timed out');
    return request(address);
  };
  assert.deepEqual(await linuxDownloads(partial), { x86_64: { deb: platforms['linux-x86_64-deb'].url } });
});

test("recognizes AppImages named with Debian architecture aliases", async () => {
  for (const [arch, alias] of [["x86_64", "amd64"], ["aarch64", "arm64"]]) {
    const original = fixture();
    const request = async address => {
      const response = await original(address.replaceAll(alias, "x86_64"));
      const body = (await response.text()).replaceAll("linux-x86_64-", `linux-${arch}-`).replaceAll("_x86_64.", `_${alias}.`);
      return new Response(body, { status: response.status });
    };
    assert.deepEqual(await linuxDownloads(request), { [arch]: { appimage: url.replace("x86_64", alias) } });
  }
});
