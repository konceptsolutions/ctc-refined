import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import {
  formatPdfDate,
  formatPdfMoney,
  openPdfPrintDialog,
} from "@/utils/pdfPrint";
import {
  formatPartIdentityFromDb,
  getUiMasterPartFromDb,
  getUiPartNoFromDb,
} from "@/lib/part-identity";
import { formatPurchasePrice } from "@/utils/purchasePriceRound";

export type TransferInPdfItem = {
  partNo?: string | null;
  masterPartNo?: string | null;
  description?: string | null;
  brand?: string | null;
  uom?: string | null;
  quantity?: number | null;
  purchasePrice?: number | null;
  amount?: number | null;
};

export type TransferInPdfInput = {
  title?: string;
  orderNumberLabel?: string;
  /** Label for party field (Branch / Supplier) */
  partyFieldLabel?: string;
  orderNo: string;
  store?: string | null;
  branch?: string | null;
  requestDate?: string | Date | null;
  invoiceNo?: string | null;
  invoiceDate?: string | Date | null;
  status?: string | null;
  remarks?: string | null;
  discount?: number | null;
  totalExpenses?: number | null;
  grandTotal?: number | null;
  createdBy?: string | null;
  receivedBy?: string | null;
  items: TransferInPdfItem[];
};

/** Stock In print party for the Karachi branch ledger. */
const KARACHI_BRANCH_PARTY = {
  name: "M/S. AHMAD & CO.,",
  addressLines: ["G-10, RUBY PLAZA,", "PREEDY STREET, KARACHI."],
  phone: "021-32711600/3",
};

function resolveStockInParty(branchName: string | null | undefined) {
  const raw = String(branchName || "").trim();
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
    phone: "",
  };
}

function formatStockInDate(value?: string | Date | null): string {
  if (!value) return "-";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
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

export const buildTransferInPdf = (input: TransferInPdfInput) => {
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
    (sum, item) => sum + (Number(item.quantity) || 0),
    0,
  );
  const itemsSubtotal = items.reduce(
    (sum, item) => sum + (Number(item.amount) || 0),
    0,
  );
  const discountAmount = Number(input.discount || 0);
  const expensesAmount = Number(input.totalExpenses || 0);
  const grandTotal = Number(
    input.grandTotal || itemsSubtotal - discountAmount + expensesAmount,
  );
  const party = resolveStockInParty(input.branch);
  const partyName = party.name;
  const orderDate = formatStockInDate(input.requestDate || input.invoiceDate);
  const createdBy = String(input.createdBy || "").trim() || "-";
  const receivedBy =
    String(input.receivedBy || input.store || "").trim() || "-";

  const drawHeader = (opts?: { continuation?: boolean }) => {
    doc.setTextColor(0, 0, 0);
    doc.setDrawColor(0, 0, 0);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.text("STOCK IN", marginL + contentW / 2, marginT + 1, {
      align: "center",
    });

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7);
    doc.text(String(input.orderNo || ""), rightX, marginT + 1, {
      align: "right",
    });

    const metaTop = marginT + 5;
    doc.setLineWidth(0.25);
    doc.line(marginL, metaTop, rightX, metaTop);

    if (opts?.continuation) {
      doc.setFont("helvetica", "bold");
      doc.setFontSize(8);
      doc.text(partyName, marginL, metaTop + 4);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(7);
      doc.text(`Date: ${orderDate}`, rightX, metaTop + 4, { align: "right" });
      return metaTop + 7;
    }

    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.text(partyName, marginL, metaTop + 4);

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

    doc.text(`Date : ${orderDate}`, rightX, metaTop + 4, { align: "right" });
    doc.text("Term : CREDIT", rightX, metaTop + 7.2, { align: "right" });
    doc.text(`User : ${createdBy}`, rightX, metaTop + 10.4, { align: "right" });
    doc.setFont("helvetica", "bold");
    doc.text("ORIGINAL", rightX, metaTop + 13.6, { align: "right" });
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    if (party.addressLines.length) {
      doc.text(`From : ${partyName}`, rightX, metaTop + 16.8, {
        align: "right",
      });
      doc.text(`No. ${String(input.orderNo || "-")}`, rightX, metaTop + 20, {
        align: "right",
      });
      return Math.max(leftY + 2.2, metaTop + 22.2);
    }

    doc.text(`From : ${partyName}`, marginL, leftY);
    leftY += 3.3;
    doc.text(`No. ${String(input.orderNo || "-")}`, marginL, leftY);

    return Math.max(leftY + 3.2, metaTop + 16.8);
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
      String(Number(item.quantity) || 0),
      formatPdfMoney(Number(item.purchasePrice || 0)),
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
    ["Disc. B.T", formatPdfMoney(discountAmount)],
  ];
  if (expensesAmount > 0) {
    totalsRows.push(["Expenses", formatPdfMoney(expensesAmount)]);
  }
  totalsRows.push(["Amount", formatPdfMoney(grandTotal)]);
  totalsRows.push(["Total Payable", formatPdfMoney(grandTotal)]);

  const totalsW = 52;
  const totalsLabelW = 24;
  const rowH = 4.6;
  const totalsH = totalsRows.length * rowH + 1;
  const amountWords = numberToWords(grandTotal);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7.5);
  const words = doc.splitTextToSize(
    `Rupees: (${amountWords} Only)`,
    contentW - totalsW - 6,
  );
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  const remarkLines = input.remarks
    ? doc.splitTextToSize(`Remarks: ${input.remarks}`, contentW - 46)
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
  doc.text(`Received by : ${receivedBy}`, marginL, y);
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

