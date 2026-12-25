import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { formatPdfMoney, openPdfPrintDialog } from "@/utils/pdfPrint";
import {
  getUiMasterPartFromDb,
  getUiPartNoFromDb,
} from "@/lib/part-identity";

export type PurchaseReturnPdfItem = {
  partNo?: string | null;
  masterPartNo?: string | null;
  description?: string | null;
  brand?: string | null;
  uom?: string | null;
  returnQuantity?: number | null;
  price?: number | null;
  amount?: number | null;
};

export type PurchaseReturnPdfInput = {
  returnNo: string;
  lpoNo?: string | null;
  returnDate?: string | Date | null;
  supplierName?: string | null;
  supplierAddress?: string | null;
  supplierCity?: string | null;
  supplierPhone?: string | null;
  term?: string | null;
  createdBy?: string | null;
  reason?: string | null;
  totalAmount?: number | null;
  deduction?: number | null;
  netAmount?: number | null;
  items: PurchaseReturnPdfItem[];
};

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

function formatReturnDate(value?: string | Date | null): string {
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

function formatLpoNo(value?: string | null): string {
  const raw = String(value || "").trim();
  if (!raw) return "-";
  return raw.replace(/^DPO-\d{4}-/i, "") || raw;
}

function supplierAddressLines(input: PurchaseReturnPdfInput): string[] {
  const lines = String(input.supplierAddress || "")
    .split(/\r?\n|,/)
    .map((line) => line.trim())
    .filter(Boolean);
  const city = String(input.supplierCity || "").trim();
  if (city && !lines.some((line) => line.toLowerCase().includes(city.toLowerCase()))) {
    lines.push(city);
  }
  return lines.slice(0, 3);
}

function numberToWords(num: number): string {
  const ones = [
    "",
    "One",
    "Two",
    "Three",
    "Four",
    "Five",
    "Six",
    "Seven",
    "Eight",
    "Nine",
    "Ten",
    "Eleven",
    "Twelve",
    "Thirteen",
    "Fourteen",
    "Fifteen",
    "Sixteen",
    "Seventeen",
    "Eighteen",
    "Nineteen",
  ];
  const tens = [
    "",
    "",
    "Twenty",
    "Thirty",
    "Forty",
    "Fifty",
    "Sixty",
    "Seventy",
    "Eighty",
    "Ninety",
  ];
  if (!Number.isFinite(num) || num <= 0) return "Zero";

  const convertLessThanThousand = (n: number): string => {
    if (n === 0) return "";
    if (n < 20) return ones[n];
    if (n < 100) {
      return (
        tens[Math.floor(n / 10)] + (n % 10 !== 0 ? ` ${ones[n % 10]}` : "")
      );
    }
    return (
      `${ones[Math.floor(n / 100)]} Hundred` +
      (n % 100 !== 0 ? ` ${convertLessThanThousand(n % 100)}` : "")
    );
  };

  const whole = Math.floor(num);
  if (whole >= 10000000) {
    const crore = Math.floor(whole / 10000000);
    const rem = whole % 10000000;
    return (
      `${convertLessThanThousand(crore)} Crore` +
      (rem > 0 ? ` ${numberToWords(rem)}` : "")
    );
  }
  if (whole >= 100000) {
    const lakh = Math.floor(whole / 100000);
    const rem = whole % 100000;
    return (
      `${convertLessThanThousand(lakh)} Lakh` +
      (rem > 0 ? ` ${numberToWords(rem)}` : "")
    );
  }
  if (whole >= 1000) {
    const thousand = Math.floor(whole / 1000);
    const rem = whole % 1000;
    return (
      `${convertLessThanThousand(thousand)} Thousand` +
      (rem > 0 ? ` ${convertLessThanThousand(rem)}` : "")
    );
  }
  return convertLessThanThousand(whole);
}

export const buildPurchaseReturnPdf = (input: PurchaseReturnPdfInput) => {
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

  const items = Array.isArray(input.items) ? input.items : [];
  const totalQty = items.reduce(
    (sum, item) => sum + (Number(item.returnQuantity) || 0),
    0,
  );
  const itemsSubtotal = items.reduce(
    (sum, item) => sum + (Number(item.amount) || 0),
    0,
  );
  const deduction = Number(input.deduction || 0);
  const grandTotal = Number(
    input.netAmount || input.totalAmount || itemsSubtotal - deduction,
  );
  const supplierName = String(input.supplierName || "").trim() || "Supplier";
  const addressLines = supplierAddressLines(input);
  const phone = String(input.supplierPhone || "").trim();
  const returnDate = formatReturnDate(input.returnDate);
  const termText = formatTerm(input.term);
  const createdBy = String(input.createdBy || "").trim() || "-";
  const lpoNo = formatLpoNo(input.lpoNo);

  const drawHeader = (opts?: { continuation?: boolean }) => {
    doc.setTextColor(0, 0, 0);
    doc.setDrawColor(0, 0, 0);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.text("PURCHASE RETURN", marginL + contentW / 2, marginT + 1, {
      align: "center",
    });

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7);
    doc.text(String(input.returnNo || ""), rightX, marginT + 1, {
      align: "right",
    });

    const metaTop = marginT + 5;
    doc.setLineWidth(0.25);
    doc.line(marginL, metaTop, rightX, metaTop);

    if (opts?.continuation) {
      doc.setFont("helvetica", "bold");
      doc.setFontSize(8);
      doc.text(supplierName, marginL, metaTop + 4);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(7);
      doc.text(`Date: ${returnDate}`, rightX, metaTop + 4, { align: "right" });
      return metaTop + 7;
    }

    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.text(supplierName, marginL, metaTop + 4);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    let leftY = metaTop + 8;
    for (const line of addressLines) {
      doc.text(line, marginL, leftY);
      leftY += 3.1;
    }
    if (phone) {
      doc.text(addressLines.length ? `Ph.  ${phone}` : phone, marginL, leftY);
      leftY += 3.1;
    }

    doc.text(`Date : ${returnDate}`, rightX, metaTop + 4, { align: "right" });
    doc.text(`Term : ${termText}`, rightX, metaTop + 7.2, { align: "right" });
    doc.text(`User : ${createdBy}`, rightX, metaTop + 10.4, { align: "right" });
    doc.setFont("helvetica", "bold");
    doc.text("ORIGINAL", rightX, metaTop + 13.6, { align: "right" });
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.text(`LPO : ${lpoNo}`, rightX, metaTop + 16.8, { align: "right" });
    doc.text(`No. ${String(input.returnNo || "-")}`, rightX, metaTop + 20, {
      align: "right",
    });

    return Math.max(leftY + 2.2, metaTop + 22.2);
  };

  const startY = drawHeader();
  const headers = [
    "Sr.#",
    "Part No.",
    "Alt Part No.",
    "Description",
    "Brand",
    "Uom",
    "Qty",
    "Price",
    "Amount",
  ];
  const aligns: Array<"left" | "center" | "right"> = [
    "center",
    "left",
    "left",
    "left",
    "left",
    "center",
    "center",
    "right",
    "right",
  ];
  const widths = [10, 24, 24, 46, 16, 12, 12, 18, 22];
  const totalWidth = widths.reduce((sum, width) => sum + width, 0);
  const scale = contentW / totalWidth;

  const body = items.map((item, idx) => {
    const uiPartNo =
      getUiPartNoFromDb(item) || getUiMasterPartFromDb(item) || "";
    const uiAltPart = getUiMasterPartFromDb(item) || uiPartNo;
    return [
      String(idx + 1),
      uiPartNo,
      uiAltPart,
      String(item.description || ""),
      String(item.brand || ""),
      String(item.uom || "NOS").toUpperCase(),
      String(Number(item.returnQuantity) || 0),
      formatPdfMoney(Number(item.price || 0)),
      formatPdfMoney(Number(item.amount || 0)),
    ];
  });

  autoTable(doc, {
    ...PLAIN_TABLE,
    startY,
    margin: {
      left: marginL,
      right: marginR,
      top: marginT + 14,
      bottom: marginB,
    },
    head: [headers],
    body: body.length
      ? body
      : [headers.map((_, idx) => (idx === 0 ? "No items" : ""))],
    showHead: "everyPage",
    columnStyles: Object.fromEntries(
      widths.map((width, idx) => [
        idx,
        { cellWidth: width * scale, halign: aligns[idx] },
      ]),
    ),
    didDrawPage: (data) => {
      if (data.pageNumber > 1) drawHeader({ continuation: true });
    },
    didParseCell: (data: any) => {
      data.cell.styles.fillColor = [255, 255, 255];
      data.cell.styles.textColor = [0, 0, 0];
      if (data.section === "head") {
        data.cell.styles.halign = aligns[data.column.index] || "left";
        data.cell.styles.fontStyle = "bold";
      }
    },
  });

  let y =
    ((doc as jsPDF & { lastAutoTable?: { finalY: number } }).lastAutoTable
      ?.finalY || startY) + 2;

  const totalsRows: Array<[string, string]> = [
    ["Total", String(totalQty)],
    ["Disc. B.T", formatPdfMoney(deduction)],
    ["Amount", formatPdfMoney(grandTotal)],
    ["Total Payable", formatPdfMoney(grandTotal)],
  ];
  const totalsW = 52;
  const totalsLabelW = 24;
  const rowH = 4.6;
  const totalsH = totalsRows.length * rowH + 1;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7.5);
  const words = doc.splitTextToSize(
    `Rupees: (${numberToWords(grandTotal)} Only)`,
    contentW - totalsW - 6,
  );
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  const remarkLines = input.reason
    ? doc.splitTextToSize(`Reason: ${input.reason}`, contentW - 46)
    : [];
  const notesH = 3.6 + remarkLines.length * 3.2;
  const footerGap = 2.5;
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
  doc.text(`Returned to : ${supplierName}`, marginL, y);
  y += 3.6;
  if (remarkLines.length) {
    doc.text(remarkLines, marginL, y);
    y += remarkLines.length * 3.2;
  }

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

export const printPurchaseReturnPdf = (
  input: PurchaseReturnPdfInput,
): boolean => {
  const doc = buildPurchaseReturnPdf(input);
  if (!openPdfPrintDialog(doc)) {
    doc.save(`purchase-return-${input.returnNo || "print"}.pdf`);
  }
  return true;
};
