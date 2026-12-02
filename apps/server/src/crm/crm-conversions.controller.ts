import { Body, Controller, Get, Headers, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { crmConvertInput, crmConversionRequestInput, crmConversionApproveInput, crmConversionRejectInput } from '@erp/contracts';
import { AuthGuard, AuthRequest } from '../auth/auth.guard';
import { PermissionsGuard, RequirePermissions } from '../auth/permissions.guard';
import { parse } from '../common/validation';
import { CrmConversionsService } from './crm-conversions.service';

const id = (value: unknown) => parse(z.uuid(), value);

@Controller('crm')
@UseGuards(AuthGuard, PermissionsGuard)
export class CrmConversionsController {
  constructor(private readonly conversions: CrmConversionsService) {}
  @Get('leads/:id/conversion') @RequirePermissions('crm.leads.read')
  context(@Req() req: AuthRequest, @Param('id') value: unknown) { return this.conversions.context(req.user, id(value)); }
  @Post('leads/:id/convert') @RequirePermissions('crm.leads.convert')
  convert(@Req() req: AuthRequest, @Param('id') value: unknown, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.conversions.convert(req.user, id(value), parse(crmConvertInput, body), id(key)); }
  @Post('leads/:id/conversion-request') @RequirePermissions('crm.leads.convert')
  request(@Req() req: AuthRequest, @Param('id') value: unknown, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.conversions.requestNewCustomer(req.user, id(value), parse(crmConversionRequestInput, body), id(key)); }
  @Get('conversion-requests') @RequirePermissions('customers.create')
  requests(@Req() req: AuthRequest, @Query('page') page: unknown = '1') { return this.conversions.listRequests(req.user, parse(z.coerce.number().int().min(1).max(100000), page)); }
  @Post('conversion-requests/:id/approve') @RequirePermissions('customers.create')
  approve(@Req() req: AuthRequest, @Param('id') value: unknown, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.conversions.approve(req.user, id(value), parse(crmConversionApproveInput, body), id(key)); }
  @Post('conversion-requests/:id/reject') @RequirePermissions('customers.create')
  reject(@Req() req: AuthRequest, @Param('id') value: unknown, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.conversions.reject(req.user, id(value), parse(crmConversionRejectInput, body), id(key)); }
}
