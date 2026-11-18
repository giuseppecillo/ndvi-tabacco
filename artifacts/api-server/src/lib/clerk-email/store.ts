import type { Pool } from "pg";

export interface EmailReceiptStore {
  deliver(id: string, fingerprint: string, send: () => Promise<void>): Promise<void>;
}

/**
 * No message bodies/recipients are persisted. No startup DDL.
 * Svix retains the payload and retries non-2xx deliveries.
 */
export class PostgresEmailReceiptStore implements EmailReceiptStore {
  constructor(private readonly pool: Pick<Pool, "connect">) {}

  async deliver(id: string, fingerprint: string, send: () => Promise<void>): Promise<void> {
    const client = await this.pool.connect();
    let transaction = false;
    try {
      await client.query("BEGIN");
      transaction = true;
      await client.query("SET LOCAL lock_timeout = '1000ms'");
      await client.query("SET LOCAL statement_timeout = '2000ms'");
      await client.query(
        `INSERT INTO clerk_mail.deliveries(email_id,payload_hash) VALUES($1,$2)
         ON CONFLICT(email_id) DO NOTHING`, [id, fingerprint],
      );
      // Serializes retries across processes/releases, not just in memory.
      const { rows } = await client.query<{ payload_hash: string; status: string }>(
        `SELECT payload_hash,status FROM clerk_mail.deliveries WHERE email_id=$1 FOR UPDATE NOWAIT`, [id],
      );
      const receipt = rows[0];
      if (!receipt || receipt.payload_hash !== fingerprint) throw new Error("EMAIL_ID_CONFLICT");
      if (receipt.status !== "sent") {
        try {
          await send();
        } catch {
          // Commit only diagnostic metadata; webhook remains failed/retryable.
          await client.query(
            `UPDATE clerk_mail.deliveries SET attempts=attempts+1,last_attempt_at=now() WHERE email_id=$1`, [id],
          );
          await client.query("COMMIT");
          transaction = false;
          throw new Error("SMTP_SEND_FAILED");
        }
        await client.query(
          `UPDATE clerk_mail.deliveries SET status='sent',attempts=attempts+1,
           last_attempt_at=now(),sent_at=now() WHERE email_id=$1`, [id],
        );
      }
      // Never acknowledge before both SMTP acceptance and durable commit.
      await client.query("COMMIT");
      transaction = false;
    } finally {
      try {
        if (transaction) await client.query("ROLLBACK");
      } finally {
        client.release();
      }
    }
  }
}
