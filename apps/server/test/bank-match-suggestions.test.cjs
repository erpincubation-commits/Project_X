const {test}=require('node:test');const assert=require('node:assert/strict');const {suggestBankMatches}=require('@erp/contracts');
test('suggests only unmatched one-to-one exact date and signed amount pairs',()=>{
 const record={lines:[{id:'a',date:'2026-01-01',amount:'10',journalLineId:null},{id:'b',date:'2026-01-02',amount:'-3.0',journalLineId:null},{id:'c',date:'2026-01-03',amount:'8',journalLineId:null},{id:'d',date:'2026-01-03',amount:'8.00',journalLineId:null},{id:'e',date:'2026-01-04',amount:'5',journalLineId:'old'}],ledgerLines:[{id:'1',date:'2026-01-01',amount:'10.00',matched:false},{id:'2',date:'2026-01-02',amount:'3',matched:false},{id:'3',date:'2026-01-03',amount:'8.0',matched:false},{id:'4',date:'2026-01-04',amount:'5',matched:false}]};
 assert.deepEqual(suggestBankMatches(record),[{statementLineId:'a',journalLineId:'1'}]);record.ledgerLines.push({id:'5',date:'2026-01-01',amount:'10.0',matched:false});assert.deepEqual(suggestBankMatches(record),[]);
});
