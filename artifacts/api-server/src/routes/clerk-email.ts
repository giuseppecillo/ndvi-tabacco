import express, { type Router } from "express";
import { Webhook } from "svix";
import { parseEmailEvent, messageFingerprint, type ClerkEmailMessage } from "../lib/clerk-email/message";
import type { EmailReceiptStore } from "../lib/clerk-email/store";
import { deliveryDiagnostic } from "../lib/clerk-email/diagnostics";

type Dependencies = {
  path?: "/api/webhooks/clerk-email" | "/api/webhooks/clerk-email-invito";
  accepts?: (message: ClerkEmailMessage) => boolean;
  signingSecret: () => string | undefined;
  store: EmailReceiptStore;
  send: (message: ClerkEmailMessage) => Promise<void>;
};

export function createClerkEmailRouter(deps: Dependencies): Router {
  const router = express.Router();
  router.post(deps.path ?? "/api/webhooks/clerk-email",
    (_req, res, next) => {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      next();
    },
    // MUST precede express.json(), Clerk session middleware and CSRF checks.
    express.raw({ type: "application/json", limit: "256kb", inflate: false }),
    async (req, res): Promise<void> => {
      if (!Buffer.isBuffer(req.body)) {
        res.status(415).end(); return;
      }
      const secret = deps.signingSecret();
      if (!secret) {
        req.log?.warn({
          code: "CLERK_EMAIL_DELIVERY_RETRY",
          deliveryStage: "webhook_config", deliveryReason: "signing_secret_missing",
        }, "Email webhook not acknowledged");
        res.status(503).end(); return;
      }
      try {
        // Svix 2.x validates the signature but does not return parsed JSON.
        // Never parse/re-serialize before this call.
        new Webhook(secret).verify(req.body, {
          "svix-id": req.get("svix-id") ?? "",
          "svix-timestamp": req.get("svix-timestamp") ?? "",
          "svix-signature": req.get("svix-signature") ?? "",
        });
      } catch {
        res.status(401).end(); return;
      }
      let message: ClerkEmailMessage | null;
      try {
        message = parseEmailEvent(JSON.parse(req.body.toString("utf8")));
        if (message && deps.accepts && !deps.accepts(message)) message = null;
      } catch {
        res.status(400).end(); return;
      }
      if (!message) { res.status(204).end(); return; }
      try {
        await deps.store.deliver(message.id, messageFingerprint(message), () => deps.send(message));
        res.status(204).end();
      } catch (error) {
        // Never log SMTP/DB exceptions: they can contain the message or credentials.
        req.log?.warn({
          code: "CLERK_EMAIL_DELIVERY_RETRY", ...deliveryDiagnostic(error),
        }, "Email webhook not acknowledged");
        res.setHeader("Retry-After", "30");
        res.status(503).end();
      }
    },
  );
  // Body-parser errors are sanitized locally, without reflecting/logging input.
  router.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!err) { next(); return; }
    const status = (err as { status?: number }).status;
    res.status(status === 413 ? 413 : status === 415 ? 415 : 400).end();
  });
  return router;
}
