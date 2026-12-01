import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { PrismaService } from '../../prisma.service.js';

import {
  OrderStatus,
  PaymentStatus,
  ProductionJobStatus,
  TaxDocumentType,
  OrderItemStatus,
} from '../../generated/prisma/enums.js';

import { Prisma } from '../../generated/prisma/client.js';

import { CreateOrderDto } from './dto/create-order.dto.js';
import { UpdateOrderDto } from './dto/update-order.dto.js';
import { UpdateOrderStatusDto } from './dto/update-order-status.dto.js';
import { OrderQueryDto } from './dto/order-query.dto.js';
import { UpdateOrderItemsDto } from './dto/update-order-items.dto.js';
import { UpdateTaxDocumentDto } from './dto/update-tax-document.dto.js';
import { ProductionsService } from '../productions/productions.service.js';

type PreparedOrderItemLogo = {
  logoId: string;
  logoName: string;
  unitPrice: Prisma.Decimal;
  quantity: number;
  placement: string | undefined;
  notes: string | undefined;
};
@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly productionsService: ProductionsService,
  ) {}

  // ============================================================
  // CONSTANTES
  // ============================================================

  /**
   * La base de datos es remota: cada consulta dentro de una transacción
   * suma latencia de red. Se da margen suficiente y las lecturas pesadas
   * (detalle del pedido) se hacen fuera de la transacción.
   */
  private readonly writeTransactionOptions = {
    maxWait: 10_000,
    timeout: 20_000,
  };

  /** IVA vigente en Chile. Se congela en cada pedido (taxRate). */
  private readonly vatRate = new Prisma.Decimal('0.19');

  /**
   * Calcula IVA y total a partir del valor neto ingresado (subtotal - descuento).
   *
   * - NONE: sin documento, se cobra el valor tal cual, sin IVA.
   * - BOLETA: el precio ya incluye IVA; se separa el IVA contenido.
   * - FACTURA: el precio es neto; se suma el IVA.
   *
   * Montos en pesos enteros (CLP).
   */
  private computeTotals(
    subtotal: Prisma.Decimal,
    discount: Prisma.Decimal,
    documentType: TaxDocumentType,
  ) {
    const base = subtotal.minus(discount);
    const round = (value: Prisma.Decimal) =>
      value.toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP);

    if (documentType === TaxDocumentType.FACTURA) {
      const taxAmount = round(base.mul(this.vatRate));
      return { taxRate: this.vatRate, taxAmount, total: base.plus(taxAmount) };
    }

    if (documentType === TaxDocumentType.BOLETA) {
      const net = round(base.div(this.vatRate.plus(1)));
      return { taxRate: this.vatRate, taxAmount: base.minus(net), total: base };
    }

    return {
      taxRate: new Prisma.Decimal(0),
      taxAmount: new Prisma.Decimal(0),
      total: base,
    };
  }

  private paymentStatusFor(paid: Prisma.Decimal, total: Prisma.Decimal) {
    if (paid.lessThanOrEqualTo(0)) return PaymentStatus.UNPAID;
    return paid.greaterThanOrEqualTo(total) ? PaymentStatus.PAID : PaymentStatus.PARTIAL;
  }

  private assertDocumentNotIssued(issuedAt: Date | null) {
    if (issuedAt) {
      throw new ConflictException(
        'La boleta o factura de este pedido ya fue emitida. Desmárcala como emitida antes de cambiar montos o el tipo de documento.',
      );
    }
  }

  private readonly orderListSelect = {
    id: true,
    organizationId: true,
    customerId: true,
    orderNumber: true,
    status: true,
    paymentStatus: true,
    orderedAt: true,
    promisedAt: true,
    deliveredAt: true,
    subtotal: true,
    discount: true,
    total: true,
    paidAmount: true,
    taxDocumentType: true,
    taxRate: true,
    taxAmount: true,
    taxDocumentNumber: true,
    taxDocumentIssuedAt: true,
    notes: true,
    createdAt: true,
    updatedAt: true,

    customer: {
      select: {
        id: true,
        name: true,
        phone: true,
        email: true,
        companyName: true,
      },
    },

    _count: {
      select: {
        items: true,
        payments: true,
        productionJobs: true,
      },
    },
  } satisfies Prisma.OrderSelect;

  private readonly orderDetailInclude = {
    customer: {
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        taxId: true,
        companyName: true,
        businessActivity: true,
        address: true,
        city: true,
        status: true,
      },
    },

    items: {
      orderBy: {
        createdAt: 'asc',
      },

      include: {
        garment: {
          select: {
            id: true,
            name: true,
            description: true,
            active: true,
          },
        },

        logos: {
          orderBy: {
            createdAt: 'asc',
          },

          include: {
            logo: {
              select: {
                id: true,
                name: true,
                status: true,
                currentPrice: true,
                customerId: true,
              },
            },
          },
        },
      },
    },

    payments: {
      orderBy: {
        paidAt: 'desc',
      },
    },

    statusHistory: {
      orderBy: {
        createdAt: 'asc',
      },

      include: {
        changedBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
      },
    },

    commercialRevisions: {
      orderBy: { revision: 'asc' },
      select: {
        id: true,
        revision: true,
        subtotal: true,
        discount: true,
        taxAmount: true,
        total: true,
        reason: true,
        createdAt: true,
        changedBy: {
          select: { id: true, firstName: true, lastName: true },
        },
      },
    },

    _count: {
      select: {
        items: true,
        payments: true,
        productionJobs: true,
      },
    },
  } satisfies Prisma.OrderInclude;

  // ============================================================
  // CREATE
  // ============================================================

  async create(organizationId: string, userId: string, dto: CreateOrderDto) {
    this.validateCreateStatus(dto.status);

    this.validateCustomerInput(dto);

    const items = dto.items ?? [];
    const withoutDetail = items.length === 0;

    if (withoutDetail && (dto.status ?? OrderStatus.PENDING) === OrderStatus.QUOTE) {
      throw new BadRequestException(
        'Una cotización necesita al menos una prenda. Para registrar un trabajo sin detalle, créalo como pedido pendiente.',
      );
    }

    const discount = this.toDecimal(dto.discount ?? '0');

    if (discount.lessThan(0)) {
      throw new BadRequestException('El descuento no puede ser negativo');
    }

    const createdId = await this.prisma.$transaction(async (tx) => {
      // --------------------------------------------------------
      // 1. CUSTOMER
      // --------------------------------------------------------

      const customerId = await this.resolveCustomer(tx, organizationId, dto);

      // --------------------------------------------------------
      // 2. ORDER NUMBER
      // --------------------------------------------------------

      const organization = await tx.organization.update({
        where: {
          id: organizationId,
        },

        data: {
          orderSequence: {
            increment: 1,
          },
        },

        select: {
          orderSequence: true,
        },
      });

      /*
       * orderSequence representa el próximo número disponible.
       *
       * Si comienza en 1000:
       *
       * update -> 1001
       * orderNumber -> 1000
       *
       * De esta forma conservamos el significado del campo
       * definido en nuestro schema.
       */
      const orderNumber = organization.orderSequence - 1;

      // --------------------------------------------------------
      // 3. VALIDATE / PREPARE ITEMS
      // --------------------------------------------------------

      const preparedItems = withoutDetail
        ? []
        : await this.prepareOrderItems(tx, organizationId, customerId, items);

      // --------------------------------------------------------
      // 4. CALCULATE TOTALS
      // --------------------------------------------------------

      const subtotal = preparedItems.reduce(
        (acc, item) => acc.plus(item.subtotal),
        new Prisma.Decimal(0),
      );

      if (discount.greaterThan(subtotal)) {
        throw new BadRequestException(
          'El descuento no puede ser mayor al subtotal',
        );
      }

      const taxDocumentType = dto.taxDocumentType ?? TaxDocumentType.NONE;
      const { taxRate, taxAmount, total } = this.computeTotals(
        subtotal,
        discount,
        taxDocumentType,
      );

      // --------------------------------------------------------
      // 5. CREATE ORDER
      // --------------------------------------------------------

      const order = await tx.order.create({
        data: {
          organizationId,
          customerId,
          orderNumber,

          status: dto.status ?? OrderStatus.PENDING,

          paymentStatus: PaymentStatus.UNPAID,

          promisedAt: dto.promisedAt ? new Date(dto.promisedAt) : null,

          subtotal,
          discount,
          total,
          taxDocumentType,
          taxRate,
          taxAmount,

          paidAmount: new Prisma.Decimal(0),

          notes: this.cleanOptionalString(dto.notes),

          items: {
            create: preparedItems.map((item) => ({
              garmentId: item.garmentId,
              description: item.description,
              size: item.size,
              color: item.color,
              quantity: item.quantity,
              subtotal: item.subtotal,
              notes: item.notes,

              logos: {
                create: item.logos,
              },
            })),
          },

          statusHistory: {
            create: {
              fromStatus: null,
              toStatus: dto.status ?? OrderStatus.PENDING,
              changedByUserId: userId,
              notes:
                dto.status === OrderStatus.QUOTE
                  ? 'Cotización creada'
                  : withoutDetail
                    ? 'Pedido creado sin detalle; las prendas se registrarán al terminar'
                    : 'Pedido creado',
            },
          },

          commercialRevisions: {
            create: {
              revision: 1,
              subtotal,
              discount,
              taxAmount,
              total,
              reason:
                dto.status === OrderStatus.QUOTE
                  ? 'Cotización inicial'
                  : 'Términos iniciales del pedido',
              changedByUserId: userId,
            },
          },
        },

        select: { id: true },
      });

      return order.id;
    }, this.writeTransactionOptions);

    // El detalle completo se lee después de confirmar para que la
    // transacción sea corta (cada consulta a la base remota suma latencia).
    return this.findOne(organizationId, createdId);
  }

  // ============================================================
  // FIND ALL
  // ============================================================

  async findAll(organizationId: string, query: OrderQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const skip = (page - 1) * limit;

    const where: Prisma.OrderWhereInput = {
      organizationId,

      ...(query.orderNumber !== undefined && {
        orderNumber: query.orderNumber,
      }),

      ...(query.customerId && {
        customerId: query.customerId,
      }),

      ...(query.status && {
        status: query.status,
      }),

      ...(query.paymentStatus && {
        paymentStatus: query.paymentStatus,
      }),

      ...(query.taxDocumentType && {
        taxDocumentType: query.taxDocumentType,
      }),

      ...(query.statusGroup === 'active' && {
        status: {
          in: [OrderStatus.PENDING, OrderStatus.IN_PROGRESS, OrderStatus.READY],
        },
      }),

      ...(query.search?.trim() && this.searchFilter(query.search.trim())),

      ...(query.deadline && this.deadlineFilter(query.deadline)),

      ...(query.missingDetail && {
        items: { none: {} },
        status: {
          in: [OrderStatus.PENDING, OrderStatus.IN_PROGRESS, OrderStatus.READY],
        },
      }),

      ...(query.noDate && {
        promisedAt: null,
        status: {
          in: [OrderStatus.PENDING, OrderStatus.IN_PROGRESS, OrderStatus.READY],
        },
      }),

      ...(query.taxPending && {
        taxDocumentType: { not: TaxDocumentType.NONE },
        taxDocumentIssuedAt: null,
        status: { notIn: [OrderStatus.QUOTE, OrderStatus.CANCELLED] },
      }),

      ...(query.orderedFrom || query.orderedTo
        ? {
            orderedAt: {
              ...(query.orderedFrom && {
                gte: this.startOfDay(query.orderedFrom),
              }),

              ...(query.orderedTo && {
                lte: this.endOfDay(query.orderedTo),
              }),
            },
          }
        : {}),

      ...(query.promisedFrom || query.promisedTo
        ? {
            promisedAt: {
              ...(query.promisedFrom && {
                gte: this.startOfDay(query.promisedFrom),
              }),

              ...(query.promisedTo && {
                lte: this.endOfDay(query.promisedTo),
              }),
            },
          }
        : {}),
    };

    const [data, total] = await this.prisma.$transaction([
      this.prisma.order.findMany({
        where,

        select: this.orderListSelect,

        // En curso: lo más urgente primero (fecha de entrega, sin fecha al final).
        orderBy:
          query.statusGroup === 'active' || query.deadline
            ? [
                { promisedAt: { sort: 'asc', nulls: 'last' } },
                { orderNumber: 'desc' },
              ]
            : [{ orderedAt: 'desc' }, { orderNumber: 'desc' }],

        skip,
        take: limit,
      }),

      this.prisma.order.count({
        where,
      }),
    ]);

    return {
      data,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  // ============================================================
  // FIND ONE
  // ============================================================

  async findOne(organizationId: string, id: string) {
    const order = await this.prisma.order.findFirst({
      where: {
        id,
        organizationId,
      },

      include: this.orderDetailInclude,
    });

    if (!order) {
      throw new NotFoundException('Pedido no encontrado');
    }

    return order;
  }

  // ============================================================
  // UPDATE
  // ============================================================

  async update(organizationId: string, id: string, userId: string, dto: UpdateOrderDto) {
    try {
      await this.prisma.$transaction(
      async (tx) => {
        const existing = await tx.order.findFirst({
          where: { id, organizationId },
          select: {
            id: true,
            status: true,
            subtotal: true,
            discount: true,
            total: true,
            paidAmount: true,
            taxDocumentType: true,
            taxDocumentIssuedAt: true,
          },
        });

        if (!existing) {
          throw new NotFoundException('Pedido no encontrado');
        }

        const documentChanged =
          dto.taxDocumentType !== undefined &&
          dto.taxDocumentType !== existing.taxDocumentType;

        if (documentChanged) {
          if (existing.status === OrderStatus.CANCELLED) {
            throw new ConflictException('No se puede cambiar el documento de un pedido cancelado.');
          }
          this.assertDocumentNotIssued(existing.taxDocumentIssuedAt);
        }

        if (dto.discount !== undefined && existing.status !== OrderStatus.QUOTE) {
          throw new ConflictException(
            'El descuento queda bloqueado al aceptar la cotización. Crea una nueva cotización para cambiar los términos comerciales.',
          );
        }

        const discount =
          dto.discount !== undefined
            ? this.toDecimal(dto.discount)
            : existing.discount;

        if (discount.lessThan(0)) {
          throw new BadRequestException('El descuento no puede ser negativo');
        }
        if (discount.greaterThan('9999999999.99')) {
          throw new BadRequestException('El descuento excede el máximo permitido');
        }

        if (discount.greaterThan(existing.subtotal)) {
          throw new BadRequestException(
            'El descuento no puede ser mayor al subtotal',
          );
        }

        const taxDocumentType = dto.taxDocumentType ?? existing.taxDocumentType;
        const { taxRate, taxAmount, total } = this.computeTotals(
          existing.subtotal,
          discount,
          taxDocumentType,
        );

        if (total.lessThan(existing.paidAmount)) {
          throw new ConflictException(
            'El total no puede quedar por debajo de los pagos registrados.',
          );
        }

        const discountChanged =
          dto.discount !== undefined && !discount.equals(existing.discount);

        if (discountChanged || documentChanged) {
          const latestRevision = await tx.orderCommercialRevision.findFirst({
            where: { orderId: existing.id },
            orderBy: { revision: 'desc' },
            select: { revision: true },
          });
          await tx.orderCommercialRevision.create({
            data: {
              orderId: existing.id,
              revision: (latestRevision?.revision ?? 0) + 1,
              subtotal: existing.subtotal,
              discount,
              taxAmount,
              total,
              reason: documentChanged
                ? `Documento tributario: ${this.documentLabel(taxDocumentType)}`
                : 'Ajuste de descuento en cotización',
              changedByUserId: userId,
            },
          });
        }

        await tx.order.update({
          where: { id: existing.id },
          data: {
            ...(dto.promisedAt !== undefined && {
              promisedAt: dto.promisedAt ? new Date(dto.promisedAt) : null,
            }),
            ...((dto.discount !== undefined || documentChanged) && {
              discount,
              total,
              taxDocumentType,
              taxRate,
              taxAmount,
              paymentStatus: this.paymentStatusFor(existing.paidAmount, total),
            }),
            ...(dto.notes !== undefined && {
              notes: this.cleanOptionalString(dto.notes),
            }),
          },
          select: { id: true },
        });
      },
      {
        ...this.writeTransactionOptions,
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      },
      );

      return this.findOne(organizationId, id);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2034'
      ) {
        throw new ConflictException(
          'El pedido cambió durante la edición. Actualiza la página e inténtalo nuevamente.',
        );
      }
      throw error;
    }
  }

  // ============================================================
  // CHANGE STATUS
  // ============================================================

  async changeStatus(
    organizationId: string,
    userId: string,
    id: string,
    dto: UpdateOrderStatusDto,
  ) {
    try {
      await this.prisma.$transaction(async (tx) => {
      const order = await tx.order.findFirst({
        where: {
          id,
          organizationId,
        },

        select: {
          id: true,
          status: true,
          deliveredAt: true,
          paidAmount: true,
          _count: { select: { items: true } },
        },
      });

      if (!order) {
        throw new NotFoundException('Pedido no encontrado');
      }

      this.validateStatusTransition(order.status, dto.status);

      if (dto.status === OrderStatus.DELIVERED && order._count.items === 0) {
        throw new ConflictException(
          'Registra las prendas y cantidades del pedido antes de marcarlo como entregado.',
        );
      }

      if (
        dto.status === OrderStatus.CANCELLED &&
        order.paidAmount.greaterThan(0)
      ) {
        throw new ConflictException(
          'No se puede cancelar un pedido con pagos registrados. Registra primero la devolución o regularización del saldo.',
        );
      }

      const deliveredAt =
        dto.status === OrderStatus.DELIVERED ? new Date() : order.deliveredAt;

      // Marcar el pedido como listo cierra los trabajos que quedaron abiertos,
      // para no tener que finalizarlos uno por uno.
      if (dto.status === OrderStatus.READY) {
        const now = new Date();
        const openJobs = await tx.productionJob.findMany({
          where: {
            orderId: order.id,
            status: {
              in: [
                ProductionJobStatus.PENDING,
                ProductionJobStatus.IN_PROGRESS,
                ProductionJobStatus.PAUSED,
              ],
            },
          },
          select: { id: true, startedAt: true },
        });

        for (const job of openJobs) {
          await tx.productionJob.update({
            where: { id: job.id },
            data: {
              status: ProductionJobStatus.COMPLETED,
              startedAt: job.startedAt ?? now,
              completedAt: now,
            },
          });
        }

        await tx.orderItem.updateMany({
          where: {
            orderId: order.id,
            status: { in: [OrderItemStatus.PENDING, OrderItemStatus.IN_PROGRESS] },
          },
          data: { status: OrderItemStatus.READY },
        });
      }

      await tx.order.update({
        where: {
          id: order.id,
        },

        data: {
          status: dto.status,
          deliveredAt,
        },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId: order.id,

          fromStatus: order.status,
          toStatus: dto.status,

          changedByUserId: userId,

          notes: this.cleanOptionalString(dto.notes),
        },
      });

      }, {
        ...this.writeTransactionOptions,
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });

      return this.findOne(organizationId, id);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2034'
      ) {
        throw new ConflictException(
          'El pedido cambió durante la operación. Actualiza la página e inténtalo nuevamente.',
        );
      }
      throw error;
    }
  }

  // ============================================================
  // UPDATE ITEMS (prendas, cantidades, bordados y precios)
  // ============================================================

  /**
   * Reemplaza el detalle de prendas del pedido.
   *
   * La lista recibida es el estado final deseado:
   * - Prendas/bordados con `id` se actualizan.
   * - Prendas/bordados sin `id` se crean.
   * - Prendas/bordados existentes que no se envían se eliminan.
   *
   * Protecciones:
   * - Solo en QUOTE, PENDING o IN_PROGRESS.
   * - No se elimina ni se cambia la prenda de algo que ya tiene
   *   trabajos de producción activos, ni se baja la cantidad por
   *   debajo de lo ya asignado a producción.
   * - El total no puede quedar bajo lo pagado ni bajo el descuento.
   * - Cada cambio de montos genera una revisión comercial.
   */
  async updateItems(
    organizationId: string,
    userId: string,
    id: string,
    dto: UpdateOrderItemsDto,
  ) {
    try {
      await this.prisma.$transaction(
        async (tx) => {
          const order = await tx.order.findFirst({
            where: { id, organizationId },
            select: {
              id: true,
              status: true,
              customerId: true,
              subtotal: true,
              discount: true,
              total: true,
              paidAmount: true,
              taxDocumentType: true,
              taxDocumentIssuedAt: true,
              items: {
                select: {
                  id: true,
                  garmentId: true,
                  description: true,
                  size: true,
                  color: true,
                  quantity: true,
                  subtotal: true,
                  notes: true,
                  garment: { select: { name: true } },
                  logos: {
                    select: {
                      id: true,
                      logoId: true,
                      logoName: true,
                      unitPrice: true,
                      quantity: true,
                      placement: true,
                    },
                  },
                  productionJobs: {
                    where: { status: { not: ProductionJobStatus.CANCELLED } },
                    select: { orderItemLogoId: true, quantity: true },
                  },
                },
              },
            },
          });

          if (!order) {
            throw new NotFoundException('Pedido no encontrado');
          }

          const editableStatuses: OrderStatus[] = [
            OrderStatus.QUOTE,
            OrderStatus.PENDING,
            OrderStatus.IN_PROGRESS,
            OrderStatus.READY,
          ];

          if (!editableStatuses.includes(order.status)) {
            throw new ConflictException(
              'No se pueden editar las prendas de un pedido entregado o cancelado.',
            );
          }

          this.assertDocumentNotIssued(order.taxDocumentIssuedAt);

          const reason = this.cleanOptionalString(dto.reason);

          // Completar por primera vez un pedido sin detalle no es un
          // cambio de lo acordado, así que no exige motivo.
          const completingDetail = order.items.length === 0;

          if (order.status !== OrderStatus.QUOTE && !completingDetail && !reason) {
            throw new BadRequestException(
              'Indica el motivo del cambio: la cotización ya fue aceptada por el cliente.',
            );
          }

          const existingItems = new Map(order.items.map((item) => [item.id, item]));
          const keptItemIds = new Set<string>();

          for (const item of dto.items) {
            if (!item.id) continue;

            if (!existingItems.has(item.id)) {
              throw new NotFoundException(
                'Una de las prendas indicadas no pertenece a este pedido',
              );
            }

            if (keptItemIds.has(item.id)) {
              throw new BadRequestException('Una prenda está repetida en la solicitud');
            }

            keptItemIds.add(item.id);
          }

          const removedItems = order.items.filter((item) => !keptItemIds.has(item.id));

          for (const removed of removedItems) {
            if (removed.productionJobs.length > 0) {
              throw new ConflictException(
                `No se puede quitar "${removed.garment.name}" porque ya tiene trabajos de producción. Cancela primero esos trabajos.`,
              );
            }
          }

          const garmentCache = new Map<string, { id: string; active: boolean }>();
          const getGarment = async (garmentId: string) => {
            if (!garmentCache.has(garmentId)) {
              const garment = await tx.garment.findFirst({
                where: { id: garmentId, organizationId },
                select: { id: true, active: true },
              });

              if (!garment) {
                throw new NotFoundException('Una de las prendas seleccionadas no existe');
              }

              garmentCache.set(garmentId, garment);
            }

            return garmentCache.get(garmentId)!;
          };

          let subtotal = new Prisma.Decimal(0);
          const touchedItemIds: string[] = [];

          for (const [index, item] of dto.items.entries()) {
            const itemLabel = `prenda ${index + 1}`;
            const existing = item.id ? existingItems.get(item.id) : undefined;

            const garment = await getGarment(item.garmentId);
            const garmentChanged = !existing || existing.garmentId !== garment.id;

            if (garmentChanged && !garment.active) {
              throw new ConflictException(
                `La ${itemLabel} usa una prenda inactiva. Actívala en el catálogo o elige otra.`,
              );
            }

            if (existing && garmentChanged && existing.productionJobs.length > 0) {
              throw new ConflictException(
                `No se puede cambiar el tipo de prenda de "${existing.garment.name}" porque ya está en producción.`,
              );
            }

            const jobsByLogo = new Map<string, number>();
            let jobsWithoutLogo = 0;

            for (const job of existing?.productionJobs ?? []) {
              if (job.orderItemLogoId) {
                jobsByLogo.set(
                  job.orderItemLogoId,
                  (jobsByLogo.get(job.orderItemLogoId) ?? 0) + job.quantity,
                );
              } else {
                jobsWithoutLogo += job.quantity;
              }
            }

            if (item.quantity < jobsWithoutLogo) {
              throw new ConflictException(
                `La ${itemLabel} ya tiene ${jobsWithoutLogo} unidades en producción; la cantidad no puede ser menor.`,
              );
            }

            const existingLogos = new Map(
              (existing?.logos ?? []).map((logo) => [logo.id, logo]),
            );
            const keptLogoIds = new Set<string>();

            const logosToUpdate: Array<{
              id: string;
              unitPrice: Prisma.Decimal;
              quantity: number;
              placement: string | null;
              notes: string | null;
            }> = [];

            const logosToCreate: PreparedOrderItemLogo[] = [];

            let itemSubtotal = new Prisma.Decimal(0);

            for (const logoDto of item.logos) {
              if (logoDto.quantity > item.quantity) {
                throw new BadRequestException(
                  `En la ${itemLabel}, un bordado no puede aplicarse a más unidades (${logoDto.quantity}) que la cantidad de prendas (${item.quantity}).`,
                );
              }

              const priceOverride =
                logoDto.unitPrice !== undefined
                  ? this.toDecimal(logoDto.unitPrice)
                  : undefined;

              if (logoDto.id) {
                const current = existingLogos.get(logoDto.id);

                if (!current) {
                  throw new NotFoundException(
                    `Uno de los bordados de la ${itemLabel} no pertenece a esa prenda`,
                  );
                }

                if (keptLogoIds.has(current.id)) {
                  throw new BadRequestException('Un bordado está repetido en la solicitud');
                }

                keptLogoIds.add(current.id);

                const assigned = jobsByLogo.get(current.id) ?? 0;

                if (logoDto.quantity < assigned) {
                  throw new ConflictException(
                    `El bordado "${current.logoName}" ya tiene ${assigned} unidades en producción; la cantidad no puede ser menor.`,
                  );
                }

                const unitPrice = priceOverride ?? current.unitPrice;

                logosToUpdate.push({
                  id: current.id,
                  unitPrice,
                  quantity: logoDto.quantity,
                  placement: this.cleanOptionalString(logoDto.placement) ?? null,
                  notes: this.cleanOptionalString(logoDto.notes) ?? null,
                });

                itemSubtotal = itemSubtotal.plus(unitPrice.mul(logoDto.quantity));
                continue;
              }

              const resolved = await this.resolveLogoForOrder(
                tx,
                organizationId,
                order.customerId,
                logoDto,
              );

              const unitPrice = priceOverride ?? resolved.unitPrice;

              logosToCreate.push({
                logoId: resolved.logoId,
                logoName: resolved.logoName,
                unitPrice,
                quantity: logoDto.quantity,
                placement: this.cleanOptionalString(logoDto.placement),
                notes: this.cleanOptionalString(logoDto.notes),
              });

              itemSubtotal = itemSubtotal.plus(unitPrice.mul(logoDto.quantity));
            }

            const removedLogos = (existing?.logos ?? []).filter(
              (logo) => !keptLogoIds.has(logo.id),
            );

            for (const removedLogo of removedLogos) {
              if (jobsByLogo.has(removedLogo.id)) {
                throw new ConflictException(
                  `No se puede quitar el bordado "${removedLogo.logoName}" porque ya tiene trabajos de producción.`,
                );
              }
            }

            subtotal = subtotal.plus(itemSubtotal);

            const itemData = {
              garmentId: garment.id,
              description: this.cleanOptionalString(item.description) ?? null,
              size: this.cleanOptionalString(item.size) ?? null,
              color: this.cleanOptionalString(item.color) ?? null,
              quantity: item.quantity,
              subtotal: itemSubtotal,
              notes: this.cleanOptionalString(item.notes) ?? null,
            };

            if (existing) {
              await tx.orderItem.update({ where: { id: existing.id }, data: itemData });

              if (removedLogos.length > 0) {
                await tx.orderItemLogo.deleteMany({
                  where: {
                    orderItemId: existing.id,
                    id: { in: removedLogos.map((logo) => logo.id) },
                  },
                });
              }

              for (const logo of logosToUpdate) {
                await tx.orderItemLogo.update({
                  where: { id: logo.id },
                  data: {
                    unitPrice: logo.unitPrice,
                    quantity: logo.quantity,
                    placement: logo.placement,
                    notes: logo.notes,
                  },
                });
              }

              if (logosToCreate.length > 0) {
                await tx.orderItemLogo.createMany({
                  data: logosToCreate.map((logo) => ({
                    ...logo,
                    orderItemId: existing.id,
                  })),
                });
              }

              touchedItemIds.push(existing.id);
            } else {
              const created = await tx.orderItem.create({
                data: {
                  ...itemData,
                  orderId: order.id,
                  logos: { create: logosToCreate },
                },
                select: { id: true },
              });

              touchedItemIds.push(created.id);
            }
          }

          if (removedItems.length > 0) {
            await tx.orderItem.deleteMany({
              where: {
                orderId: order.id,
                id: { in: removedItems.map((item) => item.id) },
              },
            });
          }

          if (order.discount.greaterThan(subtotal)) {
            throw new BadRequestException(
              `El descuento acordado (${order.discount.toFixed(0)}) supera el nuevo subtotal (${subtotal.toFixed(0)}).`,
            );
          }

          const { taxRate, taxAmount, total } = this.computeTotals(
            subtotal,
            order.discount,
            order.taxDocumentType,
          );

          if (total.lessThan(order.paidAmount)) {
            throw new ConflictException(
              `El nuevo total (${total.toFixed(0)}) quedaría por debajo de lo ya pagado (${order.paidAmount.toFixed(0)}).`,
            );
          }

          const paymentStatus = this.paymentStatusFor(order.paidAmount, total);

          await tx.order.update({
            where: { id: order.id },
            data: { subtotal, total, taxRate, taxAmount, paymentStatus },
          });

          if (!subtotal.equals(order.subtotal) || !total.equals(order.total)) {
            const latestRevision = await tx.orderCommercialRevision.findFirst({
              where: { orderId: order.id },
              orderBy: { revision: 'desc' },
              select: { revision: true },
            });

            await tx.orderCommercialRevision.create({
              data: {
                orderId: order.id,
                revision: (latestRevision?.revision ?? 0) + 1,
                subtotal,
                discount: order.discount,
                taxAmount,
                total,
                reason:
                  reason ??
                  (completingDetail
                    ? 'Detalle del pedido registrado'
                    : order.status === OrderStatus.QUOTE
                      ? 'Ajuste de prendas en cotización'
                      : 'Ajuste de prendas del pedido'),
                changedByUserId: userId,
              },
            });
          }

          await tx.auditLog.create({
            data: {
              organizationId,
              userId,
              action: 'UPDATE',
              entityType: 'OrderItems',
              entityId: order.id,
              beforeData: {
                subtotal: order.subtotal.toString(),
                total: order.total.toString(),
                items: order.items.map((item) => ({
                  id: item.id,
                  garmentId: item.garmentId,
                  garment: item.garment.name,
                  size: item.size,
                  color: item.color,
                  quantity: item.quantity,
                  logos: item.logos.map((logo) => ({
                    id: logo.id,
                    logoId: logo.logoId,
                    name: logo.logoName,
                    unitPrice: logo.unitPrice.toString(),
                    quantity: logo.quantity,
                    placement: logo.placement,
                  })),
                })),
              },
              afterData: {
                subtotal: subtotal.toString(),
                total: total.toString(),
                reason: reason ?? null,
              },
            },
          });

          const hasActiveProduction = order.items.some(
            (item) => item.productionJobs.length > 0,
          );

          if (hasActiveProduction) {
            for (const itemId of touchedItemIds) {
              await this.productionsService.recalculateOrderItemState(tx, itemId);
            }

            await this.productionsService.recalculateOrderStateOnly(tx, order.id);
          }
        },
        {
          ...this.writeTransactionOptions,
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        },
      );

      return this.findOne(organizationId, id);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2034'
      ) {
        throw new ConflictException(
          'El pedido cambió durante la edición. Actualiza la página e inténtalo nuevamente.',
        );
      }

      throw error;
    }
  }

  // ============================================================
  // DOCUMENTO TRIBUTARIO (marcar emitido en el SII)
  // ============================================================

  async updateTaxDocument(
    organizationId: string,
    userId: string,
    id: string,
    dto: UpdateTaxDocumentDto,
  ) {
    const order = await this.prisma.order.findFirst({
      where: { id, organizationId },
      select: {
        id: true,
        status: true,
        taxDocumentType: true,
        taxDocumentNumber: true,
        taxDocumentIssuedAt: true,
        customer: { select: { taxId: true, companyName: true, name: true } },
      },
    });

    if (!order) {
      throw new NotFoundException('Pedido no encontrado');
    }

    if (dto.issued) {
      if (order.taxDocumentType === TaxDocumentType.NONE) {
        throw new BadRequestException(
          'El pedido está marcado sin documento. Elige boleta o factura primero.',
        );
      }

      if (order.status === OrderStatus.QUOTE || order.status === OrderStatus.CANCELLED) {
        throw new ConflictException(
          'Solo se emiten documentos para pedidos aceptados que no estén cancelados.',
        );
      }

      if (order.taxDocumentType === TaxDocumentType.FACTURA && !order.customer.taxId) {
        throw new BadRequestException(
          `Para emitir factura, registra el RUT de ${order.customer.name} en su ficha.`,
        );
      }
    }

    const number = this.cleanOptionalString(dto.number);

    await this.prisma.$transaction(async (tx) => {
      await tx.order.update({
        where: { id: order.id },
        data: dto.issued
          ? { taxDocumentNumber: number ?? null, taxDocumentIssuedAt: order.taxDocumentIssuedAt ?? new Date() }
          : { taxDocumentNumber: null, taxDocumentIssuedAt: null },
      });

      await tx.auditLog.create({
        data: {
          organizationId,
          userId,
          action: 'UPDATE',
          entityType: 'OrderTaxDocument',
          entityId: order.id,
          beforeData: {
            type: order.taxDocumentType,
            number: order.taxDocumentNumber,
            issuedAt: order.taxDocumentIssuedAt?.toISOString() ?? null,
          },
          afterData: { issued: dto.issued, number: number ?? null },
        },
      });
    }, this.writeTransactionOptions);

    return this.findOne(organizationId, id);
  }

  private searchFilter(term: string): Prisma.OrderWhereInput {
    const number = /^#?\d+$/.test(term) ? Number(term.replace('#', '')) : null;

    return {
      OR: [
        ...(number !== null && Number.isSafeInteger(number) ? [{ orderNumber: number }] : []),
        { customer: { name: { contains: term, mode: 'insensitive' } } },
        { customer: { companyName: { contains: term, mode: 'insensitive' } } },
      ],
    };
  }

  // ============================================================
  // COUNTS (pestañas de la lista de pedidos)
  // ============================================================

  async counts(organizationId: string) {
    const todayLocal = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());
    const today = new Date(`${todayLocal}T00:00:00.000Z`);

    const active = {
      in: [OrderStatus.PENDING, OrderStatus.IN_PROGRESS, OrderStatus.READY],
    };

    const [byStatus, taxPending, overdue, missingDetail, noDate] = await Promise.all([
      this.prisma.order.groupBy({
        by: ['status'],
        where: { organizationId },
        _count: { _all: true },
      }),
      this.prisma.order.count({
        where: {
          organizationId,
          taxDocumentType: { not: TaxDocumentType.NONE },
          taxDocumentIssuedAt: null,
          status: { notIn: [OrderStatus.QUOTE, OrderStatus.CANCELLED] },
        },
      }),
      this.prisma.order.count({
        where: {
          organizationId,
          status: { in: [OrderStatus.PENDING, OrderStatus.IN_PROGRESS, OrderStatus.READY] },
          promisedAt: { lt: today },
        },
      }),
      this.prisma.order.count({
        where: { organizationId, status: active, items: { none: {} } },
      }),
      this.prisma.order.count({
        where: { organizationId, status: active, promisedAt: null },
      }),
    ]);

    const status = Object.fromEntries(
      Object.values(OrderStatus).map((value) => [value, 0]),
    ) as Record<OrderStatus, number>;

    for (const row of byStatus) status[row.status] = row._count._all;

    return {
      ...status,
      ACTIVE: status.PENDING + status.IN_PROGRESS + status.READY,
      ALL: Object.values(status).reduce((sum, value) => sum + value, 0),
      TAX_PENDING: taxPending,
      OVERDUE: overdue,
      MISSING_DETAIL: missingDetail,
      NO_DATE: noDate,
    };
  }

  /**
   * promisedAt guarda la fecha elegida a las 00:00 UTC, así que "hoy" se
   * calcula como la fecha de Chile y se compara en UTC.
   */
  private deadlineFilter(deadline: 'overdue' | 'today' | 'soon'): Prisma.OrderWhereInput {
    const todayLocal = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());
    const today = new Date(`${todayLocal}T00:00:00.000Z`);
    const day = 24 * 60 * 60 * 1000;
    const active = { in: [OrderStatus.PENDING, OrderStatus.IN_PROGRESS, OrderStatus.READY] };

    if (deadline === 'overdue') {
      return { status: active, promisedAt: { lt: today } };
    }

    if (deadline === 'today') {
      return { status: active, promisedAt: { gte: today, lt: new Date(today.getTime() + day) } };
    }

    return {
      status: { in: [OrderStatus.PENDING, OrderStatus.IN_PROGRESS] },
      promisedAt: { gte: new Date(today.getTime() + day), lt: new Date(today.getTime() + 4 * day) },
    };
  }

  private documentLabel(type: TaxDocumentType) {
    return type === TaxDocumentType.FACTURA
      ? 'factura (IVA aparte)'
      : type === TaxDocumentType.BOLETA
        ? 'boleta (IVA incluido)'
        : 'sin documento';
  }

  // ============================================================
  // DELETE (eliminar definitivamente, p. ej. pedidos de prueba)
  // ============================================================

  /**
   * Elimina el pedido con sus prendas, historial, revisiones y trabajos de
   * producción. No permite eliminar pedidos con pagos registrados: el dinero
   * recibido no debe desaparecer del historial (esos pedidos se cancelan).
   * Deja una copia en la auditoría.
   */
  async remove(organizationId: string, userId: string, id: string) {
    const order = await this.prisma.order.findFirst({
      where: { id, organizationId },
      select: {
        id: true,
        orderNumber: true,
        status: true,
        customerId: true,
        subtotal: true,
        discount: true,
        total: true,
        notes: true,
        orderedAt: true,
        customer: { select: { name: true } },
        items: {
          select: {
            garment: { select: { name: true } },
            size: true,
            color: true,
            quantity: true,
            logos: { select: { logoName: true, unitPrice: true, quantity: true } },
          },
        },
        _count: { select: { payments: true, productionJobs: true } },
      },
    });

    if (!order) {
      throw new NotFoundException('Pedido no encontrado');
    }

    if (order._count.payments > 0) {
      throw new ConflictException(
        'El pedido tiene pagos registrados y no se puede eliminar. Cancélalo para conservar el historial de pagos.',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.auditLog.create({
        data: {
          organizationId,
          userId,
          action: 'DELETE',
          entityType: 'Order',
          entityId: order.id,
          beforeData: {
            orderNumber: order.orderNumber,
            status: order.status,
            customer: order.customer.name,
            customerId: order.customerId,
            orderedAt: order.orderedAt.toISOString(),
            subtotal: order.subtotal.toString(),
            discount: order.discount.toString(),
            total: order.total.toString(),
            notes: order.notes,
            productionJobs: order._count.productionJobs,
            items: order.items.map((item) => ({
              garment: item.garment.name,
              size: item.size,
              color: item.color,
              quantity: item.quantity,
              logos: item.logos.map((logo) => ({
                name: logo.logoName,
                unitPrice: logo.unitPrice.toString(),
                quantity: logo.quantity,
              })),
            })),
          },
        },
      });

      // Prendas, bordados, historial, revisiones y producción se eliminan en cascada.
      await tx.order.delete({ where: { id: order.id } });
    }, this.writeTransactionOptions);

    return { id: order.id, orderNumber: order.orderNumber, deleted: true };
  }

  // ============================================================
  // DUPLICATE (repetir pedido como nueva cotización)
  // ============================================================

  /**
   * Crea una cotización nueva con las mismas prendas y bordados.
   * Usa los precios guardados en el pedido original para respetar
   * lo acordado con el cliente; se pueden ajustar después.
   * Se omiten bordados archivados y prendas inactivas.
   */
  async duplicate(organizationId: string, userId: string, id: string) {
    const source = await this.prisma.order.findFirst({
      where: { id, organizationId },
      select: {
        customerId: true,
        orderNumber: true,
        notes: true,
        taxDocumentType: true,
        customer: { select: { status: true } },
        items: {
          orderBy: { createdAt: 'asc' },
          select: {
            garmentId: true,
            description: true,
            size: true,
            color: true,
            quantity: true,
            notes: true,
            garment: { select: { active: true } },
            logos: {
              orderBy: { createdAt: 'asc' },
              select: {
                logoId: true,
                unitPrice: true,
                quantity: true,
                placement: true,
                notes: true,
                logo: { select: { status: true } },
              },
            },
          },
        },
      },
    });

    if (!source) {
      throw new NotFoundException('Pedido no encontrado');
    }

    if (source.customer.status !== 'ACTIVE') {
      throw new ConflictException(
        'El cliente está inactivo. Actívalo antes de repetir el pedido.',
      );
    }

    const items = source.items
      .filter((item) => item.garment.active)
      .map((item) => ({
        garmentId: item.garmentId,
        description: item.description ?? undefined,
        size: item.size ?? undefined,
        color: item.color ?? undefined,
        quantity: item.quantity,
        notes: item.notes ?? undefined,
        logos: item.logos
          .filter((logo) => logo.logo.status === 'ACTIVE')
          .map((logo) => ({
            logoId: logo.logoId,
            unitPrice: logo.unitPrice.toFixed(2),
            quantity: logo.quantity,
            placement: logo.placement ?? undefined,
            notes: logo.notes ?? undefined,
          })),
      }))
      .filter((item) => item.logos.length > 0);

    if (items.length === 0) {
      throw new ConflictException(
        'No hay prendas o bordados activos para repetir este pedido.',
      );
    }

    return this.create(organizationId, userId, {
      customerId: source.customerId,
      status: OrderStatus.QUOTE,
      taxDocumentType: source.taxDocumentType,
      notes: `Basado en el pedido #${source.orderNumber}`,
      items,
    });
  }

  // ============================================================
  // LOGO RESOLUTION
  // ============================================================

  private async resolveLogoForOrder(
    tx: Prisma.TransactionClient,
    organizationId: string,
    customerId: string,
    logoDto: { logoId?: string; logo?: { name: string; description?: string; currentPrice: string } },
  ): Promise<{ logoId: string; logoName: string; unitPrice: Prisma.Decimal }> {
    if (!!logoDto.logoId === !!logoDto.logo) {
      throw new BadRequestException(
        'Cada bordado nuevo debe indicar un logo existente o los datos de un logo nuevo, pero no ambos',
      );
    }

    if (logoDto.logoId) {
      const logo = await tx.logo.findFirst({
        where: { id: logoDto.logoId, organizationId },
        select: { id: true, name: true, currentPrice: true, status: true, customerId: true },
      });

      if (!logo) {
        throw new NotFoundException('Uno de los logos seleccionados no existe');
      }

      if (logo.status !== 'ACTIVE') {
        throw new ConflictException(
          `El logo "${logo.name}" está archivado y no puede agregarse`,
        );
      }

      if (logo.customerId && logo.customerId !== customerId) {
        throw new ConflictException(
          `El logo "${logo.name}" pertenece a otro cliente`,
        );
      }

      return { logoId: logo.id, logoName: logo.name, unitPrice: logo.currentPrice };
    }

    const logoData = logoDto.logo!;
    const logoName = logoData.name.trim();

    if (!logoName) {
      throw new BadRequestException('El nombre del nuevo logo es obligatorio');
    }

    const logoPrice = this.toDecimal(logoData.currentPrice);

    if (logoPrice.lessThan(0)) {
      throw new BadRequestException('El precio del logo no puede ser negativo');
    }

    const duplicated = await tx.logo.findFirst({
      where: { organizationId, name: logoName },
      select: { id: true },
    });

    if (duplicated) {
      throw new ConflictException(
        `Ya existe un logo llamado "${logoName}". Selecciónalo en lugar de crear uno nuevo.`,
      );
    }

    const logo = await tx.logo.create({
      data: {
        organizationId,
        customerId,
        name: logoName,
        description: this.cleanOptionalString(logoData.description),
        currentPrice: logoPrice,
        versions: { create: { version: 1 } },
        priceHistory: { create: { price: logoPrice } },
      },
      select: { id: true, name: true, currentPrice: true },
    });

    return { logoId: logo.id, logoName: logo.name, unitPrice: logo.currentPrice };
  }

  // ============================================================
  // CUSTOMER RESOLUTION
  // ============================================================

  private async resolveCustomer(
    tx: Prisma.TransactionClient,
    organizationId: string,
    dto: CreateOrderDto,
  ): Promise<string> {
    if (dto.customerId) {
      const customer = await tx.customer.findFirst({
        where: {
          id: dto.customerId,
          organizationId,
        },

        select: {
          id: true,
          status: true,
        },
      });

      if (!customer) {
        throw new NotFoundException('El cliente indicado no existe');
      }

      if (customer.status !== 'ACTIVE') {
        throw new ConflictException(
          'No se puede crear un pedido para un cliente inactivo',
        );
      }

      return customer.id;
    }

    if (!dto.customer) {
      throw new BadRequestException(
        'Debes indicar un cliente existente o proporcionar los datos para crear uno',
      );
    }

    const name = dto.customer.name.trim();

    if (!name) {
      throw new BadRequestException('El nombre del cliente es obligatorio');
    }

    const email = dto.customer.email?.trim().toLowerCase();

    const phone = dto.customer.phone?.trim();

    const taxId = dto.customer.taxId?.trim();

    const duplicate = await tx.customer.findFirst({
      where: {
        organizationId,

        OR: [
          ...(email ? [{ email }] : []),

          ...(phone ? [{ phone }] : []),

          ...(taxId ? [{ taxId }] : []),
        ],
      },

      select: {
        id: true,
        email: true,
        phone: true,
        taxId: true,
      },
    });

    if (duplicate) {
      throw new ConflictException(
        'Ya existe un cliente con uno de los datos identificadores proporcionados. Puedes seleccionar el cliente existente.',
      );
    }

    const customer = await tx.customer.create({
      data: {
        organizationId,

        name,

        email,
        phone,
        taxId,

        companyName: this.cleanOptionalString(dto.customer.companyName),

        businessActivity: this.cleanOptionalString(dto.customer.businessActivity),

        address: this.cleanOptionalString(dto.customer.address),

        city: this.cleanOptionalString(dto.customer.city),

        notes: this.cleanOptionalString(dto.customer.notes),
      },

      select: {
        id: true,
      },
    });

    return customer.id;
  }

  // ============================================================
  // PREPARE ORDER ITEMS
  // ============================================================

  private async prepareOrderItems(
    tx: Prisma.TransactionClient,
    organizationId: string,
    customerId: string,
    items: CreateOrderDto['items'],
  ) {
    if (!items || items.length === 0) {
      throw new BadRequestException('El pedido debe contener al menos un item');
    }

    // Una sola consulta para todas las prendas y otra para todos los logos.
    const garmentIds = [...new Set(items.map((item) => item.garmentId))];
    const logoIds = [
      ...new Set(
        items.flatMap((item) =>
          (item.logos ?? []).flatMap((logo) => (logo.logoId ? [logo.logoId] : [])),
        ),
      ),
    ];

    // Secuenciales: una transacción usa una sola conexión y pg no admite
    // consultas simultáneas sobre ella.
    const garmentRows = await tx.garment.findMany({
        where: { id: { in: garmentIds }, organizationId },
        select: { id: true, active: true },
      });
    const logoRows = await tx.logo.findMany({
        where: { id: { in: logoIds }, organizationId },
        select: {
          id: true,
          name: true,
          currentPrice: true,
          status: true,
          customerId: true,
        },
      });

    const garmentsById = new Map(garmentRows.map((garment) => [garment.id, garment]));
    const logosById = new Map(logoRows.map((logo) => [logo.id, logo]));

    const preparedItems: Array<{
      garmentId: string;
      description: string | undefined;
      size: string | undefined;
      color: string | undefined;
      quantity: number;
      subtotal: Prisma.Decimal;
      notes: string | undefined;
      logos: Array<{
        logoId: string;
        logoName: string;
        unitPrice: Prisma.Decimal;
        quantity: number;
        placement: string | undefined;
        notes: string | undefined;
      }>;
    }> = [];

    for (const item of items) {
      if (item.quantity <= 0) {
        throw new BadRequestException(
          'La cantidad de una prenda debe ser mayor a cero',
        );
      }

      // ------------------------------------------------------
      // GARMENT
      // ------------------------------------------------------

      const garment = garmentsById.get(item.garmentId);

      if (!garment) {
        throw new NotFoundException(`La prenda ${item.garmentId} no existe`);
      }

      if (!garment.active) {
        throw new ConflictException(
          'No se puede agregar una prenda inactiva a un pedido',
        );
      }

      if (!item.logos || item.logos.length === 0) {
        throw new BadRequestException(
          'Cada item debe contener al menos un logo',
        );
      }

      // ------------------------------------------------------
      // LOGOS
      // ------------------------------------------------------

      const preparedLogos: PreparedOrderItemLogo[] = [];

      for (const logoDto of item.logos ?? []) {
        const hasLogoId = !!logoDto.logoId;

        const hasNewLogo = !!logoDto.logo;

        if (hasLogoId === hasNewLogo) {
          throw new BadRequestException(
            'Cada logo debe indicar logoId o los datos de un nuevo logo, pero no ambos',
          );
        }

        const quantity = logoDto.quantity ?? 1;

        if (quantity <= 0) {
          throw new BadRequestException(
            'La cantidad del logo debe ser mayor a cero',
          );
        }

        if (quantity > item.quantity) {
          throw new BadRequestException(
            'Un bordado no puede aplicarse a más unidades que la cantidad de prendas',
          );
        }

        const priceOverride =
          logoDto.unitPrice !== undefined
            ? this.toDecimal(logoDto.unitPrice)
            : undefined;

        if (hasLogoId) {
          const logo = logosById.get(logoDto.logoId!);

          if (!logo) {
            throw new NotFoundException(`El logo ${logoDto.logoId} no existe`);
          }

          if (logo.status !== 'ACTIVE') {
            throw new ConflictException(
              `El logo "${logo.name}" está archivado y no puede utilizarse en nuevos pedidos`,
            );
          }

          if (logo.customerId && logo.customerId !== customerId) {
            throw new ConflictException(
              `El logo "${logo.name}" pertenece a otro cliente y no puede utilizarse en este pedido`,
            );
          }

          /*
           * Por defecto utilizamos el precio actual
           * del logo como snapshot del pedido.
           *
           * Si posteriormente queremos permitir que el
           * vendedor modifique el precio de un logo
           * específicamente para este pedido, podremos
           * incorporarlo explícitamente al DTO.
           */
          preparedLogos.push({
            logoId: logo.id,
            logoName: logo.name,
            unitPrice: priceOverride ?? logo.currentPrice,
            quantity,
            placement: this.cleanOptionalString(logoDto.placement),
            notes: this.cleanOptionalString(logoDto.notes),
          });

          continue;
        }

        // ----------------------------------------------------
        // CREATE NEW LOGO
        // ----------------------------------------------------

        const logoData = logoDto.logo!;

        const logoName = logoData.name.trim();

        if (!logoName) {
          throw new BadRequestException(
            'El nombre del nuevo logo es obligatorio',
          );
        }

        const logoPrice = this.toDecimal(logoData.currentPrice);

        if (logoPrice.lessThan(0)) {
          throw new BadRequestException(
            'El precio del logo no puede ser negativo',
          );
        }

        const existingLogo = await tx.logo.findFirst({
          where: {
            organizationId,
            name: logoName,
          },

          select: {
            id: true,
            name: true,
            status: true,
          },
        });

        if (existingLogo) {
          throw new ConflictException(
            `Ya existe un logo llamado "${logoName}". Selecciona el logo existente en lugar de crear uno nuevo.`,
          );
        }

        const logo = await tx.logo.create({
          data: {
            organizationId,

            /*
             * Si el logo fue creado desde un pedido
             * de un cliente concreto, lo asociamos
             * automáticamente a ese cliente.
             */
            customerId,

            name: logoName,

            description: this.cleanOptionalString(logoData.description),

            currentPrice: logoPrice,

            versions: {
              create: {
                version: 1,
              },
            },

            priceHistory: {
              create: {
                price: logoPrice,
              },
            },
          },

          select: {
            id: true,
            name: true,
            currentPrice: true,
          },
        });

        preparedLogos.push({
          logoId: logo.id,

          logoName: logo.name,

          unitPrice: priceOverride ?? logo.currentPrice,

          quantity,
          placement: this.cleanOptionalString(logoDto.placement),

          notes: this.cleanOptionalString(logoDto.notes),
        });
      }

      /*
       * Los logos representan un cargo adicional.
       * Su subtotal es:
       *
       * precio logo × cantidad logo
       *
       * y se suma al valor de las prendas.
       */
      const itemSubtotal = preparedLogos.reduce(
        (acc, logo) => acc.plus(logo.unitPrice.mul(logo.quantity)),
        new Prisma.Decimal(0),
      );

      preparedItems.push({
        garmentId: garment.id,
        description: this.cleanOptionalString(item.description),
        size: this.cleanOptionalString(item.size),
        color: this.cleanOptionalString(item.color),
        quantity: item.quantity,
        subtotal: itemSubtotal,
        notes: this.cleanOptionalString(item.notes),
        logos: preparedLogos,
      });
    }

    return preparedItems;
  }

  // ============================================================
  // VALIDATION
  // ============================================================

  private validateCreateStatus(status?: OrderStatus) {
    const initialStatus = status ?? OrderStatus.PENDING;

    if (
      initialStatus !== OrderStatus.QUOTE &&
      initialStatus !== OrderStatus.PENDING
    ) {
      throw new BadRequestException(
        'Un pedido nuevo solo puede comenzar como cotización o pendiente',
      );
    }
  }

  private validateCustomerInput(dto: CreateOrderDto) {
    if (dto.customerId && dto.customer) {
      throw new BadRequestException(
        'Debes indicar customerId o customer, no ambos',
      );
    }

    if (!dto.customerId && !dto.customer) {
      throw new BadRequestException(
        'Debes indicar un cliente existente o proporcionar los datos de un nuevo cliente',
      );
    }
  }

  private validateStatusTransition(
    currentStatus: OrderStatus,
    newStatus: OrderStatus,
  ) {
    if (currentStatus === newStatus) {
      throw new ConflictException(
        `El pedido ya se encuentra en estado ${currentStatus}`,
      );
    }

    const allowedTransitions: Record<OrderStatus, OrderStatus[]> = {
      [OrderStatus.QUOTE]: [OrderStatus.PENDING, OrderStatus.CANCELLED],

      [OrderStatus.PENDING]: [OrderStatus.IN_PROGRESS, OrderStatus.CANCELLED],

      [OrderStatus.IN_PROGRESS]: [OrderStatus.READY, OrderStatus.CANCELLED],

      [OrderStatus.READY]: [OrderStatus.DELIVERED],

      [OrderStatus.DELIVERED]: [],

      [OrderStatus.CANCELLED]: [],
    };

    const allowed = allowedTransitions[currentStatus];

    if (!allowed.includes(newStatus)) {
      throw new ConflictException(
        `No se puede cambiar el pedido de ${currentStatus} a ${newStatus}`,
      );
    }
  }

  // ============================================================
  // DECIMAL
  // ============================================================

  private toDecimal(value: string): Prisma.Decimal {
    try {
      const decimal = new Prisma.Decimal(value);

      if (!decimal.isFinite()) {
        throw new Error();
      }

      return decimal;
    } catch {
      throw new BadRequestException(
        `El valor "${value}" no es un número válido`,
      );
    }
  }

  // ============================================================
  // STRING HELPERS
  // ============================================================

  private cleanOptionalString(value?: string | null): string | undefined {
    const cleaned = value?.trim();

    return cleaned || undefined;
  }

  // ============================================================
  // DATE HELPERS
  // ============================================================

  private startOfDay(value: string): Date {
    const date = new Date(value);

    if (Number.isNaN(date.getTime())) {
      throw new BadRequestException(`Fecha inválida: ${value}`);
    }

    date.setHours(0, 0, 0, 0);

    return date;
  }

  private endOfDay(value: string): Date {
    const date = new Date(value);

    if (Number.isNaN(date.getTime())) {
      throw new BadRequestException(`Fecha inválida: ${value}`);
    }

    date.setHours(23, 59, 59, 999);

    return date;
  }
}
