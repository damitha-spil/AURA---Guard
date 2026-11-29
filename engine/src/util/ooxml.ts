// Small XLSX and DOCX writers with no new dependency: both formats are zip files of XML (node:zlib does the
// compression and the checksum). Cells are written as text, and formula-like text is neutralised too, so a
// value cannot turn into a formula if someone copies it or saves the sheet as CSV.

import { crc32, deflateRawSync } from "node:zlib";
import { neutraliseCell } from "./csv.ts";

/** Excel's own limit for one cell. */
const MAX_CELL_CHARS = 32_767;

export function zip(files: { name: string; text: string }[]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, "utf8");
    const data = Buffer.from(f.text, "utf8");
    const packed = deflateRawSync(data);
    const sum = crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // names are UTF-8
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt32LE(0x00210000, 10); // 1980-01-01, so the same input gives the same file
    local.writeUInt32LE(sum, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(20, 4);
    local.copy(head, 6, 4, 30);
    head.writeUInt32LE(offset, 42);
    parts.push(local, name, packed);
    central.push(head, name);
    offset += local.length + name.length + packed.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}

/** XML text: characters XML 1.0 does not allow are removed. */
const xml = (s: string): string =>
  s.replace(new RegExp("[^\\t\\n\\r -\\uD7FF\\uE000-\\uFFFD\\u{10000}-\\u{10FFFF}]", "gu"), "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const rels = (type: string, target: string): string =>
  `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL_NS}/${type}" Target="${target}"/></Relationships>`;
const contentTypes = (overrides: [string, string][]): string =>
  `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${overrides.map(([part, t]) => `<Override PartName="${part}" ContentType="application/vnd.openxmlformats-officedocument.${t}+xml"/>`).join("")}</Types>`;

export function xlsx(rows: string[][]): Buffer {
  const column = (i: number): string => (i >= 26 ? column(Math.floor(i / 26) - 1) : "") + String.fromCharCode(65 + (i % 26));
  const sheet = rows.map((r, y) => `<row r="${y + 1}">${r.map((v, x) =>
    `<c r="${column(x)}${y + 1}" t="inlineStr"><is><t xml:space="preserve">${xml(neutraliseCell(v).slice(0, MAX_CELL_CHARS))}</t></is></c>`).join("")}</row>`).join("");
  return zip([
    { name: "[Content_Types].xml", text: contentTypes([["/xl/workbook.xml", "spreadsheetml.sheet.main"], ["/xl/worksheets/sheet1.xml", "spreadsheetml.worksheet"]]) },
    { name: "_rels/.rels", text: rels("officeDocument", "xl/workbook.xml") },
    { name: "xl/workbook.xml", text: `${HEAD}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL_NS}"><sheets><sheet name="REO" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: "xl/_rels/workbook.xml.rels", text: rels("worksheet", "worksheets/sheet1.xml") },
    { name: "xl/worksheets/sheet1.xml", text: `${HEAD}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheet}</sheetData></worksheet>` },
  ]);
}

/** Plain text to a Word file: one paragraph per line; lines that start with # are shown in bold. */
export function docx(text: string): Buffer {
  const body = text.replace(/\r\n?/g, "\n").split("\n").map((line) => {
    const h = /^#{1,6}\s+(.*)$/.exec(line);
    const run = `<w:r>${h ? '<w:rPr><w:b/><w:sz w:val="28"/></w:rPr>' : ""}<w:t xml:space="preserve">${xml(h ? h[1]! : line)}</w:t></w:r>`;
    return `<w:p>${run}</w:p>`;
  }).join("");
  return zip([
    { name: "[Content_Types].xml", text: contentTypes([["/word/document.xml", "wordprocessingml.document.main"]]) },
    { name: "_rels/.rels", text: rels("officeDocument", "word/document.xml") },
    { name: "word/document.xml", text: `${HEAD}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>` },
  ]);
}
