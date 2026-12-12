import assert from "node:assert/strict";
import { test } from "node:test";

import { s3Authorization } from "../src/lib/s3-sign.ts";
import { allowsFraming, normalizeUrl, parseSubmission } from "../src/lib/showcase-rules.ts";

test("one address per page", () => {
  assert.equal(normalizeUrl("linear.app/"), "https://linear.app");
  assert.equal(normalizeUrl(" https://Example.com/app/?ref=x#top "), "https://example.com/app");
});

test("only a public https site by name is taken", () => {
  for (const url of [
    "http://example.com",
    "https://10.0.0.1",
    "https://localhost",
    "https://example.com:8443",
    "https://user:pw@example.com",
    "https://printer.local",
    "https://[::1]",
    "javascript:alert(1)",
    "",
  ]) {
    assert.equal(normalizeUrl(url), undefined, url);
  }
});

test("a submission is cleaned or refused with a sentence", () => {
  assert.deepEqual(parseSubmission({ url: "a.dev", name: "  My\n app ", credit: "" }), { url: "https://a.dev", name: "My app" });
  assert.deepEqual(parseSubmission({ url: "a.dev", name: "A", credit: "@me" }), { url: "https://a.dev", name: "A", credit: "@me" });
  assert.equal(typeof parseSubmission({ url: "a.dev", name: "" }), "string");
  assert.equal(typeof parseSubmission({ url: "a.dev", name: "x".repeat(61) }), "string");
  assert.equal(typeof parseSubmission(null), "string");
});

// AWS's published SigV4 example, "GET Bucket Lifecycle", with its example keys.
test("S3 requests are signed the way AWS documents", () => {
  const header = s3Authorization({
    method: "GET",
    host: "examplebucket.s3.amazonaws.com",
    path: "/",
    query: "lifecycle=",
    payloadHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    stamp: "20130524T000000Z",
    region: "us-east-1",
    accessKey: "AKIAIOSFODNN7EXAMPLE",
    secretKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  });
  assert.match(header, /Signature=fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543$/);
});

test("framing is read off the site's headers", () => {
  assert.equal(allowsFraming(new Headers()), true);
  assert.equal(allowsFraming(new Headers({ "x-frame-options": "SAMEORIGIN" })), false);
  assert.equal(allowsFraming(new Headers({ "content-security-policy": "default-src 'self'; frame-ancestors 'none'" })), false);
  assert.equal(allowsFraming(new Headers({ "content-security-policy": "frame-ancestors 'self' https://a.com" })), false);
  assert.equal(allowsFraming(new Headers({ "content-security-policy": "frame-ancestors *" })), true);
  assert.equal(allowsFraming(new Headers({ "content-security-policy": "default-src 'self'" })), true);
});
