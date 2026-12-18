const {test}=require('node:test');const assert=require('node:assert/strict');const {randomUUID}=require('node:crypto');
const {parseBankStatementCsv}=require('@erp/contracts');
const statement=()=>({accountId:randomUUID(),startsOn:'2026-01-01',endsOn:'2026-01-31',opening:'100',closing:'90',lines:[]});
test('imports signed INR lines, CRLF, BOM and escaped quoted references',()=>{
 const lines=parseBankStatementCsv('\ufeffdate,reference,amount\r\n2026-01-01,"Bank, ""fee""",-10.00\r\n2026-01-31,Deposit,2.5\r\n',statement());
 assert.deepEqual(lines,[{date:'2026-01-01',reference:'Bank, "fee"',amount:'-10.00'},{date:'2026-01-31',reference:'Deposit',amount:'2.5'}]);
});
test('rejects malformed files, invalid dates, amounts, rows and limits without changing input',()=>{
 const base=statement();for(const csv of ['date,amount,reference\n2026-01-01,1,x','date,reference,amount\n2026-02-01,x,1','date,reference,amount\n2026-01-01,x,0','date,reference,amount\n2026-01-01,x,1e3','date,reference,amount\n2026-01-01,"bad,1','date,reference,amount\n2026-01-01,x,1,extra','date,reference,amount\n2026-01-01,"bad"x,1','date,reference,amount\n'+('2026-01-01,x,1\n'.repeat(101)),' '.repeat(131073)])assert.throws(()=>parseBankStatementCsv(csv,base));assert.deepEqual(base.lines,[]);
});

test('maps reordered columns and separate debit and credit safely',()=>{
 const csv='Details,Out,In,Booked,Other\nFee,10.00,,2026-01-03,x\nDeposit,0,2.50,2026-01-04,y';
 const mapping={date:3,reference:0,debit:1,credit:2};
 assert.deepEqual(parseBankStatementCsv(csv,statement(),mapping),[{date:'2026-01-03',reference:'Fee',amount:'-10.00'},{date:'2026-01-04',reference:'Deposit',amount:'2.50'}]);
 assert.deepEqual(parseBankStatementCsv('Memo,Booked,Value\nFee,2026-01-03,-10',statement(),{date:1,reference:0,amount:2}),[{date:'2026-01-03',reference:'Fee',amount:'-10'}]);
 for(const bad of ['Fee,10,2,2026-01-03,x','Fee,0,0,2026-01-03,x','Fee,-1,,2026-01-03,x','Fee,1,000,,2026-01-03,x'])assert.throws(()=>parseBankStatementCsv('Details,Out,In,Booked,Other\n'+bad,statement(),mapping));
 assert.throws(()=>parseBankStatementCsv(csv,statement(),{date:3,reference:0,debit:1,credit:1}));assert.throws(()=>parseBankStatementCsv(csv,statement(),{date:3,reference:0,amount:2,debit:1,credit:2}));assert.throws(()=>parseBankStatementCsv(csv,statement(),{date:9,reference:0,amount:2}));
});
