import type { Pool } from "pg";
import { deliveryFailure, EmailDeliveryFailure, type DeliveryStage } from "./diagnostics";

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
    const client = await this.pool.connect().catch(error => {
      throw deliveryFailure("db_connect", error);
    });
    let transaction = false;
    let stage: DeliveryStage = "db_begin";
    try {
      await client.query("BEGIN");
      transaction = true;
      stage = "db_settings";
      await client.query("SET LOCAL lock_timeout = '1000ms'");
      await client.query("SET LOCAL statement_timeout = '2000ms'");
      stage = "receipt_insert";
      await client.query(
        `INSERT INTO clerk_mail.deliveries(email_id,payload_hash) VALUES($1,$2)
         ON CONFLICT(email_id) DO NOTHING`, [id, fingerprint],
      );
      // Serializes retries across processes/releases, not just in memory.
      stage = "receipt_lock";
      const { rows } = await client.query<{ payload_hash: string; status: string }>(
        `SELECT payload_hash,status FROM clerk_mail.deliveries WHERE email_id=$1 FOR UPDATE NOWAIT`, [id],
      );
      const receipt = rows[0];
      if (!receipt || receipt.payload_hash !== fingerprint) {
        throw new EmailDeliveryFailure("receipt_match", "payload_conflict");
      }
      if (receipt.status !== "sent") {
        try {
          await send();
        } catch (error) {
          const smtpFailure = deliveryFailure("smtp_send", error);
          // Commit only diagnostic metadata; webhook remains failed/retryable.
          stage = "failure_record";
          await client.query(
            `UPDATE clerk_mail.deliveries SET attempts=attempts+1,last_attempt_at=now() WHERE email_id=$1`, [id],
          );
          stage = "db_commit";
          await client.query("COMMIT");
          transaction = false;
          throw smtpFailure;
        }
        stage = "receipt_sent";
        await client.query(
          `UPDATE clerk_mail.deliveries SET status='sent',attempts=attempts+1,
           last_attempt_at=now(),sent_at=now() WHERE email_id=$1`, [id],
        );
      }
      // Never acknowledge before both SMTP acceptance and durable commit.
      stage = "db_commit";
      await client.query("COMMIT");
      transaction = false;
    } catch (error) {
      throw deliveryFailure(stage, error);
    } finally {
      try {
        if (transaction) {
          await client.query("ROLLBACK").catch(error => {
            throw deliveryFailure("db_rollback", error);
          });
        }
      } finally {
        client.release();
      }
    }
  }
}
