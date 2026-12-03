import { Body, Controller, Get, Headers, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { crmImportPreviewInput, crmImportCommitInput, crmImportQuery } from '@erp/contracts';
import { AuthGuard, AuthRequest } from '../auth/auth.guard';
import { PermissionsGuard, RequirePermissions } from '../auth/permissions.guard';
import { parse } from '../common/validation';
import { CrmImportsService } from './crm-imports.service';

const id = (value: unknown) => parse(z.uuid(), value);

@Controller('crm/imports')
@UseGuards(AuthGuard, PermissionsGuard)
export class CrmImportsController {
  constructor(private readonly imports: CrmImportsService) {}
  @Get('owners') @RequirePermissions('crm.imports.manage')
  owners(@Req() req: AuthRequest) { return this.imports.owners(req.user); }
  @Get() @RequirePermissions('crm.imports.manage')
  list(@Req() req: AuthRequest, @Query() query: unknown) { return this.imports.list(req.user, parse(crmImportQuery, query).page); }
  @Post('preview') @RequirePermissions('crm.imports.manage')
  preview(@Req() req: AuthRequest, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.imports.preview(req.user, parse(crmImportPreviewInput, body), id(key)); }
  @Post(':id/commit') @RequirePermissions('crm.imports.manage')
  commit(@Req() req: AuthRequest, @Param('id') value: unknown, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.imports.commit(req.user, id(value), parse(crmImportCommitInput, body), id(key)); }
  @Post(':id/discard') @RequirePermissions('crm.imports.manage')
  discard(@Req() req: AuthRequest, @Param('id') value: unknown, @Headers('idempotency-key') key: unknown) { return this.imports.discard(req.user, id(value), id(key)); }
}
