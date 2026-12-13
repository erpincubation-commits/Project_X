import { config } from 'dotenv';
import { resolve } from 'node:path';

export const projectRoot = resolve(__dirname, '../../..');
config({ path: resolve(projectRoot, '.env'), quiet: true });

export function settings() {
  const qualificationSetting=process.env.REQUIRE_SUPPLIER_QUALIFICATION??'false';
  if(!['true','false'].includes(qualificationSetting))throw new Error('REQUIRE_SUPPLIER_QUALIFICATION must be true or false.');
  const requireSupplierQualification=qualificationSetting==='true';
  // Business calendar for CRM due dates: an activity is overdue when its due date is before today in this IANA timezone.
  const businessTimezone = process.env.BUSINESS_TIMEZONE || 'Asia/Kolkata';
  try { new Intl.DateTimeFormat('en', { timeZone: businessTimezone }); } catch { throw new Error('BUSINESS_TIMEZONE must be a valid IANA timezone such as Asia/Kolkata.'); }
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is missing. Run npm run setup or configure the root .env file.');
  const parsed = new URL(databaseUrl);
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) throw new Error('DATABASE_URL must be a PostgreSQL URL.');
  const port = Number(process.env.SERVER_PORT || 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('SERVER_PORT must be between 1 and 65535.');
  const host = process.env.SERVER_HOST || '127.0.0.1';
  if (!['127.0.0.1', 'localhost', '::1'].includes(host) && process.env.TLS_PROXY_CONFIRMED !== 'true') {
    throw new Error('Remote listening requires TLS_PROXY_CONFIRMED=true and a configured HTTPS reverse proxy. See docs/DEPLOYMENT.md.');
  }
  return { databaseUrl, port, host, requireSupplierQualification, businessTimezone };
}
