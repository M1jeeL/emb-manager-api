import { BadRequestException, ConflictException } from '@nestjs/common';

import { Prisma } from '../../generated/prisma/client.js';
import { OrderStatus } from '../../generated/prisma/enums.js';
import { OrdersService } from './orders.service.js';

const D = (value: number | string) => new Prisma.Decimal(value);

function buildOrder(overrides: Record<string, unknown> = {}) {
  return {
    id: 'order-1',
    status: OrderStatus.QUOTE,
    customerId: 'customer-1',
    subtotal: D(10000),
    discount: D(0),
    total: D(10000),
    paidAmount: D(0),
    items: [
      {
        id: 'item-1',
        garmentId: 'garment-1',
        description: null,
        size: 'M',
        color: null,
        quantity: 10,
        subtotal: D(10000),
        notes: null,
        garment: { name: 'Polera' },
        logos: [
          {
            id: 'oil-1',
            logoId: 'logo-1',
            logoName: 'Logo pecho',
            unitPrice: D(1000),
            quantity: 10,
            placement: 'Pecho',
          },
        ],
        productionJobs: [] as Array<{ orderItemLogoId: string | null; quantity: number }>,
      },
    ],
    ...overrides,
  };
}

function setup(order: ReturnType<typeof buildOrder>) {
  const tx = {
    order: {
      findFirst: jest.fn().mockResolvedValue(order),
      update: jest.fn().mockResolvedValue({}),
      findUniqueOrThrow: jest.fn().mockResolvedValue({ id: order.id }),
    },
    garment: {
      findFirst: jest.fn().mockResolvedValue({ id: 'garment-1', active: true }),
    },
    logo: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'logo-2',
        name: 'Logo espalda',
        currentPrice: D(2500),
        status: 'ACTIVE',
        customerId: 'customer-1',
      }),
    },
    orderItem: {
      update: jest.fn(),
      create: jest.fn().mockResolvedValue({ id: 'item-new' }),
      deleteMany: jest.fn(),
    },
    orderItemLogo: { update: jest.fn(), createMany: jest.fn(), deleteMany: jest.fn() },
    orderCommercialRevision: {
      findFirst: jest.fn().mockResolvedValue({ revision: 1 }),
      create: jest.fn(),
    },
    auditLog: { create: jest.fn() },
  };

  const prisma = {
    $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx)),
    order: { findFirst: jest.fn().mockResolvedValue({ id: order.id }) },
  };
  const productions = {
    recalculateOrderItemState: jest.fn(),
    recalculateOrderStateOnly: jest.fn(),
  };

  const service = new OrdersService(prisma as never, productions as never);
  return { service, tx, productions };
}

const keepItem = (changes: Record<string, unknown> = {}, logoChanges: Record<string, unknown> = {}) => ({
  id: 'item-1',
  garmentId: 'garment-1',
  quantity: 10,
  logos: [{ id: 'oil-1', quantity: 10, ...logoChanges }],
  ...changes,
});

