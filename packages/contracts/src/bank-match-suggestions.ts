import type {BankReconciliation} from './books';
function amountKey(value:string){const negative=value.startsWith('-');const [whole,fraction='']=value.replace(/^-/, '').split('.');return (negative?'-':'')+BigInt(whole)*100n+':'+fraction.padEnd(2,'0');}
export function suggestBankMatches(record:BankReconciliation){
 const statement=record.lines.filter(line=>!(line.journalLineIds?.length||line.journalLineId)),ledger=record.ledgerLines.filter(line=>!line.matched);
 const key=(line:{date:string;amount:string})=>line.date+'|'+amountKey(line.amount);
 const statementCounts=new Map<string,number>(),ledgerGroups=new Map<string,typeof ledger>();
 for(const line of statement)statementCounts.set(key(line),(statementCounts.get(key(line))||0)+1);
 for(const line of ledger){const k=key(line);ledgerGroups.set(k,[...(ledgerGroups.get(k)||[]),line]);}
 return statement.flatMap(line=>{const k=key(line),matches=ledgerGroups.get(k)||[];return statementCounts.get(k)===1&&matches.length===1?[{statementLineId:line.id,journalLineId:matches[0].id}]:[];});
}
