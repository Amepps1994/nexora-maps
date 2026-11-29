/**
 * V6-QA-01: Express 4 does not catch a rejected async route handler. Without asyncRoute the
 * request hangs and, on Node 22, the unhandled rejection stops the API process. The lint rule
 * @typescript-eslint/no-misused-promises (eslint.config.mjs) keeps every async handler wrapped.
 */
import express, { type NextFunction, type Request, type Response } from "express";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { asyncRoute } from "../server/_core/async-route";

let server: Server | null = null;
afterEach(async () => {
  await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
  server = null;
});

async function serve(app: express.Express) {
  server = createServer(app);
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

describe("asyncRoute", () => {
  it("passes a rejection to the error handler, which answers, and the server keeps serving", async () => {
    const app = express();
    const errors: unknown[] = [];
    app.get(
      "/boom",
      asyncRoute(async () => {
        await Promise.resolve();
        throw new Error("provider exploded");
      }),
    );
    app.get(
      "/ok",
      asyncRoute(async (_req, res) => {
        await Promise.resolve();
        res.json({ ok: true });
      }),
    );
    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
      errors.push(err);
      res.status(500).json({ error: "Internal server error." });
    });
    const base = await serve(app);

    const boom = await fetch(`${base}/boom`, { signal: AbortSignal.timeout(2_000) });
    expect(boom.status).toBe(500);
    expect(await boom.json()).toEqual({ error: "Internal server error." });
    expect((errors[0] as Error).message).toBe("provider exploded");

    const ok = await fetch(`${base}/ok`);
    expect(await ok.json()).toEqual({ ok: true });
  });

  it("every async route in server/nexora is registered through asyncRoute", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const dir = new URL("../server/nexora/", import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith(".ts"));
    let wrapped = 0;
    for (const f of files) {
      const src = readFileSync(new URL(f, dir), "utf8");
      expect(src, f).not.toMatch(/app\.(get|post|put|delete|use)\([^)]*,\s*async\s*\(/);
      wrapped += (src.match(/asyncRoute\(async/g) ?? []).length;
    }
    expect(wrapped).toBe(6);
  });
});
