export interface InvoiceFormLine {description:string;orderLineId:string;receiptLineId:string|null;serviceAcceptanceLineId:string|null;quantity:string;unitPrice:string;taxId:string}
export interface InvoiceForm {customerCode:string;orderId:string;reference:string;date:string;dueDate:string;description:string;lines:InvoiceFormLine[]}

import type {SupplierInvoiceInput,ReceiptInput,PaymentInput,OrderInput} from '@erp/contracts';
// Owned by one authenticated renderer session. Never written to disk or shared globally.
export function createTradeSession() {
 return {invoiceDrafts:new Map<'AP'|'AR',InvoiceForm>(),invoiceRevisions:new Map<'AP'|'AR',{id:string;number:string;version:number;form:InvoiceForm}>(),pending:new Map<string,string>(),supplierInvoiceQueue:[] as SupplierInvoiceInput[],goodsReceiptDraft:null as ReceiptInput|null,orderDraft:null as null|{form:OrderInput;split:boolean;award:Record<string,string>},paymentDraft:null as PaymentInput|null,paymentRevision:null as null|{id:string;number:string;version:number;form:PaymentInput},serviceDraft:null as null|{orderId:string;version:number;date:string;reference:string;evidence:string;quantities:Record<string,string>}};
}
export type TradeSession = ReturnType<typeof createTradeSession>;
