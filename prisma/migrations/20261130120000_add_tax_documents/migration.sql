-- Documento tributario por pedido (boleta / factura / sin documento) e IVA.
CREATE TYPE "TaxDocumentType" AS ENUM ('NONE', 'BOLETA', 'FACTURA');

ALTER TABLE "orders"
  ADD COLUMN "taxDocumentType" "TaxDocumentType" NOT NULL DEFAULT 'NONE',
  ADD COLUMN "taxRate" DECIMAL(5,4) NOT NULL DEFAULT 0,
  ADD COLUMN "taxAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN "taxDocumentNumber" TEXT,
  ADD COLUMN "taxDocumentIssuedAt" TIMESTAMP(3);

CREATE INDEX "orders_organizationId_taxDocumentType_taxDocumentIssuedAt_idx"
  ON "orders"("organizationId", "taxDocumentType", "taxDocumentIssuedAt");

ALTER TABLE "order_commercial_revisions"
  ADD COLUMN "taxAmount" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- Giro comercial del cliente (necesario para factura).
ALTER TABLE "customers" ADD COLUMN "businessActivity" TEXT;
