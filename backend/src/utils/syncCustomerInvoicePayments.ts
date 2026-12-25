import prisma from "../config/database.js";
import { isClearedForBalance } from "./voucherClearance.js";

const round2 = (value: number) => Math.round((Number(value) || 0) * 100) / 100;

function paymentStatusFor(paid: number, grandTotal: number): "paid" | "partial" | "unpaid" {
  if (paid + 0.009 >= grandTotal && grandTotal > 0) return "paid";
  if (paid > 0.009) return "partial";
  return "unpaid";
}

function receivableStatusFor(paid: number, amount: number): "paid" | "partial" | "pending" {
  if (paid + 0.009 >= amount && amount > 0) return "paid";
  if (paid > 0.009) return "partial";
  return "pending";
}

/** Customer ids linked to voucher lines (chart account → customer). */
export async function customerIdsFromAccountIds(
  accountIds: Array<string | null | undefined>,
): Promise<string[]> {
  const ids = Array.from(
    new Set(accountIds.map((id) => String(id || "").trim()).filter(Boolean)),
  );
  if (!ids.length) return [];
  const accounts = await prisma.account.findMany({
    where: { id: { in: ids }, customerId: { not: null } },
    select: { customerId: true },
  });
  return Array.from(
    new Set(
      accounts
        .map((row) => String(row.customerId || "").trim())
        .filter(Boolean),
    ),
  );
}

async function salePaidForInvoice(invoice: {
  id: string;
  salePaidAmount?: number;
  cashAmount: number;
  bankAmount: number;
  paidAmount: number;
  grandTotal: number;
  paymentStatus: string;
}): Promise<number> {
  const stored = round2((invoice as any).salePaidAmount);
  if (stored > 0.009) return stored;

  const split = round2(invoice.cashAmount) + round2(invoice.bankAmount);
  if (split > 0.009) return split;

  const systemRv = await prisma.voucher.findFirst({
    where: {
      type: "receipt",
      salesInvoiceId: invoice.id,
      status: "posted",
    },
    select: { totalCredit: true },
  });
  const sysPaid = round2(systemRv?.totalCredit || 0);
  if (sysPaid > 0.009) return sysPaid;

  // Credit invoices paid later by receipt vouchers keep salePaidAmount at 0.
  // Do not treat the current paidAmount as a sale-time receipt.
  return 0;
}

/**
 * Recompute paid / partial / unpaid on a customer's invoices from:
 * 1) invoice-time receipts (salePaidAmount)
 * 2) posted, cleared manual receipt vouchers that credit the customer account
 * System invoice RVs are excluded so sale-time receipts are not counted twice.
 */
export async function syncCustomerInvoicePayments(
  customerIds: string[],
): Promise<void> {
  const uniqueIds = Array.from(
    new Set(customerIds.map((id) => String(id || "").trim()).filter(Boolean)),
  );
  if (!uniqueIds.length) return;

  for (const customerId of uniqueIds) {
    const customerAccounts = await prisma.account.findMany({
      where: { customerId },
      select: { id: true },
    });
    const accountIds = customerAccounts.map((row) => row.id);
    if (!accountIds.length) continue;

    const invoices = await prisma.salesInvoice.findMany({
      where: {
        customerId,
        status: { not: "cancelled" },
      },
      include: { Receivable: true },
      orderBy: [{ invoiceDate: "asc" }, { invoiceNo: "asc" }],
    });
    if (!invoices.length) continue;

    const receiptVouchers = await prisma.voucher.findMany({
      where: {
        type: "receipt",
        status: "posted",
        isSystemGenerated: { not: true },
        salesInvoiceId: null,
        OR: [{ isCleared: null }, { isCleared: 1 }],
        VoucherEntry: { some: { accountId: { in: accountIds } } },
      },
      include: {
        VoucherEntry: {
          where: { accountId: { in: accountIds } },
          select: { credit: true, debit: true },
        },
      },
      orderBy: [{ date: "asc" }, { voucherNumber: "asc" }],
    });

    let receiptPool = 0;
    for (const voucher of receiptVouchers) {
      if (!isClearedForBalance(voucher.isCleared)) continue;
      const netCredit = voucher.VoucherEntry.reduce(
        (sum, entry) => sum + round2(entry.credit) - round2(entry.debit),
        0,
      );
      if (netCredit > 0.009) receiptPool = round2(receiptPool + netCredit);
    }

    for (const invoice of invoices) {
      const grandTotal = round2(invoice.grandTotal);
      let salePaid = await salePaidForInvoice(invoice);
      if (salePaid > 0.009 && round2((invoice as any).salePaidAmount) <= 0.009) {
        await prisma.salesInvoice.update({
          where: { id: invoice.id },
          data: { salePaidAmount: salePaid } as any,
        });
      }
      salePaid = Math.min(grandTotal, Math.max(0, salePaid));
      const remainingDue = Math.max(0, round2(grandTotal - salePaid));
      const allocated = Math.min(remainingDue, receiptPool);
      receiptPool = round2(receiptPool - allocated);
      const paidAmount = Math.min(grandTotal, round2(salePaid + allocated));
      const paymentStatus = paymentStatusFor(paidAmount, grandTotal);

      if (
        Math.abs(round2(invoice.paidAmount) - paidAmount) > 0.009 ||
        String(invoice.paymentStatus || "").toLowerCase() !== paymentStatus
      ) {
        await prisma.salesInvoice.update({
          where: { id: invoice.id },
          data: { paidAmount, paymentStatus },
        });
      }

      if (invoice.Receivable) {
        const recAmount = round2(invoice.Receivable.amount || grandTotal);
        const recPaid = Math.min(recAmount, paidAmount);
        const dueAmount = Math.max(0, round2(recAmount - recPaid));
        await prisma.receivable.update({
          where: { invoiceId: invoice.id },
          data: {
            paidAmount: recPaid,
            dueAmount,
            status: receivableStatusFor(recPaid, recAmount),
          },
        });
      }
    }
  }
}

export async function syncInvoicePaymentsForReceiptVoucher(voucher: {
  type?: string | null;
  VoucherEntry?: Array<{ accountId?: string | null }>;
  entries?: Array<{ accountId?: string | null; account?: string | null }>;
}): Promise<void> {
  if (String(voucher.type || "").toLowerCase() !== "receipt") return;
  const lines = voucher.VoucherEntry || voucher.entries || [];
  const customerIds = await customerIdsFromAccountIds(
    lines.map((line) => line.accountId || (line as any).account),
  );
  await syncCustomerInvoicePayments(customerIds);
}
