import {
  Body,
  Controller,
  Get,
  ParseArrayPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';

import { BillingService } from './billing.service.js';
import {
  IssueTaxDocumentDto,
  VoidTaxDocumentDto,
} from './dto/issue-tax-document.dto.js';
import {
  BillingDocumentsQueryDto,
  BillingPendingQueryDto,
} from './dto/billing-query.dto.js';

import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { SubscriptionGuard } from '../../common/guards/subscription.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import { Roles } from '../../common/decorators/roles.decorators.js';
import { CurrentUser } from '../../common/decorators/current-user.decorators.js';
import type { JwtUser } from '../../common/interfaces/jwt-user.interface.js';
import { UserRole } from '../../generated/prisma/enums.js';

@Controller('billing')
@UseGuards(JwtAuthGuard, SubscriptionGuard, RolesGuard)
@Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER)
export class BillingController {
  constructor(private readonly billingService: BillingService) {}

  @Get('pending')
  pending(
    @CurrentUser() user: JwtUser,
    @Query() query: BillingPendingQueryDto,
  ) {
    return this.billingService.pending(user.organizationId, query);
  }

  @Get('selection')
  selection(
    @CurrentUser() user: JwtUser,
    @Query(
      'orderIds',
      new ParseArrayPipe({ items: String, separator: ',', optional: false }),
    )
    orderIds: string[],
  ) {
    const uuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    return this.billingService.selection(
      user.organizationId,
      orderIds.filter((id) => uuid.test(id)).slice(0, 60),
    );
  }

  @Get('documents')
  documents(
    @CurrentUser() user: JwtUser,
    @Query() query: BillingDocumentsQueryDto,
  ) {
    return this.billingService.documents(user.organizationId, query);
  }

  @Post('documents')
  issue(@CurrentUser() user: JwtUser, @Body() dto: IssueTaxDocumentDto) {
    return this.billingService.issue(user.organizationId, user.userId, dto);
  }

  @Post('documents/void')
  voidDocument(@CurrentUser() user: JwtUser, @Body() dto: VoidTaxDocumentDto) {
    return this.billingService.voidDocument(
      user.organizationId,
      user.userId,
      dto,
    );
  }
}
