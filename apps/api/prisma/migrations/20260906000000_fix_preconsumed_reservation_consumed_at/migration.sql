-- Correct consumedAt for reservations that were created already consumed.
--
-- tryAcquireConsumed (late approval after expiry/provider cancellation) and the
-- historical backfill create reservations directly in status `consumed`: stock
-- is owned at creation and no `inventory.consumed` event or
-- `reservation_consumed` movement is ever written. For those rows migration
-- 20260905000000 had no consume evidence and fell back to `updatedAt`, which for
-- a reservation returned later is the return time (consumedAt = returnedAt).
--
-- Consumption of such a reservation happened when it was created, so use
-- `createdAt`. Reservations with consume evidence keep their value. Forward-only
-- and idempotent; it does not touch stock, movements or events.

UPDATE "InventoryReservation" AS reservation
SET "consumedAt" = reservation."createdAt"
WHERE reservation.status IN ('consumed', 'returned')
  AND reservation."consumedAt" IS DISTINCT FROM reservation."createdAt"
  AND NOT EXISTS (
      SELECT 1
      FROM "OrderEvent" AS event
      WHERE event.type = 'inventory.consumed'
        AND event.metadata->>'reservationId' = reservation.id
  )
  AND NOT EXISTS (
      SELECT 1
      FROM "InventoryMovement" AS movement
      WHERE movement.type = 'reservation_consumed'
        AND movement."reservationId" = reservation.id
  );
