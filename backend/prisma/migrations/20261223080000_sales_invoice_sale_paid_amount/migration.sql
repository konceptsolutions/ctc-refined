-- Preserve invoice-time paid amount separately from later receipt-voucher allocations.
ALTER TABLE "SalesInvoice" ADD COLUMN IF NOT EXISTS "salePaidAmount" DOUBLE PRECISION NOT NULL DEFAULT 0;

UPDATE "SalesInvoice"
SET "salePaidAmount" = COALESCE("paidAmount", 0)
WHERE COALESCE("salePaidAmount", 0) = 0
  AND COALESCE("paidAmount", 0) > 0;
