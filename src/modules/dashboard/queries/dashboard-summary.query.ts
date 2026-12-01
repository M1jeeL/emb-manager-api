import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../prisma.service.js';

/**
 * Indicadores clave del taller en una sola respuesta.
 *
 * Convenciones:
 * - Las fechas se guardan en UTC sin zona; se convierten a la hora de Chile
 *   para "hoy", semanas y meses. promisedAt guarda la fecha elegida a las
 *   00:00 UTC, por eso se compara con ::date directamente.
 * - Facturación = valor neto (total - IVA) de pedidos confirmados.
 * - Carga de producción en puntadas = unidades pendientes × puntadas de la
 *   versión más reciente del logo que tenga puntadas registradas.
 */
const TZ = 'America/Santiago';
const ON_TIME_TARGET = 95;

const n = (value: bigint | number | string | null | undefined) => Number(value ?? 0);

@Injectable()
export class DashboardSummaryQuery {
  constructor(private readonly prisma: PrismaService) {}

  async getSummary(organizationId: string) {
    const [
      actions,
      receivables,
      revenue,
      onTime,
      cycle,
      quotes,
      load,
      machines,
      throughput,
      revenueWeeks,
      upcoming,
      collections,
      topCustomers,
    ] = await Promise.all([
      this.actions(organizationId),
      this.receivables(organizationId),
      this.revenue(organizationId),
      this.onTime(organizationId),
      this.cycleTime(organizationId),
      this.quoteConversion(organizationId),
      this.productionLoad(organizationId),
      this.machineLoad(organizationId),
      this.weeklyThroughput(organizationId),
      this.weeklyRevenue(organizationId),
      this.upcomingDeliveries(organizationId),
      this.collections(organizationId),
      this.topCustomers(organizationId),
    ]);

    const assignedStitches = machines.reduce((sum, machine) => sum + machine.stitches, 0);
    const assignedUnits = machines.reduce((sum, machine) => sum + machine.units, 0);

    const revenueCurrent = n(revenue.current);
    const revenuePrevious = n(revenue.previous_to_date);

    return {
      generatedAt: new Date().toISOString(),
      timezone: TZ,
      today: {
        overdue: n(actions.overdue),
        dueToday: n(actions.due_today),
        atRisk: n(actions.at_risk),
        readyToDeliver: n(actions.ready),
        staleQuotes: n(actions.stale_quotes),
        taxPending: n(actions.tax_pending),
        missingDetail: n(actions.missing_detail),
        noDate: n(actions.no_date),
      },
      kpis: {
        onTime: {
          delivered: n(onTime.delivered),
          deliveredTotal: n(onTime.all_delivered),
          onTime: n(onTime.on_time),
          rate: n(onTime.delivered) > 0 ? (n(onTime.on_time) / n(onTime.delivered)) * 100 : null,
          target: ON_TIME_TARGET,
          windowDays: 30,
        },
        revenue: {
          monthToDate: revenueCurrent,
          previousMonthToDate: revenuePrevious,
          previousMonthTotal: n(revenue.previous_full),
          orders: n(revenue.current_orders),
          variation:
            revenuePrevious > 0 ? ((revenueCurrent - revenuePrevious) / revenuePrevious) * 100 : null,
        },
        receivables: {
          total: n(receivables.total),
          readyOrDelivered: n(receivables.collectable),
          over30Days: n(receivables.over30),
          orders: n(receivables.orders),
        },
        quotes: {
          issued: n(quotes.issued),
          accepted: n(quotes.accepted),
          rejected: n(quotes.rejected),
          conversion: n(quotes.issued) > 0 ? (n(quotes.accepted) / n(quotes.issued)) * 100 : null,
          openCount: n(actions.quotes_open),
          openAmount: n(actions.quotes_open_amount),
          windowDays: 90,
        },
      },
      production: {
        pendingUnits: n(load.units),
        pendingStitches: n(load.stitches),
        linesWithoutStitches: n(load.missing_stitch_lines),
        unassignedUnits: Math.max(0, n(load.units) - assignedUnits),
        unassignedStitches: Math.max(0, n(load.stitches) - assignedStitches),
        machines,
        weeklyUnits: throughput.map((row) => ({ week: row.week, units: n(row.units) })),
        cycleTimeDays: cycle.avg_days === null ? null : Number(cycle.avg_days),
        cycleSample: n(cycle.sample),
      },
      sales: {
        weeklyRevenue: revenueWeeks.map((row) => ({ week: row.week, amount: n(row.amount) })),
        topCustomers: topCustomers.map((row) => ({
          id: row.id,
          name: row.name,
          amount: n(row.amount),
          share: revenueCurrent > 0 ? (n(row.amount) / revenueCurrent) * 100 : 0,
        })),
      },
      upcoming,
      collections: collections.map((row) => ({
        id: row.id,
        orderNumber: row.order_number,
        status: row.status,
        customer: row.customer,
        total: n(row.total),
        paidAmount: n(row.paid),
        balance: n(row.balance),
        orderedAt: row.ordered_at,
        deliveredAt: row.delivered_at,
        ageDays: n(row.age_days),
      })),
    };
  }

