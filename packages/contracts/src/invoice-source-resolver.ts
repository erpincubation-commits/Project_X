import {supplierInvoiceBatchImportInput,type ReadableInvoice} from './invoice-import';
import type {GoodsReceipt,PurchaseOrder,ServiceAcceptance,TaxCode,SupplierInvoiceInput} from './trade';
import type {Page} from './procurement';

type Sources={orders:(page:number,search:string)=>Promise<Page<PurchaseOrder>>;receipts:(id:string)=>Promise<GoodsReceipt[]>;services:(id:string)=>Promise<ServiceAcceptance[]>;taxes:()=>Promise<TaxCode[]>};
// Only exact ERP record numbers/codes are accepted. All reads happen before the returned batch can be staged.
export async function resolveReadableInvoiceBatch(invoices:ReadableInvoice[],source:Sources):Promise<SupplierInvoiceInput[]>{
 const taxes=await source.taxes(),cache=new Map<string,{order:PurchaseOrder;receipts:GoodsReceipt[];services:ServiceAcceptance[]}>();const result:SupplierInvoiceInput[]=[];
 for(const invoice of invoices){
  let data=cache.get(invoice.orderNumber);
  if(!data){let order:PurchaseOrder|undefined;for(let page=1;page<=100;page++){const batch=await source.orders(page,invoice.orderNumber);order=batch.items.find(row=>row.number===invoice.orderNumber);if(order)break;if(page*batch.pageSize>=batch.total)break;if(page===100)throw new Error(`Too many orders match ${invoice.orderNumber}; narrow the source data.`);}
   if(!order)throw new Error(`Purchase order ${invoice.orderNumber} was not found.`);
   const [receipts,services]=await Promise.all([source.receipts(order.id),source.services(order.id)]);data={order,receipts,services};cache.set(invoice.orderNumber,data);
  }
  const lines=[];
  for(const line of invoice.lines){
   const item=data.order.lines.filter(row=>row.itemCode===line.itemCode);if(item.length!==1)throw new Error(`Item ${line.itemCode} is not unique on ${invoice.orderNumber}.`);
   const tax=taxes.filter(row=>row.code===line.taxCode);if(tax.length!==1)throw new Error(`Tax code ${line.taxCode} was not found uniquely.`);
   const isGoods=line.sourceNumber.startsWith('GR-');if((item[0].itemKind==='STOCK')!==isGoods)throw new Error(`Acceptance ${line.sourceNumber} does not match item ${line.itemCode}.`);
   const documents=isGoods?data.receipts:data.services;const document=documents.filter(row=>row.number===line.sourceNumber);if(document.length!==1)throw new Error(`Acceptance ${line.sourceNumber} was not found on ${invoice.orderNumber}.`);
   const matches=document[0].lines.filter(row=>row.orderLineId===item[0].id);if(matches.length!==1)throw new Error(`Item ${line.itemCode} was not found on ${line.sourceNumber}.`);
   lines.push({orderLineId:item[0].id,receiptLineId:isGoods?matches[0].id:null,serviceAcceptanceLineId:isGoods?null:matches[0].id,quantity:line.quantity,unitPrice:line.unitPrice,taxId:tax[0].id});
  }
  result.push({orderId:data.order.id,reference:invoice.reference,date:invoice.date,dueDate:invoice.dueDate,description:invoice.description,lines});
 }
 const parsed=supplierInvoiceBatchImportInput.safeParse({formatVersion:1,invoices:result});if(!parsed.success)throw new Error(parsed.error.issues.slice(0,3).map(issue=>issue.path.join('.')+': '+issue.message).join(' '));return parsed.data.invoices;
}
