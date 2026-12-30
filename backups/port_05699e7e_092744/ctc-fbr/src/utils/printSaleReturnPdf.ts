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
  orientation?: "portrait" | "landscape";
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
    fontSize: 9,
    cellPadding: 2,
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
    fontSize: 9,
  },
};

export const printSaleReturnPdf = (input: SaleReturnPdfInput): boolean => {
  const doc = new jsPDF({
    orientation: input.orientation === "landscape" ? "landscape" : "portrait",
    unit: "mm",
    format: "a4",
  });
  const pageW = doc.internal.pageSize.getWidth();
  const marginL = 14;
  const marginR = 14;
  const contentW = pageW - marginL - marginR;
  let y = 18;

  // Centered title
  doc.setTextColor(0, 0, 0);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(18);
  doc.text("SALE RETURN", pageW / 2, y, { align: "center" });
  y += 8;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(11);
  doc.text(`Invoice : ${input.invoiceNo || "-"}`, pageW / 2, y, {
    align: "center",
  });
  y += 6;
  doc.text(`Date: ${input.returnDate || "-"}`, pageW / 2, y, {
    align: "center",
  });
  y += 10;

  // Customer header bar
  doc.setFillColor(22, 100, 218);
  doc.rect(marginL, y, contentW, 7, "F");
  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.text("Customer", marginL + 3, y + 4.8);
  y += 7;

  doc.setDrawColor(200, 200, 200);
  doc.setFillColor(255, 255, 255);
  doc.rect(marginL, y, contentW, 14, "S");
  doc.setTextColor(0, 0, 0);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.text(`Name: ${input.customerName || "-"}`, marginL + 3, y + 5.5);
  doc.text(
    `Contact: ${String(input.contact || "").trim() || "N/A"}`,
    marginL + 3,
    y + 11,
  );
  y += 18;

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
    margin: { left: marginL, right: marginR },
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
  y = lastY + 12;
  // Totals block + signature need ~85mm; move to a fresh page if they won't fit.
  const pageH = doc.internal.pageSize.getHeight();
  if (y + 85 > pageH - 10) {
    doc.addPage();
    y = 20;
  }

  const noteX = marginL;
  const totalsX = pageW - marginR - 75;
  const labelW = 42;
  const valueW = 33;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  doc.setTextColor(0, 0, 0);
  doc.text("NOTE:", noteX, y);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(80, 80, 80);
  const notes = [
    "All manufacturer's Names, Numbers, Symbols and Descriptions are used for reference.",
    "Document invalid without authorised signature and stamp.",
    "Goods once sold can not be taken back.",
  ];
  let noteY = y + 5;
  for (const line of notes) {
    const wrapped = doc.splitTextToSize(line, totalsX - noteX - 8);
    doc.text(wrapped, noteX, noteY);
    noteY += wrapped.length * 4 + 1;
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
    doc.setFontSize(row.bold ? 10 : 9);
    doc.setTextColor(0, 0, 0);
    doc.text(row.label, totalsX + labelW, totalsY, { align: "right" });
    doc.text(
      `PKR ${formatPdfMoney(Number(row.value) || 0)}/-`,
      totalsX + labelW + valueW,
      totalsY,
      { align: "right" },
    );
    totalsY += 6;
  }

  const signatureY = Math.max(noteY, totalsY) + 28;
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.3);
  const sigLineW = 50;
  const sigX = pageW - marginR - sigLineW;
  doc.line(sigX, signatureY, sigX + sigLineW, signatureY);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.setTextColor(0, 0, 0);
  doc.text("Authorised Signature", sigX + sigLineW / 2, signatureY + 6, {
    align: "center",
  });

  return openPdfPrintDialog(doc);
};
