const {test}=require('node:test');const assert=require('node:assert/strict');const {randomUUID}=require('node:crypto');
const {parseSupplierInvoiceImport,parseSupplierInvoiceBatchImport,parseSupplierInvoiceBatchCsv,parseReadableInvoiceBatchCsv,readableInvoiceCsvFields,readableInvoiceCsvHeaders,parseMappedReadableInvoiceBatchCsv,resolveReadableInvoiceBatch}=require('@erp/contracts');
const sample=()=>({formatVersion:1,invoice:{orderId:randomUUID(),reference:' SYNTHETIC-01 ',date:'2026-11-01',dueDate:'2026-11-30',description:'Synthetic supplier invoice',lines:[{orderLineId:randomUUID(),receiptLineId:randomUUID(),quantity:'2',unitPrice:'10.5',taxId:randomUUID()}]}});

test('invoice batch normalises all entries and bounds batch count and UTF-8 bytes',()=>{
 const invoices=Array.from({length:20},()=>sample().invoice);const result=parseSupplierInvoiceBatchImport(JSON.stringify({formatVersion:1,invoices}));
 assert.equal(result.length,20);assert.equal(result[0].reference,'SYNTHETIC-01');assert.equal(result[19].lines[0].serviceAcceptanceLineId,null);
 for(const entries of [[],[...invoices,sample().invoice]])assert.throws(()=>parseSupplierInvoiceBatchImport(JSON.stringify({formatVersion:1,invoices:entries})));
 assert.throws(()=>parseSupplierInvoiceBatchImport(' '.repeat(262145)),/256 KiB/);assert.throws(()=>parseSupplierInvoiceBatchImport('é'.repeat(131073)),/256 KiB/);
});

test('invoice batch refuses malformed, mixed, privileged, duplicate and partially invalid batches',()=>{
 const invoice=sample().invoice;const batch=()=>({formatVersion:1,invoices:[invoice,{...sample().invoice,reference:'SECOND'}]});
 assert.throws(()=>parseSupplierInvoiceBatchImport('{'),/valid invoice batch JSON/);
 assert.throws(()=>parseSupplierInvoiceBatchImport(JSON.stringify(sample())));
 for(const mutate of [b=>{b.formatVersion=2;},b=>{b.extra=true;},b=>{b.invoices[1].status='POSTED';},b=>{b.invoices[1].lines[0].quantity='0';},b=>{b.invoices[1]={...invoice,reference:'SYNTHETIC-01'};}]){const value=batch();mutate(value);assert.throws(()=>parseSupplierInvoiceBatchImport(JSON.stringify(value)));}
 const value=batch();value.invoices[1]={...invoice,reference:'SECOND'};assert.equal(parseSupplierInvoiceBatchImport(JSON.stringify(value)).length,2);
 assert.throws(()=>parseSupplierInvoiceImport(JSON.stringify(value)));
});
test('invoice JSON import accepts the versioned single-invoice format and normalises through the shared contract',()=>{
 const data=sample(),invoice=parseSupplierInvoiceImport(JSON.stringify(data));assert.equal(invoice.reference,'SYNTHETIC-01');assert.equal(invoice.lines[0].serviceAcceptanceLineId,null);assert.equal(invoice.orderId,data.invoice.orderId);
});
test('invoice JSON rejects malformed, oversized, unsupported and privileged data',()=>{
 assert.throws(()=>parseSupplierInvoiceImport('{'),/valid invoice JSON/);assert.throws(()=>parseSupplierInvoiceImport(' '.repeat(65537)),/64 KiB/);assert.throws(()=>parseSupplierInvoiceImport('é'.repeat(32769)),/64 KiB/);
 for(const mutate of [d=>{d.formatVersion=2;},d=>{d.invoice.status='POSTED';},d=>{d.invoice.lines[0].quantity='-1';},d=>{d.invoice.dueDate='2026-10-01';},d=>{d.invoice.lines[0].serviceAcceptanceLineId=randomUUID();},d=>{d.invoice.lines.push({...d.invoice.lines[0]});},d=>{d.invoice.lines=Array.from({length:101},()=>({...d.invoice.lines[0],receiptLineId:randomUUID()}));}]){
  const data=sample();mutate(data);assert.throws(()=>parseSupplierInvoiceImport(JSON.stringify(data)));
 }
 assert.throws(()=>parseSupplierInvoiceImport(JSON.stringify([sample()])));
});

