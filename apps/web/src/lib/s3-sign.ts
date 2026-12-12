import { createHash, createHmac } from "node:crypto";

export const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) => createHmac("sha256", key).update(data).digest();

/// The SigV4 `Authorization` header for one S3 request that sends exactly the
/// `host`, `x-amz-content-sha256` and `x-amz-date` headers signed.
export function s3Authorization(request: {
  method: string;
  host: string;
  path: string;
  query?: string;
  payloadHash: string;
  /// `20130524T000000Z`, the same value sent as `x-amz-date`.
  stamp: string;
  region: string;
  accessKey: string;
  secretKey: string;
}): string {
  const { method, host, path, query = "", payloadHash, stamp, region, accessKey, secretKey } = request;
  const day = stamp.slice(0, 8);
  const signed = "host;x-amz-content-sha256;x-amz-date";
  const canonical = `${method}\n${path}\n${query}\nhost:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${stamp}\n\n${signed}\n${payloadHash}`;
  const scope = `${day}/${region}/s3/aws4_request`;
  const key = [region, "s3", "aws4_request"].reduce<string | Buffer>((k, part) => hmac(k, part), hmac(`AWS4${secretKey}`, day));
  const signature = hmac(key, `AWS4-HMAC-SHA256\n${stamp}\n${scope}\n${sha256(canonical)}`).toString("hex");
  return `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signed}, Signature=${signature}`;
}
