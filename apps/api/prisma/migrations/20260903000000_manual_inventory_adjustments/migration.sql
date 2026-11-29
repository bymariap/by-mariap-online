-- Manual product adjustments have no order. Keep the existing foreign key;
-- PostgreSQL still validates every non-null orderId and preserves all rows.
ALTER TYPE "InventoryMovementType" ADD VALUE 'manual_adjustment';
ALTER TABLE "InventoryMovement" ALTER COLUMN "orderId" DROP NOT NULL;
