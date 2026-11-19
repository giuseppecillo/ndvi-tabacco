import express, { type Express } from "express";
import cors from "cors";
import { clerkMiddleware, getAuth } from "@clerk/express";
import { publishableKeyFromHost } from "@clerk/shared/keys";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";
import { CLERK_PROXY_PATH, clerkProxyMiddleware, getClerkProxyHost } from "./middlewares/clerkProxyMiddleware";
import { requireSameOrigin } from "./middlewares/access";
import { createMigrationPause } from "./middlewares/migrationPause";
import { pool as applicationPool } from "@workspace/db";
import { createClerkEmailRouter } from "./routes/clerk-email";
import { PostgresEmailReceiptStore } from "./lib/clerk-email/store";
import { sendClerkEmail } from "./lib/clerk-email/smtp";
import { invitationSmtpEnv, isInvitationEmail } from "./lib/clerk-email/message";

const app: Express = express();

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
// Dedicated machine-to-machine endpoint. Signature, not user session, authorizes it.
app.use(createClerkEmailRouter({
  signingSecret: () => process.env.CLERK_EMAIL_WEBHOOK_SIGNING_SECRET,
  store: new PostgresEmailReceiptStore(applicationPool),
  send: sendClerkEmail,
  accepts: message => !isInvitationEmail(message),
}));
app.use(createClerkEmailRouter({
  path: "/api/webhooks/clerk-email-invito",
  signingSecret: () => process.env.CLERK_INVITO_WEBHOOK_SIGNING_SECRET,
  store: new PostgresEmailReceiptStore(applicationPool),
  accepts: isInvitationEmail,
  send: message => sendClerkEmail(message, invitationSmtpEnv(process.env)),
}));
app.use(CLERK_PROXY_PATH, clerkProxyMiddleware());
app.use(cors({
  credentials: true,
  origin: false,
}));
app.use(express.json({ limit: "100kb" }));
app.use(express.urlencoded({ extended: true }));
app.use(clerkMiddleware((req) => ({
  publishableKey: publishableKeyFromHost(
    getClerkProxyHost(req) ?? "",
    process.env.CLERK_PUBLISHABLE_KEY,
  ),
})));
app.use(createMigrationPause(process.env, (req) => getAuth(req).userId));
app.use("/api", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  next();
}, requireSameOrigin);
app.use("/api", router);
app.use((err: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  req.log.error({ errorType: err instanceof Error ? err.name : "UnknownError" }, "Request failed");
  if (!res.headersSent) res.status(500).json({ error: "Operazione non riuscita. Riprova." });
});

export default app;
