const {test}=require('node:test');const assert=require('node:assert/strict');
const {commercialChangePreview}=require('../dist/trade/commercial-change-preview.js');
test('a price change applies only to unreceived goods, preserving the recorded accepted value',()=>{
 const result=commercialChangePreview({ordered:'10',accepted:'4',currentPrice:'10',acceptedValue:'40',proposedRemaining:'6',proposedPrice:'12'});
 assert.equal(result.acceptedValue,'40.00');assert.equal(result.currentRemainingValue,'60.00');assert.equal(result.proposedRemainingValue,'72.00');assert.equal(result.proposedTotalValue,'112.00');assert.equal(result.prospectiveValueChange,'12.00');assert.equal(result.proposedTotalQuantity,'10.000000');
});
test('uses exact paise, stored acceptance value and signed changes for fractional services',()=>{
 const result=commercialChangePreview({ordered:'3',accepted:'1',currentPrice:'0.335',acceptedValue:'0.34',proposedRemaining:'1.5',proposedPrice:'0.2'});
 assert.equal(result.currentRemainingValue,'0.67');assert.equal(result.proposedRemainingValue,'0.30');assert.equal(result.acceptedValue,'0.34');assert.equal(result.proposedTotalValue,'0.64');assert.equal(result.prospectiveValueChange,'-0.37');
});
test('rejects excessive acceptance, invalid precision, zero price and unknown properties',()=>{
 const base={ordered:'10',accepted:'4',currentPrice:'10',acceptedValue:'40',proposedRemaining:'6',proposedPrice:'12'};
 for(const patch of [{accepted:'11'},{proposedPrice:'0'},{proposedRemaining:'-1'},{acceptedValue:'1.234'},{ordered:'0'},{approved:true}])assert.throws(()=>commercialChangePreview({...base,...patch}));
 assert.equal(commercialChangePreview({...base,proposedRemaining:'0'}).proposedRemainingValue,'0.00');
});
