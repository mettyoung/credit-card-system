import { test } from "node:test";
import assert from "node:assert/strict";
import { gate } from "./gate.ts";

const B = "credit-card-documents";
const req = (path: string, init: RequestInit & { ua?: string } = {}) => {
  const headers = new Headers(init.headers);
  headers.set("user-agent", init.ua ?? "Mozilla/5.0 (Macintosh) Chrome/130");
  return new Request("https://creditcardapplication.mettyoung.com" + path, { ...init, headers });
};
const allowed = (r: Request) => gate(r, B).allow;

test("real app routes pass", () => {
  for (const p of ["/", "/index.html", "/app.js", "/api.js", "/styles.css", "/architecture/decision-loop.html",
    "/architecture/c4-model.html", "/v1/applications", "/v1/applications/0192-abc", "/v1/applications/x/submit",
    "/v1/applications/x/documents", "/v1/applications/x/documents/y/complete", "/v1/applications/x/timeline",
    "/v1/review/applications", "/v1/review/applications/x/decision", "/webhooks/idv", "/?utm=1"]) {
    assert.ok(allowed(req(p)), p);
  }
});

test("presigned S3 upload and its preflight pass", () => {
  assert.ok(allowed(req(`/${B}/applications/x/doc?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=ab`, { method: "PUT" })));
  assert.ok(allowed(req(`/${B}/applications/x/doc`, { method: "OPTIONS" })));
  assert.ok(allowed(req(`/${B}/k`, { headers: { authorization: "AWS4-HMAC-SHA256 Credential=..." } })));
  assert.ok(!allowed(req(`/${B}/k`)), "unsigned GET of the bucket is blocked");
});

test("scanner paths are blocked", () => {
  for (const p of ["/.env", "/sbin/.env", "/.git/config", "/firebase-key.json", "/phpinfo.php", "/index.php",
    "/wp-login.php", "/wp-admin/", "/cgi-bin/luci", "/actuator/health", "/credentials.json", "/v1/.env",
    "/v1/x.php", "/architecture/../.env", "/favicon.ico", "/robots.txt", "/admin"]) {
    const r = gate(req(p), B);
    assert.equal(r.allow, false, p);
  }
});

test("scanner user agents are blocked even on real routes", () => {
  for (const ua of ["Expanse, a Palo Alto Networks company, searches across the global IPv4 space",
    "fasthttp", "Mozilla/5.0 zgrab/0.x", "masscan/1.3", "Mozilla/5.0 (Nuclei - Open-source project)", "sqlmap/1.7"]) {
    const r = gate(req("/", { ua }), B);
    assert.equal(r.allow, false, ua);
    if (!r.allow) assert.equal(r.status, 403);
  }
});

test("empty user agent is not blocked (webhooks/health checks may omit it)", () => {
  assert.ok(allowed(new Request("https://x/webhooks/idv", { method: "POST" })));
});
