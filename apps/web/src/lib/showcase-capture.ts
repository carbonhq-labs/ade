import { s3Authorization, sha256 } from "@/lib/s3-sign";
import { allowsFraming } from "@/lib/showcase-rules";

/// The size every project is captured at, and the opened view frames the live site at.
export const SHOT = { width: 1440, height: 900 };

function settings() {
  const env = (name: string) => process.env[name]?.trim() || undefined;
  return {
    account: env("CLOUDFLARE_ACCOUNT_ID"),
    browserToken: env("SHOWCASE_BROWSER_TOKEN"),
    accessKey: env("SHOWCASE_R2_ACCESS_KEY_ID"),
    secretKey: env("SHOWCASE_R2_SECRET_ACCESS_KEY"),
    bucket: env("SHOWCASE_R2_BUCKET") ?? "carbon-showcase",
    publicUrl: env("SHOWCASE_PUBLIC_URL")?.replace(/\/$/, ""),
  };
}

/// The environment variables approval still needs, empty when it can run.
export function captureMissing(): string[] {
  const s = settings();
  return [
    !s.account && "CLOUDFLARE_ACCOUNT_ID",
    !s.browserToken && "SHOWCASE_BROWSER_TOKEN",
    !s.accessKey && "SHOWCASE_R2_ACCESS_KEY_ID",
    !s.secretKey && "SHOWCASE_R2_SECRET_ACCESS_KEY",
    !s.publicUrl && "SHOWCASE_PUBLIC_URL",
  ].filter((name): name is string => Boolean(name));
}

/// A JPEG of the page, taken by Cloudflare Browser Rendering.
async function screenshot(url: string): Promise<Uint8Array<ArrayBuffer>> {
  const s = settings();
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${s.account}/browser-rendering/screenshot`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${s.browserToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        url,
        viewport: SHOT,
        screenshotOptions: { type: "jpeg", quality: 82 },
        gotoOptions: { waitUntil: "networkidle2", timeout: 30000 },
        // A quiet network comes before a WebGL or animated hero has drawn;
        // carbonhq.sh's own came out as a bare headline without this.
        waitForTimeout: 2500,
      }),
      cache: "no-store",
    },
  );
  if (!response.ok || !response.headers.get("content-type")?.startsWith("image/")) {
    throw new Error(`The screenshot failed (${response.status}): ${(await response.text()).slice(0, 200)}`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

/// One signed request to the bucket's S3 endpoint. R2's region is `auto`.
async function r2(method: "PUT" | "DELETE", key: string, body?: Uint8Array<ArrayBuffer>, contentType?: string) {
  const s = settings();
  const host = `${s.account}.r2.cloudflarestorage.com`;
  const path = `/${s.bucket}/${key.split("/").map(encodeURIComponent).join("/")}`;
  const stamp = new Date().toISOString().replace(/[-:]|\.\d{3}/g, "");
  const payload = sha256(body ?? "");
  const response = await fetch(`https://${host}${path}`, {
    method,
    headers: {
      Authorization: s3Authorization({
        method,
        host,
        path,
        payloadHash: payload,
        stamp,
        region: "auto",
        accessKey: s.accessKey!,
        secretKey: s.secretKey!,
      }),
      "x-amz-content-sha256": payload,
      "x-amz-date": stamp,
      ...(contentType ? { "Content-Type": contentType, "Cache-Control": "public, max-age=31536000, immutable" } : {}),
    },
    body,
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`R2 answered ${response.status}: ${(await response.text()).slice(0, 200)}`);
}

/// Captures the page into the bucket. Each capture gets a new key, so a stored
/// address never changes what it shows and can be cached for good.
export async function captureProject(id: string, url: string): Promise<{ image: string; imageKey: string }> {
  const imageKey = `${id}-${Date.now().toString(36)}.jpg`;
  await r2("PUT", imageKey, await screenshot(url), "image/jpeg");
  return { image: `${settings().publicUrl}/${imageKey}`, imageKey };
}

export async function deleteCapture(imageKey: string) {
  await r2("DELETE", imageKey);
}

/// Whether the live site may be framed, read off its own headers. Only ever
/// asked of a project being approved: the address has been seen by a person
/// before this server fetches it.
export async function framable(url: string): Promise<boolean> {
  try {
    let target = url;
    for (let hop = 0; hop < 4; hop++) {
      const response = await fetch(target, { redirect: "manual", signal: AbortSignal.timeout(8000), cache: "no-store" });
      const next = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
      if (!next) return response.ok && allowsFraming(response.headers);
      target = new URL(next, target).href;
      if (!target.startsWith("https://")) return false;
    }
  } catch {
    // Unreachable from here says nothing good about a frame either.
  }
  return false;
}
