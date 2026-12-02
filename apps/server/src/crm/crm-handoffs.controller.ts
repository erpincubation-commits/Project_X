import { Body, Controller, Get, Headers, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { crmHandoffCreateInput, crmHandoffAcknowledgeInput, crmHandoffQuery, crmReasonInput } from '@erp/contracts';
import { AuthGuard, AuthRequest } from '../auth/auth.guard';
import { PermissionsGuard, RequirePermissions } from '../auth/permissions.guard';
import { parse } from '../common/validation';
import { CrmHandoffsService } from './crm-handoffs.service';

const id = (value: unknown) => parse(z.uuid(), value);

@Controller('crm')
@UseGuards(AuthGuard, PermissionsGuard)
export class CrmHandoffsController {
  constructor(private readonly handoffs: CrmHandoffsService) {}
  @Get('opportunities/:id/handoff') @RequirePermissions('crm.handoffs.manage')
  check(@Req() req: AuthRequest, @Param('id') value: unknown) { return this.handoffs.check(req.user, id(value)); }
  @Get('handoffs') @RequirePermissions('crm.handoffs.read')
  list(@Req() req: AuthRequest, @Query() query: unknown) { return this.handoffs.list(req.user, parse(crmHandoffQuery, query)); }
  @Get('handoffs/:id') @RequirePermissions('crm.handoffs.read')
  get(@Req() req: AuthRequest, @Param('id') value: unknown) { return this.handoffs.get(req.user, id(value)); }
  @Get('handoffs/:id/history') @RequirePermissions('crm.handoffs.read')
  history(@Req() req: AuthRequest, @Param('id') value: unknown) { return this.handoffs.history(req.user, id(value)); }
  @Post('handoffs') @RequirePermissions('crm.handoffs.manage')
  create(@Req() req: AuthRequest, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.handoffs.create(req.user, parse(crmHandoffCreateInput, body), id(key)); }
  @Post('handoffs/:id/acknowledge') @RequirePermissions('crm.handoffs.acknowledge')
  acknowledge(@Req() req: AuthRequest, @Param('id') value: unknown, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.handoffs.acknowledge(req.user, id(value), parse(crmHandoffAcknowledgeInput, body), id(key)); }
  @Post('handoffs/:id/withdraw') @RequirePermissions('crm.handoffs.manage')
  withdraw(@Req() req: AuthRequest, @Param('id') value: unknown, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.handoffs.withdraw(req.user, id(value), parse(crmReasonInput, body), id(key)); }
}
