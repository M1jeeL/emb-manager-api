import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';

import { PrismaService } from '../../prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import {
  OrderStatus,
  PaymentStatus,
  TaxDocumentType,
} from '../../generated/prisma/enums.js';

import {
  IssueTaxDocumentDto,
  VoidTaxDocumentDto,
} from './dto/issue-tax-document.dto.js';
import {
  BillingDocumentsQueryDto,
  BillingPendingQueryDto,
} from './dto/billing-query.dto.js';

const TIME_ZONE = 'America/Santiago';
const VAT_RATE = new Prisma.Decimal('0.19');
const BILLABLE_STATUSES = [
  OrderStatus.PENDING,
  OrderStatus.IN_PROGRESS,
  OrderStatus.READY,
  OrderStatus.DELIVERED,
];

const customerSelect = {
  id: true,
  name: true,
  companyName: true,
  taxId: true,
  businessActivity: true,
  address: true,
  city: true,
  email: true,
  phone: true,
} satisfies Prisma.CustomerSelect;

const billingOrderSelect = {
  id: true,
  orderNumber: true,
  status: true,
  orderedAt: true,
  deliveredAt: true,
  taxDocumentType: true,
  subtotal: true,
  discount: true,
  taxAmount: true,
  total: true,
  paidAmount: true,
  paymentStatus: true,
  customerId: true,
  items: {
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      quantity: true,
      description: true,
      subtotal: true,
      garment: { select: { name: true } },
      logos: {
        orderBy: { createdAt: 'asc' },
        select: { logoName: true, quantity: true, unitPrice: true },
      },
    },
  },
} satisfies Prisma.OrderSelect;

/**
 * Facturación: agrupa pedidos pendientes de boleta/factura por cliente,
 * registra un documento del SII que cubre varios pedidos y lleva el
 * historial de documentos emitidos.
 *
 * Un documento agrupado se guarda como varios pedidos que comparten
 * tipo + folio + fecha de emisión.
 */
@Injectable()
export class BillingService {
  constructor(private readonly prisma: PrismaService) {}

  private readonly writeTransactionOptions = {
    maxWait: 10_000,
    timeout: 20_000,
    isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
  };

  // ============================================================
  // PENDIENTES (agrupados por cliente)
  // ============================================================

  async pending(organizationId: string, query: BillingPendingQueryDto) {
    const where: Prisma.OrderWhereInput = {
      organizationId,
      status: { in: BILLABLE_STATUSES },
      taxDocumentIssuedAt: null,
      taxDocumentType: { not: TaxDocumentType.NONE },
    };

    if (query.month) {
      const { start, end } = this.monthRange(query.month);
      where.OR = [
        { deliveredAt: { gte: start, lt: end } },
        { deliveredAt: null, orderedAt: { gte: start, lt: end } },
      ];
    }

    const orders = await this.prisma.order.findMany({
      where,
      orderBy: [{ orderNumber: 'asc' }],
      take: 500,
      select: { ...billingOrderSelect, customer: { select: customerSelect } },
    });

    const groups = new Map<
      string,
      {
        customer: (typeof orders)[number]['customer'];
        orders: Omit<(typeof orders)[number], 'customer'>[];
      }
    >();

    for (const { customer, ...order } of orders) {
      const group = groups.get(customer.id) ?? { customer, orders: [] };
      group.orders.push(order);
      groups.set(customer.id, group);
    }

    return [...groups.values()]
      .map((group) => ({
        ...group,
        total: group.orders
          .reduce((sum, order) => sum.plus(order.total), new Prisma.Decimal(0))
          .toString(),
      }))
      .sort((a, b) => Number(b.total) - Number(a.total));
  }

  // ============================================================
  // PEDIDOS PARA LA FICHA (selección explícita)
  // ============================================================

  async selection(organizationId: string, orderIds: string[]) {
    if (orderIds.length === 0) {
      throw new BadRequestException('Selecciona al menos un pedido.');
    }

    const orders = await this.prisma.order.findMany({
      where: { organizationId, id: { in: orderIds } },
      orderBy: { orderNumber: 'asc' },
      select: {
        ...billingOrderSelect,
        taxDocumentNumber: true,
        taxDocumentIssuedAt: true,
        customer: { select: customerSelect },
      },
    });

    if (orders.length === 0) {
      throw new BadRequestException(
        'No se encontraron los pedidos seleccionados.',
      );
    }

    const customerIds = new Set(orders.map((order) => order.customerId));
    if (customerIds.size > 1) {
      throw new BadRequestException(
        'Una boleta o factura solo puede incluir pedidos de un mismo cliente.',
      );
    }

    return {
      customer: orders[0].customer,
      orders: orders.map((order) => {
        const { customer, ...rest } = order;
        void customer;
        return rest;
      }),
    };
  }

