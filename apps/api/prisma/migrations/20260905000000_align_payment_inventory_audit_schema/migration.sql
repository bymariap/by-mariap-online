-- Align payment/inventory persisted audit names with the 2026-09-01 closure spec.
-- Forward-only: preserve existing rows, backfill direct audit columns best-effort,
-- and do not change product stock quantities.

ALTER TABLE "Order" RENAME COLUMN "cancellationReason" TO "cancellationReasonCode";
ALTER TABLE "Order" RENAME COLUMN "cancelledById" TO "cancelledByUserId";
ALTER TABLE "Order" RENAME CONSTRAINT "Order_cancelledById_fkey" TO "Order_cancelledByUserId_fkey";
ALTER TABLE "Order" ADD COLUMN "cancellationNote" TEXT;

UPDATE "Order"
SET "cancellationReasonCode" = CASE
    WHEN "cancellationReasonCode" IS NULL OR btrim("cancellationReasonCode") = '' THEN NULL
    WHEN lower("cancellationReasonCode") IN ('payment declined', 'payment_declined') THEN 'payment_declined'
    WHEN lower("cancellationReasonCode") IN ('payment voided', 'payment_voided') THEN 'payment_voided'
    WHEN lower("cancellationReasonCode") IN ('payment error', 'payment_error') THEN 'payment_error'
    WHEN lower("cancellationReasonCode") IN ('reservation timeout', 'reservation_timeout') THEN 'reservation_timeout'
    WHEN lower("cancellationReasonCode") LIKE 'administrative cancellation:%' THEN
        NULLIF(btrim(regexp_replace("cancellationReasonCode", '^[Aa]dministrative cancellation:\s*', '')), '')
    ELSE "cancellationReasonCode"
END;

WITH latest_cancel AS (
    SELECT DISTINCT ON ("orderId")
        "orderId",
        "actorId",
        metadata
    FROM "OrderEvent"
    WHERE type = 'order.cancelled'
    ORDER BY "orderId", "createdAt" DESC, id DESC
)
UPDATE "Order" AS o
SET
    "cancellationReasonCode" = COALESCE(NULLIF(latest_cancel.metadata->>'reasonCode', ''), o."cancellationReasonCode"),
    "cancellationNote" = COALESCE(NULLIF(latest_cancel.metadata->>'note', ''), o."cancellationNote"),
    "cancelledByUserId" = COALESCE(o."cancelledByUserId", latest_cancel."actorId")
FROM latest_cancel
WHERE latest_cancel."orderId" = o.id
  AND (o."cancelledAt" IS NOT NULL OR o.status = 'cancelled');

ALTER TABLE "InventoryReservation"
    ADD COLUMN "consumedAt" TIMESTAMP(3),
    ADD COLUMN "releasedAt" TIMESTAMP(3),
    ADD COLUMN "returnedAt" TIMESTAMP(3),
    ADD COLUMN "releaseReason" TEXT;

WITH consumed_events AS (
    SELECT DISTINCT ON (metadata->>'reservationId')
        metadata->>'reservationId' AS "reservationId",
        "createdAt"
    FROM "OrderEvent"
    WHERE type = 'inventory.consumed'
      AND metadata ? 'reservationId'
    ORDER BY metadata->>'reservationId', "createdAt" DESC, id DESC
)
UPDATE "InventoryReservation" AS reservation
SET "consumedAt" = COALESCE(consumed_events."createdAt", reservation."consumedAt")
FROM consumed_events
WHERE consumed_events."reservationId" = reservation.id
  AND reservation.status IN ('consumed', 'returned');

-- A movement remains authoritative when the corresponding OrderEvent is absent.
WITH consumed_movements AS (
    SELECT "reservationId", MIN("createdAt") AS "createdAt"
    FROM "InventoryMovement"
    WHERE type = 'consume' AND "reservationId" IS NOT NULL
    GROUP BY "reservationId"
)
UPDATE "InventoryReservation" AS reservation
SET "consumedAt" = COALESCE(reservation."consumedAt", consumed_movements."createdAt")
FROM consumed_movements
WHERE consumed_movements."reservationId" = reservation.id
  AND reservation.status IN ('consumed', 'returned');

UPDATE "InventoryReservation"
SET "consumedAt" = COALESCE("consumedAt", "updatedAt")
WHERE status IN ('consumed', 'returned')
  AND "consumedAt" IS NULL;

