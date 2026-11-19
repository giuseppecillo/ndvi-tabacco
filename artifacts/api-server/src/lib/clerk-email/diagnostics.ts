// Only fixed categories leave this module. Never retain the original exception:
// SMTP/PG errors can contain credentials, recipients, SQL or authentication links.
export type DeliveryStage =
  | "smtp_config" | "smtp_verify" | "smtp_send" | "db_connect" | "db_begin"
  | "db_settings" | "receipt_insert" | "receipt_lock" | "receipt_match"
  | "failure_record" | "receipt_sent" | "db_commit" | "db_rollback";

const smtpReasons: Record<string, string> = {
  EAUTH: "authentication_failed", ETIMEDOUT: "timeout",
  ESOCKET: "socket_error", ECONNECTION: "connection_failed",
  ECONNREFUSED: "connection_refused", ECONNRESET: "connection_reset",
  EDNS: "dns_failed", ENOTFOUND: "dns_failed", EAI_AGAIN: "dns_failed",
  ETLS: "tls_failed", ERR_TLS_CERT_ALTNAME_INVALID: "tls_hostname_failed",
  CERT_HAS_EXPIRED: "tls_certificate_failed",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: "tls_certificate_failed",
  EENVELOPE: "envelope_rejected", EMESSAGE: "message_rejected",
};
const dbReasons: Record<string, string> = {
  "42501": "insufficient_privilege", "42P01": "table_missing",
  "3F000": "schema_missing", "42703": "column_missing",
  "55P03": "lock_unavailable", "57014": "query_cancelled",
  "23505": "unique_conflict", "23514": "check_violation",
  "28P01": "authentication_failed", "28000": "authorization_failed",
  "08006": "connection_failed", "08003": "connection_missing",
  "53300": "connections_exhausted", "57P01": "database_shutdown",
  ECONNREFUSED: "connection_refused", ECONNRESET: "connection_reset",
  ETIMEDOUT: "timeout", ENOTFOUND: "dns_failed",
  ERR_TLS_CERT_ALTNAME_INVALID: "tls_hostname_failed",
};

export class EmailDeliveryFailure extends Error {
  constructor(
    readonly stage: DeliveryStage,
    readonly reason: string,
    readonly smtpStatus?: number,
    readonly recipientCounts?: { acceptedCount: number; rejectedCount: number },
  ) {
    super("EMAIL_DELIVERY_FAILED");
    this.name = "EmailDeliveryFailure";
  }
}

export function deliveryFailure(stage: DeliveryStage, error: unknown): EmailDeliveryFailure {
  if (error instanceof EmailDeliveryFailure) return error;
  const smtp = stage.startsWith("smtp_");
  const fields = error && typeof error === "object"
    ? error as { code?: unknown; responseCode?: unknown } : {};
  const reasons = smtp ? smtpReasons : dbReasons;
  const reason = stage === "smtp_config" ? "invalid_configuration"
    : typeof fields.code === "string" && Object.hasOwn(reasons, fields.code)
      ? reasons[fields.code] : "unclassified";
  // No server text or arbitrary response values are allowed into logs.
  const smtpStatus = smtp && typeof fields.responseCode === "number"
    && [421, 450, 451, 452, 454, 500, 501, 502, 503, 504, 530, 534, 535, 538,
      550, 551, 552, 553, 554].includes(fields.responseCode)
    ? fields.responseCode : undefined;
  return new EmailDeliveryFailure(stage, reason, smtpStatus);
}

export function deliveryDiagnostic(error: unknown) {
  if (!(error instanceof EmailDeliveryFailure)) {
    return { deliveryStage: "unknown", deliveryReason: "unclassified" };
  }
  return {
    deliveryStage: error.stage,
    deliveryReason: error.reason,
    ...(error.smtpStatus === undefined ? {} : { smtpStatus: error.smtpStatus }),
    ...(error.recipientCounts ?? {}),
  };
}
