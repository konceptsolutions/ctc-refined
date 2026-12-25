import { jsPDF } from "jspdf";
import { openPdfPrintDialog, formatPdfMoney } from "@/utils/pdfPrint";
import { formatUiDate } from "@/utils/dateUtils";

export type VoucherLetterheadParty = {
  name: string;
  addressLines?: string[];
  amount: number;
  description?: string;
};

export type VoucherLetterheadBank = {
  name: string;
  description?: string | null;
  isBank: boolean;
};

export type VoucherLetterheadPdfInput = {
  type: "payment" | "receipt";
  voucherNumber: string;
  date: string;
  chequeNumber?: string | null;
  chequeDate?: string | null;
  narration?: string | null;
  printedBy?: string;
  createdBy?: string | null;
  amount: number;
  parties: VoucherLetterheadParty[];
  bank: VoucherLetterheadBank;
};

/** Known Crystal bank ledgers as printed on the old FORM-CF-05 slips. */
const BANK_PRINT_META: Record<
  string,
  { drawnOn?: string; bank?: string; accountNo?: string }
> = {
  NABUBL: {
    drawnOn: "NAVYD AKHTAR BHATTI (NABUBL)",
    bank: "UNITED BANK LTD., TARNOL BRANCH, ISLAMABAD",
    accountNo: "PK44UNIL0109000311755475",
  },
  "JAB-HMB": {
    drawnOn: "JAWEED AKHTAR BHATTI (JABHMB)",
    bank: "HABIB METROPOLITAN BANK, TARNOL BRANCH, ISLAMABAD",
  },
  JABHMB: {
    drawnOn: "JAWEED AKHTAR BHATTI (JABHMB)",
    bank: "HABIB METROPOLITAN BANK, TARNOL BRANCH, ISLAMABAD",
  },
};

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
      return tens[Math.floor(n / 10)] + (n % 10 !== 0 ? ` ${ones[n % 10]}` : "");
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

function amountInWords(amount: number): string {
  const whole = Math.floor(Math.abs(amount) || 0);
  const paisa = Math.round((Math.abs(amount) - whole) * 100);
  const rupees = `${numberToWords(whole)}`;
  if (paisa > 0) {
    return `${rupees} and ${numberToWords(paisa)} Paisa Only`;
  }
  return `${rupees} Only`;
}

function normalizeBankKey(name: string): string {
  return String(name || "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");
}

function resolveBankPrint(bank: VoucherLetterheadBank) {
  const key = normalizeBankKey(bank.name);
  const meta =
    BANK_PRINT_META[key] ||
    BANK_PRINT_META[String(bank.name || "").trim().toUpperCase()] ||
    null;
  const desc = String(bank.description || "").trim();
  const ibanFromDesc = /^PK[0-9A-Z]{10,}$/i.test(desc.replace(/\s+/g, ""))
    ? desc.replace(/\s+/g, "")
    : "";
  return {
    drawnOn: meta?.drawnOn || bank.name || "—",
    bankLine:
      meta?.bank ||
      (desc && desc.toUpperCase() !== String(bank.name || "").toUpperCase() && !ibanFromDesc
        ? desc
        : ""),
    accountNo: meta?.accountNo || ibanFromDesc,
  };
}

function voucherTitle(input: VoucherLetterheadPdfInput): string {
  const cheque = Boolean(String(input.chequeNumber || "").trim());
  if (input.type === "payment") {
    if (cheque) return "CHEQUE PAYMENT";
    if (input.bank.isBank) return "BANK PAYMENT";
    return "CASH PAYMENT";
  }
  if (cheque) return "CHEQUE RECEIPT";
  if (input.bank.isBank) return "ONLINE BANK RECEIPT";
  return "CASH RECEIPT";
}

function primaryPartyName(parties: VoucherLetterheadParty[]): string {
  if (!parties.length) return "—";
  if (parties.length === 1) return parties[0].name;
  return parties.map((p) => p.name).join(", ");
}

/**
 * Letterhead voucher slip on the same Crystal A5 landscape sheet as the GST invoice:
 * left brand-logo strip, top company header, bottom Urdu footer.
 */