const csvHeader='orderId,reference,date,dueDate,description,orderLineId,receiptLineId,serviceAcceptanceLineId,quantity,unitPrice,taxId';
const csvQuote=value=>'"'+String(value).replaceAll('"','""')+'"';
function csvRow(inv,line){return [inv.orderId,inv.reference,inv.date,inv.dueDate,inv.description,line.orderLineId,line.receiptLineId||'',line.serviceAcceptanceLineId||'',line.quantity,line.unitPrice,line.taxId].map(csvQuote).join(',');}
test('mapped CSV groups multiple lines and invoices and preserves quoted data',()=>{
 const first=sample().invoice;first.reference='FIRST';first.description='Paper, "quality"';const second=sample().invoice;second.reference='SECOND';const service={...first.lines[0],receiptLineId:null,serviceAcceptanceLineId:randomUUID()};
 const parsed=parseSupplierInvoiceBatchCsv('\ufeff'+csvHeader+'\r\n'+csvRow(first,first.lines[0])+'\r\n'+csvRow(second,second.lines[0])+'\r\n'+csvRow(first,service)+'\r\n');assert.equal(parsed.length,2);assert.equal(parsed[0].lines.length,2);assert.equal(parsed[0].description,first.description);assert.equal(parsed[0].lines[1].serviceAcceptanceLineId,service.serviceAcceptanceLineId);assert.equal(parsed[1].reference,'SECOND');
});
test('mapped CSV rejects malformed or inconsistent batches without partial output',()=>{
 const first=sample().invoice,line=first.lines[0],row=csvRow(first,line);const valid=csvHeader+'\n'+row;
 for(const text of ['wrong,header\n'+row,csvHeader+'\n"unclosed',csvHeader+'\n'+row+',extra',valid+'\n'+csvRow({...first,dueDate:'2026-12-01'},line),csvHeader+'\n'+csvRow(first,{...line,quantity:'0'}),csvHeader+'\n'+csvRow(first,{...line,serviceAcceptanceLineId:randomUUID()}),csvHeader+'\n'+row+'\n'+row])assert.throws(()=>parseSupplierInvoiceBatchCsv(text));
 assert.throws(()=>parseSupplierInvoiceBatchCsv('x'.repeat(262145)),/256 KiB/);
 const many=Array.from({length:21},(_,i)=>csvRow({...first,reference:'REF-'+i},line));assert.throws(()=>parseSupplierInvoiceBatchCsv(csvHeader+'\n'+many.join('\n')),/20 invoices/);
});

const readableHeader='orderNumber,reference,date,dueDate,description,itemCode,sourceNumber,quantity,unitPrice,taxCode';
test('human-readable invoice CSV validates invoice structure and groups lines',()=>{
 const text=readableHeader+'\nPO-2,INV-1,2026-11-01,2026-11-30,Goods,ITEM-A,GR-9,2,10,NONE\nPO-2,INV-1,2026-11-01,2026-11-30,Goods,SERVICE,SA-1,1,3.5,NONE';const batch=parseReadableInvoiceBatchCsv(text);assert.equal(batch.length,1);assert.equal(batch[0].lines.length,2);assert.equal(batch[0].lines[1].sourceNumber,'SA-1');
 for(const invalid of [text.replace('GR-9','GR-0'),text.replace(',2,10,',',0,10,'),text.replace('2026-11-30','2026-10-30'),text.replace('Goods,SERVICE','Changed,SERVICE')])assert.throws(()=>parseReadableInvoiceBatchCsv(invalid));
});
test('human-readable CSV resolves exact order, goods, service and tax sources before staging',async()=>{
 const ids=Array.from({length:8},()=>randomUUID()),[orderId,stockId,serviceId,receiptId,serviceAcceptanceId,taxId,stockLineId,serviceLineId]=ids;
 const batch=parseReadableInvoiceBatchCsv(readableHeader+'\nPO-2,INV-1,2026-11-01,2026-11-30,Goods,ITEM-A,GR-9,2,10,NONE\nPO-2,INV-1,2026-11-01,2026-11-30,Goods,SERVICE,SA-1,1,3.5,NONE');
 const order={id:orderId,number:'PO-2',lines:[{id:stockId,itemCode:'ITEM-A',itemKind:'STOCK'},{id:serviceId,itemCode:'SERVICE',itemKind:'SERVICE'}]};let pages=0;const source={orders:async page=>{pages++;return page===1?{items:[{number:'PO-20'}],page,pageSize:1,total:2}:{items:[order],page,pageSize:1,total:2};},receipts:async()=>[{number:'GR-9',lines:[{id:receiptId,orderLineId:stockId}]}],services:async()=>[{number:'SA-1',lines:[{id:serviceAcceptanceId,orderLineId:serviceId}]}],taxes:async()=>[{id:taxId,code:'NONE'}]};
 const result=await resolveReadableInvoiceBatch(batch,source);assert.equal(pages,2);assert.equal(result[0].orderId,orderId);assert.equal(result[0].lines[0].receiptLineId,receiptId);assert.equal(result[0].lines[1].serviceAcceptanceLineId,serviceAcceptanceId);assert.equal(result[0].lines[1].taxId,taxId);
 await assert.rejects(()=>resolveReadableInvoiceBatch(batch,{...source,receipts:async()=>[]}),/not found/);await assert.rejects(()=>resolveReadableInvoiceBatch(batch,{...source,taxes:async()=>[]}),/Tax code/);const wrong=structuredClone(batch);wrong[0].lines[0].sourceNumber='SA-1';await assert.rejects(()=>resolveReadableInvoiceBatch(wrong,source),/does not match/);
 const duplicate=structuredClone(batch);duplicate[0].lines.push({...duplicate[0].lines[0]});await assert.rejects(()=>resolveReadableInvoiceBatch(duplicate,source),/one invoice line per accepted source/);
});