  // ----------------------------------------------------------------

  private async actions(organizationId: string) {
    const rows = await this.prisma.$queryRaw<
      {
        overdue: bigint;
        due_today: bigint;
        at_risk: bigint;
        ready: bigint;
        stale_quotes: bigint;
        tax_pending: bigint;
        missing_detail: bigint;
        no_date: bigint;
        quotes_open: bigint;
        quotes_open_amount: string;
      }[]
    >`
      WITH t AS (SELECT (now() AT TIME ZONE ${TZ})::date AS today)
      SELECT
        COUNT(*) FILTER (
          WHERE o."status" IN ('PENDING', 'IN_PROGRESS', 'READY')
            AND o."promisedAt" IS NOT NULL AND o."promisedAt"::date < t.today
        ) AS overdue,
        COUNT(*) FILTER (
          WHERE o."status" IN ('PENDING', 'IN_PROGRESS', 'READY')
            AND o."promisedAt"::date = t.today
        ) AS due_today,
        COUNT(*) FILTER (
          WHERE o."status" IN ('PENDING', 'IN_PROGRESS')
            AND o."promisedAt"::date BETWEEN t.today + 1 AND t.today + 2
        ) AS at_risk,
        COUNT(*) FILTER (WHERE o."status" = 'READY') AS ready,
        COUNT(*) FILTER (
          WHERE o."status" = 'QUOTE'
            AND o."orderedAt" < (now() AT TIME ZONE 'UTC') - INTERVAL '3 days'
        ) AS stale_quotes,
        COUNT(*) FILTER (
          WHERE o."taxDocumentType" <> 'NONE'
            AND o."taxDocumentIssuedAt" IS NULL
            AND o."status" NOT IN ('QUOTE', 'CANCELLED')
        ) AS tax_pending,
        COUNT(*) FILTER (
          WHERE o."status" IN ('PENDING', 'IN_PROGRESS', 'READY')
            AND NOT EXISTS (SELECT 1 FROM "order_items" i WHERE i."orderId" = o."id")
        ) AS missing_detail,
        COUNT(*) FILTER (
          WHERE o."status" IN ('PENDING', 'IN_PROGRESS', 'READY')
            AND o."promisedAt" IS NULL
        ) AS no_date,
        COUNT(*) FILTER (WHERE o."status" = 'QUOTE') AS quotes_open,
        COALESCE(SUM(o."total") FILTER (WHERE o."status" = 'QUOTE'), 0)::text AS quotes_open_amount
      FROM "orders" o, t
      WHERE o."organizationId" = ${organizationId};
    `;
    return rows[0];
  }

  private async receivables(organizationId: string) {
    const rows = await this.prisma.$queryRaw<
      { total: string; collectable: string; over30: string; orders: bigint }[]
    >`
      SELECT
        COALESCE(SUM(o."total" - o."paidAmount"), 0)::text AS total,
        COALESCE(SUM(o."total" - o."paidAmount") FILTER (
          WHERE o."status" IN ('READY', 'DELIVERED')
        ), 0)::text AS collectable,
        COALESCE(SUM(o."total" - o."paidAmount") FILTER (
          WHERE o."status" IN ('READY', 'DELIVERED')
            AND COALESCE(o."deliveredAt", o."orderedAt") < (now() AT TIME ZONE 'UTC') - INTERVAL '30 days'
        ), 0)::text AS over30,
        COUNT(*) AS orders
      FROM "orders" o
      WHERE o."organizationId" = ${organizationId}
        AND o."status" NOT IN ('QUOTE', 'CANCELLED')
        AND o."total" > o."paidAmount";
    `;
    return rows[0];
  }

