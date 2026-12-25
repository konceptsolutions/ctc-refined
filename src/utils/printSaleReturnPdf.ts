import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { openPdfPrintDialog, formatPdfMoney } from "@/utils/pdfPrint";

export type SaleReturnPdfItem = {
  partNo: string;
  itemName: string;
  brand?: string;
  uom?: string;
  returnQty: number;
  price: number;
  total: number;
};

export type SaleReturnPdfInput = {
  invoiceNo: string;
  returnDate: string;
  customerName: string;
  contact?: string;
  subtotal: number;
  gst: number;
  totalAmount: number;
  discount: number;
  amountAfterDiscount: number;
  items: SaleReturnPdfItem[];
  /** Customer ledger balance before this return (omit for walk-in / cash refunds). */
  balBf?: number;
  /** Customer balance after this return. */
  totalReceivable?: number;
  /** Column ids to print (see SALE_RETURN_PRINT_COLUMNS); defaults to all. */
  columns?: string[];
};

export const SALE_RETURN_PRINT_COLUMNS = [
  { id: "sr", label: "S.No." },
  { id: "partNo", label: "OEM/ Part No" },
  { id: "item", label: "Item" },
  { id: "brand", label: "Brand" },
  { id: "uom", label: "Uom" },
  { id: "qty", label: "Qty" },
  { id: "price", label: "Price" },
  { id: "amount", label: "Sub Total" },
] as const;

const COLUMN_META: Record<
  string,
  { header: string; weight: number; halign: "left" | "center" | "right" }
> = {
  sr: { header: "S.No.", weight: 12, halign: "center" },
  partNo: { header: "OEM/ Part No", weight: 28, halign: "left" },
  item: { header: "ITEM", weight: 42, halign: "left" },
  brand: { header: "Brand", weight: 22, halign: "left" },
  uom: { header: "Uom", weight: 14, halign: "center" },
  qty: { header: "QTY", weight: 14, halign: "center" },
  price: { header: "PRICE", weight: 22, halign: "right" },
  amount: { header: "SUB TOTAL", weight: 24, halign: "right" },
};

const PLAIN_TABLE = {
  theme: "plain" as const,
  styles: {
    font: "helvetica",
    fontSize: 8,
    cellPadding: 1.3,
    textColor: [0, 0, 0] as [number, number, number],
    fillColor: [255, 255, 255] as [number, number, number],
    lineColor: [180, 180, 180] as [number, number, number],
    lineWidth: 0.2,
    valign: "middle" as const,
    overflow: "linebreak" as const,
  },
  headStyles: {
    fillColor: [22, 100, 218] as [number, number, number],
    textColor: [255, 255, 255] as [number, number, number],
    fontStyle: "bold" as const,
    fontSize: 8,
  },
};

