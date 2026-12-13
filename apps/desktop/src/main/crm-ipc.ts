import { z } from 'zod';
import {
  crmLeadCreateInput, crmLeadUpdateInput, crmLeadAddContactInput, crmLeadRemoveContactInput, crmQualifyInput, crmReasonInput, crmTransferInput, crmDuplicateDecisionInput,
  crmOpportunityCreateInput, crmOpportunityUpdateInput, crmWinInput, crmLoseInput, crmOpportunityQuery,
  crmActivityCreateInput, crmActivityUpdateInput, crmActivityCompleteInput, crmActivityReassignInput, crmActivityQuery,
  crmConvertInput, crmConversionRequestInput, crmConversionApproveInput, crmConversionRejectInput,
  crmHandoffCreateInput, crmHandoffAcknowledgeInput, crmHandoffQuery, crmPipelineQuery,
  crmContactCreateInput, crmContactUpdateInput, crmContactLinkInput, crmLeadQuery, crmContactQuery, crmImportPreviewInput, crmImportCommitInput
} from '@erp/contracts';
import type { ApiClient } from './api-client';

type Register = (channel: string, action: (...args: any[]) => unknown) => void;

/** Validates renderer arguments before forwarding CRM calls; the server re-validates and enforces access. */
export function registerCrmIPC(handle: Register, api: ApiClient) {
  function register<T extends unknown[]>(name: string, schema: z.ZodType<T>, action: (...args: T) => unknown) {
    handle(`crm:${name}`, (...args: unknown[]) => { const r = schema.safeParse(args); return r.success ? action(...r.data) : { ok: false, error: r.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join(' ') }; });
  }
  const uuid = z.uuid();
  register('crmOwners', z.tuple([]), () => api.crmOwners());
  register('crmListLeads', z.tuple([crmLeadQuery]), query => api.crmListLeads(query));
  register('crmGetLead', z.tuple([uuid]), id => api.crmGetLead(id));
  register('crmLeadHistory', z.tuple([uuid]), id => api.crmLeadHistory(id));
  register('crmCreateLead', z.tuple([crmLeadCreateInput, uuid]), (input, key) => api.crmCreateLead(input, key));
  register('crmUpdateLead', z.tuple([uuid, crmLeadUpdateInput, uuid]), (id, input, key) => api.crmUpdateLead(id, input, key));
  register('crmAddLeadContact', z.tuple([uuid, crmLeadAddContactInput, uuid]), (id, input, key) => api.crmAddLeadContact(id, input, key));
  register('crmRemoveLeadContact', z.tuple([uuid, crmLeadRemoveContactInput, uuid]), (id, input, key) => api.crmRemoveLeadContact(id, input, key));
  register('crmQualifyLead', z.tuple([uuid, crmQualifyInput, uuid]), (id, input, key) => api.crmQualifyLead(id, input, key));
  register('crmDisqualifyLead', z.tuple([uuid, crmReasonInput, uuid]), (id, input, key) => api.crmDisqualifyLead(id, input, key));
  register('crmReopenLead', z.tuple([uuid, crmReasonInput, uuid]), (id, input, key) => api.crmReopenLead(id, input, key));
  register('crmTransferLead', z.tuple([uuid, crmTransferInput, uuid]), (id, input, key) => api.crmTransferLead(id, input, key));
  register('crmDuplicateQueue', z.tuple([z.number().int().min(1).max(100000)]), page => api.crmDuplicateQueue(page));
  register('crmDuplicateCase', z.tuple([uuid]), id => api.crmDuplicateCase(id));
  register('crmDuplicateDecide', z.tuple([uuid, crmDuplicateDecisionInput, uuid]), (id, input, key) => api.crmDuplicateDecide(id, input, key));
  register('crmListOpportunities', z.tuple([crmOpportunityQuery]), query => api.crmListOpportunities(query));
  register('crmGetOpportunity', z.tuple([uuid]), id => api.crmGetOpportunity(id));
  register('crmOpportunityHistory', z.tuple([uuid]), id => api.crmOpportunityHistory(id));
  register('crmCreateOpportunity', z.tuple([crmOpportunityCreateInput, uuid]), (input, key) => api.crmCreateOpportunity(input, key));
  register('crmUpdateOpportunity', z.tuple([uuid, crmOpportunityUpdateInput, uuid]), (id, input, key) => api.crmUpdateOpportunity(id, input, key));
  register('crmWinOpportunity', z.tuple([uuid, crmWinInput, uuid]), (id, input, key) => api.crmWinOpportunity(id, input, key));
  register('crmLoseOpportunity', z.tuple([uuid, crmLoseInput, uuid]), (id, input, key) => api.crmLoseOpportunity(id, input, key));
  register('crmReopenOpportunity', z.tuple([uuid, crmReasonInput, uuid]), (id, input, key) => api.crmReopenOpportunity(id, input, key));
  register('crmTransferOpportunity', z.tuple([uuid, crmTransferInput, uuid]), (id, input, key) => api.crmTransferOpportunity(id, input, key));
  register('crmListActivities', z.tuple([crmActivityQuery]), query => api.crmListActivities(query));
  register('crmGetActivity', z.tuple([uuid]), id => api.crmGetActivity(id));
  register('crmActivityHistory', z.tuple([uuid]), id => api.crmActivityHistory(id));
  register('crmCreateActivity', z.tuple([crmActivityCreateInput, uuid]), (input, key) => api.crmCreateActivity(input, key));
  register('crmUpdateActivity', z.tuple([uuid, crmActivityUpdateInput, uuid]), (id, input, key) => api.crmUpdateActivity(id, input, key));
  register('crmCompleteActivity', z.tuple([uuid, crmActivityCompleteInput, uuid]), (id, input, key) => api.crmCompleteActivity(id, input, key));
  register('crmCancelActivity', z.tuple([uuid, crmReasonInput, uuid]), (id, input, key) => api.crmCancelActivity(id, input, key));
  register('crmReassignActivity', z.tuple([uuid, crmActivityReassignInput, uuid]), (id, input, key) => api.crmReassignActivity(id, input, key));
  register('crmConversionContext', z.tuple([uuid]), id => api.crmConversionContext(id));
  register('crmConvertLead', z.tuple([uuid, crmConvertInput, uuid]), (id, input, key) => api.crmConvertLead(id, input, key));
  register('crmRequestConversion', z.tuple([uuid, crmConversionRequestInput, uuid]), (id, input, key) => api.crmRequestConversion(id, input, key));
  register('crmListConversionRequests', z.tuple([z.number().int().min(1).max(100000)]), page => api.crmListConversionRequests(page));
  register('crmApproveConversion', z.tuple([uuid, crmConversionApproveInput, uuid]), (id, input, key) => api.crmApproveConversion(id, input, key));
  register('crmRejectConversion', z.tuple([uuid, crmConversionRejectInput, uuid]), (id, input, key) => api.crmRejectConversion(id, input, key));
  register('crmHandoffCheck', z.tuple([uuid]), id => api.crmHandoffCheck(id));
  register('crmListHandoffs', z.tuple([crmHandoffQuery]), query => api.crmListHandoffs(query));
  register('crmGetHandoff', z.tuple([uuid]), id => api.crmGetHandoff(id));
  register('crmHandoffHistory', z.tuple([uuid]), id => api.crmHandoffHistory(id));
  register('crmCreateHandoff', z.tuple([crmHandoffCreateInput, uuid]), (input, key) => api.crmCreateHandoff(input, key));
  register('crmAcknowledgeHandoff', z.tuple([uuid, crmHandoffAcknowledgeInput, uuid]), (id, input, key) => api.crmAcknowledgeHandoff(id, input, key));
  register('crmWithdrawHandoff', z.tuple([uuid, crmReasonInput, uuid]), (id, input, key) => api.crmWithdrawHandoff(id, input, key));
  register('crmPipeline', z.tuple([crmPipelineQuery]), query => api.crmPipeline(query));
  register('crmImportOwners', z.tuple([]), () => api.crmImportOwners());
  register('crmImportList', z.tuple([z.number().int().min(1).max(100000)]), page => api.crmImportList(page));
  register('crmImportPreview', z.tuple([crmImportPreviewInput, uuid]), (input, key) => api.crmImportPreview(input, key));
  register('crmImportCommit', z.tuple([uuid, crmImportCommitInput, uuid]), (id, input, key) => api.crmImportCommit(id, input, key));
  register('crmImportDiscard', z.tuple([uuid, uuid]), (id, key) => api.crmImportDiscard(id, key));
  register('crmListContacts', z.tuple([crmContactQuery]), query => api.crmListContacts(query));
  register('crmGetContact', z.tuple([uuid]), id => api.crmGetContact(id));
  register('crmContactHistory', z.tuple([uuid]), id => api.crmContactHistory(id));
  register('crmCreateContact', z.tuple([crmContactCreateInput, uuid]), (input, key) => api.crmCreateContact(input, key));
  register('crmUpdateContact', z.tuple([uuid, crmContactUpdateInput, uuid]), (id, input, key) => api.crmUpdateContact(id, input, key));
  register('crmLinkContact', z.tuple([uuid, crmContactLinkInput, uuid]), (id, input, key) => api.crmLinkContact(id, input, key));
  register('crmUnlinkContact', z.tuple([uuid, crmContactLinkInput, uuid]), (id, input, key) => api.crmUnlinkContact(id, input, key));
}