  private async revenue(organizationId: string) {
    const rows = await this.prisma.$queryRaw<
      { current: string; current_orders: bigint; previous_to_date: string; previous_full: string }[]
    >`
      WITH b AS (
        SELECT
          date_trunc('month', now() AT TIME ZONE ${TZ}) AS m0,
          (now() AT TIME ZONE ${TZ}) AS now_local
      ),
      o AS (
        SELECT
          (o."total" - o."taxAmount") AS net,
          (o."orderedAt" AT TIME ZONE 'UTC' AT TIME ZONE ${TZ}) AS local
        FROM "orders" o
        WHERE o."organizationId" = ${organizationId}
          AND o."status" NOT IN ('QUOTE', 'CANCELLED')
          AND o."orderedAt" >= (now() AT TIME ZONE 'UTC') - INTERVAL '70 days'
      )
      SELECT
        COALESCE(SUM(o.net) FILTER (WHERE o.local >= b.m0), 0)::text AS current,
        COUNT(*) FILTER (WHERE o.local >= b.m0) AS current_orders,
        COALESCE(SUM(o.net) FILTER (
          WHERE o.local >= b.m0 - INTERVAL '1 month'
            AND o.local < b.now_local - INTERVAL '1 month'
        ), 0)::text AS previous_to_date,
        COALESCE(SUM(o.net) FILTER (
          WHERE o.local >= b.m0 - INTERVAL '1 month' AND o.local < b.m0
        ), 0)::text AS previous_full
      FROM o, b;
    `;
    return rows[0];
  }

  private async onTime(organizationId: string) {
    const rows = await this.prisma.$queryRaw<{ delivered: bigint; on_time: bigint; all_delivered: bigint }[]>`
      SELECT
        COUNT(*) FILTER (WHERE o."promisedAt" IS NOT NULL) AS delivered,
        COUNT(*) FILTER (
          WHERE o."promisedAt" IS NOT NULL
            AND (o."deliveredAt" AT TIME ZONE 'UTC' AT TIME ZONE ${TZ})::date <= o."promisedAt"::date
        ) AS on_time,
        COUNT(*) AS all_delivered
      FROM "orders" o
      WHERE o."organizationId" = ${organizationId}
        AND o."status" = 'DELIVERED'
        AND o."deliveredAt" >= (now() AT TIME ZONE 'UTC') - INTERVAL '30 days';
    `;
    return rows[0];
  }

  private async cycleTime(organizationId: string) {
    const rows = await this.prisma.$queryRaw<{ avg_days: number | null; sample: bigint }[]>`
      SELECT
        AVG(EXTRACT(EPOCH FROM (o."deliveredAt" - COALESCE(acc.accepted_at, o."orderedAt"))) / 86400)::float AS avg_days,
        COUNT(*) AS sample
      FROM "orders" o
      LEFT JOIN LATERAL (
        SELECT MIN(h."createdAt") AS accepted_at
        FROM "order_status_history" h
        WHERE h."orderId" = o."id" AND h."toStatus" = 'PENDING'
      ) acc ON TRUE
      WHERE o."organizationId" = ${organizationId}
        AND o."status" = 'DELIVERED'
        AND o."deliveredAt" >= (now() AT TIME ZONE 'UTC') - INTERVAL '90 days';
    `;
    return rows[0];
  }

  private async quoteConversion(organizationId: string) {
    const rows = await this.prisma.$queryRaw<{ issued: bigint; accepted: bigint; rejected: bigint }[]>`
      SELECT
        COUNT(*) AS issued,
        COUNT(*) FILTER (WHERE EXISTS (
          SELECT 1 FROM "order_status_history" a
          WHERE a."orderId" = h."orderId" AND a."fromStatus" = 'QUOTE' AND a."toStatus" = 'PENDING'
        )) AS accepted,
        COUNT(*) FILTER (WHERE EXISTS (
          SELECT 1 FROM "order_status_history" r
          WHERE r."orderId" = h."orderId" AND r."fromStatus" = 'QUOTE' AND r."toStatus" = 'CANCELLED'
        )) AS rejected
      FROM "order_status_history" h
      JOIN "orders" o ON o."id" = h."orderId"
      WHERE o."organizationId" = ${organizationId}
        AND h."fromStatus" IS NULL
        AND h."toStatus" = 'QUOTE'
        AND h."createdAt" >= (now() AT TIME ZONE 'UTC') - INTERVAL '90 days';
    `;
    return rows[0];
  }