export const printSaleReturnPdf = (input: SaleReturnPdfInput): boolean => {
  // Same paper as GST sales invoice: A5 landscape.
  const doc = new jsPDF({
    orientation: "landscape",
    unit: "mm",
    format: "a5",
  });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const marginL = 8;
  const marginR = 8;
  const marginB = 8;
  const contentW = pageW - marginL - marginR;
  let y = 10;

  doc.setTextColor(0, 0, 0);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(14);
  doc.text("SALE RETURN", pageW / 2, y, { align: "center" });
  y += 5.5;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.text(
    `Invoice : ${input.invoiceNo || "-"}    Date: ${input.returnDate || "-"}`,
    pageW / 2,
    y,
    { align: "center" },
  );
  y += 6;

  doc.setFillColor(22, 100, 218);
  doc.rect(marginL, y, contentW, 5.5, "F");
  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  doc.text("Customer", marginL + 2.5, y + 3.8);
  y += 5.5;

  doc.setDrawColor(200, 200, 200);
  doc.setFillColor(255, 255, 255);
  doc.rect(marginL, y, contentW, 10, "S");
  doc.setTextColor(0, 0, 0);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.text(`Name: ${input.customerName || "-"}`, marginL + 2.5, y + 4);
  doc.text(
    `Contact: ${String(input.contact || "").trim() || "N/A"}`,
    marginL + 2.5,
    y + 8.2,
  );
  y += 12;

  const items = input.items || [];
  const requested = new Set(
    input.columns && input.columns.length
      ? input.columns
      : SALE_RETURN_PRINT_COLUMNS.map((c) => c.id),
  );
  const visibleCols = SALE_RETURN_PRINT_COLUMNS.filter((c) =>
    requested.has(c.id),
  ).map((c) => ({ id: c.id, ...COLUMN_META[c.id] }));
  const totalWeight = visibleCols.reduce((s, c) => s + c.weight, 0) || 1;

  const cellValue = (item: SaleReturnPdfItem, idx: number, id: string) => {
    switch (id) {
      case "sr":
        return String(idx + 1);
      case "partNo":
        return item.partNo || "-";
      case "item":
        return item.itemName || "-";
      case "brand":
        return item.brand || "-";
      case "uom":
        return item.uom || "-";
      case "qty":
        return String(Number(item.returnQty) || 0);
      case "price":
        return formatPdfMoney(Number(item.price) || 0);
      case "amount":
        return formatPdfMoney(Number(item.total) || 0);
      default:
        return "";
    }
  };

  const tableBody = items.length
    ? items.map((item, idx) => visibleCols.map((c) => cellValue(item, idx, c.id)))
    : [visibleCols.map((_, i) => (i === 0 ? "No items" : ""))];

  autoTable(doc, {
    ...PLAIN_TABLE,
    startY: y,
    margin: { left: marginL, right: marginR, bottom: marginB },
    head: [visibleCols.map((c) => c.header)],
    body: tableBody,
    columnStyles: Object.fromEntries(
      visibleCols.map((c, i) => [
        i,
        { cellWidth: (contentW * c.weight) / totalWeight, halign: c.halign },
      ]),
    ),
    didParseCell: (data: any) => {
      if (data.section === "head") {
        data.cell.styles.halign = visibleCols[data.column.index]?.halign || "left";
      }
    },
  });

  const lastY =
    (doc as jsPDF & { lastAutoTable?: { finalY: number } }).lastAutoTable
      ?.finalY || y;
  y = lastY + 7;
  const totalsBlockH =
    8 +
    (Number.isFinite(input.balBf as number) &&
    Number.isFinite(input.totalReceivable as number)
      ? 7
      : 5) *
      4.6 +
    16;
  if (y + totalsBlockH > pageH - marginB) {
    doc.addPage();
    y = 12;
  }

  const noteX = marginL;
  const totalsX = pageW - marginR - 72;
  const labelW = 40;
  const valueW = 32;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  doc.setTextColor(0, 0, 0);
  doc.text("NOTE:", noteX, y);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7);
  doc.setTextColor(80, 80, 80);
  const notes = [
    "All manufacturer's Names, Numbers, Symbols and Descriptions are used for reference.",
    "Document invalid without authorised signature and stamp.",
    "Goods once sold can not be taken back.",
  ];
  let noteY = y + 4;
  for (const line of notes) {
    const wrapped = doc.splitTextToSize(line, totalsX - noteX - 6);
    doc.text(wrapped, noteX, noteY);
    noteY += wrapped.length * 3.2 + 0.6;
  }

  const moneyRows: Array<{ label: string; value: number; bold?: boolean }> = [
    { label: "Subtotal", value: input.subtotal },
    { label: "GST", value: input.gst },
    { label: "Total Amount", value: input.totalAmount },
    { label: "Discount", value: input.discount },
    {
      label: "Total After Discount",
      value: input.amountAfterDiscount,
      bold: true,
    },
  ];
  if (
    Number.isFinite(input.balBf as number) &&
    Number.isFinite(input.totalReceivable as number)
  ) {
    moneyRows.push({ label: "Bal. B/F", value: input.balBf as number });
    moneyRows.push({
      label: "Total Receivable",
      value: input.totalReceivable as number,
      bold: true,
    });
  }

  let totalsY = y;
  for (const row of moneyRows) {
    doc.setFont("helvetica", row.bold ? "bold" : "normal");
    doc.setFontSize(row.bold ? 8.5 : 8);
    doc.setTextColor(0, 0, 0);
    doc.text(row.label, totalsX + labelW, totalsY, { align: "right" });
    doc.text(
      `PKR ${formatPdfMoney(Number(row.value) || 0)}/-`,
      totalsX + labelW + valueW,
      totalsY,
      { align: "right" },
    );
    totalsY += 4.6;
  }

  const signatureY = Math.min(
    Math.max(noteY, totalsY) + 12,
    pageH - marginB - 6,
  );
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.3);
  const sigLineW = 42;
  const sigX = pageW - marginR - sigLineW;
  doc.line(sigX, signatureY, sigX + sigLineW, signatureY);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  doc.setTextColor(0, 0, 0);
  doc.text("Authorised Signature", sigX + sigLineW / 2, signatureY + 4.5, {
    align: "center",
  });

  return openPdfPrintDialog(doc);
};
