-- Costos y tarifas del taller para el precio sugerido de bordados.
ALTER TABLE "organizations" ADD COLUMN "pricingSettings" JSONB;

-- Cantidad de colores del diseño (influye en el tiempo y el precio).
ALTER TABLE "logo_versions" ADD COLUMN "colorCount" INTEGER;
