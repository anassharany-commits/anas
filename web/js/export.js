// تصدير التقرير: ملف Excel (xlsx) وملف PDF، بلا مكتبات خارجية وبلا إنترنت.
const te = new TextEncoder();

// ---- ZIP بلا ضغط (صيغة xlsx هي ملفات XML داخل ZIP) ----
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b) => { let c = ~0; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
function zip(files) {
  const parts = [], central = [];
  let offset = 0;
  for (const [name, text] of files) {
    const n = te.encode(name), d = te.encode(text);
    const meta = new DataView(new ArrayBuffer(26));   // الحقول المشتركة بين الترويستين
    meta.setUint16(0, 20, true); meta.setUint16(2, 0x0800, true);   // UTF-8
    meta.setUint16(8, 0x21, true);   // 1980-01-01
    meta.setUint32(10, crc32(d), true); meta.setUint32(14, d.length, true); meta.setUint32(18, d.length, true);
    meta.setUint16(22, n.length, true);
    const m = new Uint8Array(meta.buffer);
    parts.push(new Uint8Array([0x50, 0x4b, 3, 4]), m, n, d);
    const tail = new DataView(new ArrayBuffer(14));
    tail.setUint32(10, offset, true);
    central.push(new Uint8Array([0x50, 0x4b, 1, 2, 20, 0]), m, new Uint8Array(tail.buffer), n);
    offset += 30 + n.length + d.length;
  }
  const size = central.reduce((s, b) => s + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, size, true); end.setUint32(16, offset, true);
  return [...parts, ...central, new Uint8Array(end.buffer)];
}

const xml = (s) => String(s ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const col = (i) => String.fromCharCode(65 + i);
/** sheets: [{ name, widths, head: رقم صف العناوين, rows: [[نص أو رقم]] }]. الأعداد تبقى أرقاماً في Excel. */
export function xlsx(name, sheets) {
  const sheetXml = (s) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView rightToLeft="1" workbookViewId="0"/></sheetViews>
<cols>${s.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>
<sheetData>${s.rows.map((r, y) => `<row r="${y + 1}">${r.map((v, x) => (v === '' || v == null ? ''
    : typeof v === 'number' ? `<c r="${col(x)}${y + 1}" s="2"><v>${v}</v></c>`
      : `<c r="${col(x)}${y + 1}" t="inlineStr" s="${s.head.includes(y) ? 1 : 0}"><is><t xml:space="preserve">${xml(v)}</t></is></c>`)).join('')}</row>`).join('')}</sheetData></worksheet>`;
  const parts = zip([
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${xml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>`],
    ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)]),
  ]);
  return new File(parts, name, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

/** PDF بصفحات A4. pages: دوال ترسم كل منها لوحة (canvas) عند دورها فتُحرَّر ذاكرتها بعدها. النص صورة، فيظهر النص العربي صحيحاً دون تضمين خط. */
export function pdf(name, pages) {
  const PW = 595, PH = 842, out = [], pos = [];
  let len = 0;
  const put = (x) => { const b = typeof x === 'string' ? te.encode(x) : x; out.push(b); len += b.length; };
  const obj = (id, body) => { pos[id] = len; put(`${id} 0 obj\n`); body(); put('\nendobj\n'); };
  put('%PDF-1.4\n');
  const page = (i) => 3 + i * 3;
  obj(1, () => put('<</Type/Catalog/Pages 2 0 R>>'));
  obj(2, () => put(`<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${page(i)} 0 R`).join(' ')}]>>`));
  pages.forEach((render, i) => {
    const c = render();
    const bin = atob(c.toDataURL('image/jpeg', 0.9).split(',')[1]);
    const jpg = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
    const k = Math.min(PW / c.width, PH / c.height), W = c.width, H = c.height, w = W * k, h = H * k;
    c.width = c.height = 0;
    const draw = `0.949 0.949 0.969 rg 0 0 ${PW} ${PH} re f q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${((PW - w) / 2).toFixed(2)} ${(PH - h).toFixed(2)} cm /I Do Q`;
    obj(page(i), () => put(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${PW} ${PH}]/Resources<</XObject<</I ${page(i) + 1} 0 R>>>>/Contents ${page(i) + 2} 0 R>>`));
    obj(page(i) + 1, () => { put(`<</Type/XObject/Subtype/Image/Width ${W}/Height ${H}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${jpg.length}>>\nstream\n`); put(jpg); put('\nendstream'); });
    obj(page(i) + 2, () => put(`<</Length ${draw.length}>>\nstream\n${draw}\nendstream`));
  });
  const xref = len, n = pos.length;
  put(`xref\n0 ${n}\n0000000000 65535 f \n${pos.slice(1).map((p) => `${String(p).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<</Size ${n}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`);
  return new File(out, name, { type: 'application/pdf' });
}
