import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { PrismaService } from '../../prisma.service.js';

import { CreateCustomerDto } from './dto/create-customer.dto.js';
import { UpdateCustomerDto } from './dto/update-customer.dto.js';
import { CustomerQueryDto } from './dto/customer-query.dto.js';
import { ChangeCustomerStatusDto } from './dto/change-customer-status.dto.js';
import { Prisma } from '../../generated/prisma/client.js';
import { OrderStatus, UserRole } from '../../generated/prisma/enums.js';

@Injectable()
export class CustomersService {
  constructor(private readonly prisma: PrismaService) {}

  async create(organizationId: string, dto: CreateCustomerDto) {
    const name = dto.name.trim();

    const email = dto.email?.trim().toLowerCase();

    const phone = dto.phone?.trim();
    const taxId = dto.taxId?.trim();

    const duplicate = await this.prisma.customer.findFirst({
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
        'Ya existe un cliente con uno de los datos identificadores proporcionados',
      );
    }

    return this.prisma.customer.create({
      data: {
        organizationId,
        name,
        email,
        phone,
        taxId,
        companyName: dto.companyName?.trim(),
        businessActivity: dto.businessActivity?.trim() || undefined,
        address: dto.address?.trim(),
        city: dto.city?.trim(),
        notes: dto.notes?.trim(),
      },
    });
  }

