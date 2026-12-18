import {z} from 'zod';
import {supplierInvoiceInput} from './trade';
export const supplierInvoiceImportInput=z.object({formatVersion:z.literal(1),invoice:supplierInvoiceInput}).strict();
export const supplierInvoiceBatchImportInput=z.object({formatVersion:z.literal(1),invoices:z.array(supplierInvoiceInput).min(1).max(20)}).strict().superRefine((batch,ctx)=>{
 const seen=new Set<string>();
 batch.invoices.forEach((invoice,index)=>{const key=invoice.orderId+'\u0000'+invoice.reference;if(seen.has(key))ctx.addIssue({code:'custom',path:['invoices',index,'reference'],message:'Repeated invoice reference for the same order in this batch.'});seen.add(key);});
});
export function parseSupplierInvoiceBatchImport(text:string){
 if(new TextEncoder().encode(text).length>262144)throw new Error('Invoice batch JSON must be at most 256 KiB.');
 let value:unknown;try{value=JSON.parse(text);}catch{throw new Error('Enter valid invoice batch JSON.');}
 const result=supplierInvoiceBatchImportInput.safeParse(value);
 if(!result.success)throw new Error(result.error.issues.slice(0,5).map(issue=>issue.path.join('.')+': '+issue.message).join(' '));
 return result.data.invoices;
}
export function parseSupplierInvoiceImport(text:string){
 if(new TextEncoder().encode(text).length>65536)throw new Error('Invoice JSON must be at most 64 KiB.');
 let value:unknown;try{value=JSON.parse(text);}catch{throw new Error('Enter valid invoice JSON.');}
 const result=supplierInvoiceImportInput.safeParse(value);
 if(!result.success)throw new Error(result.error.issues.slice(0,5).map(issue=>issue.path.join('.')+': '+issue.message).join(' '));
 return result.data.invoice;
}

function invoiceCsvRows(text:string){
 if(new TextEncoder().encode(text).length>262144)throw new Error('Invoice batch CSV must be at most 256 KiB.');
 const rows:string[][]=[];let row:string[]=[],cell='',quoted=false,closed=false;const source=text.replace(/^\uFEFF/,'');
 for(let i=0;i<source.length;i++){
  const c=source[i];
  if(quoted){if(c==='"'){if(source[i+1]==='"'){cell+='"';i++;}else{quoted=false;closed=true;}}else cell+=c;continue;}
  if(c==='"'){if(cell||closed)throw new Error('Invalid CSV quote.');quoted=true;continue;}
  if(c===','||c==='\n'||c==='\r'){row.push(cell);cell='';closed=false;if(c!==','){if(c==='\r'&&source[i+1]==='\n')i++;rows.push(row);row=[];if(rows.length>2001)throw new Error('CSV must contain at most 2,000 invoice lines.');}continue;}
  if(closed)throw new Error('Unexpected text after a quoted CSV field.');cell+=c;
 }
 if(quoted)throw new Error('Unclosed CSV quote.');if(cell||row.length||closed){row.push(cell);rows.push(row);}
 if(rows.length<2||rows.length>2001)throw new Error('CSV must contain 1 to 2,000 invoice lines.');
 return rows;
}

// Normalised rows use ERP identifiers, not supplier-defined codes. Each row is one invoice line.
export function parseSupplierInvoiceBatchCsv(text:string){
 const rows=invoiceCsvRows(text);
 const header=['orderId','reference','date','dueDate','description','orderLineId','receiptLineId','serviceAcceptanceLineId','quantity','unitPrice','taxId'];
 if(!rows.length||rows[0].length!==header.length||!header.every((v,i)=>rows[0][i]===v))throw new Error('CSV header must exactly match the documented invoice batch columns.');
 if(rows.length<2||rows.length>2001)throw new Error('CSV must contain 1 to 2,000 invoice lines.');
 const invoices:unknown[]=[];const groups=new Map<string,{orderId:string;reference:string;date:string;dueDate:string;description:string;lines:unknown[]}>();
 for(const [index,c] of rows.slice(1).entries()){
  if(c.length!==header.length)throw new Error(`CSV row ${index+2} must contain exactly ${header.length} fields.`);
  const [orderId,reference,date,dueDate,description,orderLineId,receiptLineId,serviceAcceptanceLineId,quantity,unitPrice,taxId]=c;
  const key=orderId+'\u0000'+reference;let invoice=groups.get(key);
  if(!invoice){invoice={orderId,reference,date,dueDate,description,lines:[]};groups.set(key,invoice);invoices.push(invoice);if(invoices.length>20)throw new Error('CSV may contain at most 20 invoices.');}
  else if(invoice.date!==date||invoice.dueDate!==dueDate||invoice.description!==description)throw new Error(`CSV row ${index+2} has inconsistent invoice header fields.`);
  invoice.lines.push({orderLineId,receiptLineId:receiptLineId||null,serviceAcceptanceLineId:serviceAcceptanceLineId||null,quantity,unitPrice,taxId});
 }
 const result=supplierInvoiceBatchImportInput.safeParse({formatVersion:1,invoices});
 if(!result.success)throw new Error(result.error.issues.slice(0,5).map(issue=>issue.path.join('.')+': '+issue.message).join(' '));
 return result.data.invoices;
}

