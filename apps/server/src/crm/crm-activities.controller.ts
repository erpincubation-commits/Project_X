import { Body, Controller, Get, Headers, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { crmActivityCreateInput, crmActivityUpdateInput, crmActivityCompleteInput, crmActivityReassignInput, crmActivityQuery, crmReasonInput } from '@erp/contracts';
import { AuthGuard, AuthRequest } from '../auth/auth.guard';
import { PermissionsGuard, RequirePermissions } from '../auth/permissions.guard';
import { parse } from '../common/validation';
import { CrmActivitiesService } from './crm-activities.service';

const id = (value: unknown) => parse(z.uuid(), value);

@Controller('crm/activities')
@UseGuards(AuthGuard, PermissionsGuard)
export class CrmActivitiesController {
  constructor(private readonly activities: CrmActivitiesService) {}
  @Get() @RequirePermissions('crm.activities.read')
  list(@Req() req: AuthRequest, @Query() query: unknown) { return this.activities.list(req.user, parse(crmActivityQuery, query)); }
  @Get(':id') @RequirePermissions('crm.activities.read')
  get(@Req() req: AuthRequest, @Param('id') value: unknown) { return this.activities.get(req.user, id(value)); }
  @Get(':id/history') @RequirePermissions('crm.activities.read')
  history(@Req() req: AuthRequest, @Param('id') value: unknown) { return this.activities.history(req.user, id(value)); }
  @Post() @RequirePermissions('crm.activities.manage')
  create(@Req() req: AuthRequest, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.activities.create(req.user, parse(crmActivityCreateInput, body), id(key)); }
  @Patch(':id') @RequirePermissions('crm.activities.manage')
  update(@Req() req: AuthRequest, @Param('id') value: unknown, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.activities.update(req.user, id(value), parse(crmActivityUpdateInput, body), id(key)); }
  @Post(':id/complete') @RequirePermissions('crm.activities.manage')
  complete(@Req() req: AuthRequest, @Param('id') value: unknown, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.activities.complete(req.user, id(value), parse(crmActivityCompleteInput, body), id(key)); }
  @Post(':id/cancel') @RequirePermissions('crm.activities.manage')
  cancel(@Req() req: AuthRequest, @Param('id') value: unknown, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.activities.cancel(req.user, id(value), parse(crmReasonInput, body), id(key)); }
  @Post(':id/reassign') @RequirePermissions('crm.leads.assign')
  reassign(@Req() req: AuthRequest, @Param('id') value: unknown, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.activities.reassign(req.user, id(value), parse(crmActivityReassignInput, body), id(key)); }
}