export const printVoucherLetterheadPdf = (input: VoucherLetterheadPdfInput) => {
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a5" });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();

  // Same letterhead measurements as GST sales invoice.
  const marginL = 36;
  const marginR = 14;
  const marginT = 30;
  const marginB = 16;
  const contentW = pageW - marginL - marginR;
  const rightX = pageW - marginR;
  const dateText = formatUiDate(input.date) || input.date || "—";
  const chequeDateText =
    formatUiDate(input.chequeDate || "") || dateText;
  const title = voucherTitle(input);
  const bankPrint = resolveBankPrint(input.bank);
  const words = amountInWords(input.amount);
  const amountText = formatPdfMoney(input.amount, 2);
  const parties = input.parties.length
    ? input.parties
    : [{ name: input.narration || "—", amount: input.amount }];

  const drawFormBox = (y: number) => {
    const boxW = 42;
    const boxH = 20;
    const boxX = rightX - boxW;
    doc.setDrawColor(0, 0, 0);
    doc.setLineWidth(0.25);
    doc.rect(boxX, y, boxW, boxH);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    doc.text("FORM-CF-05", boxX + boxW / 2, y + 4, { align: "center" });
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    const fitBoxValue = (value: string) => {
      let text = value;
      const maxW = boxW - 14;
      while (text.length > 1 && doc.getTextWidth(text) > maxW) {
        text = text.slice(0, -1);
      }
      return text;
    };
    const rows: Array<[string, string]> = [
      ["No.", String(input.voucherNumber || "—")],
      ["Date", dateText],
      ["User", fitBoxValue(String(input.createdBy || "—"))],
    ];
    rows.forEach((row, idx) => {
      const ry = y + 8 + idx * 3.8;
      doc.text(row[0], boxX + 1.6, ry);
      doc.text(row[1], boxX + boxW - 1.6, ry, { align: "right" });
    });
    return boxH;
  };

  const drawTitle = (y: number) => {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(13);
    const titleX = marginL + (contentW - 44) / 2;
    doc.text(title, titleX, y + 7, { align: "center" });
    const titleW = doc.getTextWidth(title);
    doc.setLineWidth(0.35);
    doc.line(titleX - titleW / 2, y + 8.3, titleX + titleW / 2, y + 8.3);
  };

  let y = marginT;
  drawTitle(y);
  drawFormBox(y);
  y += 24;

  const writeLines = (
    text: string,
    opts?: { bold?: boolean; size?: number; gap?: number },
  ) => {
    const size = opts?.size ?? 10;
    const gap = opts?.gap ?? 4.6;
    doc.setFont("helvetica", opts?.bold ? "bold" : "normal");
    doc.setFontSize(size);
    const lines = doc.splitTextToSize(text, contentW);
    for (const line of lines) {
      if (y + gap > pageH - marginB - 14) {
        doc.addPage();
        y = marginT;
        drawTitle(y);
        drawFormBox(y);
        y += 24;
      }
      doc.text(line, marginL, y);
      y += gap;
    }
  };

  const party = parties[0];
  const partyName = primaryPartyName(parties);

  if (input.type === "payment") {
    writeLines(`Paid an amount of  Rupees ${words}`);
    y += 1.5;
    writeLines(`To  Ms. ${partyName}`);
    if (parties.length === 1 && party?.addressLines?.length) {
      for (const line of party.addressLines) writeLines(line, { size: 9, gap: 4.2 });
    }
    if (parties.length > 1) {
      y += 0.8;
      for (const row of parties) {
        writeLines(
          `${row.name}    Rs. ${formatPdfMoney(row.amount, 2)}`,
          { size: 9, gap: 4.2 },
        );
      }
    }
    y += 2;
    if (input.bank.isBank || input.chequeNumber) {
      writeLines(`Drawn On     ${bankPrint.drawnOn}`, { bold: true });
      if (bankPrint.bankLine) writeLines(`Bank     ${bankPrint.bankLine}`);
      if (bankPrint.accountNo) writeLines(`Account No.  ${bankPrint.accountNo}`);
    } else {
      writeLines(`Paid From     ${input.bank.name || "Cash"}`, { bold: true });
    }
    y += 1.5;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.text(`Rs.  ${amountText}`, marginL, y);
    if (input.chequeNumber || input.bank.isBank) {
      doc.setFont("helvetica", "normal");
      doc.setFontSize(10);
      doc.text(`Dated :  ${chequeDateText}`, rightX, y, { align: "right" });
    }
    y += 6.5;
    if (input.chequeNumber) {
      writeLines(`Cheque # :     ${input.chequeNumber}`, { bold: true });
    }
  } else {
    writeLines("Received with thanks on behalf of");
    writeLines(`Ms. ${partyName}.`, { bold: true });
    const addressLines =
      parties.length === 1 ? party?.addressLines || [] : [];
    for (const line of addressLines) {
      writeLines(line.endsWith(",") || line.endsWith(".") ? line : `${line},`, {
        size: 10,
        gap: 4.2,
      });
    }
    if (parties.length > 1) {
      y += 0.8;
      for (const row of parties) {
        writeLines(
          `${row.name}    Rs. ${formatPdfMoney(row.amount, 2)}`,
          { size: 9, gap: 4.2 },
        );
      }
    }
    y += 1.8;
    writeLines(`a sum of  Rupees ${words}`);
    if (input.chequeNumber) {
      writeLines(
        `through cheque no. ${input.chequeNumber} dated ${chequeDateText}`,
      );
      if (input.bank.isBank) {
        writeLines(`deposited in  ${bankPrint.drawnOn}`);
        if (bankPrint.bankLine) writeLines(`Branch  ${bankPrint.bankLine}`);
      }
    } else if (input.bank.isBank) {
      if (bankPrint.accountNo) {
        writeLines(
          `through online transfer in our account no. ${bankPrint.accountNo}`,
        );
      } else {
        writeLines("through online transfer in our bank account");
      }
      writeLines(`Bill# of ac  ${bankPrint.drawnOn}`);
      if (bankPrint.bankLine) writeLines(`Branch  ${bankPrint.bankLine}`);
    } else {
      writeLines(`in cash  (${input.bank.name || "Cash"})`);
    }
    y += 2;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.text(`Rs.  ${amountText}`, marginL, y);
    y += 6.5;
  }

  const narration = String(input.narration || "").trim();
  if (
    narration &&
    !partyName.toLowerCase().includes(narration.toLowerCase()) &&
    narration.toLowerCase() !== partyName.toLowerCase()
  ) {
    y += 0.8;
    writeLines(narration, { size: 9, gap: 4.2 });
  }

  const sigY = Math.min(
    Math.max(y + 10, pageH - marginB - 12),
    pageH - marginB - 8,
  );
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.25);
  if (input.type === "payment") {
    doc.line(marginL, sigY, marginL + 42, sigY);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.text("Receiver's signature", marginL, sigY + 4.5);
  } else {
    const sigW = 42;
    const sigX = marginL + contentW / 2 - sigW / 2;
    doc.line(sigX, sigY, sigX + sigW, sigY);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.text("( Signature )", sigX + sigW / 2, sigY + 4.5, { align: "center" });
  }

  if (!openPdfPrintDialog(doc)) {
    doc.save(
      `${input.type === "payment" ? "payment" : "receipt"}-${input.voucherNumber || "voucher"}-letterhead.pdf`,
    );
  }
};
