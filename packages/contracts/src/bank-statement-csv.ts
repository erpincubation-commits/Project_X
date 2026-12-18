import {bankReconciliationInput,type BankReconciliationInput} from './books';

export interface BankStatementCsvMapping {date:number;reference:number;amount?:number;debit?:number;credit?:number}
function rowsFromCsv(text:string){
 if(new TextEncoder().encode(text).length>131072)throw new Error('Statement CSV exceeds 128 KiB.');
 const rows:string[][]=[];let row:string[]=[],cell='',quoted=false,closed=false;
 const source=text.replace(/^\uFEFF/,'');
 for(let i=0;i<source.length;i++){
  const c=source[i];
  if(quoted){if(c==='"'){if(source[i+1]==='"'){cell+='"';i++;}else{quoted=false;closed=true;}}else cell+=c;continue;}
  if(c==='"'){if(cell||closed)throw new Error('Invalid CSV quote.');quoted=true;continue;}
  if(c===','||c==='\n'||c==='\r'){
   row.push(cell);cell='';closed=false;
   if(c!==','){if(c==='\r'&&source[i+1]==='\n')i++;rows.push(row);row=[];}continue;
  }
  if(closed)throw new Error('Unexpected text after a quoted CSV field.');
  cell+=c;
 }
 if(quoted)throw new Error('Unclosed CSV quote.');
 if(cell||row.length||closed){row.push(cell);rows.push(row);}
 if(!rows.length||!rows[0].length||rows[0].length>50||rows[0].some(h=>!h.trim()||h.length>160))throw new Error('CSV must have 1 to 50 nonempty column headers.');
 if(rows.length<2||rows.length>101)throw new Error('CSV must contain 1 to 100 statement lines.');
 if(rows.slice(1).some(r=>r.length!==rows[0].length))throw new Error('Every CSV row must have the same number of fields as the header.');
 return rows;
}
export function bankStatementCsvHeaders(text:string){return rowsFromCsv(text)[0];}
export function parseBankStatementCsv(text:string,statement:BankReconciliationInput,mapping?:BankStatementCsvMapping){
 const rows=rowsFromCsv(text);
 if(!mapping&&rows[0].join(',')!=='date,reference,amount')throw new Error('CSV header must be date,reference,amount, or select explicit column mapping.');
 const m=mapping||{date:0,reference:1,amount:2};
 const signed=m.amount!==undefined,split=m.debit!==undefined&&m.credit!==undefined;
 if((signed&&(m.debit!==undefined||m.credit!==undefined))||(!signed&&!split))throw new Error('Choose either one signed amount column or separate debit and credit columns.');
 const indices=[m.date,m.reference,...(signed?[m.amount!]:[m.debit!,m.credit!])];
 if(indices.some(i=>!Number.isInteger(i)||i<0||i>=rows[0].length)||new Set(indices).size!==indices.length)throw new Error('Select a different valid column for each field.');
 const lines=rows.slice(1).map((cells,index)=>{
  let amount:string;
  if(signed)amount=cells[m.amount!];
  else{
   const debit=cells[m.debit!].trim(),credit=cells[m.credit!].trim();
   const value=/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/;
   if((debit&&!value.test(debit))||(credit&&!value.test(credit)))throw new Error(`Line ${index+2}: debit and credit must be nonnegative decimals without separators.`);
   const positive=(v:string)=>v!==''&&/[1-9]/.test(v);
   if(positive(debit)===positive(credit))throw new Error(`Line ${index+2}: enter a positive debit or credit, but not both.`);
   amount=positive(debit)?'-'+debit:credit;
  }
  return {date:cells[m.date],reference:cells[m.reference],amount};
 });
 const result=bankReconciliationInput.safeParse({...statement,lines});
 if(!result.success)throw new Error(result.error.issues.slice(0,5).map(issue=>`${issue.path.join('.')||'statement'}: ${issue.message}`).join(' '));
 return result.data.lines;
}
