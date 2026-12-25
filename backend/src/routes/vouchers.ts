import express, { Request, Response } from 'express';
import prisma from '../config/database.js';
import crypto from 'crypto';
import {
  isCashBankAccount,
  resolveCashBankModeFromAccount,
  resolveVoucherCashBankMode,
} from '../utils/cashBankMode.js';
import { isClearedForBalance } from '../utils/voucherClearance.js';
import {
  customerIdsFromAccountIds,
  syncCustomerInvoicePayments,
  syncInvoicePaymentsForReceiptVoucher,
} from '../utils/syncCustomerInvoicePayments.js';
import { lookupDocumentCreator } from '../utils/documentCreator.js';

const router = express.Router();

const VOUCHER_TYPE_PREFIX: Record<string, string> = {
  payment: "PV",
  receipt: "RV",
  journal: "JV",
  contra: "CV",
};

const RECEIPT_KIND_PREFIX: Record<string, string> = {
  cash: "RVC",
  bank: "RVB",
  cheque: "RVCH",
};

const VOUCHER_SEQUENCE_FLOORS: Record<string, number> = {
  payment: 2000,
  receipt: 1000,
  journal: 3000,
  contra: 100,
};

const RECEIPT_KIND_FLOORS: Record<string, number> = {
  cash: 1000,
  bank: 1000,
  cheque: 1000,
};

