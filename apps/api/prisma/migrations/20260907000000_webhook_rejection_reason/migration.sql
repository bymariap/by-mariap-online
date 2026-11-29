-- Deterministic webhook rejections (unknown reference, amount/currency mismatch)
-- are recorded as processed with a reason code instead of being rolled back.
ALTER TABLE "WebhookLog" ADD COLUMN "rejectionReason" TEXT;