  async findAll(organizationId: string, query: CustomerQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const skip = (page - 1) * limit;

    const where: Prisma.CustomerWhereInput = {
      organizationId,
      ...(query.status && {
        status: query.status,
      }),
      ...(query.name && {
        name: {
          contains: query.name.trim(),
          mode: 'insensitive',
        },
      }),
      ...(query.companyName && {
        companyName: {
          contains: query.companyName.trim(),
          mode: 'insensitive',
        },
      }),
      ...(query.phone && {
        phone: {
          contains: query.phone.trim(),
          mode: 'insensitive',
        },
      }),
      ...(query.email && {
        email: {
          contains: query.email.trim().toLowerCase(),
          mode: 'insensitive',
        },
      }),
      ...(query.taxId && {
        taxId: {
          contains: query.taxId.trim(),
          mode: 'insensitive',
        },
      }),
    };

    const [data, total] = await this.prisma.$transaction([
      this.prisma.customer.findMany({
        where,
        orderBy: {
          name: 'asc',
        },
        skip,
        take: limit,
      }),

      this.prisma.customer.count({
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
  // OVERVIEW (ficha del cliente)
  // ============================================================

  /**
   * Resumen del cliente para su ficha: métricas comerciales,
   * logos, prendas habituales y pagos recientes.
   * Los montos y pagos solo se entregan a roles con acceso financiero.
   */
  async getOverview(organizationId: string, id: string, role: UserRole) {
    const customer = await this.prisma.customer.findFirst({
      where: { id, organizationId },
    });

    if (!customer) {
      throw new NotFoundException('Cliente no encontrado');
    }

    const canSeeFinance =
      role === UserRole.OWNER ||
      role === UserRole.ADMIN ||
      role === UserRole.MANAGER;

    const orderScope: Prisma.OrderWhereInput = {
      organizationId,
      customerId: id,
    };

    const confirmedScope: Prisma.OrderWhereInput = {
      ...orderScope,
      status: { notIn: [OrderStatus.QUOTE, OrderStatus.CANCELLED] },
    };

    const [
      statusGroups,
      confirmed,
      firstOrder,
      lastOrder,
      overdueOrders,
      logos,
      garmentGroups,
      recentPayments,
    ] = await Promise.all([
      this.prisma.order.groupBy({
        by: ['status'],
        where: orderScope,
        _count: { _all: true },
        _sum: { total: true },
      }),
      this.prisma.order.aggregate({
        where: confirmedScope,
        _count: { _all: true },
        _sum: { total: true, paidAmount: true },
      }),
      this.prisma.order.findFirst({
        where: confirmedScope,
        orderBy: { orderedAt: 'asc' },
        select: { orderedAt: true },
      }),
      this.prisma.order.findFirst({
        where: orderScope,
        orderBy: { orderedAt: 'desc' },
        select: { id: true, orderNumber: true, orderedAt: true, status: true },
      }),
      this.prisma.order.count({
        where: {
          ...orderScope,
          status: {
            in: [OrderStatus.PENDING, OrderStatus.IN_PROGRESS, OrderStatus.READY],
          },
          promisedAt: { lt: new Date() },
        },
      }),
      this.prisma.logo.findMany({
        where: { organizationId, customerId: id },
        orderBy: [{ status: 'asc' }, { name: 'asc' }],
        take: 100,
        select: {
          id: true,
          name: true,
          description: true,
          status: true,
          currentPrice: true,
          updatedAt: true,
          _count: { select: { versions: true, orderItemLogos: true } },
          versions: {
            orderBy: { version: 'desc' },
            take: 1,
            select: {
              id: true,
              version: true,
              stitchCount: true,
              widthMm: true,
              heightMm: true,
              files: {
                where: { type: 'IMAGE' },
                orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
                take: 1,
                select: { id: true, fileName: true },
              },
            },
          },
        },
      }),
      this.prisma.orderItem.groupBy({
        by: ['garmentId'],
        where: { order: confirmedScope },
        _sum: { quantity: true },
        _count: { _all: true },
        orderBy: { _sum: { quantity: 'desc' } },
        take: 5,
      }),
      canSeeFinance
        ? this.prisma.payment.findMany({
            where: { order: orderScope },
            orderBy: { paidAt: 'desc' },
            take: 10,
            select: {
              id: true,
              amount: true,
              method: true,
              paidAt: true,
              reference: true,
              order: { select: { id: true, orderNumber: true } },
            },
          })
        : Promise.resolve([]),
    ]);

    const garments = garmentGroups.length
      ? await this.prisma.garment.findMany({
          where: {
            organizationId,
            id: { in: garmentGroups.map((group) => group.garmentId) },
          },
          select: { id: true, name: true },
        })
      : [];

    const garmentNames = new Map(garments.map((garment) => [garment.id, garment.name]));

    const ordersByStatus = Object.fromEntries(
      Object.values(OrderStatus).map((status) => [status, 0]),
    ) as Record<OrderStatus, number>;

    let quotesAmount = new Prisma.Decimal(0);

    for (const group of statusGroups) {
      ordersByStatus[group.status] = group._count._all;

      if (group.status === OrderStatus.QUOTE) {
        quotesAmount = group._sum.total ?? new Prisma.Decimal(0);
      }
    }

    const billed = confirmed._sum.total ?? new Prisma.Decimal(0);
    const paid = confirmed._sum.paidAmount ?? new Prisma.Decimal(0);
    const confirmedCount = confirmed._count._all;

    return {
      customer,
      stats: {
        totalOrders: Object.values(ordersByStatus).reduce((a, b) => a + b, 0),
        confirmedOrders: confirmedCount,
        openQuotes: ordersByStatus.QUOTE,
        activeOrders:
          ordersByStatus.PENDING + ordersByStatus.IN_PROGRESS + ordersByStatus.READY,
        overdueOrders,
        ordersByStatus,
        firstOrderAt: firstOrder?.orderedAt ?? null,
        lastOrder,
        ...(canSeeFinance
          ? {
              billed: billed.toFixed(2),
              paid: paid.toFixed(2),
              balance: billed.minus(paid).toFixed(2),
              quotesAmount: quotesAmount.toFixed(2),
              averageTicket:
                confirmedCount > 0 ? billed.div(confirmedCount).toFixed(2) : '0.00',
            }
          : {}),
      },
      logos: logos.map((logo) => {
        const latest = logo.versions[0];

        return {
          id: logo.id,
          name: logo.name,
          description: logo.description,
          status: logo.status,
          currentPrice: logo.currentPrice,
          updatedAt: logo.updatedAt,
          versionsCount: logo._count.versions,
          timesOrdered: logo._count.orderItemLogos,
          latestVersion: latest
            ? {
                id: latest.id,
                version: latest.version,
                stitchCount: latest.stitchCount,
                widthMm: latest.widthMm,
                heightMm: latest.heightMm,
                previewFileId: latest.files[0]?.id ?? null,
              }
            : null,
        };
      }),
      topGarments: garmentGroups.map((group) => ({
        garmentId: group.garmentId,
        name: garmentNames.get(group.garmentId) ?? 'Prenda',
        quantity: group._sum.quantity ?? 0,
        lines: group._count._all,
      })),
      recentPayments,
      canSeeFinance,
    };
  }

  async findOne(organizationId: string, id: string) {
    const customer = await this.prisma.customer.findFirst({
      where: {
        id,
        organizationId,
      },
      include: {
        _count: {
          select: {
            orders: true,
            logos: true,
          },
        },
      },
    });

    if (!customer) {
      throw new NotFoundException('Cliente no encontrado');
    }

    return customer;
  }

  async update(organizationId: string, id: string, dto: UpdateCustomerDto) {
    await this.ensureExists(organizationId, id);

    const email = dto.email?.trim().toLowerCase();

    const phone = dto.phone?.trim();
    const taxId = dto.taxId?.trim();

    if (email || phone || taxId) {
      const duplicate = await this.prisma.customer.findFirst({
        where: {
          organizationId,

          NOT: {
            id,
          },

          OR: [
            ...(email ? [{ email }] : []),

            ...(phone ? [{ phone }] : []),

            ...(taxId ? [{ taxId }] : []),
          ],
        },
      });

      if (duplicate) {
        throw new ConflictException(
          'Ya existe otro cliente con uno de los datos identificadores proporcionados',
        );
      }
    }

    return this.prisma.customer.update({
      where: {
        id,
      },

      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),

        ...(dto.email !== undefined ? { email } : {}),

        ...(dto.phone !== undefined ? { phone } : {}),

        ...(dto.taxId !== undefined ? { taxId } : {}),

        ...(dto.businessActivity !== undefined
          ? { businessActivity: dto.businessActivity.trim() || null }
          : {}),
        ...(dto.companyName !== undefined
          ? {
              companyName: dto.companyName.trim(),
            }
          : {}),

        ...(dto.address !== undefined
          ? {
              address: dto.address.trim(),
            }
          : {}),

        ...(dto.city !== undefined
          ? {
              city: dto.city.trim(),
            }
          : {}),

        ...(dto.notes !== undefined
          ? {
              notes: dto.notes.trim(),
            }
          : {}),
      },
    });
  }

  async changeStatus(
    organizationId: string,
    id: string,
    dto: ChangeCustomerStatusDto,
  ) {
    await this.ensureExists(organizationId, id);

    return this.prisma.customer.update({
      where: {
        id,
      },
      data: {
        status: dto.status,
      },
    });
  }

  private async ensureExists(organizationId: string, id: string) {
    const customer = await this.prisma.customer.findFirst({
      where: {
        id,
        organizationId,
      },
      select: {
        id: true,
      },
    });

    if (!customer) {
      throw new NotFoundException('Cliente no encontrado');
    }
  }
}