export const readableInvoiceCsvFields=['orderNumber','reference','date','dueDate','description','itemCode','sourceNumber','quantity','unitPrice','taxCode'] as const;
/** Column mapping is explicit and index-based, so duplicate names remain distinguishable. */
export function readableInvoiceCsvHeaders(text:string):string[]{
 if(new TextEncoder().encode(text).length>262144)throw new Error('Invoice batch CSV must be at most 256 KiB.');
 const rows=invoiceCsvRows(text),header=rows[0];if(header.length<1||header.length>100)throw new Error('CSV must have 1 to 100 columns.');
 if(header.some(value=>value.length>160||/[\x00-\x1f\x7f]/.test(value)))throw new Error('CSV column names must be at most 160 characters and contain no control characters.');
 return header;
}
export type InvoiceCsvDateFormat='ISO'|'DMY'|'MDY';
function invoiceCsvDate(value:string,format:InvoiceCsvDateFormat,row:number,field:string):string{
 if(format==='ISO'){if(!/^\d{4}-\d{2}-\d{2}$/.test(value))throw new Error(`CSV row ${row} ${field} must use YYYY-MM-DD.`);return value;}
 const match=/^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
 if(!match)throw new Error(`CSV row ${row} ${field} must use ${format==='DMY'?'DD/MM/YYYY':'MM/DD/YYYY'}.`);
 const day=format==='DMY'?match[1]:match[2],month=format==='DMY'?match[2]:match[1];
 return `${match[3]}-${month}-${day}`;
}
export function parseMappedReadableInvoiceBatchCsv(text:string,mapping:number[],dateFormat:InvoiceCsvDateFormat='ISO'):ReadableInvoice[]{
 const header=readableInvoiceCsvHeaders(text),rows=invoiceCsvRows(text);
 if(!['ISO','DMY','MDY'].includes(dateFormat))throw new Error('Choose a supported invoice date format.');
 if(mapping.length!==readableInvoiceCsvFields.length||mapping.some(index=>!Number.isInteger(index)||index<0||index>=header.length)||new Set(mapping).size!==mapping.length)throw new Error('Map each required field to a different CSV column.');
 const quote=(value:string)=>'"'+value.replaceAll('"','""')+'"';
 const mapped=[readableInvoiceCsvFields.join(',')];
 for(const [index,row] of rows.slice(1).entries()){if(row.length!==header.length)throw new Error(`CSV row ${index+2} must contain exactly ${header.length} fields.`);mapped.push(mapping.map((column,field)=>quote(field===2||field===3?invoiceCsvDate(row[column],dateFormat,index+2,readableInvoiceCsvFields[field]):row[column])).join(','));}
 return parseReadableInvoiceBatchCsv(mapped.join('\n'));
}
export interface ReadableInvoiceLine {itemCode:string;sourceNumber:string;quantity:string;unitPrice:string;taxCode:string}
export interface ReadableInvoice {orderNumber:string;reference:string;date:string;dueDate:string;description:string;lines:ReadableInvoiceLine[]}
export function parseReadableInvoiceBatchCsv(text:string):ReadableInvoice[]{
 const rows=invoiceCsvRows(text),header=['orderNumber','reference','date','dueDate','description','itemCode','sourceNumber','quantity','unitPrice','taxCode'];
 if(rows[0].length!==header.length||!header.every((v,i)=>rows[0][i]===v))throw new Error('CSV header must exactly match the documented PO-number invoice columns.');
 const groups=new Map<string,ReadableInvoice>();
 for(const [index,c] of rows.slice(1).entries()){
  if(c.length!==header.length)throw new Error(`CSV row ${index+2} must contain exactly ${header.length} fields.`);
  const [rawOrder,rawRef,date,dueDate,description,rawItem,rawSource,quantity,unitPrice,rawTax]=c;
  const orderNumber=rawOrder.trim().toUpperCase(),reference=rawRef.trim(),itemCode=rawItem.trim().toUpperCase(),sourceNumber=rawSource.trim().toUpperCase(),taxCode=rawTax.trim().toUpperCase();
  if(!/^PO-[1-9][0-9]*$/.test(orderNumber)||!(/^(GR|SA)-[1-9][0-9]*$/.test(sourceNumber))||!itemCode||!taxCode)throw new Error(`CSV row ${index+2} needs a PO number, item code, GR/SA number and tax code.`);
  const key=orderNumber+'\u0000'+reference.toLowerCase();let invoice=groups.get(key);
  if(!invoice){invoice={orderNumber,reference,date,dueDate,description,lines:[]};groups.set(key,invoice);if(groups.size>20)throw new Error('CSV may contain at most 20 invoices.');}
  else if(invoice.reference!==reference||invoice.date!==date||invoice.dueDate!==dueDate||invoice.description!==description)throw new Error(`CSV row ${index+2} has inconsistent invoice header fields.`);
  invoice.lines.push({itemCode,sourceNumber,quantity,unitPrice,taxCode});
  if(invoice.lines.length>100)throw new Error('Each invoice may contain at most 100 lines.');
 }
 // Validate dates, references and numeric amounts using the same invoice contract; source IDs are resolved later.
 const placeholder='00000000-0000-4000-8000-000000000001';
 for(const invoice of groups.values()){
  const result=supplierInvoiceInput.safeParse({orderId:placeholder,reference:invoice.reference,date:invoice.date,dueDate:invoice.dueDate,description:invoice.description,lines:invoice.lines.map(line=>({orderLineId:placeholder,receiptLineId:null,serviceAcceptanceLineId:null,quantity:line.quantity,unitPrice:line.unitPrice,taxId:placeholder}))});
  if(!result.success)throw new Error(result.error.issues.slice(0,3).map(issue=>issue.path.join('.')+': '+issue.message).join(' '));
 }
 return [...groups.values()];
}