function parseVoucherLineAmount(value: unknown): number {
  if (value === undefined || value === null) return 0;
  const n = Number(String(value).replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : 0;
}

function voucherEntryDebit(entry: any): number {
  return parseVoucherLineAmount(
    entry?.debit ?? entry?.drAmount ?? entry?.drAmountLc,
  );
}

function voucherEntryCredit(entry: any): number {
  return parseVoucherLineAmount(
    entry?.credit ?? entry?.crAmount ?? entry?.crAmountLc,
  );
}

function parseVoucherSequence(
  voucherNumber: string,
  prefix: string,
): number | null {
  const match = String(voucherNumber)
    .trim()
    .match(new RegExp(`^${prefix}(\\d+)$`, "i"));
  if (!match) return null;
  const n = parseInt(match[1], 10);
  return Number.isFinite(n) ? n : null;
}

async function allocateNextReceiptVoucherNumber(
  kind: string,
): Promise<string> {
  const normalizedKind = String(kind).trim().toLowerCase();
  const prefix = RECEIPT_KIND_PREFIX[normalizedKind];
  if (!prefix) {
    throw new Error("Invalid receipt voucher kind");
  }

  const vouchers = await prisma.voucher.findMany({
    where: { type: "receipt" },
    select: { voucherNumber: true },
  });

  let maxSeq = 0;
  for (const voucher of vouchers) {
    const seq = parseVoucherSequence(voucher.voucherNumber, prefix);
    if (seq !== null && seq > maxSeq) {
      maxSeq = seq;
    }
  }

  const floor = RECEIPT_KIND_FLOORS[normalizedKind] ?? 1000;
  const nextSeq = Math.max(maxSeq + 1, floor + 1);
  return `${prefix}${String(nextSeq).padStart(4, "0")}`;
}

async function allocateNextVoucherNumber(type: string): Promise<string> {
  const normalized = String(type).trim().toLowerCase();
  const prefix = VOUCHER_TYPE_PREFIX[normalized];
  if (!prefix) {
    throw new Error("Invalid voucher type");
  }

  const vouchers = await prisma.voucher.findMany({
    where: { type: normalized },
    select: { voucherNumber: true },
  });

  let maxSeq = 0;
  for (const voucher of vouchers) {
    const seq = parseVoucherSequence(voucher.voucherNumber, prefix);
    if (seq !== null && seq > maxSeq) {
      maxSeq = seq;
    }
  }

  const floor = VOUCHER_SEQUENCE_FLOORS[normalized] ?? 0;
  const nextSeq = Math.max(maxSeq + 1, floor + 1);
  return `${prefix}${String(nextSeq).padStart(4, "0")}`;
}

function normalizeVoucherTypeFilter(typeParam: unknown): string | undefined {
  if (typeParam === undefined || typeParam === null) return undefined;
  const raw = String(typeParam).trim();
  if (!raw || raw.toLowerCase() === 'all') return undefined;

  // Compatibility mapping: frontend may send numeric voucher type ids.
  // DB stores voucher.type as strings ("payment" | "receipt" | "journal" | ...).
  const numericMap: Record<string, string> = {
    '1': 'payment',
    '2': 'receipt',
    '3': 'journal',
  };
  if (Object.prototype.hasOwnProperty.call(numericMap, raw)) {
    return numericMap[raw];
  }

  // String types (e.g. "payment", "receipt", "journal", "contra", ...)
  // Also accepts receipt subtypes: receipt-cash | receipt-bank | receipt-cheque
  return raw.toLowerCase();
}

/** Receipt subtype filters map to type=receipt + voucher number prefix. */
function applyReceiptKindTypeFilter(
  where: Record<string, unknown>,
  normalizedType: string | undefined,
): string | undefined {
  if (!normalizedType) return undefined;

  if (normalizedType === "receipt-cheque") {
    where.type = "receipt";
    where.voucherNumber = { startsWith: "RVCH", mode: "insensitive" };
    return normalizedType;
  }
  if (normalizedType === "receipt-bank") {
    where.type = "receipt";
    where.voucherNumber = { startsWith: "RVB", mode: "insensitive" };
    return normalizedType;
  }
  if (normalizedType === "receipt-cash") {
    where.type = "receipt";
    // RVC… (excluding RVCH…) plus legacy RV… (excluding RVB/RVCH/RVC handled below)
    where.AND = [
      ...(Array.isArray(where.AND) ? (where.AND as unknown[]) : []),
      {
        OR: [
          {
            AND: [
              { voucherNumber: { startsWith: "RVC", mode: "insensitive" } },
              { NOT: { voucherNumber: { startsWith: "RVCH", mode: "insensitive" } } },
            ],
          },
          {
            AND: [
              { voucherNumber: { startsWith: "RV", mode: "insensitive" } },
              { NOT: { voucherNumber: { startsWith: "RVB", mode: "insensitive" } } },
              { NOT: { voucherNumber: { startsWith: "RVC", mode: "insensitive" } } },
            ],
          },
        ],
      },
    ];
    return normalizedType;
  }

  if (
    normalizedType === "payment" ||
    normalizedType === "receipt" ||
    normalizedType === "journal" ||
    normalizedType === "contra"
  ) {
    where.type = normalizedType;
  }

  return undefined;
}

function isSentinel(value: unknown, sentinels: string[]): boolean {
  const raw = String(value ?? '').trim();
  return !raw || sentinels.includes(raw);
}

async function applyAccountFilters(
  where: Record<string, unknown>,
  query: Request['query'],
): Promise<void> {
  const accountId = isSentinel(query.account_id, ['_all', 'all'])
    ? undefined
    : String(query.account_id).trim();
  const subgroupId = isSentinel(query.subgroup_id, ['_all', 'all'])
    ? undefined
    : String(query.subgroup_id).trim();
  const mainGroupId = isSentinel(query.maingroup_id, ['_all', 'all'])
    ? undefined
    : String(query.maingroup_id).trim();
  const category = isSentinel(query.category, ['default', 'all'])
    ? undefined
    : String(query.category).trim().toLowerCase();

  const entryAccountWhere: Record<string, unknown> = {};

  if (subgroupId) {
    entryAccountWhere.subgroupId = subgroupId;
  }

  const subgroupFilter: Record<string, unknown> = {};
  if (mainGroupId) {
    subgroupFilter.mainGroupId = mainGroupId;
  }

  if (category === 'expense' || category === 'income') {
    const mainGroupTypes =
      category === 'expense'
        ? ['expense', 'Expense', 'EXPENSE', 'cost', 'Cost', 'COST']
        : ['Income', 'income', 'INCOME', 'Revenue', 'revenue', 'REVENUE'];
    subgroupFilter.MainGroup = {
      ...(typeof subgroupFilter.MainGroup === 'object' && subgroupFilter.MainGroup !== null
        ? subgroupFilter.MainGroup
        : {}),
      type: { in: mainGroupTypes },
    };
  }

  if (Object.keys(subgroupFilter).length > 0) {
    entryAccountWhere.Subgroup = subgroupFilter;
  }

  const entrySome: Record<string, unknown> = {};
  if (accountId) {
    const account = await prisma.account.findUnique({
      where: { id: accountId },
      select: { code: true },
    });
    const entryOr: Record<string, unknown>[] = [{ accountId }];
    if (account?.code) {
      entryOr.push({
        accountName: { contains: account.code, mode: 'insensitive' },
      });
    }
    entrySome.OR = entryOr;
    if (Object.keys(entryAccountWhere).length > 0) {
      entrySome.Account = entryAccountWhere;
    }

    const accountClause = {
      OR: [
        { VoucherEntry: { some: entrySome } },
        { cashBankAccount: accountId },
      ],
    };

    if (!Array.isArray(where.AND)) {
      where.AND = [];
    }
    (where.AND as Record<string, unknown>[]).push(accountClause);
    return;
  }

  if (Object.keys(entryAccountWhere).length > 0) {
    entrySome.Account = entryAccountWhere;
    if (!Array.isArray(where.AND)) {
      where.AND = [];
    }
    (where.AND as Record<string, unknown>[]).push({
      VoucherEntry: { some: entrySome },
    });
  }
}

function applyPostDatedFilter(
  where: Record<string, unknown>,
  isPostDated: unknown,
): void {
  const value = String(isPostDated ?? '').trim().toLowerCase();
  if (value !== 'yes' && value !== 'no') return;

  const dateFilter =
    typeof where.date === 'object' && where.date !== null
      ? { ...(where.date as Record<string, unknown>) }
      : {};

  if (value === 'yes') {
    const startOfTomorrow = new Date();
    startOfTomorrow.setHours(0, 0, 0, 0);
    startOfTomorrow.setDate(startOfTomorrow.getDate() + 1);
    dateFilter.gte = startOfTomorrow;
  } else {
    const endOfToday = new Date();
    endOfToday.setHours(23, 59, 59, 999);
    dateFilter.lte = endOfToday;
  }

  where.date = dateFilter;
}

// Get all vouchers
router.get('/', async (req: Request, res: Response) => {
  try {
    const {
      type,
      status,
      from_date,
      to_date,
      search,
      search_by,
      page = '1',
      limit = '100',
    } = req.query;
    const pageNum = parseInt(page as string);
    const limitNum = parseInt(limit as string);
    const skip = (pageNum - 1) * limitNum;

    const where: any = {};

    const normalizedType = normalizeVoucherTypeFilter(type);
    const receiptKindFilter = applyReceiptKindTypeFilter(where, normalizedType);

    if (status && status !== 'all') {
      where.status = status as string;
    }

    const isClearedParam = req.query.is_cleared;
    if (
      isClearedParam !== undefined &&
      isClearedParam !== null &&
      String(isClearedParam).trim() !== "" &&
      String(isClearedParam).trim().toLowerCase() !== "all"
    ) {
      const parsedCleared = parseInt(String(isClearedParam).trim(), 10);
      if (!Number.isNaN(parsedCleared)) {
        where.isCleared = parsedCleared;
      }
    }

    if (from_date || to_date) {
      where.date = {};
      if (from_date) {
        const fromDateObj = new Date(from_date as string);
        fromDateObj.setHours(0, 0, 0, 0);
        where.date.gte = fromDateObj;
      }
      if (to_date) {
        const toDateObj = new Date(to_date as string);
        toDateObj.setHours(23, 59, 59, 999);
        where.date.lte = toDateObj;
      }
    }

    if (search && String(search).trim()) {
      const searchTerm = (search as string).trim();
      const searchBy = (search_by as string) || 'voucher-no';
      const insensitiveContains = (field: string) => ({
        [field]: { contains: searchTerm, mode: 'insensitive' as const },
      });

      switch (searchBy) {
        case 'voucher-no':
          where.OR = [insensitiveContains('voucherNumber')];
          break;
        case 'voucher-name':
          where.OR = [insensitiveContains('narration')];
          break;
        case 'amount':
          // Filtered in memory after fetch (debit/credit on entries)
          break;
        default:
          where.OR = [
            insensitiveContains('voucherNumber'),
            insensitiveContains('narration'),
          ];
      }
    }

    applyPostDatedFilter(where, req.query.is_post_dated);
    await applyAccountFilters(where, req.query);

    const [vouchers, total] = await Promise.all([
      prisma.voucher.findMany({
        where,
        include: {
          VoucherEntry: {
            include: {
              Account: {
                select: {
                  id: true,
                  code: true,
                  name: true,
                  Subgroup: {
                    select: {
                      code: true,
                      name: true,
                      MainGroup: { select: { type: true } },
                    },
                  },
                },
              },
            },
          },
        },
        orderBy: [{ date: "desc" }, { voucherNumber: "desc" }],
        skip,
        take: limitNum,
      }),
      prisma.voucher.count({ where }),
    ]);

    const resolveCashBankIdFromEntries = (voucher: (typeof vouchers)[number]): string | null => {
      if (voucher.cashBankAccount) return voucher.cashBankAccount;
      if (voucher.type !== "payment" && voucher.type !== "receipt") return null;
      const side = voucher.type === "receipt" ? "debit" : "credit";
      let bestId: string | null = null;
      let bestAmt = 0;
      for (const entry of voucher.VoucherEntry) {
        const amt = side === "debit" ? Number(entry.debit || 0) : Number(entry.credit || 0);
        if (amt <= 0 || !entry.accountId || !entry.Account) continue;
        if (!isCashBankAccount(entry.Account)) continue;
        if (amt > bestAmt) {
          bestAmt = amt;
          bestId = entry.accountId;
        }
      }
      return bestId;
    };

    const cashBankAccountIds = Array.from(
      new Set(
        vouchers
          .filter((v) => v.type === "payment" || v.type === "receipt")
          .flatMap((v) => {
            const side = v.type === "receipt" ? "debit" : "credit";
            const ids: string[] = [];
            if (v.cashBankAccount) ids.push(v.cashBankAccount);
            for (const entry of v.VoucherEntry) {
              const amt =
                side === "debit"
                  ? Number(entry.debit || 0)
                  : Number(entry.credit || 0);
              if (amt <= 0 || !entry.accountId) continue;
              if (entry.Account && !isCashBankAccount(entry.Account)) continue;
              ids.push(entry.accountId);
            }
            return ids;
          }),
      ),
    );
    const cashBankAccounts = cashBankAccountIds.length
      ? await prisma.account.findMany({
          where: { id: { in: cashBankAccountIds } },
          select: {
            id: true,
            code: true,
            name: true,
            Subgroup: {
              select: {
                code: true,
                name: true,
                MainGroup: { select: { type: true } },
              },
            },
          },
        })
      : [];
    const accountModeById = new Map<string, 'cash' | 'online'>();
    for (const account of cashBankAccounts) {
      accountModeById.set(account.id, resolveCashBankModeFromAccount(account));
    }

    // Filter out vouchers linked to soft-deleted sales invoices
    let filteredVouchers = vouchers.filter((voucher) => {
      // This is a simple filter since we don't have entries loaded
      // In a real implementation, you'd need to check voucher entries for customer links
      return true; // For now, return all vouchers
    });

    const baseTypeForMode =
      receiptKindFilter || normalizedType === "receipt"
        ? "receipt"
        : normalizedType;

    const requestedMode = String(req.query.mode ?? '').trim().toLowerCase();
    if (
      (requestedMode === 'cash' || requestedMode === 'online') &&
      (baseTypeForMode === 'payment' || baseTypeForMode === 'receipt')
    ) {
      filteredVouchers = filteredVouchers.filter((voucher) => {
        if (voucher.type !== 'payment' && voucher.type !== 'receipt') return false;
        const mode = resolveVoucherCashBankMode(voucher, accountModeById);
        if (!mode) return false;
        if (requestedMode === 'cash') {
          return mode === 'cash' || mode === 'cash+online';
        }
        return mode === 'online' || mode === 'cash+online';
      });
    }

    // Handle amount search if needed
    if (search && (search_by as string) === 'amount') {
      const searchAmount = parseFloat(search as string);
      if (!isNaN(searchAmount)) {
        filteredVouchers = filteredVouchers.filter(voucher => {
          // Check if any voucher entry has the searched amount
          return voucher.VoucherEntry.some(entry => 
            entry.debit === searchAmount || entry.credit === searchAmount
          );
        });
      }
    }

    // Transform vouchers to match frontend format
    const transformedVouchers = filteredVouchers.map((voucher) => {
      const cashBankId = resolveCashBankIdFromEntries(voucher);
      return {
      id: voucher.id,
      voucherNumber: voucher.voucherNumber,
      type: voucher.type,
      date: voucher.date.toISOString().split('T')[0],
      narration: voucher.narration || '',
      cashBankAccount: cashBankId || voucher.cashBankAccount || '',
      conversionRate: (voucher as any).conversionRate ?? undefined,
      mode:
        voucher.type === 'payment' || voucher.type === 'receipt'
          ? resolveVoucherCashBankMode(voucher, accountModeById)
          : undefined,
      chequeNumber: voucher.chequeNumber ?? null,
      chequeDate: voucher.chequeDate ? voucher.chequeDate.toISOString().split('T')[0] : null,
      checkClearDate: voucher.checkClearDate ? voucher.checkClearDate.toISOString().split('T')[0] : null,
      isCleared: voucher.isCleared,
      entries: voucher.VoucherEntry.map(entry => ({
        id: entry.id,
        account: entry.accountId || entry.accountName,
        description: entry.description || '',
        debit: entry.debit,
        credit: entry.credit,
        Account: entry.Account
      })),
      totalDebit: voucher.totalDebit,
      totalCredit: voucher.totalCredit,
      status: voucher.status,
      storeId: (voucher as any).storeId,
      adjustmentId: (voucher as any).adjustmentId,
      isSystemGenerated: (voucher as any).isSystemGenerated,
      createdAt: voucher.createdAt.toISOString(),
    };
    });

    res.json({
      data: transformedVouchers,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total: filteredVouchers.length,
        totalPages: Math.ceil(filteredVouchers.length / limitNum) || 0,
      },
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// Next voucher number for manual entry (payment / receipt / journal / contra)
router.get("/next-number", async (req: Request, res: Response) => {
  try {
    const type = String(req.query.type ?? "").trim().toLowerCase();
    const receiptKind = String(req.query.receipt_kind ?? "")
      .trim()
      .toLowerCase();

    if (type === "receipt" && receiptKind) {
      if (!RECEIPT_KIND_PREFIX[receiptKind]) {
        return res.status(400).json({ error: "Invalid receipt voucher kind" });
      }

      const voucherNumber = await allocateNextReceiptVoucherNumber(receiptKind);
      const prefix = RECEIPT_KIND_PREFIX[receiptKind];
      const sequence = parseVoucherSequence(voucherNumber, prefix) ?? 0;

      return res.json({
        data: {
          type,
          receiptKind,
          voucherNumber,
          sequence,
        },
      });
    }

    if (!VOUCHER_TYPE_PREFIX[type]) {
      return res.status(400).json({ error: "Invalid voucher type" });
    }

    const voucherNumber = await allocateNextVoucherNumber(type);
    const prefix = VOUCHER_TYPE_PREFIX[type];
    const sequence = parseVoucherSequence(voucherNumber, prefix) ?? 0;

    res.json({
      data: {
        type,
        voucherNumber,
        sequence,
      },
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// Get a single voucher by ID
router.get('/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    const voucher = await prisma.voucher.findUnique({
      where: { id },
      include: {
        VoucherEntry: {
          include: {
            Account: {
              select: {
                id: true,
                code: true,
                name: true,
                description: true,
                customerId: true,
                supplierId: true,
                Customer: {
                  select: {
                    name: true,
                    address: true,
                    area: true,
                    contactNo: true,
                    cellNumber: true,
                  },
                },
                Supplier: {
                  select: {
                    name: true,
                    companyName: true,
                    address: true,
                    city: true,
                    phone: true,
                  },
                },
                Subgroup: {
                  select: {
                    code: true,
                    name: true,
                    MainGroup: { select: { type: true } },
                  },
                },
              },
            },
          },
          orderBy: { sortOrder: 'asc' },
        },
      },
    });

    if (!voucher) {
      return res.status(404).json({ error: 'Voucher not found' });
    }

    const mode = resolveVoucherCashBankMode(voucher);
    const createdBy = await lookupDocumentCreator(
      voucher.id,
      voucher.createdBy,
    );

    res.json({
      data: {
        id: voucher.id,
        voucherNumber: voucher.voucherNumber,
        type: voucher.type,
        date: voucher.date.toISOString().split('T')[0],
        narration: voucher.narration || '',
        cashBankAccount: voucher.cashBankAccount || '',
        conversionRate: (voucher as any).conversionRate ?? undefined,
        mode,
        chequeNumber: voucher.chequeNumber ?? null,
        chequeDate: voucher.chequeDate
          ? voucher.chequeDate.toISOString().split("T")[0]
          : null,
        checkClearDate: voucher.checkClearDate
          ? voucher.checkClearDate.toISOString().split("T")[0]
          : null,
        isCleared: voucher.isCleared,
        entries: voucher.VoucherEntry.map((entry) => ({
          id: entry.id,
          account: entry.accountId || entry.accountName,
          description: entry.description || '',
          debit: entry.debit,
          credit: entry.credit,
          Account: entry.Account,
          adjustmentId: (entry as any).adjustmentId,
        })),
        totalDebit: voucher.totalDebit,
        totalCredit: voucher.totalCredit,
        status: voucher.status,
        createdBy,
        storeId: (voucher as any).storeId,
        adjustmentId: (voucher as any).adjustmentId,
        isSystemGenerated: (voucher as any).isSystemGenerated,
        createdAt: voucher.createdAt.toISOString(),
      },
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// Create a new voucher
router.post('/', async (req: Request, res: Response) => {
  try {
    const {
      voucherNumber,
      type,
      date,
      narration,
      cashBankAccount,
      conversionRate,
      chequeNumber,
      chequeDate,
      checkClearDate,
      isCleared,
      entries,
      totalDebit,
      totalCredit,
      status = 'draft',
      createdBy,
      storeId,
    } = req.body;

    if (!voucherNumber || !type || !date) {
      return res.status(400).json({ error: 'Voucher number, type, and date are required' });
    }

    if (!entries || !Array.isArray(entries) || entries.length === 0) {
      return res.status(400).json({ error: 'At least one entry is required' });
    }

    const missingAccount = entries.find(
      (e: any) =>
        (voucherEntryDebit(e) > 0 || voucherEntryCredit(e) > 0) &&
        !String(e.accountId || "").trim(),
    );
    if (missingAccount) {
      return res.status(400).json({
        error:
          "Every voucher line with an amount must have a linked chart account. Re-select the account and try again.",
        details: {
          accountName:
            missingAccount.account ||
            missingAccount.accountName ||
            null,
        },
      });
    }

    // Validate debit equals credit (coerce so "" / null / commas don't break totals)
    const calculatedDebit = entries.reduce(
      (sum: number, e: any) => sum + voucherEntryDebit(e),
      0,
    );
    const calculatedCredit = entries.reduce(
      (sum: number, e: any) => sum + voucherEntryCredit(e),
      0,
    );

    if (Math.abs(calculatedDebit - calculatedCredit) > 0.05) {
      return res.status(400).json({
        error: 'Total debit must equal total credit',
        details: { debit: calculatedDebit, credit: calculatedCredit },
      });
    }

    const voucher = await prisma.voucher.create({
      data: {
        id: crypto.randomUUID(),
        voucherNumber,
        type,
        date: new Date(date),
        narration: narration || null,
        cashBankAccount: cashBankAccount || null,
        conversionRate:
          conversionRate !== undefined &&
          conversionRate !== null &&
          conversionRate !== "" &&
          Number.isFinite(Number(conversionRate)) &&
          Number(conversionRate) > 0
            ? Number(conversionRate)
            : null,
        chequeNumber: chequeNumber || null,
        chequeDate: chequeDate ? new Date(chequeDate) : null,
        checkClearDate: checkClearDate ? new Date(checkClearDate) : null,
        isCleared: (isCleared !== undefined && isCleared !== null && isCleared !== "") 
          ? parseInt(isCleared) 
          : (String(chequeNumber || "").trim() || String(chequeDate || "").trim()) ? 0 : null,
        totalDebit: calculatedDebit,
        totalCredit: calculatedCredit,
        status,
        createdBy: createdBy || null,
        storeId: storeId || null,
        updatedAt: new Date(),
        VoucherEntry: {
          create: entries.map((entry: any, index: number) => ({
            id: crypto.randomUUID(),
            accountId: entry.accountId || null,
            accountName: entry.account || entry.accountName || 'Account',
            description: entry.description || null,
            debit: voucherEntryDebit(entry),
            credit: voucherEntryCredit(entry),
            sortOrder: entry.sortOrder !== undefined ? entry.sortOrder : index,
          })),
        },
      } as any,
      include: {
        VoucherEntry: {
          orderBy: { sortOrder: 'asc' },
        },
      },
    });

    // Update account balances if the voucher is created as 'posted' and is balance-active
    if (voucher.status === "posted" && isClearedForBalance(voucher.isCleared)) {
      // Re-fetch with full account context for balance updates
      const fullVoucher = await prisma.voucher.findUnique({
        where: { id: voucher.id },
        include: {
          VoucherEntry: {
            include: {
              Account: {
                include: {
                  Subgroup: {
                    include: { MainGroup: true }
                  }
                }
              }
            }
          }
        }
      });

      if (fullVoucher) {
        for (const entry of fullVoucher.VoucherEntry) {
          if (!entry.accountId || !entry.Account) continue;
          
          const accountType = entry.Account.Subgroup.MainGroup.type.toLowerCase();
          let balanceChange = (["asset", "expense", "cost"].includes(accountType))
            ? (entry.debit || 0) - (entry.credit || 0)
            : (entry.credit || 0) - (entry.debit || 0);

          if (balanceChange !== 0) {
            await prisma.account.update({
              where: { id: entry.accountId },
              data: { currentBalance: { increment: balanceChange } }
            });
          }
        }
      }
    }

    const voucherWithEntries = await prisma.voucher.findUnique({
      where: { id: voucher.id },
      include: {
        VoucherEntry: {
          include: {
            Account: {
              select: {
                id: true,
                code: true,
                name: true,
                Subgroup: {
                  select: {
                    code: true,
                    name: true,
                    MainGroup: { select: { type: true } },
                  },
                },
              },
            },
          },
          orderBy: { sortOrder: 'asc' },
        },
      },
    });

    if (voucherWithEntries) {
      try {
        await syncInvoicePaymentsForReceiptVoucher(voucherWithEntries);
      } catch (syncError: any) {
        console.error(
          `[Voucher] Failed to sync invoice payment status for ${voucher.voucherNumber}:`,
          syncError?.message || syncError,
        );
      }
    }

    let mode: 'cash' | 'online' | 'cash+online' | undefined;
    if (voucherWithEntries) {
      mode = resolveVoucherCashBankMode(voucherWithEntries);
    }

    const mappedEntries = (voucher as any).VoucherEntry.map((entry: any) => ({
      id: entry.id,
      account: entry.accountId || entry.accountName,
      accountName: entry.accountName,
      description: entry.description || '',
      debit: entry.debit,
      credit: entry.credit,
    }));

    res.status(201).json({
      data: {
        id: voucher.id,
        voucherNumber: voucher.voucherNumber,
        type: voucher.type,
        date: voucher.date.toISOString().split('T')[0],
        narration: voucher.narration || '',
        cashBankAccount: voucher.cashBankAccount || '',
        conversionRate: (voucher as any).conversionRate ?? undefined,
        mode,
        entries: mappedEntries,
        VoucherEntry: mappedEntries,
        totalDebit: voucher.totalDebit,
        totalCredit: voucher.totalCredit,
        status: voucher.status,
        storeId: (voucher as any).storeId,
        createdAt: voucher.createdAt.toISOString(),
      },
    });
  } catch (error: any) {
    if (error.code === 'P2002') {
      return res.status(400).json({ error: 'Voucher number already exists' });
    }
    res.status(500).json({ error: error.message });
  }
});

// Update a voucher
router.put('/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const {
      type,
      date,
      narration,
      cashBankAccount,
      conversionRate,
      chequeNumber,
      chequeDate,
      checkClearDate,
      isCleared,
      entries,
      status,
      approvedBy,
      storeId,
    } = req.body;

    // Check if voucher exists
    const existingVoucher = await prisma.voucher.findUnique({
      where: { id },
      include: {
        VoucherEntry: {
          include: {
            Account: {
              include: {
                Subgroup: {
                  include: {
                    MainGroup: true
                  }
                }
              }
            }
          }
        }
      }
    });

    if (!existingVoucher) {
      return res.status(404).json({ error: 'Voucher not found' });
    }

    // Check if status is changing to "posted" and update account balances
    if (existingVoucher.status !== 'posted' && status === 'posted') {
      console.log(`Posting voucher ${existingVoucher.voucherNumber}, updating account balances...`);
      
      for (const entry of existingVoucher.VoucherEntry) {
        if (!entry.accountId || !entry.Account) {
          console.log(`Skipping entry ${entry.id} - no account linked`);
          continue;
        }

        const accountType = entry.Account.Subgroup.MainGroup.type.toLowerCase();
        let balanceChange = 0;

        // Calculate balance change based on account type
        // Assets/Expenses: Debit increases balance, Credit decreases balance
        // Liabilities/Equity/Revenue: Credit increases balance, Debit decreases balance
        if (accountType === 'asset' || accountType === 'expense' || accountType === 'cost') {
          balanceChange = entry.debit - entry.credit;
        } else {
          balanceChange = entry.credit - entry.debit;
        }

        // Update account balance
        if (balanceChange !== 0) {
          await prisma.account.update({
            where: { id: entry.accountId },
            data: {
              currentBalance: {
                increment: balanceChange,
              },
              updatedAt: new Date(),
            },
          });
          
          console.log(`Updated account ${entry.Account.code} (${entry.Account.name}): ${balanceChange > 0 ? '+' : ''}Rs. ${balanceChange}`);
        }
      }
    }

    // If status is changing from "posted" to "draft", reverse the balances
    if (existingVoucher.status === 'posted' && status === 'draft') {
      console.log(`Unposting voucher ${existingVoucher.voucherNumber}, reversing account balances...`);
      
      for (const entry of existingVoucher.VoucherEntry) {
        if (!entry.accountId || !entry.Account) {
          continue;
        }

        const accountType = entry.Account.Subgroup.MainGroup.type.toLowerCase();
        let balanceReversal = 0;

        // Calculate reversal (opposite of posting)
        if (accountType === 'asset' || accountType === 'expense' || accountType === 'cost') {
          balanceReversal = entry.credit - entry.debit;
        } else {
          balanceReversal = entry.debit - entry.credit;
        }

        // Reverse the balance change
        if (balanceReversal !== 0) {
          await prisma.account.update({
            where: { id: entry.accountId },
            data: {
              currentBalance: {
                increment: balanceReversal,
              },
              updatedAt: new Date(),
            },
          });
          
          console.log(`Reversed account ${entry.Account.code} (${entry.Account.name}): ${balanceReversal > 0 ? '+' : ''}Rs. ${balanceReversal}`);
        }
      }
    }

    if ((existingVoucher as any).isSystemGenerated || (existingVoucher as any).adjustmentId) {
      return res.status(403).json({ error: 'Voucher status cannot be changed because it is system generated. Edit the source transaction (e.g. Adjustment) instead.' });
    }

    let updatedVoucher;
    // If entries are provided, validate and update
    if (entries && Array.isArray(entries)) {
      const calculatedDebit = entries.reduce(
        (sum: number, e: any) => sum + voucherEntryDebit(e),
        0,
      );
      const calculatedCredit = entries.reduce(
        (sum: number, e: any) => sum + voucherEntryCredit(e),
        0,
      );

      if (Math.abs(calculatedDebit - calculatedCredit) > 0.05) {
        return res.status(400).json({
          error: "Total debit must equal total credit",
          details: { debit: calculatedDebit, credit: calculatedCredit },
        });
      }

      const missingAccount = entries.find(
        (e: any) =>
          (voucherEntryDebit(e) > 0 || voucherEntryCredit(e) > 0) &&
          !String(e.accountId || "").trim(),
      );
      if (missingAccount) {
        return res.status(400).json({
          error:
            "Every voucher line with an amount must have a linked chart account. Re-select the account and try again.",
          details: {
            accountName:
              missingAccount.account ||
              missingAccount.accountName ||
              null,
          },
        });
      }

      // Delete existing entries and create new ones
      await prisma.voucherEntry.deleteMany({
        where: { voucherId: id },
      });

      updatedVoucher = await prisma.voucher.update({
        where: { id },
        data: {
          ...(type && { type }),
          ...(date && { date: new Date(date) }),
          ...(narration !== undefined && { narration: narration || null }),
          ...(cashBankAccount !== undefined && { cashBankAccount: cashBankAccount || null }),
          ...(conversionRate !== undefined && {
            conversionRate:
              Number.isFinite(Number(conversionRate)) && Number(conversionRate) > 0
                ? Number(conversionRate)
                : null,
          }),
          ...(chequeNumber !== undefined && { chequeNumber: chequeNumber || null }),
          ...(chequeDate !== undefined && { chequeDate: chequeDate ? new Date(chequeDate) : null }),
          ...(checkClearDate !== undefined && { checkClearDate: checkClearDate ? new Date(checkClearDate) : null }),
          ...(isCleared !== undefined && isCleared !== null && isCleared !== "" 
            ? { isCleared: parseInt(isCleared) } 
            : (chequeNumber !== undefined || chequeDate !== undefined) && (String(chequeNumber || "").trim() || String(chequeDate || "").trim()) 
              ? { isCleared: 0 } 
              : {}
          ),
          totalDebit: calculatedDebit,
          totalCredit: calculatedCredit,
          ...(status && { status }),
          ...(status === "posted" && approvedBy && {
            approvedBy,
            approvedAt: new Date(),
          }),
          ...(status === "draft" && {
            approvedBy: null,
            approvedAt: null,
          }),
          ...(storeId !== undefined && { storeId: storeId || null }),
        },
        include: { VoucherEntry: true }
      });

      // Create new voucher entries
      await prisma.voucherEntry.createMany({
        data: entries.map((entry: any, index: number) => ({
          id: `ve_${Date.now()}_${index}_${Math.random().toString(36).substr(2, 9)}`,
          voucherId: id,
          accountId: entry.accountId || null,
          accountName: entry.account || entry.accountName || "Account",
          description: entry.description || null,
          debit: voucherEntryDebit(entry),
          credit: voucherEntryCredit(entry),
          sortOrder: entry.sortOrder !== undefined ? entry.sortOrder : index,
        })),
      });
    } else {
      // Update voucher fields only
      updatedVoucher = await prisma.voucher.update({
        where: { id },
        data: {
          ...(type && { type }),
          ...(date && { date: new Date(date) }),
          ...(narration !== undefined && { narration: narration || null }),
          ...(cashBankAccount !== undefined && { cashBankAccount: cashBankAccount || null }),
          ...(conversionRate !== undefined && {
            conversionRate:
              Number.isFinite(Number(conversionRate)) && Number(conversionRate) > 0
                ? Number(conversionRate)
                : null,
          }),
          ...(chequeNumber !== undefined && { chequeNumber: chequeNumber || null }),
          ...(chequeDate !== undefined && { chequeDate: chequeDate ? new Date(chequeDate) : null }),
          ...(checkClearDate !== undefined && { checkClearDate: checkClearDate ? new Date(checkClearDate) : null }),
          ...(isCleared !== undefined && isCleared !== null && isCleared !== "" 
            ? { isCleared: parseInt(isCleared) } 
            : (chequeNumber !== undefined || chequeDate !== undefined) && (String(chequeNumber || "").trim() || String(chequeDate || "").trim()) 
              ? { isCleared: 0 } 
              : {}
          ),
          ...(status && { status }),
          ...(status === "posted" && approvedBy && {
            approvedBy,
            approvedAt: new Date(),
          }),
          ...(status === "draft" && {
            approvedBy: null,
            approvedAt: null,
          }),
          ...(storeId !== undefined && { storeId: storeId || null }),
        },
        include: { VoucherEntry: true }
      });
    }

    // After update, sync balances if clearance status changed for a POSTED voucher
    if (updatedVoucher && updatedVoucher.status === "posted") {
      const oldIsCleared = (existingVoucher as any).isCleared;
      const newIsCleared = updatedVoucher.isCleared;

      const oldActive = isClearedForBalance(oldIsCleared);
      const newActive = isClearedForBalance(newIsCleared);
      const becameCleared = !oldActive && newActive;
      const becameUncleared = oldActive && !newActive;

      if (becameCleared || becameUncleared) {
        const fullVoucher = await prisma.voucher.findUnique({
          where: { id },
          include: {
            VoucherEntry: {
              include: {
                Account: {
                  include: {
                    Subgroup: {
                      include: { MainGroup: true }
                    }
                  }
                }
              }
            }
          }
        });

        if (fullVoucher) {
          for (const entry of fullVoucher.VoucherEntry) {
            if (!entry.accountId || !entry.Account) continue;
            const accountType = entry.Account.Subgroup.MainGroup.type.toLowerCase();
            let balanceChange = (["asset", "expense", "cost"].includes(accountType))
              ? (entry.debit || 0) - (entry.credit || 0)
              : (entry.credit || 0) - (entry.debit || 0);

            if (becameUncleared) balanceChange = -balanceChange;

            if (balanceChange !== 0) {
              await prisma.account.update({
                where: { id: entry.accountId },
                data: { currentBalance: { increment: balanceChange } }
              });
            }
          }
        }
      }
    }

    if (entries && Array.isArray(entries)) {
      updatedVoucher =
        (await prisma.voucher.findUnique({
          where: { id },
          include: {
            VoucherEntry: { orderBy: { sortOrder: "asc" } },
          },
        })) ?? updatedVoucher;
    }

    try {
      const previousCustomerIds = await customerIdsFromAccountIds(
        existingVoucher.VoucherEntry.map((entry) => entry.accountId),
      );
      const nextEntries =
        (updatedVoucher as any)?.VoucherEntry ||
        existingVoucher.VoucherEntry ||
        [];
      const nextCustomerIds = await customerIdsFromAccountIds(
        nextEntries.map((entry: any) => entry.accountId),
      );
      await syncCustomerInvoicePayments([
        ...previousCustomerIds,
        ...nextCustomerIds,
      ]);
    } catch (syncError: any) {
      console.error(
        `[Voucher] Failed to sync invoice payment status after editing ${existingVoucher.voucherNumber}:`,
        syncError?.message || syncError,
      );
    }

    res.json({
      data: {
        id: updatedVoucher!.id,
        voucherNumber: updatedVoucher!.voucherNumber,
        type: updatedVoucher!.type,
        date: updatedVoucher!.date.toISOString().split("T")[0],
        narration: updatedVoucher!.narration || "",
        cashBankAccount: updatedVoucher!.cashBankAccount || "",
        conversionRate: (updatedVoucher as any).conversionRate ?? undefined,
        chequeNumber: updatedVoucher!.chequeNumber || undefined,
        chequeDate: updatedVoucher!.chequeDate
          ? updatedVoucher!.chequeDate.toISOString().split("T")[0]
          : undefined,
        checkClearDate: updatedVoucher!.checkClearDate
          ? updatedVoucher!.checkClearDate.toISOString().split("T")[0]
          : undefined,
        isCleared: updatedVoucher!.isCleared,
        entries: updatedVoucher!.VoucherEntry.map((entry) => ({
          id: entry.id,
          account: entry.accountId || entry.accountName,
          accountId: entry.accountId,
          accountName: entry.accountName,
          description: entry.description || "",
          debit: entry.debit,
          credit: entry.credit,
          sortOrder: entry.sortOrder,
        })),
        VoucherEntry: updatedVoucher!.VoucherEntry.map((entry) => ({
          id: entry.id,
          account: entry.accountId || entry.accountName,
          accountId: entry.accountId,
          accountName: entry.accountName,
          description: entry.description || "",
          debit: entry.debit,
          credit: entry.credit,
          sortOrder: entry.sortOrder,
        })),
        totalDebit: updatedVoucher!.totalDebit,
        totalCredit: updatedVoucher!.totalCredit,
        status: updatedVoucher!.status,
        storeId: (updatedVoucher as any).storeId,
        createdAt: updatedVoucher!.createdAt.toISOString(),
      },
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// Delete a voucher and reverse account balances
router.delete('/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    const voucher = await prisma.voucher.findUnique({
      where: { id },
      include: {
        VoucherEntry: {
          include: {
            Account: {
              include: {
                Subgroup: {
                  include: {
                    MainGroup: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!voucher) {
      return res.status(404).json({ error: 'Voucher not found' });
    }

    if ((voucher as any).isSystemGenerated || (voucher as any).adjustmentId) {
      return res.status(403).json({ error: 'System generated vouchers cannot be deleted. Delete the source transaction (e.g. Adjustment) instead.' });
    }

    // If voucher is posted, reverse account balances before deletion
    // ONLY if balances were active (null/non-cheque or Cleared)
    if (voucher.status === 'posted' && voucher.VoucherEntry.length > 0 && isClearedForBalance(voucher.isCleared)) {

      for (const entry of voucher.VoucherEntry) {
        if (!entry.accountId || !entry.Account) {
          continue;
        }

        const accountType = entry.Account.Subgroup.MainGroup.type.toLowerCase();
        let balanceReversal: number;

        // Calculate reversal based on account type
        // Assets/Expenses: Original change = debit - credit, Reverse = credit - debit
        // Liabilities/Equity/Revenue: Original change = credit - debit, Reverse = debit - credit
        if (accountType === 'asset' || accountType === 'expense' || accountType === 'cost') {
          balanceReversal = entry.credit - entry.debit;
        } else {
          balanceReversal = entry.debit - entry.credit;
        }

        // Reverse the balance change
        if (balanceReversal !== 0) {
          await prisma.account.update({
            where: { id: entry.accountId },
            data: {
              currentBalance: {
                decrement: balanceReversal, // Decrement the reversal amount (which reverses the original change)
              },
            },
          });

        }
      }

    }

    const deletedCustomerIds = await customerIdsFromAccountIds(
      voucher.VoucherEntry.map((entry) => entry.accountId),
    );

    // Delete voucher entries (will cascade, but explicit for clarity)
    await prisma.voucherEntry.deleteMany({
      where: { voucherId: id },
    });

    // Delete the voucher
    await prisma.voucher.delete({
      where: { id },
    });

    if (deletedCustomerIds.length) {
      try {
        await syncCustomerInvoicePayments(deletedCustomerIds);
      } catch (syncError: any) {
        console.error(
          `[Voucher] Failed to sync invoice payment status after deleting ${voucher.voucherNumber}:`,
          syncError?.message || syncError,
        );
      }
    }

    res.json({
      message: 'Voucher deleted successfully',
      reversedAccounts: voucher.status === 'posted' ? voucher.VoucherEntry.length : 0,
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

export default router;

