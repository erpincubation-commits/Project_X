import { Body, Controller, Get, Headers, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { crmOpportunityCreateInput, crmOpportunityUpdateInput, crmWinInput, crmLoseInput, crmOpportunityQuery, crmReasonInput, crmTransferInput } from '@erp/contracts';
import { AuthGuard, AuthRequest } from '../auth/auth.guard';
import { PermissionsGuard, RequirePermissions } from '../auth/permissions.guard';
import { parse } from '../common/validation';
import { CrmOpportunitiesService } from './crm-opportunities.service';

const id = (value: unknown) => parse(z.uuid(), value);

@Controller('crm/opportunities')
@UseGuards(AuthGuard, PermissionsGuard)
export class CrmOpportunitiesController {
  constructor(private readonly opportunities: CrmOpportunitiesService) {}
  @Get() @RequirePermissions('crm.opportunities.read')
  list(@Req() req: AuthRequest, @Query() query: unknown) { return this.opportunities.list(req.user, parse(crmOpportunityQuery, query)); }
  @Get(':id') @RequirePermissions('crm.opportunities.read')
  get(@Req() req: AuthRequest, @Param('id') value: unknown) { return this.opportunities.get(req.user, id(value)); }
  @Get(':id/history') @RequirePermissions('crm.opportunities.read')
  history(@Req() req: AuthRequest, @Param('id') value: unknown) { return this.opportunities.history(req.user, id(value)); }
  @Post() @RequirePermissions('crm.opportunities.manage')
  create(@Req() req: AuthRequest, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.opportunities.create(req.user, parse(crmOpportunityCreateInput, body), id(key)); }
  @Patch(':id') @RequirePermissions('crm.opportunities.manage')
  update(@Req() req: AuthRequest, @Param('id') value: unknown, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.opportunities.update(req.user, id(value), parse(crmOpportunityUpdateInput, body), id(key)); }
  @Post(':id/win') @RequirePermissions('crm.opportunities.manage')
  win(@Req() req: AuthRequest, @Param('id') value: unknown, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.opportunities.win(req.user, id(value), parse(crmWinInput, body), id(key)); }
  @Post(':id/lose') @RequirePermissions('crm.opportunities.manage')
  lose(@Req() req: AuthRequest, @Param('id') value: unknown, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.opportunities.lose(req.user, id(value), parse(crmLoseInput, body), id(key)); }
  @Post(':id/reopen') @RequirePermissions('crm.opportunities.reopen')
  reopen(@Req() req: AuthRequest, @Param('id') value: unknown, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.opportunities.reopen(req.user, id(value), parse(crmReasonInput, body), id(key)); }
  @Post(':id/transfer') @RequirePermissions('crm.leads.assign')
  transfer(@Req() req: AuthRequest, @Param('id') value: unknown, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.opportunities.transfer(req.user, id(value), parse(crmTransferInput, body), id(key)); }
}
