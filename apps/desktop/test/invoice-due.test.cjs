const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const ts=require('typescript');const Module=require('node:module');
const file=path.resolve(__dirname,'../src/renderer/invoice-due.ts');const compiled=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText;const loaded=new Module(file,module);loaded.filename=file;loaded._compile(compiled,file);const {invoiceDueLabel}=loaded.exports;
test('invoice deadline cues use supplied database date and distinguish unposted drafts',()=>{
 assert.equal(invoiceDueLabel('POSTED','2026-12-17','5.00','2026-12-18'),'Overdue');
 assert.equal(invoiceDueLabel('POSTED','2026-12-18','5.00','2026-12-18'),'Due today');
 assert.equal(invoiceDueLabel('POSTED','2026-12-18','0.00','2026-12-18'),'');
 assert.equal(invoiceDueLabel('DRAFT','2026-12-17','0','2026-12-18'),'Draft past due');
 assert.equal(invoiceDueLabel('DRAFT','2026-12-18','5','2026-12-18'),'Draft due today');
 for(const status of ['VOID','UNKNOWN'])assert.equal(invoiceDueLabel(status,'2026-12-17','5','2026-12-18'),'');
 assert.equal(invoiceDueLabel('POSTED','2026-12-17','5',undefined),'');
 assert.equal(invoiceDueLabel('DRAFT','2026-12-17','5','bad-date'),'');
 assert.equal(invoiceDueLabel('DRAFT','2026-12-19','5','2026-12-18'),'');
});