WITH released_events AS (
    SELECT DISTINCT ON (metadata->>'reservationId')
        metadata->>'reservationId' AS "reservationId",
        metadata->>'reason' AS reason,
        "createdAt"
    FROM "OrderEvent"
    WHERE type = 'inventory.released'
      AND metadata ? 'reservationId'
    ORDER BY metadata->>'reservationId', "createdAt" DESC, id DESC
)
UPDATE "InventoryReservation" AS reservation
SET
    "releasedAt" = COALESCE(released_events."createdAt", reservation."releasedAt"),
    "releaseReason" = COALESCE(NULLIF(released_events.reason, ''), reservation."releaseReason")
FROM released_events
WHERE released_events."reservationId" = reservation.id
  AND reservation.status = 'released';

WITH released_movements AS (
    SELECT DISTINCT ON ("reservationId")
        "reservationId",
        reason,
        "createdAt"
    FROM "InventoryMovement"
    WHERE type = 'release'
      AND "reservationId" IS NOT NULL
    ORDER BY "reservationId", "createdAt" DESC, id DESC
)
UPDATE "InventoryReservation" AS reservation
SET
    "releasedAt" = COALESCE(reservation."releasedAt", released_movements."createdAt"),
    "releaseReason" = COALESCE(reservation."releaseReason", NULLIF(released_movements.reason, ''))
FROM released_movements
WHERE released_movements."reservationId" = reservation.id
  AND reservation.status = 'released';

UPDATE "InventoryReservation"
SET "releasedAt" = COALESCE("releasedAt", "updatedAt")
WHERE status = 'released'
  AND "releasedAt" IS NULL;

WITH returned_events AS (
    SELECT DISTINCT ON (metadata->>'reservationId')
        metadata->>'reservationId' AS "reservationId",
        metadata->>'reason' AS reason,
        "createdAt"
    FROM "OrderEvent"
    WHERE type = 'inventory.returned'
      AND metadata ? 'reservationId'
    ORDER BY metadata->>'reservationId', "createdAt" DESC, id DESC
)
UPDATE "InventoryReservation" AS reservation
SET
    "returnedAt" = COALESCE(returned_events."createdAt", reservation."returnedAt"),
    "releaseReason" = COALESCE(NULLIF(returned_events.reason, ''), reservation."releaseReason")
FROM returned_events
WHERE returned_events."reservationId" = reservation.id
  AND reservation.status = 'returned';

WITH returned_movements AS (
    SELECT DISTINCT ON ("reservationId")
        "reservationId",
        reason,
        "createdAt"
    FROM "InventoryMovement"
    WHERE type = 'return'
      AND "reservationId" IS NOT NULL
    ORDER BY "reservationId", "createdAt" DESC, id DESC
)
UPDATE "InventoryReservation" AS reservation
SET
    "returnedAt" = COALESCE(reservation."returnedAt", returned_movements."createdAt"),
    "releaseReason" = COALESCE(reservation."releaseReason", NULLIF(returned_movements.reason, ''))
FROM returned_movements
WHERE returned_movements."reservationId" = reservation.id
  AND reservation.status = 'returned';

UPDATE "InventoryReservation"
SET "returnedAt" = COALESCE("returnedAt", "updatedAt")
WHERE status = 'returned'
  AND "returnedAt" IS NULL;

ALTER TABLE "PaymentRefund" RENAME COLUMN "actorId" TO "recordedByUserId";
ALTER TABLE "PaymentRefund" RENAME COLUMN "createdAt" TO "recordedAt";
ALTER TABLE "PaymentRefund" RENAME CONSTRAINT "PaymentRefund_actorId_fkey" TO "PaymentRefund_recordedByUserId_fkey";
ALTER INDEX IF EXISTS "PaymentRefund_actorId_idx" RENAME TO "PaymentRefund_recordedByUserId_idx";

ALTER TYPE "InventoryMovementType" RENAME VALUE 'reserve' TO 'reservation_created';
ALTER TYPE "InventoryMovementType" RENAME VALUE 'consume' TO 'reservation_consumed';
ALTER TYPE "InventoryMovementType" RENAME VALUE 'release' TO 'reservation_released';
ALTER TYPE "InventoryMovementType" RENAME VALUE 'return' TO 'reservation_returned';
