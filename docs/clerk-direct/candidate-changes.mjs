/**
 * Inactive candidate. Imported only by verify.mjs, never by application code.
 * Keep the existing managed integration running until deployment support is
 * confirmed. All replacements are exact and fail closed on source drift.
 */
export const replacements = [
  {
    path: "artifacts/ndvi-tabacco/src/security/SecurityRoot.tsx",
    changes: [
      ['import { publishableKeyFromHost } from "@clerk/react/internal";\n', ""],
      [
        `const clerkPubKey = publishableKeyFromHost(
  window.location.hostname,
  import.meta.env.VITE_CLERK_PUBLISHABLE_KEY,
);

const clerkProxyUrl = import.meta.env.VITE_CLERK_PROXY_URL;`,
        "const clerkPubKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;",
      ],
      ["      proxyUrl={clerkProxyUrl}\n", ""],
    ],
  },
  {
    path: "artifacts/api-server/src/app.ts",
    changes: [
      ['import { publishableKeyFromHost } from "@clerk/shared/keys";\n', ""],
      [
        'import { CLERK_PROXY_PATH, clerkProxyMiddleware, getClerkProxyHost } from "./middlewares/clerkProxyMiddleware";\n',
        "",
      ],
      [
        "const app: Express = express();",
        `const clerkPublishableKey = process.env.CLERK_PUBLISHABLE_KEY;
if (!clerkPublishableKey) {
  throw new Error("Missing CLERK_PUBLISHABLE_KEY");
}

const app: Express = express();`,
      ],
      ["app.use(CLERK_PROXY_PATH, clerkProxyMiddleware());\n", ""],
      [
        `app.use(clerkMiddleware((req) => ({
  publishableKey: publishableKeyFromHost(
    getClerkProxyHost(req) ?? "",
    process.env.CLERK_PUBLISHABLE_KEY,
  ),
})));`,
        `app.use(clerkMiddleware({
  publishableKey: clerkPublishableKey,
  // An explicit empty URL overrides the SDK's environment fallback.
  // Omitting proxyUrl would allow CLERK_PROXY_URL to enable it again.
  proxyUrl: "",
  frontendApiProxy: { enabled: false },
}));`,
      ],
    ],
  },
  {
    path: "artifacts/api-server/src/middlewares/access.ts",
    changes: [
      [
        'import { getClerkProxyHost } from "./clerkProxyMiddleware";',
        'import { getPublicRequestHost } from "../lib/public-request-host";',
      ],
      [
        'const host = getClerkProxyHost(req) ?? req.get("host");',
        'const host = getPublicRequestHost(req) ?? req.get("host");',
      ],
    ],
  },
];

// The legacy proxy module can remain unreferenced for rollback; it is neither
// imported nor mounted by the candidate. No authentication routes are removed.
export const additions = new Map([
  [
    "artifacts/api-server/src/lib/public-request-host.ts",
    `import type { IncomingHttpHeaders } from "node:http";

/**
 * Resolve the public hostname behind the existing trusted deployment edge.
 * This is not an allowlist: callers MUST still use safeBrowserOrigin.
 * Preserve the previous first-forwarded-host behavior without proxy coupling.
 */
export function getPublicRequestHost(req: {
  headers: IncomingHttpHeaders;
}): string | undefined {
  const forwarded = req.headers["x-forwarded-host"];
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  const firstHop = raw?.split(",")[0]?.trim();
  return firstHop || req.headers.host?.trim() || undefined;
}
`,
  ],
]);

export function replaceExactlyOnce(source, before, after, path) {
  if (!before || source.split(before).length !== 2) {
    throw new Error(`CANDIDATE_SOURCE_DRIFT: ${path}`);
  }
  return source.replace(before, () => after);
}

export function buildCandidate(read) {
  const result = new Map(additions);
  for (const { path, changes } of replacements) {
    let source = read(path);
    for (const [before, after] of changes) {
      source = replaceExactlyOnce(source, before, after, path);
    }
    result.set(path, source);
  }
  return result;
}
