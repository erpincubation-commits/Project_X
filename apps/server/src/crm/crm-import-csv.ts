/** Minimal RFC 4180 reader: comma separated, double-quote quoting, LF or CRLF. Errors never include file content. */
export function readCsv(text: string): { records: string[][] } | { error: string } {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const records: string[][] = [];
  let record: string[] = [], cell = '', quoted = false, closed = false;
  const endCell = () => { record.push(cell); cell = ''; closed = false; };
  const endRecord = () => { endCell(); records.push(record); record = []; };
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (source[i + 1] === '"') { cell += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (char === ',') endCell();
    else if (char === '\n') endRecord();
    else if (char === '\r' && source[i + 1] === '\n') continue;
    else if (closed) return { error: `Line ${records.length + 1}: text follows a closing quote.` };
    else if (char === '"') {
      if (cell !== '') return { error: `Line ${records.length + 1}: quote the whole cell and double any quote inside it.` };
      quoted = true;
    } else cell += char;
  }
  if (quoted) return { error: 'A quoted cell is not closed.' };
  if (cell !== '' || record.length || closed) endRecord();
  while (records.length && records[records.length - 1].every(value => value.trim() === '')) records.pop();
  return { records };
}
