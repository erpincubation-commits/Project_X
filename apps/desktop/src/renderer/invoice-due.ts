/** Display-only reminder using the database date supplied with the invoice snapshot. */
export function invoiceDueLabel(status:string,dueDate:string,outstanding:string,asOf?:string):string {
  if(!asOf||!/^\d{4}-\d{2}-\d{2}$/.test(asOf)||!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return '';
  if(status==='DRAFT')return dueDate<asOf?'Draft past due':dueDate===asOf?'Draft due today':'';
  if(status!=='POSTED'||!/^\d+(?:\.\d+)?$/.test(outstanding)||!/[1-9]/.test(outstanding)) return '';
  if(dueDate<asOf)return 'Overdue';
  if(dueDate===asOf)return 'Due today';
  return '';
}