describe('OrdersService.updateItems', () => {
  it('recalcula totales y registra revisión al cambiar cantidad y precio', async () => {
    const { service, tx } = setup(buildOrder());

    await service.updateItems('org', 'user', 'order-1', {
      items: [keepItem({ quantity: 20 }, { quantity: 20, unitPrice: '900' })],
    });

    const orderUpdate = tx.order.update.mock.calls[0][0].data;
    expect(orderUpdate.subtotal.toNumber()).toBe(18000);
    expect(orderUpdate.total.toNumber()).toBe(18000);
    expect(tx.orderItemLogo.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'oil-1' } }),
    );
    expect(tx.orderCommercialRevision.create.mock.calls[0][0].data.revision).toBe(2);
  });

  it('agrega una prenda nueva con logo del catálogo y precio vigente', async () => {
    const { service, tx } = setup(buildOrder());

    await service.updateItems('org', 'user', 'order-1', {
      items: [
        keepItem(),
        { garmentId: 'garment-1', quantity: 4, logos: [{ logoId: 'logo-2', quantity: 4 }] },
      ],
    });

    expect(tx.orderItem.create).toHaveBeenCalled();
    expect(tx.order.update.mock.calls[0][0].data.total.toNumber()).toBe(20000);
  });

  it('exige motivo cuando la cotización ya fue aceptada', async () => {
    const { service } = setup(buildOrder({ status: OrderStatus.PENDING }));

    await expect(
      service.updateItems('org', 'user', 'order-1', { items: [keepItem()] }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('bloquea pedidos entregados', async () => {
    const { service } = setup(buildOrder({ status: OrderStatus.DELIVERED }));

    await expect(
      service.updateItems('org', 'user', 'order-1', { items: [keepItem()], reason: 'x' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('no permite quitar una prenda con producción ni bajar de lo asignado', async () => {
    const order = buildOrder({ status: OrderStatus.IN_PROGRESS });
    order.items[0].productionJobs = [{ orderItemLogoId: 'oil-1', quantity: 6 }];

    const removeAttempt = setup(order);
    await expect(
      removeAttempt.service.updateItems('org', 'user', 'order-1', {
        items: [{ garmentId: 'garment-1', quantity: 1, logos: [{ logoId: 'logo-2', quantity: 1 }] }],
        reason: 'cliente cambió',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    const reduceAttempt = setup(order);
    await expect(
      reduceAttempt.service.updateItems('org', 'user', 'order-1', {
        items: [keepItem({ quantity: 5 }, { quantity: 5 })],
        reason: 'cliente cambió',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('recalcula estados de producción cuando el pedido ya está en producción', async () => {
    const order = buildOrder({ status: OrderStatus.IN_PROGRESS });
    order.items[0].productionJobs = [{ orderItemLogoId: 'oil-1', quantity: 6 }];
    const { service, productions } = setup(order);

    await service.updateItems('org', 'user', 'order-1', {
      items: [keepItem({ quantity: 12 }, { quantity: 12 })],
      reason: 'dos unidades más',
    });

    expect(productions.recalculateOrderItemState).toHaveBeenCalled();
    expect(productions.recalculateOrderStateOnly).toHaveBeenCalled();
  });

  it('no deja el total bajo lo ya pagado', async () => {
    const { service } = setup(buildOrder({ status: OrderStatus.PENDING, paidAmount: D(8000) }));

    await expect(
      service.updateItems('org', 'user', 'order-1', {
        items: [keepItem({ quantity: 5 }, { quantity: 5 })],
        reason: 'menos unidades',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rechaza un bordado aplicado a más unidades que las prendas', async () => {
    const { service } = setup(buildOrder());

    await expect(
      service.updateItems('org', 'user', 'order-1', {
        items: [keepItem({ quantity: 5 }, { quantity: 10 })],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('registra el detalle de un pedido sin prendas en estado listo sin pedir motivo', async () => {
    const { service, tx } = setup(
      buildOrder({ status: OrderStatus.READY, items: [], subtotal: D(0), total: D(0) }),
    );

    await service.updateItems('org', 'user', 'order-1', {
      items: [{ garmentId: 'garment-1', quantity: 37, logos: [{ logoId: 'logo-2', quantity: 37 }] }],
    });

    expect(tx.orderItem.create).toHaveBeenCalled();
    expect(tx.order.update.mock.calls[0][0].data.total.toNumber()).toBe(92500);
    expect(tx.orderCommercialRevision.create.mock.calls[0][0].data.reason).toBe(
      'Detalle del pedido registrado',
    );
  });

  it('suma IVA cuando el pedido es con factura y lo separa en boleta', async () => {
    const factura = setup(buildOrder({ taxDocumentType: 'FACTURA' }));
    await factura.service.updateItems('org', 'user', 'order-1', {
      items: [keepItem({ quantity: 20 }, { quantity: 20 })],
    });
    const facturaData = factura.tx.order.update.mock.calls[0][0].data;
    expect(facturaData.subtotal.toNumber()).toBe(20000);
    expect(facturaData.taxAmount.toNumber()).toBe(3800);
    expect(facturaData.total.toNumber()).toBe(23800);

    const boleta = setup(buildOrder({ taxDocumentType: 'BOLETA' }));
    await boleta.service.updateItems('org', 'user', 'order-1', {
      items: [keepItem({ quantity: 20 }, { quantity: 20 })],
    });
    const boletaData = boleta.tx.order.update.mock.calls[0][0].data;
    expect(boletaData.total.toNumber()).toBe(20000);
    expect(boletaData.taxAmount.toNumber()).toBe(3193);
  });

  it('bloquea cambios si la boleta o factura ya fue emitida', async () => {
    const { service } = setup(
      buildOrder({ taxDocumentType: 'FACTURA', taxDocumentIssuedAt: new Date() }),
    );

    await expect(
      service.updateItems('org', 'user', 'order-1', { items: [keepItem()] }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