  // ============================================================
  // EMITIR (registrar folio para uno o varios pedidos)
  // ============================================================

  async issue(
    organizationId: string,
    userId: string,
    dto: IssueTaxDocumentDto,
  ) {
    const type =
      dto.type === 'FACTURA' ? TaxDocumentType.FACTURA : TaxDocumentType.BOLETA;
    const number = dto.number.trim();

    if (!number) {
      throw new BadRequestException('Ingresa el folio del documento.');
    }

    const issuedAt = this.issuedAtFrom(dto.issuedAt);

    const result = await this.prisma.$transaction(async (tx) => {
      const orders = await tx.order.findMany({
        where: { organizationId, id: { in: dto.orderIds } },
        orderBy: { orderNumber: 'asc' },
        select: {
          id: true,
          orderNumber: true,
          status: true,
          customerId: true,
          subtotal: true,
          discount: true,
          total: true,
          taxAmount: true,
          paidAmount: true,
          taxDocumentType: true,
          taxDocumentIssuedAt: true,
          customer: { select: { name: true, taxId: true } },
          _count: { select: { items: true } },
        },
      });

      if (orders.length !== dto.orderIds.length) {
        throw new BadRequestException(
          'Algunos pedidos no existen o fueron eliminados.',
        );
      }

      if (new Set(orders.map((order) => order.customerId)).size > 1) {
        throw new BadRequestException(
          'Una boleta o factura solo puede incluir pedidos de un mismo cliente.',
        );
      }

      const customer = orders[0].customer;

      if (type === TaxDocumentType.FACTURA && !customer.taxId) {
        throw new BadRequestException(
          `Para emitir factura, registra el RUT de ${customer.name} en su ficha.`,
        );
      }

      for (const order of orders) {
        if (
          !BILLABLE_STATUSES.includes(
            order.status as (typeof BILLABLE_STATUSES)[number],
          )
        ) {
          throw new ConflictException(
            `El pedido #${order.orderNumber} es una cotización o está cancelado.`,
          );
        }
        if (order.taxDocumentIssuedAt) {
          throw new ConflictException(
            `El pedido #${order.orderNumber} ya tiene su documento emitido.`,
          );
        }
        if (order._count.items === 0) {
          throw new ConflictException(
            `El pedido #${order.orderNumber} no tiene detalle. Registra sus prendas antes de facturar.`,
          );
        }
      }

      const duplicated = await tx.order.findFirst({
        where: {
          organizationId,
          taxDocumentType: type,
          taxDocumentNumber: number,
          id: { notIn: dto.orderIds },
        },
        select: { orderNumber: true },
      });

      if (duplicated) {
        throw new ConflictException(
          `El folio ${number} ya está registrado en el pedido #${duplicated.orderNumber}.`,
        );
      }

      const bases = orders.map((order) => order.subtotal.minus(order.discount));
      const document = this.documentTotals(bases, type);

      for (const [index, order] of orders.entries()) {
        const base = bases[index];
        const taxAmount = document.taxes[index];
        const total =
          type === TaxDocumentType.FACTURA ? base.plus(taxAmount) : base;

        if (total.lessThan(order.paidAmount)) {
          throw new ConflictException(
            `Con ${type === TaxDocumentType.FACTURA ? 'factura' : 'boleta'}, el total del pedido #${order.orderNumber} quedaría bajo lo ya pagado.`,
          );
        }

        const typeChanged = order.taxDocumentType !== type;
        const totalChanged =
          !total.equals(order.total) || !taxAmount.equals(order.taxAmount);

        if (typeChanged || totalChanged) {
          const latest = await tx.orderCommercialRevision.findFirst({
            where: { orderId: order.id },
            orderBy: { revision: 'desc' },
            select: { revision: true },
          });

          await tx.orderCommercialRevision.create({
            data: {
              orderId: order.id,
              revision: (latest?.revision ?? 0) + 1,
              subtotal: order.subtotal,
              discount: order.discount,
              taxAmount,
              total,
              reason: typeChanged
                ? `Incluido en ${this.label(type)} N° ${number}`
                : `IVA ajustado al total de ${this.label(type)} N° ${number}`,
              changedByUserId: userId,
            },
          });
        }

        await tx.order.update({
          where: { id: order.id },
          data: {
            taxDocumentType: type,
            taxRate: VAT_RATE,
            taxAmount,
            total,
            paymentStatus: this.paymentStatusFor(order.paidAmount, total),
            taxDocumentNumber: number,
            taxDocumentIssuedAt: issuedAt,
          },
          select: { id: true },
        });
      }

      await tx.auditLog.create({
        data: {
          organizationId,
          userId,
          action: 'CREATE',
          entityType: 'TaxDocument',
          entityId: orders[0].id,
          afterData: {
            type,
            number,
            issuedAt: issuedAt.toISOString(),
            orders: orders.map((order) => order.orderNumber),
            net: document.net.toString(),
            tax: document.tax.toString(),
            total: document.total.toString(),
          },
        },
      });

      return {
        type,
        number,
        issuedAt,
        orderNumbers: orders.map((order) => order.orderNumber),
        net: document.net.toString(),
        taxAmount: document.tax.toString(),
        total: document.total.toString(),
      };
    }, this.writeTransactionOptions);

    return result;
  }

