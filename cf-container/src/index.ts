import { Container, getContainer } from "@cloudflare/containers";
import { gate, isS3Request, isStaticAsset } from "./gate";
import { parseDurationMs, shouldSignalStop } from "./idle";

/**
 * Front door for creditcardapplication.mettyoung.com.
 *
 * Exactly ONE container instance ("singleton") runs the whole stack: Spring Boot on :8080, Postgres, MinIO on
 * :9000, Flyway (once) and the Onfido mock, under supervisord. Everything is in one instance on purpose: the
 * database lives on that instance's (ephemeral) disk, so a second instance would be a second, empty database.
 *
 * Routing:
 *   - junk (scanner paths / scanner user agents / unused methods / anything not an app route) -> 403/404/405 at
 *     the edge, WITHOUT touching the container, so bot traffic no longer resets sleepAfter (see gate.ts)
 *   - the static front end (/, index.html, app.js, api.js, styles.css) -> Workers Static Assets, no container: a bot
 *     (or a person) loading the home page no longer boots a 4 GiB container; the first API call does
 *   - S3-signed requests to the bucket (presigned browser uploads) -> :9000
 *   - everything else -> :8080
 * The app's own S3 calls stay inside the container (http://127.0.0.1:9000); only presigned URLs use PUBLIC_URL.
 */

export interface Env {
  CREDITCARD: DurableObjectNamespace<CreditCardContainer>;
  ASSETS: Fetcher;                  // Workers Static Assets: ../src/main/resources/static
  PUBLIC_URL?: string;              // var: https://creditcardapplication.mettyoung.com (enables browser uploads)
  MINIO_BUCKET?: string;            // var
  APP_UI_TIMELINE_ENABLED?: string; // var
  POSTGRES_PASSWORD?: string;       // secret (optional; generated per boot if unset)
  MINIO_ROOT_PASSWORD?: string;     // secret (optional; generated per boot if unset)
}

const APP_PORT = 8080;
const S3_PORT = 9000;
// A JVM on 1/2 vCPU, after initdb + flyway, needs far longer than the library's 20 s default.
const COLD_START = { instanceGetTimeoutMS: 60_000, portReadyTimeoutMS: 240_000 };
// Hash of the envVars the running container was started with (never the values themselves).
const ENV_FINGERPRINT_KEY = "envFingerprint";

export class CreditCardContainer extends Container<Env> {
  defaultPort = APP_PORT;
  requiredPorts = [APP_PORT];
  // Stop after 30 min with no requests. Stopping WIPES the disk (Postgres + MinIO data). Raise it to keep data
  // longer (you pay for the running time), or lower it to save money if losing data is acceptable.
  sleepAfter = "30m";
  enableInternet = true; // the app's S3 calls are now internal (127.0.0.1:9000); kept on for outbound vendor calls

  private appReady = false;
  private starting: Promise<void> | null = null;
  // When the last request arrived. The container sleeps sleepAfter after this, even if the library still counts a
  // request as in flight (see idle.ts for why that count can get stuck).
  private lastRequestAt = Date.now();
  private lastStopSignalAt = 0;

  constructor(ctx: DurableObjectState<{}>, env: Env) {
    super(ctx, env);
    const vars: Record<string, string> = {};
    for (const key of ["PUBLIC_URL", "MINIO_BUCKET", "APP_UI_TIMELINE_ENABLED", "POSTGRES_PASSWORD", "MINIO_ROOT_PASSWORD"] as const) {
      const value = env[key];
      if (typeof value === "string" && value.length > 0) vars[key] = value;
    }
    this.envVars = vars;
    // The library's own check (private in its types, so replaced on the instance) never expires while its in-flight
    // count is above zero, and that count can stick at 1 forever. Use "no new request for sleepAfter" instead.
    (this as unknown as { isActivityExpired: () => boolean }).isActivityExpired = () => {
      const now = Date.now();
      if (!shouldSignalStop(this.lastRequestAt, this.lastStopSignalAt, now, parseDurationMs(this.sleepAfter))) return false;
      this.lastStopSignalAt = now;
      return true;
    };
  }

  override onStart(): void {
    console.log("container started");
  }

  override onStop(): void {
    this.appReady = false;
    console.log("container stopped - its disk (and all data) is gone");
  }

  override onError(error: unknown): void {
    console.error("container error", error);
  }

  override async fetch(request: Request): Promise<Response> {
    this.lastRequestAt = Date.now();
    const port = isS3Request(request, this.env.MINIO_BUCKET ?? "credit-card-documents") ? S3_PORT : APP_PORT;
    if (port === APP_PORT && !this.appReady) {
      try {
        this.starting ??= this.ensureStarted().finally(() => { this.starting = null; });
        await this.starting;
        this.appReady = true;
      } catch (e) {
        console.error("container not ready", e);
        return new Response(
          "The application is starting (cold start can take 1-3 minutes). Please retry shortly.\n",
          { status: 503, headers: { "retry-after": "20", "content-type": "text/plain" } },
        );
      }
    }
    return this.containerFetch(request, port);
  }

  /**
   * Container envVars only apply when the container STARTS. A `wrangler deploy` that changes only vars (e.g.
   * APP_UI_TIMELINE_ENABLED) restarts this Durable Object but can leave the old container running with the old
   * environment. So: remember a hash of the envVars the container was started with, and if the running container
   * was started with different ones (or unknown ones), restart it once. Restarting wipes its ephemeral disk.
   */
  private async ensureStarted(): Promise<void> {
    const fingerprint = await sha256(JSON.stringify(Object.entries(this.envVars ?? {}).sort()));
    const startedWith = await this.ctx.storage.get<string>(ENV_FINGERPRINT_KEY);
    if (startedWith !== fingerprint && this.ctx.container?.running) {
      console.log("container was started with different vars - restarting it so the current ones apply");
      await this.destroy();
      for (let i = 0; i < 60 && this.ctx.container?.running; i++) await new Promise((r) => setTimeout(r, 1000));
    }
    await this.startAndWaitForPorts({ ports: [APP_PORT], cancellationOptions: COLD_START });
    await this.ctx.storage.put(ENV_FINGERPRINT_KEY, fingerprint);
  }
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const verdict = gate(request, env.MINIO_BUCKET ?? "credit-card-documents");
    if (!verdict.allow) {
      return new Response("Not found\n", { status: verdict.status, headers: { "content-type": "text/plain", "x-blocked": verdict.reason } });
    }
    if (isStaticAsset(request)) return env.ASSETS.fetch(request);
    return getContainer(env.CREDITCARD, "singleton").fetch(request);
  },
} satisfies ExportedHandler<Env>;
