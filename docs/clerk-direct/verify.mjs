/**
 * Offline verification of the inactive direct-Clerk candidate.
 * No environment values, database connections, network requests or file writes.
 * Run: node docs/clerk-direct/verify.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import ts from "typescript";
import { buildCandidate, replaceExactlyOnce } from "./candidate-changes.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const candidate = buildCandidate(p => fs.readFileSync(path.join(root, p), "utf8"));
const virtual = new Map([...candidate].map(([p, text]) => [path.join(root, p), text]));
const read = p => virtual.get(path.resolve(p)) ?? ts.sys.readFile(p);
const exists = p => virtual.has(path.resolve(p)) || ts.sys.fileExists(p);
const frontend = candidate.get("artifacts/ndvi-tabacco/src/security/SecurityRoot.tsx");
const backend = candidate.get("artifacts/api-server/src/app.ts");
const access = candidate.get("artifacts/api-server/src/middlewares/access.ts");

assert(!frontend.includes("publishableKeyFromHost"));
assert(!frontend.includes("VITE_CLERK_PROXY_URL"));
assert(!frontend.includes("proxyUrl="));
assert(frontend.includes("const clerkPubKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;"));
assert(!backend.includes("publishableKeyFromHost"));
assert(!backend.includes("clerkProxyMiddleware"));
assert(backend.includes("publishableKey: clerkPublishableKey"));
assert(backend.includes('proxyUrl: ""'));
assert(backend.includes("frontendApiProxy: { enabled: false }"));
assert(!access.includes("clerkProxyMiddleware"));
// Access rules, DB queries and origin policy remain byte-for-byte unchanged
// apart from extracting/renaming the public-host helper.
assert.equal(
  access.replaceAll("getPublicRequestHost", "getClerkProxyHost")
    .replace('"../lib/public-request-host"', '"./clerkProxyMiddleware"'),
  fs.readFileSync(path.join(root, "artifacts/api-server/src/middlewares/access.ts"), "utf8"),
);
assert.throws(() => replaceExactlyOnce("a a", "a", "b", "synthetic"), /SOURCE_DRIFT/);
assert.throws(() => replaceExactlyOnce("a", "missing", "b", "synthetic"), /SOURCE_DRIFT/);
console.log("PASS: candidate wiring, unchanged access rules and source-drift guards");

const hostSource = candidate.get("artifacts/api-server/src/lib/public-request-host.ts");
const hostCode = ts.transpileModule(hostSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const sandbox = { exports: {} };
vm.runInNewContext(hostCode, sandbox);
const getHost = sandbox.exports.getPublicRequestHost;
for (const [headers, expected] of [
  [{ host: "nitrocrop.example" }, "nitrocrop.example"],
  [{ host: "internal", "x-forwarded-host": "nitrocrop.example" }, "nitrocrop.example"],
  [{ host: "internal", "x-forwarded-host": "nitrocrop.example, edge.example" }, "nitrocrop.example"],
  [{ host: "internal", "x-forwarded-host": ["nitrocrop.example", "edge.example"] }, "nitrocrop.example"],
  [{ host: " nitrocrop.example ", "x-forwarded-host": "  " }, "nitrocrop.example"],
  [{}, undefined],
]) assert.equal(getHost({ headers }), expected);
console.log("PASS: six public-host cases, preserving existing forwarded-host semantics");

// Exercise the installed SDK's actual fallback helper, with synthetic input.
// Loading the helper alone does not create a Clerk client or read secret values.
const apiRequire = createRequire(path.join(root, "artifacts/api-server/package.json"));
const expressEntry = apiRequire.resolve("@clerk/express");
const sdkSource = fs.readFileSync(expressEntry, "utf8");
assert.match(sdkSource, /handleValueOrFn\)\(proxyUrlInput, clerkRequest\.clerkUrl, env\.proxyUrl\)/);
const { handleValueOrFn } = apiRequire("@clerk/shared/utils");
assert.equal(handleValueOrFn("", new URL("https://nitrocrop.example"), "/api/__clerk"), "");
assert.equal(handleValueOrFn(undefined, new URL("https://nitrocrop.example"), "/api/__clerk"), "/api/__clerk");
console.log("PASS: installed SDK explicit empty-string override prevents proxy environment fallback");

for (const dir of ["artifacts/api-server", "artifacts/ndvi-tabacco"]) {
  const configPath = path.join(root, dir, "tsconfig.json");
  const configFile = ts.readConfigFile(configPath, read);
  if (configFile.error) throw new Error(ts.flattenDiagnosticMessageText(configFile.error.messageText, "\n"));
  const config = ts.parseJsonConfigFileContent(configFile.config, ts.sys, path.dirname(configPath));
  const options = { ...config.options, configFilePath: configPath, noEmit: true, incremental: false };
  const host = ts.createCompilerHost(options);
  host.getCurrentDirectory = () => path.dirname(configPath);
  host.readFile = read;
  host.fileExists = exists;
  host.getSourceFile = (file, languageVersion) => {
    const text = read(file);
    return text === undefined ? undefined : ts.createSourceFile(file, text, languageVersion, true);
  };
  const filenames = [...new Set([
    ...config.fileNames,
    ...[...virtual.keys()].filter(p => p.startsWith(path.join(root, dir) + path.sep)),
  ])];
  const program = ts.createProgram(filenames, options, host);
  const diagnostics = [...config.errors, ...ts.getPreEmitDiagnostics(program)];
  if (diagnostics.length) {
    // Diagnostics contain source locations only, never environment values.
    console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
      getCurrentDirectory: () => root,
      getCanonicalFileName: f => f,
      getNewLine: () => "\n",
    }));
    process.exitCode = 1;
  } else {
    console.log(`PASS: TypeScript candidate in memory — ${dir}`);
  }
}
