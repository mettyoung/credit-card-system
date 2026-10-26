/**
 * Cheap front-door gate, run in the Worker BEFORE the container is touched. Every request that reaches the
 * container resets its sleepAfter timer, so scanner noise (/.env, *.php, /.git, ...) used to keep the container
 * (and its 4 GiB of billed memory) awake most of the day. Pure function: no I/O, no Durable Object, no container.
 *
 * Strategy: allowlist of the paths the app actually serves; everything else is a 404 from the edge. A small
 * denylist of scanner user agents is applied on top, even for allowed paths.
 */

export type GateResult = { allow: true } | { allow: false; status: 403 | 404; reason: string };

// Static files Spring serves from src/main/resources/static (+ the architecture pages copied in by build.gradle).
const STATIC_PATHS = new Set(["/", "/index.html", "/app.js", "/api.js", "/styles.css"]);
// Architecture pages: /architecture/<name>.html (names are in build.gradle's architecturePages).
const ARCHITECTURE_PAGE = /^\/architecture\/[a-z0-9-]+\.html$/;
// REST API (ApplicationController, DocumentController, ReviewController, TimelineController) and the Onfido webhook.
const API_PREFIXES = ["/v1/"];
const EXACT_API = new Set(["/v1/applications", "/webhooks/idv"]);

// Substrings (lower-cased) of user agents that are only ever scanners/bots probing for vulnerabilities.
const SCANNER_UA = [
  "expanse", "xpanse", "fasthttp", "zgrab", "masscan", "nuclei", "sqlmap", "nikto", "nmap", "censysinspect",
  "internetmeasurement", "l9explore", "l9tcpid", "leakix",
  "wpscan", "dirbuster", "gobuster", "feroxbuster", "ffuf", "acunetix", "netsparker", "openvas", "palo alto",
];

export function gate(request: Request, bucket: string): GateResult {
  const url = new URL(request.url);
  const ua = (request.headers.get("user-agent") ?? "").toLowerCase();
  if (ua && SCANNER_UA.some((s) => ua.includes(s))) return { allow: false, status: 403, reason: "scanner-ua" };

  // S3 traffic (presigned browser PUTs to /<bucket>/...) goes to MinIO; only signed requests to the bucket path.
  if (isS3Request(request, bucket)) return { allow: true };

  return isAppPath(url.pathname) ? { allow: true } : { allow: false, status: 404, reason: "unknown-path" };
}

export function isAppPath(pathname: string): boolean {
  if (STATIC_PATHS.has(pathname) || EXACT_API.has(pathname)) return true;
  if (ARCHITECTURE_PAGE.test(pathname)) return true;
  if (API_PREFIXES.some((p) => pathname.startsWith(p))) {
    // No dot-segments / dotfiles / scripts under the API either.
    return !pathname.split("/").some((seg) => seg.startsWith(".")) && !/\.(php\d?|aspx?|jsp|cgi|env)$/i.test(pathname);
  }
  return false;
}

/** Requests signed for S3 (header or presigned query), addressed path-style to our bucket. */
export function isS3Request(request: Request, bucket: string): boolean {
  const url = new URL(request.url);
  const signed = (request.headers.get("authorization") ?? "").startsWith("AWS4-HMAC-SHA256")
    || url.searchParams.has("X-Amz-Signature") || url.searchParams.has("X-Amz-Algorithm");
  const bucketPath = url.pathname === `/${bucket}` || url.pathname.startsWith(`/${bucket}/`);
  // CORS preflight for a browser upload is unsigned (OPTIONS) but targets the bucket path.
  return bucketPath && (signed || request.method === "OPTIONS");
}
