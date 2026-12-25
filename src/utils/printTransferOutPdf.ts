import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { formatPdfMoney, openPdfPrintDialog } from "@/utils/pdfPrint";
import type { Invoice, InvoiceItem } from "@/types/invoice";

export type TransferOutPdfInput = {
  invoice: Invoice;
  columns: string[];
  printedBy?: string;
  createdBy?: string | null;
  contactNo?: string;
  deliveredTo?: string;
  remarks?: string;
  amountWords: string;
  includeBalance?: boolean;
  balBf?: number;
  totalReceivable?: number;
};

type ColumnId =
  | "sr"
  | "partNo"
  | "altPartNo"
  | "description"
  | "brand"
  | "uom"
  | "qty"
  | "price"
  | "amount";

const COLUMN_META: Array<{
  id: ColumnId;
  header: string;
  width: number;
  align: "left" | "center" | "right";
}> = [
  { id: "sr", header: "Sr.#", width: 10, align: "center" },
  { id: "partNo", header: "Part No.", width: 24, align: "left" },
  { id: "altPartNo", header: "Alt Part No.", width: 24, align: "left" },
  { id: "description", header: "Description", width: 46, align: "left" },
  { id: "brand", header: "Brand", width: 16, align: "left" },
  { id: "uom", header: "Uom", width: 12, align: "center" },
  { id: "qty", header: "Qty", width: 12, align: "center" },
  { id: "price", header: "Price", width: 18, align: "right" },
  { id: "amount", header: "Amount", width: 22, align: "right" },
];

const PLAIN_TABLE = {
  theme: "plain" as const,
  styles: {
    font: "helvetica",
    fontSize: 7,
    cellPadding: 0.7,
    textColor: [0, 0, 0] as [number, number, number],
    fillColor: [255, 255, 255] as [number, number, number],
    lineColor: [0, 0, 0] as [number, number, number],
    lineWidth: 0.15,
    valign: "middle" as const,
    overflow: "linebreak" as const,
  },
  headStyles: {
    fillColor: [255, 255, 255] as [number, number, number],
    textColor: [0, 0, 0] as [number, number, number],
    fontStyle: "bold" as const,
    fontSize: 7,
  },
};

