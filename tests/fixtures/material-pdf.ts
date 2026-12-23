/** A real PDF with one short ASCII line per page, including empty pages for text-layer tests. */
export function pdf(texts: string[]): Buffer {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${texts.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] /Count ${texts.length} >>`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  texts.forEach((text, index) => {
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + index * 2} 0 R >>`);
    const content = `BT /F1 12 Tf 50 700 Td (${text}) Tj ET`;
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  });
  let body = "%PDF-1.4\n"; const offsets: number[] = [];
  objects.forEach((object, i) => { offsets.push(Buffer.byteLength(body)); body += `${i + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map(n => `${String(n).padStart(10, "0")} 00000 n \n`).join("");
  return Buffer.from(body + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

/** The same kind of file, made large by a stream no page uses (as a scan's or a font's is): its pages are found by the table at its end. */
export function largePdf(texts: string[], padding: number): Buffer {
  const small = pdf(texts).toString("latin1"), header = small.indexOf("\n") + 1, table = small.lastIndexOf("xref\n", small.lastIndexOf("startxref") - 1);
  const objects = small.slice(header, table), count = Number(/\/Size (\d+)/u.exec(small)![1]);
  const filler = `${count} 0 obj\n<< /Length ${padding} >>\nstream\n`, after = "\nendstream\nendobj\n";
  const shift = filler.length + padding + after.length, entry = (at: number) => `${String(at).padStart(10, "0")} 00000 n \n`;
  const offsets = [...small.slice(table).matchAll(/^(\d{10}) 00000 n/gmu)].map(match => Number(match[1]) + shift);
  const tail = `xref\n0 ${count + 1}\n0000000000 65535 f \n${offsets.map(entry).join("")}${entry(header)}trailer\n<< /Size ${count + 1} /Root 1 0 R >>\nstartxref\n${table + shift}\n%%EOF`;
  return Buffer.concat([Buffer.from(small.slice(0, header) + filler, "latin1"), Buffer.alloc(padding, 0x20), Buffer.from(after + objects + tail, "latin1")]);
}
