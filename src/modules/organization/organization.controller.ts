import { Body, Controller, Get, Patch, Put, UseGuards } from '@nestjs/common';
import { OrganizationService } from './organization.service.js';
import { UpdateOrganizationDto } from './dto/update-organization.dto.js';
import { UpdatePricingSettingsDto } from './dto/update-pricing-settings.dto.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { SubscriptionGuard } from '../../common/guards/subscription.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import { Roles } from '../../common/decorators/roles.decorators.js';
import { CurrentUser } from '../../common/decorators/current-user.decorators.js';
import type { JwtUser } from '../../common/interfaces/jwt-user.interface.js';
import { UserRole } from '../../generated/prisma/enums.js';

@Controller('organization')
@UseGuards(JwtAuthGuard, SubscriptionGuard, RolesGuard)
@Roles(UserRole.OWNER, UserRole.ADMIN)
export class OrganizationController {
  constructor(private readonly service: OrganizationService) {}

  @Get('current')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.EMPLOYEE)
  getCurrent(@CurrentUser() user: JwtUser) {
    return this.service.getCurrent(user.organizationId);
  }

  /** Costos y tarifas para el precio sugerido (lo usan quienes cotizan). */
  @Get('pricing')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER)
  getPricing(@CurrentUser() user: JwtUser) {
    return this.service.getPricing(user.organizationId);
  }

  @Put('pricing')
  updatePricing(
    @CurrentUser() user: JwtUser,
    @Body() dto: UpdatePricingSettingsDto,
  ) {
    return this.service.updatePricing(user.organizationId, dto);
  }

  @Patch('current')
  updateCurrent(
    @CurrentUser() user: JwtUser,
    @Body() dto: UpdateOrganizationDto,
  ) {
    return this.service.updateCurrent(user.organizationId, dto);
  }
}
