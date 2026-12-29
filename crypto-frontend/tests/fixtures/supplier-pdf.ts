export function supplierPdf(): Buffer {
  const text = [
    [35, 760, "Supplier prices"],
    [35, 720, "SKU"],
    [160, 720, "Pack"],
    [240, 720, "Price"],
    [35, 700, "0017"],
    [160, 700, "12"],
    [240, 700, "24.00"],
    [35, 680, "0042"],
    [240, 680, "15.00"],
    [35, 650, "Prepared for review"],
  ] as const;
  const content = text
    .map(([x, y, value]) => `BT /F1 12 Tf ${x} ${y} Td (${value}) Tj ET\n`)
    .join("");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${content.length} >>\nstream\n${content}endstream`,
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> >>",
  ];
  let document = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = document.length;
    document += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, "0");
  });
  const xref = document.length;
  document += `xref\n0 7\n0000000000 65535 f \n${offsets.map((offset) => `${offset} 00000 n \n`).join("")}trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(document, "ascii");
}
