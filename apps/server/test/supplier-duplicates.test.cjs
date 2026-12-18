const {test}=require('node:test');const assert=require('node:assert/strict');
const {supplierCandidatesOverlap}=require('../dist/procurement/supplier-duplicates.js');
test('supplier duplicate normalization is bounded and preserves existing contact checks',()=>{
 const candidate=name=>({name,contactEmail:'',phone:''});
 assert.equal(supplierCandidatesOverlap(candidate('A.C.M.E Ltd'),candidate('ACME-LTD')),true);
 assert.equal(supplierCandidatesOverlap(candidate('A.B.C'),candidate('ABC')),false);
 assert.equal(supplierCandidatesOverlap(candidate('Soci\u00e9t\u00e9-123'),candidate('Soci\u00e9t\u00e9 123')),false);
 assert.equal(supplierCandidatesOverlap(candidate('Soci\u00e9t\u00e9 123'),candidate('soci\u00e9t\u00e9 123')),true);
 assert.equal(supplierCandidatesOverlap({name:'Alpha',contactEmail:'X@example.test'},{name:'Beta',contactEmail:'x@example.test'}),true);
 assert.equal(supplierCandidatesOverlap({name:'Alpha',phone:'+44 1234567'},{name:'Beta',phone:'44-123-4567'}),true);
});