test('supplier CSV column mapping handles reordered and extra columns without changing values',()=>{
 const header=['notes','Invoice Ref','PO','Tax','Qty','Amount','Receipt','Item','Description','Due','Date'];
 const input='\ufeff'+header.join(',')+'\r\n'+['ignore','INV-1','PO-2','NONE','2','10','GR-9','ITEM-A','Goods, \"boxed\"','2026-11-30','2026-11-01'].map(csvQuote).join(',');
 const mapping=[2,1,10,9,8,7,6,4,5,3];assert.deepEqual(readableInvoiceCsvHeaders(input),header);const result=parseMappedReadableInvoiceBatchCsv(input,mapping);assert.equal(result.length,1);assert.equal(result[0].reference,'INV-1');assert.equal(result[0].description,'Goods, \"boxed\"');assert.equal(result[0].lines[0].quantity,'2');assert.equal(result[0].lines[0].sourceNumber,'GR-9');
 assert.equal(readableInvoiceCsvFields.length,10);assert.throws(()=>parseMappedReadableInvoiceBatchCsv(input,[...mapping.slice(0,9),-1]),/Map each/);assert.throws(()=>parseMappedReadableInvoiceBatchCsv(input,[...mapping.slice(0,9),mapping[0]]),/different CSV column/);assert.throws(()=>parseMappedReadableInvoiceBatchCsv(input+'\nshort,row',mapping),/exactly 11 fields/);assert.throws(()=>parseMappedReadableInvoiceBatchCsv(input.replace('2026-11-30','2026-10-01'),mapping));assert.throws(()=>readableInvoiceCsvHeaders('x'.repeat(262145)),/256 KiB/);
});


test('mapped invoice dates require a chosen format and validate calendar and order',()=>{
 const header=readableInvoiceCsvFields.join(',');const mapping=readableInvoiceCsvFields.map((_,i)=>i);
 const row=(date,due)=>`${header}\nPO-2,INV-1,${date},${due},Goods,ITEM-A,GR-9,2,10,NONE`;
 const dmy=parseMappedReadableInvoiceBatchCsv(row('03/04/2026','30/04/2026'),mapping,'DMY')[0];assert.equal(dmy.date,'2026-04-03');assert.equal(dmy.dueDate,'2026-04-30');
 const mdy=parseMappedReadableInvoiceBatchCsv(row('03/04/2026','04/30/2026'),mapping,'MDY')[0];assert.equal(mdy.date,'2026-03-04');assert.equal(mdy.dueDate,'2026-04-30');
 assert.equal(parseMappedReadableInvoiceBatchCsv(row('29/02/2024','29/02/2024'),mapping,'DMY')[0].date,'2024-02-29');
 for(const [date,due,format] of [['29/02/2025','01/03/2025','DMY'],['31/04/2026','01/05/2026','DMY'],['2026-04-03','04/30/2026','MDY'],['03/04/2026','02/04/2026','DMY'],['3/4/2026','30/04/2026','DMY']])assert.throws(()=>parseMappedReadableInvoiceBatchCsv(row(date,due),mapping,format));
 assert.throws(()=>parseMappedReadableInvoiceBatchCsv(row('03/04/2026','30/04/2026'),mapping),/YYYY-MM-DD/);
 assert.throws(()=>parseMappedReadableInvoiceBatchCsv(row('2026-04-03','2026-04-30'),mapping,'AUTO'),/supported/);
});
