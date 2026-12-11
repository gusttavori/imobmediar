export interface ParsedCsv {
  headers: string[];
  rows: Array<Record<string, string>>;
}

export function detectCsvDelimiter(firstLine: string): ',' | ';' {
  let commaCount = 0;
  let semiCount = 0;
  let inQuotes = false;

  for (let i = 0; i < firstLine.length; i++) {
    const ch = firstLine[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (ch === ',') commaCount++;
      else if (ch === ';') semiCount++;
    }
  }

  return semiCount > commaCount ? ';' : ',';
}

export function parseCsvContent(content: string): ParsedCsv {
  const normalized = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const firstNewline = normalized.indexOf('\n');
  const firstLine = firstNewline === -1 ? normalized : normalized.slice(0, firstNewline);
  const delimiter = detectCsvDelimiter(firstLine);

  const matrix: string[][] = [];
  let row: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (inQuotes) {
      if (ch === '"') {
        if (normalized[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === delimiter) {
        row.push(current.trim());
        current = '';
      } else if (ch === '\n') {
        row.push(current.trim());
        if (row.some((cell) => cell !== '')) {
          matrix.push(row);
        }
        row = [];
        current = '';
      } else {
        current += ch;
      }
    }
  }

  row.push(current.trim());
  if (row.some((cell) => cell !== '')) {
    matrix.push(row);
  }

  if (matrix.length === 0) {
    return { headers: [], rows: [] };
  }

  const headers = matrix[0].map((h) => h.trim());
  const rows: Array<Record<string, string>> = [];

  for (let r = 1; r < matrix.length; r++) {
    const values = matrix[r];
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = values[c] ?? '';
    }
    rows.push(obj);
  }

  return { headers, rows };
}