  private async productionLoad(organizationId: string) {
    const rows = await this.prisma.$queryRaw<
      { units: bigint; stitches: bigint; missing_stitch_lines: bigint }[]
    >`
      WITH latest AS (
        SELECT DISTINCT ON (lv."logoId") lv."logoId", lv."stitchCount"
        FROM "logo_versions" lv
        JOIN "logos" l ON l."id" = lv."logoId"
        WHERE l."organizationId" = ${organizationId}
        ORDER BY lv."logoId", (lv."stitchCount" IS NULL), lv."version" DESC
      ),
      remaining AS (
        SELECT
          GREATEST(
            oil."quantity" - COALESCE((
              SELECT SUM(pj."quantity") FROM "production_jobs" pj
              WHERE pj."orderItemLogoId" = oil."id" AND pj."status" = 'COMPLETED'
            ), 0),
            0
          ) AS units,
          COALESCE(latest."stitchCount", 0) AS stitches
        FROM "order_item_logos" oil
        JOIN "order_items" oi ON oi."id" = oil."orderItemId"
        JOIN "orders" o ON o."id" = oi."orderId"
        LEFT JOIN latest ON latest."logoId" = oil."logoId"
        WHERE o."organizationId" = ${organizationId}
          AND o."status" IN ('PENDING', 'IN_PROGRESS')
      )
      SELECT
        COALESCE(SUM(units), 0)::bigint AS units,
        COALESCE(SUM(units::bigint * stitches), 0)::bigint AS stitches,
        COUNT(*) FILTER (WHERE units > 0 AND stitches = 0) AS missing_stitch_lines
      FROM remaining;
    `;
    return rows[0];
  }

