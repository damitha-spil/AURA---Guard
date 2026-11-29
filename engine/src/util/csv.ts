// One place that makes spreadsheet cells safe. A spreadsheet runs a cell that starts with =, +, -, @, a tab or a
// carriage return as a formula, so such text gets a leading apostrophe and is shown as text.

const FORMULA_START = /^[=+\-@\t\r]/;

export const neutraliseCell = (v: string): string => (FORMULA_START.test(v) ? `'${v}` : v);

export const csvCell = (v: string): string => `"${neutraliseCell(v).replace(/"/g, '""')}"`;
