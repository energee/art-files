// node scripts/bake-studio-environment.mjs [--verify | --check]
// Regeneration and GPU parity use native macOS WebKit; normal builds only --check.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { transpileModule, ModuleKind, ScriptTarget } from "typescript";
import { studioDigest, studioPaths, studioProvenance, verifyStudioEnvironment } from "./studio-environment.mjs";

const mode = process.argv[2] ?? "bake";
if (!["bake", "--verify", "--check"].includes(mode) || process.argv.length > 3)
  throw new Error("Usage: node scripts/bake-studio-environment.mjs [--verify | --check]");
if (mode !== "bake") verifyStudioEnvironment();
if (mode === "--check") {
  console.log("Studio environment bake is current.");
} else {
  if (process.platform !== "darwin") throw new Error("Studio environment regeneration/parity requires macOS WKWebView. Builds use the checked-in bake on any platform.");
  const root = new URL("../", import.meta.url);
  const scratch = mkdtempSync(join(tmpdir(), "captiva-studio-bake-"));
  const executable = join(scratch, "studio-bake");
  const assetUrl = "/src/three/assets/studio.pmrem.bin";
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, "http://localhost");
      if (url.pathname === "/") {
        response.setHeader("Content-Type", "text/html");
        response.end('<!doctype html><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js","three/addons/":"/node_modules/three/examples/jsm/"}}</script><script type="module" src="/scripts/bake-studio-environment-client.mjs"></script>');
      } else if (url.pathname === "/bake" && request.method === "POST" && mode === "bake") {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const raw = Buffer.concat(chunks);
        const compressed = gzipSync(raw, { level: 9 });
        writeFileSync(studioPaths.asset, compressed);
        writeFileSync(studioPaths.manifest, `${JSON.stringify({
          ...studioProvenance(),
          size: raw.readUInt32LE(8),
          levels: raw.readUInt32LE(12),
          sha256: studioDigest(compressed),
        }, null, 2)}\n`);
        verifyStudioEnvironment();
        response.end("Baked");
      } else if ([assetUrl, "/src/three/assets/can.bin"].includes(url.pathname) && url.search === "?url") {
        response.setHeader("Content-Type", "text/javascript");
        response.end(`export default ${JSON.stringify(url.pathname)};`);
      } else if (["/src/three/studioEnvironment.js", "/src/three/foilMask.js", "/src/three/previewAssets"].includes(url.pathname)) {
        response.setHeader("Content-Type", "text/javascript");
        const source = url.pathname.slice(1).replace(/\.js$/, "") + ".ts";
        response.end(transpileModule(readFileSync(new URL(source, root), "utf8"), {
          compilerOptions: { module: ModuleKind.ESNext, target: ScriptTarget.ES2022 },
        }).outputText);
      } else {
        const allowed = new Set([
          "/scripts/bake-studio-environment-client.mjs", "/scripts/inputs/studio.hdr", assetUrl,
          "/node_modules/three/build/three.module.js", "/node_modules/three/build/three.core.js",
          "/node_modules/three/examples/jsm/loaders/HDRLoader.js",
        ]);
        if (!allowed.has(url.pathname)) {
          response.writeHead(404).end("Not found");
          return;
        }
        response.setHeader("Content-Type", /\.m?js$/.test(url.pathname) ? "text/javascript" : "application/octet-stream");
        response.end(readFileSync(new URL(url.pathname.slice(1), root)));
      }
    } catch (error) {
      response.writeHead(500).end(String(error));
    }
  });
  try {
    execFileSync("xcrun", ["clang", "-fobjc-arc", "-framework", "WebKit", "-framework", "Cocoa",
      fileURLToPath(new URL("bake-studio-environment.m", import.meta.url)), "-o", executable], { stdio: "inherit" });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const url = `http://127.0.0.1:${server.address().port}/?mode=${mode === "bake" ? "bake" : "verify"}`;
    await new Promise((resolve, reject) => {
      const child = spawn(executable, [url], { stdio: "inherit" });
      const deadline = setTimeout(() => child.kill("SIGKILL"), 90_000);
      child.once("error", reject);
      child.once("exit", (code, signal) => {
        clearTimeout(deadline);
        if (code === 0) resolve();
        else reject(new Error(`Studio environment WebKit exited ${code ?? signal}`));
      });
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(scratch, { recursive: true, force: true });
  }
}
