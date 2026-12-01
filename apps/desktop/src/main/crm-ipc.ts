import { z } from 'zod';
import {
  crmLeadCreateInput, crmLeadUpdateInput, crmLeadAddContactInput, crmLeadRemoveContactInput, crmQualifyInput, crmReasonInput, crmTransferInput,
  crmContactCreateInput, crmContactUpdateInput, crmContactLinkInput, crmLeadQuery, crmContactQuery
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
  register('crmListContacts', z.tuple([crmContactQuery]), query => api.crmListContacts(query));
  register('crmGetContact', z.tuple([uuid]), id => api.crmGetContact(id));
  register('crmContactHistory', z.tuple([uuid]), id => api.crmContactHistory(id));
  register('crmCreateContact', z.tuple([crmContactCreateInput, uuid]), (input, key) => api.crmCreateContact(input, key));
  register('crmUpdateContact', z.tuple([uuid, crmContactUpdateInput, uuid]), (id, input, key) => api.crmUpdateContact(id, input, key));
  register('crmLinkContact', z.tuple([uuid, crmContactLinkInput, uuid]), (id, input, key) => api.crmLinkContact(id, input, key));
  register('crmUnlinkContact', z.tuple([uuid, crmContactLinkInput, uuid]), (id, input, key) => api.crmUnlinkContact(id, input, key));
}
