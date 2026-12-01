import { Prisma } from '../../generated/prisma/client.js';
import { TaxDocumentType } from '../../generated/prisma/enums.js';
import { BillingService } from './billing.service.js';

describe('BillingService.documentTotals', () => {
  const service = new BillingService({} as never);
  const d = (value: number) => new Prisma.Decimal(value);
  const sum = (values: Prisma.Decimal[]) =>
    values.reduce((acc, value) => acc.plus(value), d(0)).toNumber();

  it('factura: IVA sobre el total y repartido sin diferencias', () => {
    // 3 × 1.003 neto: por pedido 190,57 → 191 c/u = 573; documento 3.009 × 0,19 = 571,71 → 572
    const result = service.documentTotals(
      [d(1003), d(1003), d(1003)],
      TaxDocumentType.FACTURA,
    );
    expect(result.net.toNumber()).toBe(3009);
    expect(result.tax.toNumber()).toBe(572);
    expect(result.total.toNumber()).toBe(3581);
    expect(sum(result.taxes)).toBe(572);
  });

  it('boleta: total igual a la suma y IVA contenido repartido', () => {
    const result = service.documentTotals(
      [d(9350), d(11000), d(4990)],
      TaxDocumentType.BOLETA,
    );
    expect(result.total.toNumber()).toBe(25340);
    expect(result.net.toNumber()).toBe(21294);
    expect(result.tax.toNumber()).toBe(4046);
    expect(sum(result.taxes)).toBe(4046);
  });

  it('un solo pedido da el mismo resultado que el cálculo individual', () => {
    const result = service.documentTotals([d(20000)], TaxDocumentType.FACTURA);
    expect(result.taxes[0].toNumber()).toBe(3800);
  });
});