  // ============================================================
  // DESHACER (el documento se anuló o se registró por error)
  // ============================================================

  async voidDocument(
    organizationId: string,
    userId: string,
    dto: VoidTaxDocumentDto,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const orders = await tx.order.findMany({
        where: {
          organizationId,
          id: { in: dto.orderIds },
          taxDocumentIssuedAt: { not: null },
        },
        select: {
          id: true,
          orderNumber: true,
          taxDocumentType: true,
          taxDocumentNumber: true,
          taxDocumentIssuedAt: true,
        },
      });

      if (orders.length === 0) {
        throw new BadRequestException(
          'Los pedidos no tienen un documento emitido.',
        );
      }

      await tx.order.updateMany({
        where: { organizationId, id: { in: orders.map((order) => order.id) } },
        data: { taxDocumentNumber: null, taxDocumentIssuedAt: null },
      });

      await tx.auditLog.create({
        data: {
          organizationId,
          userId,
          action: 'DELETE',
          entityType: 'TaxDocument',
          entityId: orders[0].id,
          beforeData: {
            type: orders[0].taxDocumentType,
            number: orders[0].taxDocumentNumber,
            issuedAt: orders[0].taxDocumentIssuedAt?.toISOString() ?? null,
            orders: orders.map((order) => order.orderNumber),
          },
        },
      });

      return { reopened: orders.length };
    }, this.writeTransactionOptions);
  }

  // ============================================================
  // HISTORIAL DE DOCUMENTOS EMITIDOS
  // ============================================================

  async documents(organizationId: string, query: BillingDocumentsQueryDto) {
    const limit = query.limit ?? 30;

    const orders = await this.prisma.order.findMany({
      where: {
        organizationId,
        taxDocumentIssuedAt: { not: null },
        taxDocumentType: { not: TaxDocumentType.NONE },
      },
      orderBy: [{ taxDocumentIssuedAt: 'desc' }, { orderNumber: 'asc' }],
      take: limit * 8,
      select: {
        id: true,
        orderNumber: true,
        taxDocumentType: true,
        taxDocumentNumber: true,
        taxDocumentIssuedAt: true,
        subtotal: true,
        discount: true,
        taxAmount: true,
        total: true,
        customer: {
          select: { id: true, name: true, companyName: true, taxId: true },
        },
      },
    });

    type DocumentRow = {
      key: string;
      type: TaxDocumentType;
      number: string | null;
      issuedAt: Date;
      customer: (typeof orders)[number]['customer'];
      orders: { id: string; orderNumber: number }[];
      net: Prisma.Decimal;
      taxAmount: Prisma.Decimal;
      total: Prisma.Decimal;
    };

    const documents = new Map<string, DocumentRow>();

    for (const order of orders) {
      const key = order.taxDocumentNumber
        ? `${order.taxDocumentType}:${order.taxDocumentNumber}`
        : `order:${order.id}`;

      const document = documents.get(key) ?? {
        key,
        type: order.taxDocumentType,
        number: order.taxDocumentNumber,
        issuedAt: order.taxDocumentIssuedAt!,
        customer: order.customer,
        orders: [],
        net: new Prisma.Decimal(0),
        taxAmount: new Prisma.Decimal(0),
        total: new Prisma.Decimal(0),
      };

      const base = order.subtotal.minus(order.discount);
      document.orders.push({ id: order.id, orderNumber: order.orderNumber });
      document.net = document.net.plus(
        order.taxDocumentType === TaxDocumentType.BOLETA
          ? base.minus(order.taxAmount)
          : base,
      );
      document.taxAmount = document.taxAmount.plus(order.taxAmount);
      document.total = document.total.plus(order.total);
      documents.set(key, document);
    }

    return [...documents.values()].slice(0, limit).map((document) => ({
      ...document,
      net: document.net.toString(),
      taxAmount: document.taxAmount.toString(),
      total: document.total.toString(),
    }));
  }

  // ============================================================
  // HELPERS
  // ============================================================

  /**
   * Totales del documento completo y reparto del IVA entre los pedidos.
   *
   * El SII calcula el IVA sobre el total del documento, no pedido por
   * pedido. Para que la suma de los pedidos coincida exactamente con el
   * documento, el IVA se reparte con el método del mayor resto: cada
   * pedido recibe la parte entera de su IVA exacto y los pesos que faltan
   * van a los pedidos con mayor fracción.
   */
  documentTotals(bases: Prisma.Decimal[], type: TaxDocumentType) {
    const round = (value: Prisma.Decimal) =>
      value.toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP);

    const sum = bases.reduce(
      (acc, base) => acc.plus(base),
      new Prisma.Decimal(0),
    );

    let tax: Prisma.Decimal;
    let net: Prisma.Decimal;
    let total: Prisma.Decimal;
    let exact: Prisma.Decimal[];

    if (type === TaxDocumentType.FACTURA) {
      net = sum;
      tax = round(sum.mul(VAT_RATE));
      total = net.plus(tax);
      exact = bases.map((base) => base.mul(VAT_RATE));
    } else {
      total = sum;
      net = round(sum.div(VAT_RATE.plus(1)));
      tax = total.minus(net);
      exact = bases.map((base) => base.minus(base.div(VAT_RATE.plus(1))));
    }

    const taxes = exact.map((value) => value.floor());
    let missing = tax
      .minus(
        taxes.reduce((acc, value) => acc.plus(value), new Prisma.Decimal(0)),
      )
      .toNumber();

    const byRemainder = exact
      .map((value, index) => ({ index, remainder: value.minus(value.floor()) }))
      .sort((a, b) => b.remainder.comparedTo(a.remainder) || a.index - b.index);

    for (const { index } of byRemainder) {
      if (missing <= 0) break;
      taxes[index] = taxes[index].plus(1);
      missing -= 1;
    }

    return { net, tax, total, taxes };
  }

  private paymentStatusFor(paid: Prisma.Decimal, total: Prisma.Decimal) {
    if (paid.lessThanOrEqualTo(0)) return PaymentStatus.UNPAID;
    return paid.greaterThanOrEqualTo(total)
      ? PaymentStatus.PAID
      : PaymentStatus.PARTIAL;
  }

  private label(type: TaxDocumentType) {
    return type === TaxDocumentType.FACTURA ? 'factura' : 'boleta';
  }

  private issuedAtFrom(date?: string) {
    const today = this.localDate(new Date());
    if (!date || date === today) return new Date();
    if (date > today) {
      throw new BadRequestException('La fecha de emisión no puede ser futura.');
    }
    // Mediodía en Chile para que la fecha no cambie por zona horaria.
    return this.localMidnight(date, 12);
  }

  private localDate(value: Date) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(
      value,
    );
  }

  /** Instante UTC que corresponde a la hora indicada de un día en Chile. */
  private localMidnight(date: string, hour = 0) {
    const guess = new Date(`${date}T${String(hour).padStart(2, '0')}:00:00Z`);
    const offsetPart = new Intl.DateTimeFormat('en-US', {
      timeZone: TIME_ZONE,
      timeZoneName: 'longOffset',
    })
      .formatToParts(guess)
      .find((part) => part.type === 'timeZoneName')?.value;
    const match = offsetPart?.match(/GMT([+-])(\d{2}):(\d{2})/);
    const offsetMinutes = match
      ? (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3]))
      : 0;
    return new Date(guess.getTime() - offsetMinutes * 60_000);
  }

  private monthRange(month: string) {
    const [year, monthNumber] = month.split('-').map(Number);
    const next =
      monthNumber === 12
        ? `${year + 1}-01`
        : `${year}-${String(monthNumber + 1).padStart(2, '0')}`;
    return {
      start: this.localMidnight(`${month}-01`),
      end: this.localMidnight(`${next}-01`),
    };
  }
}
