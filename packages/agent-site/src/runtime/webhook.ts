import { createHmac } from "node:crypto";

export interface SignedWebhookHeaders {
  "x-letter-signature": string;
  "x-letter-timestamp": string;
}

/**
 * Signs an outbound action webhook payload using HMAC-SHA256 over `<unix-seconds>.<payload>`.
 */
export function signActionWebhook(
  payload: string,
  secret: string,
  timestampSec: number = Math.floor(Date.now() / 1000),
): SignedWebhookHeaders {
  const ts = String(Math.floor(timestampSec));
  const digest = createHmac("sha256", secret).update(`${ts}.${payload}`, "utf8").digest("hex");
  return {
    "x-letter-signature": `sha256=${digest}`,
    "x-letter-timestamp": ts,
  };
}
