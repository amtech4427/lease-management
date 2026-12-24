import writeExcelFile from 'write-excel-file/node';
import { cell, heading } from '../masterdata/excel.js';
import { SOURCES } from './sources.js';

/** "Q1 2027", "2027" and so on. Days and months stay real dates, so Excel can sort them. */
function dateCell(value, grain) {
  if (value === null) return null;
  const [year, month] = value.split('-');
  if (grain === 'year') return { type: Number, value: Number(year), format: '0' };
  if (grain === 'quarter') return { type: String, value: `Q${Math.ceil(Number(month) / 3)} ${year}` };
  return { type: Date, value: new Date(`${value}T00:00:00Z`), format: grain === 'month' ? 'mmm yyyy' : 'yyyy-mm-dd' };
}

/** The heading of a column in words. With columns across, it names the group as well. */
function title(column, labels) {
  const field = column.field === 'records' ? labels.get('field_records') : labels.report(column.field);
  if (column.kind === 'dimension') return field;
  const name = column.field === 'records' || column.fn === 'sum' ? field : `${field} (${labels.get(`fn_${column.fn}`)})`;
  if (column.across === undefined) return name;
  return `${column.isTotal ? labels.get('reportTotal') : column.acrossText} · ${name}`;
}

export function reportFile(labels, name, { definition, columns, rows, total }) {
  const across = definition.across && { ...definition.across, type: SOURCES[definition.source].fields[definition.across.field].type };
  const text = (value, { type, field, grain }) => {
    if (value === null) return labels.get('reportEmpty');
    if (type === 'enum') return labels.option(field, value);
    if (type === 'bool') return labels.get(value === 'true' ? 'yes' : 'no');
    if (type !== 'date' || grain === 'day') return value;
    return grain === 'month' ? value.slice(0, 7) : String(dateCell(value, grain).value);
  };
  const heads = columns.map((c) => heading(title(c.across === undefined || c.isTotal ? c : { ...c, acrossText: text(c.across, across) }, labels)));
  const toCell = (value, column, i, kind) => {
    if (kind !== 'row' && i === 0) return { type: String, value: kind === 'total' ? labels.get('reportTotal') : `${labels.get('reportTotal')}: ${text(value, column)}` };
    if (value === null) return null;
    if (column.type === 'date') return dateCell(value, column.grain);
    if (column.type === 'bool') return cell(value === 'true', { field: { type: 'bool' }, name: column.field }, labels);
    return cell(value, { field: { type: ['money', 'area'].includes(column.type) ? 'decimal' : column.type }, name: column.field }, labels);
  };
  const line = ({ kind, cells }) => cells.map((value, i) => {
    const out = toCell(value, columns[i], i, columns[i].kind === 'value' ? 'row' : kind);
    return out && kind !== 'row' ? { ...out, fontWeight: 'bold' } : out;
  });
  return writeExcelFile([{
    data: [heads, ...rows.map(line), ...(total ? [line(total)] : [])],
    // Excel refuses these characters in the name of a sheet.
    sheet: name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31).trim() || 'Report', stickyRowsCount: 1,
    columns: columns.map((c, i) => ({ width: c.kind === 'value' ? Math.max(16, heads[i].value.length + 2) : ['ref', 'text'].includes(c.type) ? 30 : 16 })),
  }]).toBuffer();
}
