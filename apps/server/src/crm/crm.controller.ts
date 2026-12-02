import { Body, Controller, Get, Headers, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import {
  crmLeadCreateInput, crmLeadUpdateInput, crmLeadAddContactInput, crmLeadRemoveContactInput, crmQualifyInput, crmReasonInput, crmTransferInput, crmDuplicateDecisionInput,
  crmContactCreateInput, crmContactUpdateInput, crmContactLinkInput, crmLeadQuery, crmContactQuery
} from '@erp/contracts';
import { AuthGuard, AuthRequest } from '../auth/auth.guard';
import { PermissionsGuard, RequirePermissions } from '../auth/permissions.guard';
import { parse } from '../common/validation';
import { CrmService } from './crm.service';

const id = (value: unknown) => parse(z.uuid(), value);

@Controller('crm')
@UseGuards(AuthGuard, PermissionsGuard)
export class CrmController {
  constructor(private readonly crm: CrmService) {}

  @Get('owners') @RequirePermissions('crm.leads.manage')
  owners(@Req() req: AuthRequest) { return this.crm.owners(req.user); }

  @Get('leads') @RequirePermissions('crm.leads.read')
  leads(@Req() req: AuthRequest, @Query() query: unknown) { return this.crm.listLeads(req.user, parse(crmLeadQuery, query)); }
  @Get('leads/:id') @RequirePermissions('crm.leads.read')
  lead(@Req() req: AuthRequest, @Param('id') value: unknown) { return this.crm.getLead(req.user, id(value)); }
  @Get('leads/:id/history') @RequirePermissions('crm.leads.read')
  leadHistory(@Req() req: AuthRequest, @Param('id') value: unknown) { return this.crm.leadHistory(req.user, id(value)); }
  @Post('leads') @RequirePermissions('crm.leads.manage')
  createLead(@Req() req: AuthRequest, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.crm.createLead(req.user, parse(crmLeadCreateInput, body), id(key)); }
  @Patch('leads/:id') @RequirePermissions('crm.leads.manage')
  updateLead(@Req() req: AuthRequest, @Param('id') value: unknown, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.crm.updateLead(req.user, id(value), parse(crmLeadUpdateInput, body), id(key)); }
  @Post('leads/:id/contacts') @RequirePermissions('crm.leads.manage')
  addLeadContact(@Req() req: AuthRequest, @Param('id') value: unknown, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.crm.addLeadContact(req.user, id(value), parse(crmLeadAddContactInput, body), id(key)); }
  @Post('leads/:id/contacts/remove') @RequirePermissions('crm.leads.manage')
  removeLeadContact(@Req() req: AuthRequest, @Param('id') value: unknown, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.crm.removeLeadContact(req.user, id(value), parse(crmLeadRemoveContactInput, body), id(key)); }
  @Post('leads/:id/qualify') @RequirePermissions('crm.leads.manage')
  qualify(@Req() req: AuthRequest, @Param('id') value: unknown, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.crm.qualifyLead(req.user, id(value), parse(crmQualifyInput, body), id(key)); }
  @Post('leads/:id/disqualify') @RequirePermissions('crm.leads.manage')
  disqualify(@Req() req: AuthRequest, @Param('id') value: unknown, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.crm.disqualifyLead(req.user, id(value), parse(crmReasonInput, body), id(key)); }
  @Post('leads/:id/reopen') @RequirePermissions('crm.leads.reopen')
  reopen(@Req() req: AuthRequest, @Param('id') value: unknown, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.crm.reopenLead(req.user, id(value), parse(crmReasonInput, body), id(key)); }

  @Post('leads/:id/transfer') @RequirePermissions('crm.leads.assign')
  transfer(@Req() req: AuthRequest, @Param('id') value: unknown, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.crm.transferLead(req.user, id(value), parse(crmTransferInput, body), id(key)); }

  @Get('duplicates') @RequirePermissions('crm.duplicates.review')
  duplicateQueue(@Req() req: AuthRequest, @Query('page') page: unknown = '1') { return this.crm.duplicateQueue(req.user, parse(z.coerce.number().int().min(1).max(100000), page)); }
  @Get('duplicates/:id') @RequirePermissions('crm.duplicates.review')
  duplicateCase(@Req() req: AuthRequest, @Param('id') value: unknown) { return this.crm.getDuplicateCase(req.user, id(value)); }
  @Post('duplicates/:id/decision') @RequirePermissions('crm.duplicates.review')
  decideDuplicate(@Req() req: AuthRequest, @Param('id') value: unknown, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.crm.decideDuplicate(req.user, id(value), parse(crmDuplicateDecisionInput, body), id(key)); }

  @Get('contacts') @RequirePermissions('crm.contacts.read')
  contacts(@Req() req: AuthRequest, @Query() query: unknown) { return this.crm.listContacts(req.user, parse(crmContactQuery, query)); }
  @Get('contacts/:id') @RequirePermissions('crm.contacts.read')
  contact(@Req() req: AuthRequest, @Param('id') value: unknown) { return this.crm.getContact(req.user, id(value)); }
  @Get('contacts/:id/history') @RequirePermissions('crm.contacts.read')
  contactHistory(@Req() req: AuthRequest, @Param('id') value: unknown) { return this.crm.contactHistory(req.user, id(value)); }
  @Post('contacts') @RequirePermissions('crm.contacts.link')
  createContact(@Req() req: AuthRequest, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.crm.createContact(req.user, parse(crmContactCreateInput, body), id(key)); }
  @Patch('contacts/:id') @RequirePermissions('crm.contacts.manage')
  updateContact(@Req() req: AuthRequest, @Param('id') value: unknown, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.crm.updateContact(req.user, id(value), parse(crmContactUpdateInput, body), id(key)); }
  @Post('contacts/:id/links') @RequirePermissions('crm.contacts.link')
  link(@Req() req: AuthRequest, @Param('id') value: unknown, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.crm.linkContact(req.user, id(value), parse(crmContactLinkInput, body), id(key)); }
  @Post('contacts/:id/links/remove') @RequirePermissions('crm.contacts.link')
  unlink(@Req() req: AuthRequest, @Param('id') value: unknown, @Body() body: unknown, @Headers('idempotency-key') key: unknown) { return this.crm.unlinkContact(req.user, id(value), parse(crmContactLinkInput, body), id(key)); }
}