/** Local Purchase Order keeps the existing A4 portrait print. */
export const printLocalPurchaseOrderPdf = (
  input: TransferInPdfInput,
): boolean => {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const pageW = doc.internal.pageSize.getWidth();
  const margin = 12;
  const title = input.title || "Local Purchase Order";
  const orderNumberLabel = input.orderNumberLabel || "LPO No.";
  const partyFieldLabel = input.partyFieldLabel || "Supplier";
  const items = Array.isArray(input.items) ? input.items : [];

  const itemsSubtotal = items.reduce(
    (sum, item) => sum + (Number(item.amount) || 0),
    0,
  );

  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.text(title, pageW / 2, margin + 2, { align: "center" });

  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  const metaLeft = [
    `${orderNumberLabel}: ${input.orderNo || "-"}`,
    `Store: ${input.store || "-"}`,
    `${partyFieldLabel}: ${input.branch || "-"}`,
    `Request Date: ${formatPdfDate(input.requestDate)}`,
  ];
  const metaRight = [
    `Status: ${input.status || "-"}`,
    `Invoice No.: ${input.invoiceNo || "-"}`,
    `Invoice Date: ${formatPdfDate(input.invoiceDate)}`,
    `Remarks: ${input.remarks || "-"}`,
  ];

  metaLeft.forEach((line, idx) => {
    doc.text(line, margin, margin + 12 + idx * 5);
  });
  metaRight.forEach((line, idx) => {
    doc.text(line, pageW / 2 + 4, margin + 12 + idx * 5);
  });

  const tableStartY = margin + 36;

  autoTable(doc, {
    startY: tableStartY,
    head: [
      [
        "#",
        "Part No | Master Part",
        "Description",
        "Brand",
        "UoM",
        "Qty",
        "Purchase Price",
        "Amount",
      ],
    ],
    body: items.map((item, index) => [
      String(index + 1),
      formatPartIdentityFromDb({
        partNo: item.partNo,
        masterPartNo: item.masterPartNo,
      }),
      String(item.description || "-"),
      String(item.brand || "-"),
      String(item.uom || "-"),
      String(Number(item.quantity) || 0),
      formatPurchasePrice(Number(item.purchasePrice) || 0),
      formatPdfMoney(Number(item.amount) || 0),
    ]),
    styles: {
      fontSize: 8,
      cellPadding: 2,
      overflow: "linebreak",
      valign: "middle",
    },
    headStyles: {
      fillColor: [243, 244, 246],
      textColor: [33, 37, 41],
      fontStyle: "bold",
      fontSize: 8,
    },
    columnStyles: {
      0: { cellWidth: 10, halign: "center" },
      1: { cellWidth: 36 },
      2: { cellWidth: 42 },
      3: { cellWidth: 16 },
      4: { cellWidth: 12, halign: "center" },
      5: { cellWidth: 14, halign: "right" },
      6: { cellWidth: 24, halign: "right" },
      7: { cellWidth: 22, halign: "right" },
    },
    margin: { left: margin, right: margin },
  });

  const finalY =
    (doc as jsPDF & { lastAutoTable?: { finalY: number } }).lastAutoTable
      ?.finalY ?? tableStartY;
  let y = finalY + 8;
  const rightX = pageW - margin;

  doc.setFontSize(9);
  doc.setFont("helvetica", "normal");
  doc.text(`Items subtotal: Rs ${formatPdfMoney(itemsSubtotal)}`, rightX, y, {
    align: "right",
  });
  y += 5;

  if (Number(input.discount || 0) > 0) {
    doc.text(
      `Discount: Rs ${formatPdfMoney(Number(input.discount || 0))}`,
      rightX,
      y,
      { align: "right" },
    );
    y += 5;
  }

  if (Number(input.totalExpenses || 0) > 0) {
    doc.text(
      `Expenses: Rs ${formatPdfMoney(Number(input.totalExpenses || 0))}`,
      rightX,
      y,
      { align: "right" },
    );
    y += 5;
  }

  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.text(
    `Grand total: Rs ${formatPdfMoney(Number(input.grandTotal || 0))}`,
    rightX,
    y + 2,
    { align: "right" },
  );

  return openPdfPrintDialog(doc);
};

export const printTransferInPdf = (input: TransferInPdfInput): boolean => {
  const doc = buildTransferInPdf(input);
  if (!openPdfPrintDialog(doc)) {
    doc.save(`stock-in-${input.orderNo || "print"}.pdf`);
    return true;
  }
  return true;
};