function formatStockOutDate(value?: string | Date | null): string {
  if (!value) return "-";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function formatTerm(term?: string | null): string {
  const value = String(term || "").trim();
  if (!value) return "CREDIT";
  if (/^\d+$/.test(value)) return `CREDIT-${value} DAYS`;
  return value.toUpperCase();
}

function altPartNo(item: InvoiceItem): string {
  const alt = String(item.masterPartNo || "").trim();
  return alt || String(item.partNo || "");
}

/** Stock Out print party for the Karachi branch ledger. */
const KARACHI_BRANCH_PARTY = {
  name: "M/S. AHMAD & CO.,",
  addressLines: ["G-10, RUBY PLAZA,", "PREEDY STREET, KARACHI."],
  phone: "021-32711600/3",
};

function resolveStockOutParty(
  customerName: string | null | undefined,
  contactNo?: string,
) {
  const raw = String(customerName || "").trim();
  if (/karachi\s+branch/i.test(raw)) {
    return {
      name: KARACHI_BRANCH_PARTY.name,
      addressLines: KARACHI_BRANCH_PARTY.addressLines,
      phone: KARACHI_BRANCH_PARTY.phone,
    };
  }
  return {
    name: raw || "Branch",
    addressLines: [] as string[],
    phone: String(contactNo || "").trim(),
  };
}

export const buildTransferOutPdf = (input: TransferOutPdfInput) => {
  const enabled = new Set(input.columns);
  const visibleCols = COLUMN_META.filter((col) => enabled.has(col.id));
  if (visibleCols.length === 0) visibleCols.push(...COLUMN_META);

  // Same Crystal letterhead sheet as GST invoice / voucher slips.
  const doc = new jsPDF({
    orientation: "landscape",
    unit: "mm",
    format: "a5",
  });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const marginL = 36;
  const marginR = 14;
  const marginT = 30;
  const marginB = 16;
  const contentW = pageW - marginL - marginR;
  const rightX = pageW - marginR;

  const items = input.invoice.items || [];
  const totalQty = items.reduce(
    (sum, item) => sum + Number(item.orderedQty || 0),
    0,
  );
  const subtotal = Number(
    input.invoice.subtotal ??
      items.reduce((sum, item) => sum + Number(item.lineTotal || 0), 0),
  );
  const discountAmount = Number(input.invoice.overallDiscount || 0);
  const grandTotal = Number(
    input.invoice.grandTotal || subtotal - discountAmount,
  );
  const party = resolveStockOutParty(
    input.invoice.customerName,
    input.contactNo,
  );
  const customerName = party.name;
  const invoiceDate = formatStockOutDate(input.invoice.invoiceDate);
  const termText = formatTerm(input.invoice.term);
  const createdBy =
    String(input.createdBy || input.invoice.createdBy || "").trim() || "-";

  const drawHeader = (opts?: { continuation?: boolean }) => {
    doc.setTextColor(0, 0, 0);
    doc.setDrawColor(0, 0, 0);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.text("STOCK OUT", marginL + contentW / 2, marginT + 1, {
      align: "center",
    });

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7);
    doc.text(String(input.invoice.invoiceNo || ""), rightX, marginT + 1, {
      align: "right",
    });

    const metaTop = marginT + 5;
    doc.setLineWidth(0.25);
    doc.line(marginL, metaTop, rightX, metaTop);

    if (opts?.continuation) {
      doc.setFont("helvetica", "bold");
      doc.setFontSize(8);
      doc.text(customerName, marginL, metaTop + 4);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(7);
      doc.text(`Date: ${invoiceDate}`, rightX, metaTop + 4, { align: "right" });
      return metaTop + 7;
    }

    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.text(customerName, marginL, metaTop + 4);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    let leftY = metaTop + 8;
    for (const line of party.addressLines) {
      doc.text(line, marginL, leftY);
      leftY += 3.1;
    }
    if (party.phone) {
      doc.text(
        party.addressLines.length ? `Ph.  ${party.phone}` : party.phone,
        marginL,
        leftY,
      );
      leftY += 3.1;
    }

    doc.text(`Date : ${invoiceDate}`, rightX, metaTop + 4, { align: "right" });
    doc.text(`Term : ${termText}`, rightX, metaTop + 7.2, { align: "right" });
    doc.text(`User : ${createdBy}`, rightX, metaTop + 10.4, { align: "right" });
    doc.setFont("helvetica", "bold");
    doc.text("ORIGINAL", rightX, metaTop + 13.6, { align: "right" });
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    if (party.addressLines.length) {
      // Keep the address block compact so item rows and totals stay on the letterhead page.
      doc.text(`Delivery : ${customerName}`, rightX, metaTop + 16.8, {
        align: "right",
      });
      doc.text(
        `No. ${String(input.invoice.invoiceNo || "-")}`,
        rightX,
        metaTop + 20,
        { align: "right" },
      );
      return Math.max(leftY + 2.2, metaTop + 22.2);
    }

    doc.text(`Delivery : ${customerName}`, marginL, leftY);
    leftY += 3.3;
    doc.text(`No. ${String(input.invoice.invoiceNo || "-")}`, marginL, leftY);

    return Math.max(leftY + 3.2, metaTop + 16.8);
  };

  const startY = drawHeader();

  const body = items.map((item, idx) =>
    visibleCols.map((col) => {
      switch (col.id) {
        case "sr":
          return String(idx + 1);
        case "partNo":
          return String(item.partNo || "");
        case "altPartNo":
          return altPartNo(item);
        case "description":
          return String(item.description || "");
        case "brand":
          return String(item.brand || "");
        case "uom":
          return "NOS";
        case "qty":
          return String(item.orderedQty || 0);
        case "price":
          return formatPdfMoney(Number(item.unitPrice || 0));
        case "amount":
          return formatPdfMoney(Number(item.lineTotal || 0));
        default:
          return "";
      }
    }),
  );

  const totalWidth = visibleCols.reduce((sum, col) => sum + col.width, 0);
  const scale = contentW / totalWidth;
  const columnStyles = Object.fromEntries(
    visibleCols.map((col, idx) => [
      idx,
      { cellWidth: col.width * scale, halign: col.align },
    ]),
  );

  autoTable(doc, {
    ...PLAIN_TABLE,
    startY,
    margin: {
      left: marginL,
      right: marginR,
      top: marginT + 14,
      bottom: marginB,
    },
    head: [visibleCols.map((col) => col.header)],
    body: body.length
      ? body
      : [visibleCols.map((_, idx) => (idx === 0 ? "No items" : ""))],
    showHead: "everyPage",
    columnStyles,
    didDrawPage: (data) => {
      if (data.pageNumber > 1) drawHeader({ continuation: true });
    },
    didParseCell: (data: any) => {
      data.cell.styles.fillColor = [255, 255, 255];
      data.cell.styles.textColor = [0, 0, 0];
      if (data.section === "head") {
        data.cell.styles.halign =
          visibleCols[data.column.index]?.align || "left";
        data.cell.styles.fontStyle = "bold";
      }
    },
  });

  let y =
    ((doc as jsPDF & { lastAutoTable?: { finalY: number } }).lastAutoTable
      ?.finalY || startY) + 2;

  const totalsRows: Array<[string, string]> = [
    ["Total", String(totalQty)],
    ["Disc. B.T", formatPdfMoney(discountAmount)],
    ["Amount", formatPdfMoney(grandTotal)],
  ];
  if (input.includeBalance) {
    totalsRows.push(["Bal. B/F", formatPdfMoney(Number(input.balBf || 0))]);
    totalsRows.push([
      "Total Receivable",
      formatPdfMoney(Number(input.totalReceivable ?? grandTotal)),
    ]);
  } else {
    totalsRows.push(["Total Payable", formatPdfMoney(grandTotal)]);
  }
  const totalsW = input.includeBalance ? 58 : 52;
  const totalsLabelW = input.includeBalance ? 32 : 24;
  // Keep the extra Bal. B/F / Total Receivable rows on the letterhead page.
  const rowH = input.includeBalance ? 4.15 : 4.6;
  const totalsH = totalsRows.length * rowH + 1;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7.5);
  const words = doc.splitTextToSize(
    `Rupees: (${input.amountWords} Only)`,
    contentW - totalsW - 6,
  );
  const note =
    "Note:- All manufacturer's Names, Numbers, Symbols and Descriptions are used for reference only. Document invalid without authorized signature and stamp.";
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.5);
  const noteLines = doc.splitTextToSize(note, contentW - 46);
  doc.setFontSize(7.5);
  const remarkLines = input.remarks
    ? doc.splitTextToSize(`Remarks: ${input.remarks}`, contentW - 46)
    : [];
  // Signature sits to the right of the notes, so reserve only the taller of those two.
  const notesH =
    3.4 + remarkLines.length * 3.2 + noteLines.length * 3.0;
  const footerGap = input.includeBalance ? 1.8 : 2.5;
  const footerBlockH =
    Math.max(totalsH, words.length * 3.2) + footerGap + Math.max(notesH, 9);

  if (y + footerBlockH > pageH - marginB + 1.5) {
    doc.addPage();
    y = drawHeader({ continuation: true }) + 3;
  }

  doc.setFont("helvetica", "bold");
  doc.setFontSize(7.5);
  doc.text(words, marginL, y + 3.2);

  const totalsX = rightX - totalsW;
  doc.setLineWidth(0.2);
  doc.rect(totalsX, y, totalsW, totalsH);
  totalsRows.forEach(([label, value], idx) => {
    const rowY = y + idx * rowH;
    if (idx > 0) {
      doc.line(totalsX, rowY, totalsX + totalsW, rowY);
    }
    doc.setFont("helvetica", idx === totalsRows.length - 1 ? "bold" : "normal");
    doc.setFontSize(7);
    doc.text(label, totalsX + 1.6, rowY + 3.3);
    doc.text(value, totalsX + totalsW - 1.6, rowY + 3.3, { align: "right" });
  });
  doc.line(totalsX + totalsLabelW, y, totalsX + totalsLabelW, y + totalsH);

  y += Math.max(totalsH, words.length * 3.2) + footerGap;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.text(`Delivered to : ${input.deliveredTo || "-"}`, marginL, y);
  y += 3.6;
  if (remarkLines.length) {
    doc.text(remarkLines, marginL, y);
    y += remarkLines.length * 3.2;
  }
  doc.setFontSize(6.5);
  doc.text(noteLines, marginL, y);

  const sigW = 40;
  const sigX = rightX - sigW;
  const sigY = Math.min(
    Math.max(y + 6, pageH - marginB - 8),
    pageH - marginB - 5,
  );
  doc.setLineWidth(0.2);
  doc.line(sigX, sigY, sigX + sigW, sigY);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.5);
  doc.text("(Authorised Signature)", sigX + sigW / 2, sigY + 3.2, {
    align: "center",
  });

  const totalPages = doc.getNumberOfPages();
  for (let page = 1; page <= totalPages; page++) {
    doc.setPage(page);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.5);
    doc.setTextColor(0, 0, 0);
    doc.text(`Page ${page} of ${totalPages}`, rightX, pageH - marginB + 3.5, {
      align: "right",
    });
  }

  return doc;
};

export const printTransferOutPdf = async (input: TransferOutPdfInput) => {
  const doc = buildTransferOutPdf(input);
  if (!openPdfPrintDialog(doc)) {
    doc.save(`stock-out-${input.invoice.invoiceNo || "print"}.pdf`);
  }
};
