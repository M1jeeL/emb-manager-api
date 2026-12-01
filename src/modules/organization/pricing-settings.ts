/**
 * Costos del taller y tarifas para el precio sugerido de bordados.
 * Se guarda como JSON en Organization.pricingSettings; los valores que
 * falten se completan con estos valores por defecto.
 */
export interface PricingCost {
  name: string;
  amount: number;
}

export interface PricingSettings {
  /** Costos fijos mensuales (arriendo, luz, mantención, etc.). */
  monthlyCosts: PricingCost[];
  /** Horas al mes que la máquina realmente borda. */
  productiveHoursPerMonth: number;

  // Máquina
  rpm: number;
  /** % de la velocidad nominal que se logra en la práctica (cortes, cambios, paradas). */
  efficiencyPercent: number;
  heads: number;
  /** Minutos por cambio de color. */
  colorChangeMinutes: number;
  /** Minutos por pasada para cargar y descargar prendas. */
  loadMinutesPerCycle: number;

  // Materiales (precios de compra)
  materialsIncludeVat: boolean;
  threadConePrice: number;
  threadConeMeters: number;
  bobbinConePrice: number;
  bobbinConeMeters: number;
  /** Metros de hilo superior por cada 1.000 puntadas. */
  threadMetersPer1000: number;
  /** Metros de hilo de bobina por cada 1.000 puntadas. */
  bobbinMetersPer1000: number;
  stabilizerRollPrice: number;
  stabilizerRollWidthCm: number;
  stabilizerRollLengthM: number;
  /** Lado del corte cuadrado de entretela por prenda. */
  stabilizerPieceCm: number;

  // Tarifas
  basePrice: number;
  pricePer1000: number;
  includedColors: number;
  pricePerExtraColor: number;
  minimumPrice: number;
  /** Cargo de puesta en marcha que se reparte en pedidos con menos prendas que cabezales. */
  setupFee: number;
  digitizingMinimum: number;
  /** Meta de ingreso por hora de máquina. */
  targetHourlyRevenue: number;
  /** Los precios se redondean hacia arriba a este múltiplo. */
  roundTo: number;
}

export const DEFAULT_PRICING_SETTINGS: PricingSettings = {
  monthlyCosts: [
    { name: 'Arriendo', amount: 450_000 },
    { name: 'Luz', amount: 70_000 },
    { name: 'Agua', amount: 20_000 },
    { name: 'Transporte', amount: 90_000 },
    { name: 'Mantención (prorrateada)', amount: 50_000 },
  ],
  productiveHoursPerMonth: 120,

  rpm: 800,
  efficiencyPercent: 65,
  heads: 9,
  colorChangeMinutes: 0.15,
  loadMinutesPerCycle: 2,

  materialsIncludeVat: false,
  threadConePrice: 1_290,
  threadConeMeters: 4_000,
  bobbinConePrice: 7_000,
  bobbinConeMeters: 27_432, // 30.000 yardas
  threadMetersPer1000: 5,
  bobbinMetersPer1000: 1.7,
  stabilizerRollPrice: 40_000,
  stabilizerRollWidthCm: 150,
  stabilizerRollLengthM: 100,
  stabilizerPieceCm: 20,

  basePrice: 400,
  pricePer1000: 80,
  includedColors: 3,
  pricePerExtraColor: 50,
  minimumPrice: 500,
  setupFee: 3_000,
  digitizingMinimum: 3_000,
  targetHourlyRevenue: 25_000,
  roundTo: 10,
};

const NUMBER_KEYS = Object.entries(DEFAULT_PRICING_SETTINGS)
  .filter(([, value]) => typeof value === 'number')
  .map(([key]) => key) as Array<keyof PricingSettings>;

/** Combina lo guardado con los valores por defecto, descartando datos inválidos. */
export function resolvePricingSettings(stored: unknown): PricingSettings {
  const source =
    stored && typeof stored === 'object'
      ? (stored as Record<string, unknown>)
      : {};
  const result: PricingSettings = { ...DEFAULT_PRICING_SETTINGS };
  const target = result as unknown as Record<string, unknown>;

  for (const key of NUMBER_KEYS) {
    const value = source[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0)
      target[key] = value;
  }

  if (typeof source.materialsIncludeVat === 'boolean') {
    result.materialsIncludeVat = source.materialsIncludeVat;
  }

  if (Array.isArray(source.monthlyCosts)) {
    result.monthlyCosts = source.monthlyCosts
      .filter(
        (cost): cost is PricingCost =>
          !!cost &&
          typeof (cost as PricingCost).name === 'string' &&
          typeof (cost as PricingCost).amount === 'number' &&
          Number.isFinite((cost as PricingCost).amount),
      )
      .map((cost) => ({
        name: cost.name.trim().slice(0, 60),
        amount: Math.max(0, cost.amount),
      }))
      .slice(0, 30);
  }

  return result;
}