  private async machineLoad(organizationId: string) {
    const rows = await this.prisma.$queryRaw<
      { id: string; name: string; status: string; head_count: number | null; units: bigint; stitches: bigint; jobs: bigint }[]
    >`
      WITH latest AS (
        SELECT DISTINCT ON (lv."logoId") lv."logoId", lv."stitchCount"
        FROM "logo_versions" lv
        JOIN "logos" l ON l."id" = lv."logoId"
        WHERE l."organizationId" = ${organizationId}
        ORDER BY lv."logoId", (lv."stitchCount" IS NULL), lv."version" DESC
      )
      SELECT
        m."id", m."name", m."status"::text AS status, m."headCount" AS head_count,
        COALESCE(SUM(pj."quantity"), 0)::bigint AS units,
        COALESCE(SUM(pj."quantity"::bigint * COALESCE(latest."stitchCount", 0)), 0)::bigint AS stitches,
        COUNT(pj."id") AS jobs
      FROM "machines" m
      LEFT JOIN "production_jobs" pj
        ON pj."machineId" = m."id" AND pj."status" IN ('PENDING', 'IN_PROGRESS', 'PAUSED')
      LEFT JOIN "order_item_logos" oil ON oil."id" = pj."orderItemLogoId"
      LEFT JOIN latest ON latest."logoId" = oil."logoId"
      WHERE m."organizationId" = ${organizationId}
        AND m."status" <> 'INACTIVE'
      GROUP BY m."id"
      ORDER BY stitches DESC, m."name";
    `;

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      status: row.status,
      headCount: row.head_count,
      units: n(row.units),
      stitches: n(row.stitches),
      jobs: n(row.jobs),
    }));
  }

  private async weeklyThroughput(organizationId: string) {
    return this.prisma.$queryRaw<{ week: string; units: bigint }[]>`
      WITH weeks AS (
        SELECT generate_series(
          date_trunc('week', now() AT TIME ZONE ${TZ}) - INTERVAL '7 weeks',
          date_trunc('week', now() AT TIME ZONE ${TZ}),
          INTERVAL '1 week'
        ) AS w
      ),
      done AS (
        SELECT pj."quantity", (pj."completedAt" AT TIME ZONE 'UTC' AT TIME ZONE ${TZ}) AS local
        FROM "production_jobs" pj
        JOIN "orders" o ON o."id" = pj."orderId"
        WHERE o."organizationId" = ${organizationId}
          AND pj."status" = 'COMPLETED'
          AND pj."completedAt" >= (now() AT TIME ZONE 'UTC') - INTERVAL '9 weeks'
      )
      SELECT to_char(weeks.w, 'YYYY-MM-DD') AS week, COALESCE(SUM(done."quantity"), 0)::bigint AS units
      FROM weeks
      LEFT JOIN done ON done.local >= weeks.w AND done.local < weeks.w + INTERVAL '1 week'
      GROUP BY weeks.w
      ORDER BY weeks.w;
    `;
  }

  private async weeklyRevenue(organizationId: string) {
    return this.prisma.$queryRaw<{ week: string; amount: string }[]>`
      WITH weeks AS (
        SELECT generate_series(
          date_trunc('week', now() AT TIME ZONE ${TZ}) - INTERVAL '7 weeks',
          date_trunc('week', now() AT TIME ZONE ${TZ}),
          INTERVAL '1 week'
        ) AS w
      ),
      sold AS (
        SELECT (o."total" - o."taxAmount") AS net, (o."orderedAt" AT TIME ZONE 'UTC' AT TIME ZONE ${TZ}) AS local
        FROM "orders" o
        WHERE o."organizationId" = ${organizationId}
          AND o."status" NOT IN ('QUOTE', 'CANCELLED')
          AND o."orderedAt" >= (now() AT TIME ZONE 'UTC') - INTERVAL '9 weeks'
      )
      SELECT to_char(weeks.w, 'YYYY-MM-DD') AS week, COALESCE(SUM(sold.net), 0)::text AS amount
      FROM weeks
      LEFT JOIN sold ON sold.local >= weeks.w AND sold.local < weeks.w + INTERVAL '1 week'
      GROUP BY weeks.w
      ORDER BY weeks.w;
    `;
  }

  private async upcomingDeliveries(organizationId: string) {
    const orders = await this.prisma.order.findMany({
      where: {
        organizationId,
        status: { in: ['PENDING', 'IN_PROGRESS', 'READY'] },
        promisedAt: { not: null },
      },
      orderBy: [{ promisedAt: 'asc' }, { orderNumber: 'asc' }],
      take: 8,
      select: {
        id: true,
        orderNumber: true,
        status: true,
        promisedAt: true,
        total: true,
        paidAmount: true,
        customer: { select: { id: true, name: true } },
        _count: { select: { items: true } },
      },
    });

    return orders.map((order) => ({
      id: order.id,
      orderNumber: order.orderNumber,
      status: order.status,
      promisedAt: order.promisedAt?.toISOString().slice(0, 10) ?? null,
      total: Number(order.total),
      balance: Number(order.total) - Number(order.paidAmount),
      customer: order.customer,
      hasDetail: order._count.items > 0,
    }));
  }

  private async collections(organizationId: string) {
    return this.prisma.$queryRaw<
      {
        id: string;
        order_number: number;
        status: string;
        customer: string;
        total: string;
        paid: string;
        balance: string;
        ordered_at: Date;
        delivered_at: Date | null;
        age_days: number;
      }[]
    >`
      SELECT
        o."id", o."orderNumber" AS order_number, o."status"::text AS status, c."name" AS customer,
        o."total"::text AS total, o."paidAmount"::text AS paid,
        (o."total" - o."paidAmount")::text AS balance,
        o."orderedAt" AS ordered_at, o."deliveredAt" AS delivered_at,
        EXTRACT(DAY FROM (now() AT TIME ZONE 'UTC') - COALESCE(o."deliveredAt", o."orderedAt"))::int AS age_days
      FROM "orders" o
      JOIN "customers" c ON c."id" = o."customerId"
      WHERE o."organizationId" = ${organizationId}
        AND o."status" IN ('READY', 'DELIVERED')
        AND o."total" > o."paidAmount"
      ORDER BY
        CASE o."status" WHEN 'DELIVERED' THEN 0 ELSE 1 END,
        COALESCE(o."deliveredAt", o."orderedAt") ASC
      LIMIT 6;
    `;
  }

  private async topCustomers(organizationId: string) {
    return this.prisma.$queryRaw<{ id: string; name: string; amount: string }[]>`
      SELECT c."id", c."name", SUM(o."total" - o."taxAmount")::text AS amount
      FROM "orders" o
      JOIN "customers" c ON c."id" = o."customerId"
      WHERE o."organizationId" = ${organizationId}
        AND o."status" NOT IN ('QUOTE', 'CANCELLED')
        AND (o."orderedAt" AT TIME ZONE 'UTC' AT TIME ZONE ${TZ}) >= date_trunc('month', now() AT TIME ZONE ${TZ})
      GROUP BY c."id", c."name"
      HAVING SUM(o."total" - o."taxAmount") > 0
      ORDER BY SUM(o."total" - o."taxAmount") DESC
      LIMIT 5;
    `;
  }
}
