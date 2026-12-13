import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { crmPipelineQuery } from '@erp/contracts';
import { AuthGuard, AuthRequest } from '../auth/auth.guard';
import { PermissionsGuard, RequirePermissions } from '../auth/permissions.guard';
import { parse } from '../common/validation';
import { CrmPipelineService } from './crm-pipeline.service';

@Controller('crm/pipeline')
@UseGuards(AuthGuard, PermissionsGuard)
export class CrmPipelineController {
  constructor(private readonly pipeline: CrmPipelineService) {}
  @Get() @RequirePermissions('crm.pipeline.read')
  report(@Req() req: AuthRequest, @Query() query: unknown) { return this.pipeline.report(req.user, parse(crmPipelineQuery, query)); }
}
