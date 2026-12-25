import { PRINT_BUTTON_CLASS, PRINT_ICON_BUTTON_CLASS } from "@/components/ui/PrintPdfButton";
import { formatUiDate } from "@/utils/dateUtils";
import { useState, useMemo, useEffect, useCallback, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { format } from "date-fns";
import { apiClient, getApiBaseUrl } from "@/lib/api";
import { formatPartIdentityFromDb } from "@/lib/part-identity";
import { buildPartSearchableSelectFields } from "@/lib/part-family-search";
import {
  formatPurchasePrice,
  roundPurchasePrice,
} from "@/utils/purchasePriceRound";
import {
  printLocalPurchaseOrderPdf,
  printTransferInPdf,
} from "@/utils/printTransferInPdf";
import { SalesInquiry } from "@/components/sales/SalesInquiry";
import { SearchableSelect } from "@/components/ui/searchable-select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Plus,
  Search,
  Eye,
  Edit,
  Trash,
  X,
  Save,
  RotateCcw,
  Calendar,
  Printer,
  Undo2,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { ActionButtonTooltip } from "@/components/ui/action-button-tooltip";
import { usePageActions } from "@/permissions/pageActions";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ListNumberHeader, ListNumberCell } from "@/components/ui/list-table-number";
import { BrandOriginCell } from "@/components/ui/brand-origin-cell";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Calendar as CalendarComponent } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import {
  branchAccountDisplayName,
  fetchBranchAccountOptions,
} from "@/lib/branch-accounts";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

interface DirectPurchaseOrderItem {
  id: string;
  partId?: string;
  partNo: string;
  masterPartNo?: string;
  description: string;
  brand: string;
  origin?: string;
  uom: string;
  quantity: number;
  returnedQuantity: number;
  purchasePrice: number;
  amount: number;
  weight?: number;
  priceA?: number | null;
  priceB?: number | null;
}

interface DirectPurchaseOrder {
  id: string;
  dpoNo: string;
  invoiceNo?: string;
  invoiceDate?: string;
  store: string;
  supplier?: string;
  requestDate: string;
  date: string; // Raw date for sorting
  description: string;
  grandTotal: number;
  /** Supplier discount on items subtotal only */
  discount?: number;
  /** Sum of DPO expense rows (added to grand total) */
  totalExpenses?: number;
  status: "Draft" | "Order Receivable Pending" | "Completed" | "Cancelled" | "Received";
  /** Store user who received this local PO */
  receivedBy?: string;
  receivedAt?: string;
  createdBy?: string | null;
  items: DirectPurchaseOrderItem[];
  account: string;
}

/** List display: strip stored prefix e.g. DPO-2026-008 → 008 */
function formatLocalPurchaseListNo(dpoNo?: string | null): string {
  const raw = String(dpoNo || "").trim();
  if (!raw) return "-";
  const stripped = raw.replace(/^DPO-\d{4}-/i, "");
  return stripped || raw;
}

// Expense types are fetched from API - only user-created expense types will be shown

type ViewMode = "list" | "create" | "edit";

interface OrderItemForm {
  id: string;
  partId: string;
  quantity: number | "";
  purchasePrice: number | "";
  priceA: number | "";
  priceB: number | "";
  priceN: number | "";
  weight: number; // Weight in kg for expense distribution
}

interface ExpenseForm {
  id: string;
  expenseType: string;
  payableAccount: string;
  description: string;
  amount: number;
}

type InquiryConversionDraft = {
  source: "sales-inquiry";
  target: "invoice" | "quotation" | "dpo";
  inquiryNo?: string;
  description?: string;
  items?: Array<{
    partId: string;
    quantity: number;
    purchasePrice?: number;
    priceA?: number;
    priceB?: number;
    priceN?: number;
    partNo?: string;
    description?: string;
  }>;
};

const DPO_FIXED_EXPENSE_ACCOUNT = "Local Purchase Freight";

type DpoExpenseLineInput = {
  quantity: number;
  weight?: number;
};

const formatDpoMoney = (value: number, wholeNumbers = false) =>
  value.toLocaleString("en-PK", {
    minimumFractionDigits: wholeNumbers ? 0 : 2,
    maximumFractionDigits: wholeNumbers ? 0 : 2,
  });

function getDpoDistributionShares(items: DpoExpenseLineInput[]): number[] {
  return items.map((item) => {
    const qty = Number(item.quantity) || 0;
    const unitWeight = Number(item.weight) || 0;
    if (qty <= 0) return 0;
    return unitWeight > 0 ? qty * unitWeight : qty;
  });
}

function distributeDpoExpenses(
  items: DpoExpenseLineInput[],
  totalExpenses: number,
): number[] {
  if (totalExpenses <= 0 || items.length === 0) {
    return items.map(() => 0);
  }

  const shares = getDpoDistributionShares(items);
  const totalShare = shares.reduce((sum, value) => sum + value, 0);

  if (totalShare <= 0) {
    const equalShare = totalExpenses / items.length;
    return items.map(() => equalShare);
  }

  return shares.map((share) => (share / totalShare) * totalExpenses);
}

function getDpoExpensePerUnit(
  items: DpoExpenseLineInput[],
  totalExpenses: number,
  index: number,
): number {
  const qty = Number(items[index]?.quantity) || 0;
  if (qty <= 0) return 0;
  const distributed = distributeDpoExpenses(items, totalExpenses);
  return (distributed[index] || 0) / qty;
}

function getDpoCostPerUnit(
  purchasePrice: number,
  items: DpoExpenseLineInput[],
  totalExpenses: number,
  index: number,
): number {
  return purchasePrice + getDpoExpensePerUnit(items, totalExpenses, index);
}

type DpoDiscountLineInput = {
  quantity: number;
  purchasePrice: number;
};

/** Unit price after allocating invoice discount proportionally by line amount. */
function getDpoDiscountedUnitPrice(
  items: DpoDiscountLineInput[],
  totalDiscount: number,
  index: number,
): number {
  const qty = Number(items[index]?.quantity) || 0;
  const price = Number(items[index]?.purchasePrice) || 0;
  if (qty <= 0) return 0;

  const lineValues = items.map(
    (item) => (Number(item.quantity) || 0) * (Number(item.purchasePrice) || 0),
  );
  const itemsTotal = lineValues.reduce((sum, value) => sum + (value > 0 ? value : 0), 0);
  let discount = Number(totalDiscount) || 0;
  if (!Number.isFinite(discount) || discount < 0) discount = 0;
  discount = Math.min(discount, itemsTotal);
  if (discount <= 0 || itemsTotal <= 0) return price;

  const lineDiscount = (lineValues[index] / itemsTotal) * discount;
  const netValue = Math.max(0, lineValues[index] - lineDiscount);
  return netValue / qty;
}

const DPO_LIST_PAGE_SIZE_OPTIONS = [10, 25, 50, 100, 250, 500, 1000];

type DirectPurchaseOrderVariant = "local-purchase" | "transfer-in";

const DPO_VARIANT_LABELS: Record<
  DirectPurchaseOrderVariant,
  {
    listTitle: string;
    listSubtitle: string;
    newButton: string;
    allOrdersTitle: string;
    formTitleCreate: string;
    formTitleEdit: string;
    viewDialogTitle: string;
    createdToast: string;
    updatedToast: string;
    deletedToast: string;
    numberPrefix: string;
    orderNumberLabel: string;
    partyColumnLabel: string;
    partyFieldLabel: string;
    formTabLabel: string;
    listTabLabel: string;
  }
> = {
  "local-purchase": {
    listTitle: "Local Purchase Orders",
    listSubtitle: "Manage local purchase orders",
    newButton: "New Local Purchase Order",
    allOrdersTitle: "All Local Purchase Orders",
    formTabLabel: "Local Purchase Form",
    listTabLabel: "Local Purchase List",
    formTitleCreate: "Add Local Purchase Order",
    formTitleEdit: "Edit Local Purchase Order",
    viewDialogTitle: "Local Purchase Order Details",
    createdToast: "Local Purchase Order created successfully",
    updatedToast: "Local Purchase Order updated successfully",
    deletedToast: "Local Purchase Order deleted successfully",
    numberPrefix: "DPO",
    orderNumberLabel: "LPO No.",
    partyColumnLabel: "Supplier",
    partyFieldLabel: "Supplier",
  },
  "transfer-in": {
    listTitle: "Transfer In",
    listSubtitle: "Record stock received via transfer in",
    newButton: "New Transfer In",
    allOrdersTitle: "All Transfer In",
    formTabLabel: "Transfer In Form",
    listTabLabel: "Transfer In List",
    formTitleCreate: "Add Transfer In",
    formTitleEdit: "Edit Transfer In",
    viewDialogTitle: "Transfer In Details",
    createdToast: "Transfer In created successfully",
    updatedToast: "Transfer In updated successfully",
    deletedToast: "Transfer In deleted successfully",
    numberPrefix: "TIN",
    orderNumberLabel: "Transfer In No.",
    partyColumnLabel: "Branch",
    partyFieldLabel: "Branch",
  },
};

const createDefaultDpoExpense = (): ExpenseForm => ({
  id: String(Date.now() + Math.random()),
  expenseType: DPO_FIXED_EXPENSE_ACCOUNT,
  payableAccount: DPO_FIXED_EXPENSE_ACCOUNT,
  description: "",
  amount: 0,
});

export const DirectPurchaseOrder = ({
  variant = "local-purchase",
  permissionPageId = "inventory.direct-purchase-order",
}: {
  variant?: DirectPurchaseOrderVariant;
  permissionPageId?: string;
}) => {
  const labels = DPO_VARIANT_LABELS[variant];
  const isTransferIn = variant === "transfer-in";
  const navigate = useNavigate();
  const {
    canCreate,
    canEdit,
    canDelete,
    canPrint,
    canStatus,
  } = usePageActions(permissionPageId);

  // Orders state
  const [orders, setOrders] = useState<DirectPurchaseOrder[]>([]);
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [loading, setLoading] = useState(false);
  const [totalRecords, setTotalRecords] = useState(0);

  // View mode state
  const [viewMode, setViewMode] = useState<ViewMode>("list");
  const [pageView, setPageView] = useState<"form" | "list">("list");
  const [selectedOrder, setSelectedOrder] = useState<DirectPurchaseOrder | null>(null);

  // View dialog
  const [showViewDialog, setShowViewDialog] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [orderToDelete, setOrderToDelete] = useState<string | null>(null);
  const [viewItemPriceDrafts, setViewItemPriceDrafts] = useState<
    Record<string, { priceA: string; priceB: string }>
  >({});
  const [updatingViewPrices, setUpdatingViewPrices] = useState(false);
  const [salesInquiryPopupPartId, setSalesInquiryPopupPartId] = useState<
    string | null
  >(null);

  // Payment dialog state
  const [showPaymentDialog, setShowPaymentDialog] = useState(false);
  const [paymentAmount, setPaymentAmount] = useState<number | "">("");
  const [paymentBankAccount, setPaymentBankAccount] = useState("");
  const [paymentDate, setPaymentDate] = useState<Date>(new Date());
  const [paymentDescription, setPaymentDescription] = useState("");
  const [showBackToInquiry, setShowBackToInquiry] = useState(false);
  const [bankCashAccounts, setBankCashAccounts] = useState<{ id: string; value: string; label: string }[]>([]);

  // Form state
  const [formStore, setFormStore] = useState("");
  const [formSupplier, setFormSupplier] = useState("");
  const [formBranch, setFormBranch] = useState("");
  const [formRequestDate, setFormRequestDate] = useState<Date>(new Date());
  const [formInvoiceNo, setFormInvoiceNo] = useState("");
  const [formInvoiceDate, setFormInvoiceDate] = useState<Date | undefined>(
    undefined,
  );
  const [formDescription, setFormDescription] = useState("");
  const [formAccount, setFormAccount] = useState("");
  const [formDiscount, setFormDiscount] = useState<number | "">("");
  const [formItems, setFormItems] = useState<OrderItemForm[]>([]);
  const [focusItemSelectId, setFocusItemSelectId] = useState<string | null>(null);
  const [formExpenses, setFormExpenses] = useState<ExpenseForm[]>([]);

  // Return dialog state
  const [showReturnDialog, setShowReturnDialog] = useState(false);
  const [returnDpoData, setReturnDpoData] = useState<any>(null);
  const [returnDate, setReturnDate] = useState<Date>(new Date());
  const [returnItems, setReturnItems] = useState<any[]>([]);
  const [returnReason, setReturnReason] = useState("");
  const [returnAccount, setReturnAccount] = useState("");
  const [returnDeduction, setReturnDeduction] = useState<number>(0);

  // API data state
  const [stores, setStores] = useState<{ value: string; label: string }[]>([]);
  const [parts, setParts] = useState<
    {
      id: string;
      partNo: string; // Part No (part_no)
      masterPartNo: string; // Master Part No (master_part_no)
      description: string;
      brand: string;
      origin?: string;
      uom: string;
      price: number;
      priceA?: number | null;
      priceB?: number | null;
      priceN?: number | null;
      purchasePrice?: number | null;
      weight: number;
    }[]
  >([]);
  const partHistoryRequestIdRef = useRef(0);
  const [brands, setBrands] = useState<{ id: string; value: string; label: string }[]>([]);
  const [suppliers, setSuppliers] = useState<{ id: string; value: string; label: string }[]>([]);
  const [branchAccounts, setBranchAccounts] = useState<
    { id: string; value: string; label: string }[]
  >([]);
  const [accounts, setAccounts] = useState<{ id: string; value: string; label: string }[]>([]);
  /** Cash/bank balances from payment-accounts (works without module.accounting). */
  const [accountBalanceMap, setAccountBalanceMap] = useState<Record<string, number>>({});
  const [payableAccounts, setPayableAccounts] = useState<{ id: string; value: string; label: string }[]>([]);
  const [expenseTypes, setExpenseTypes] = useState<{ id: string; name: string; code?: string }[]>([]);

  const SHOW_EXPENSES_UI = true;

  // Per-row baselines for the Part's stored Price A/Price B at the time the
  // part was selected. Used to detect user edits and push back to the Part
  // record via updatePartPrices when the user blurs the input.
  const [rowPriceBaselines, setRowPriceBaselines] = useState<
    Record<string, { priceA: number | null; priceB: number | null }>
  >({});
  const [savingRowPrice, setSavingRowPrice] = useState<Record<string, boolean>>(
    {},
  );

  // History sidebar state
  const [selectedPartForHistory, setSelectedPartForHistory] = useState<string | null>(null);
  const [selectedHistoryRowId, setSelectedHistoryRowId] = useState<string | null>(
    null,
  );
  const [historyBasePrices, setHistoryBasePrices] = useState<{
    priceA: number | null;
    priceB: number | null;
  }>({ priceA: null, priceB: null });
  const [partHistory, setPartHistory] = useState<{
    priceA: number | null;
    priceB: number | null;
    priceN: number | null;
    lastPurchasePrice: number | null;
    lastPurchaseDate: string | null;
    lastPurchaseDpoNo: string | null;
  } | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);

  // Pagination state
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(50);

  // Fetch orders
  const fetchOrders = async () => {
    try {
      setLoading(true);
      const response = await apiClient.getDirectPurchaseOrders({
        status: statusFilter !== "all" ? statusFilter : undefined,
        order_type: isTransferIn ? "transfer_in" : "local_purchase",
        page: currentPage,
        limit: itemsPerPage,
      }) as any;

      if (response.error) {
        toast.error(response.error);
        return;
      }

      const responseData = response;
      const data = responseData.data || [];
      const pagination = responseData.pagination || { total: 0 };

      // Filter by search term on client side
      let filteredData = data;
      if (searchTerm) {
        filteredData = data.filter((order: any) => {
          const searchLower = searchTerm.toLowerCase();
          return (
            order.dpo_no?.toLowerCase().includes(searchLower) ||
            order.store_name?.toLowerCase().includes(searchLower) ||
            order.supplier_name?.toLowerCase().includes(searchLower) ||
            order.branch_account_name?.toLowerCase().includes(searchLower) ||
            order.description?.toLowerCase().includes(searchLower)
          );
        });
      }

      setOrders(filteredData.map((o: any) => ({
        id: o.id,
        dpoNo: o.dpo_no,
        invoiceNo: o.invoice_no || "",
        invoiceDate: o.invoice_date
          ? formatUiDate(o.invoice_date) || "-"
          : "",
        store: o.store_name || "N/A",
        supplier: isTransferIn
          ? branchAccountDisplayName(o.branch_account_name) || "N/A"
          : o.supplier_name || "N/A",
        requestDate: formatUiDate(o.date) || "-",
        date: o.date, // Raw date for sorting
        description: o.description || "",
        grandTotal: o.total_amount || 0,
        discount: Number(o.discount) || 0,
        status: o.status as "Draft" | "Order Receivable Pending" | "Completed" | "Cancelled",
        receivedBy: String(o.received_by ?? o.receivedBy ?? "").trim(),
        items: [],
        account: o.account || "",
      })));
      setTotalRecords(pagination.total || 0);
    } catch (error: any) {
      toast.error(`Error fetching orders: ${error.message}`);
    } finally {
      setLoading(false);
    }
  };

  // Fetch stores
  const fetchStores = useCallback(async () => {
    try {
      const response = await apiClient.getStores() as any;
      const storesData = response.data || response;
      if (Array.isArray(storesData)) {
        setStores(storesData.map((s: any) => ({ value: s.id, label: s.name })));
      }
    } catch (error: any) {
      // Keep UI usable if stores request fails.
    }
  }, []);

  // Fetch parts
  const fetchParts = useCallback(async () => {
    try {
      // Load ALL active parts so the dropdown can show everything
      const response = await apiClient.getParts({ page: 1, limit: "all", status: "active" }) as any;
      const partsData = response.data || response;
      if (Array.isArray(partsData)) {
        setParts(partsData.map((p: any) => ({
          id: p.id,
          partNo: p.part_no || p.partNo || '',
          masterPartNo: p.master_part_no || p.masterPartNo || '',
          description: p.description || '',
          brand: p.brand_name || p.brand?.name || null,
          origin: p.origin || undefined,
          uom: p.uom || 'pcs',
          price: p.price_a || p.priceA || p.cost || 0,
          priceA: p.price_a ?? p.priceA ?? null,
          priceB: p.price_b ?? p.priceB ?? null,
          priceN: p.price_n ?? p.priceN ?? null,
          purchasePrice: p.purchasePrice ?? p.purchase_price ?? p.cost ?? null,
          weight: parseFloat(p.weight) || 0,
        })));
      }
    } catch (error: any) {
      // Keep UI usable if parts request fails.
    }
  }, []);

  // Fetch brands from API
  const fetchBrands = useCallback(async () => {
    try {
      const response = await apiClient.getBrands() as any;
      // API returns array directly or wrapped in data property
      let brandsData: any[] = [];

      if (Array.isArray(response)) {
        brandsData = response;
      } else if (response && Array.isArray(response.data)) {
        brandsData = response.data;
      } else if (response && response.error) {
        setBrands([]);
        return;
      }

      const formattedBrands = brandsData
        .filter((brand: any) => brand && brand.id && (brand.name || brand.label))
        .map((brand: any) => ({
          id: brand.id,
          value: brand.id,
          label: brand.name || brand.label || '',
        }));

      setBrands(formattedBrands);
    } catch (error: any) {
      setBrands([]);
    }
  }, []);

  // Fetch suppliers from API
  const fetchSuppliers = useCallback(async () => {
    try {
      const response = await apiClient.getSuppliers({
        status: "active",
        type: "local",
        limit: 1000,
      }) as any;
      const data = response.data || response;
      const suppliersData = Array.isArray(data.data) ? data.data : (Array.isArray(data) ? data : []);

      const formattedSuppliers = suppliersData
        .filter((supplier: any) => {
          const name = (supplier.name || supplier.companyName || '').trim();
          return name !== '';
        })
        .map((supplier: any) => ({
          id: supplier.id,
          value: supplier.id,
          label: supplier.name || supplier.companyName || '',
        }));

      setSuppliers(formattedSuppliers);
    } catch (error: any) {
      setSuppliers([]);
    }
  }, []);

  const mapPaymentAccounts = useCallback((accountsData: any[]) => {
    const filtered = accountsData.filter((acc: any) => {
      if (!acc || !acc.id || !acc.name) return false;
      const status = (acc.status || "").toLowerCase();
      if (status !== "active") return false;
      const subgroupName = (
        acc.subgroup?.name ??
        acc.subGroup?.name ??
        acc.Subgroup?.name ??
        ""
      ).toLowerCase();
      return subgroupName.includes("cash") || subgroupName.includes("bank");
    });
    const balanceMap: Record<string, number> = {};
    for (const acc of filtered) {
      const bal = Number(acc.currentBalance ?? acc.current_balance);
      if (Number.isFinite(bal)) balanceMap[String(acc.id)] = bal;
    }
    const options = filtered.map((acc: any) => ({
      id: acc.id,
      value: acc.id,
      label: `${acc.code} - ${acc.name}`,
    }));
    return { options, balanceMap };
  }, []);

  const fetchAccounts = useCallback(async () => {
    try {
      // Cash/bank list via dropdowns — any auth user (no module.accounting required).
      const response = (await apiClient.getPaymentAccounts()) as any;
      const accountsData = Array.isArray(response)
        ? response
        : response.data || [];
      const { options, balanceMap } = mapPaymentAccounts(accountsData);
      setAccounts(options);
      setAccountBalanceMap((prev) => ({ ...prev, ...balanceMap }));
    } catch (error: any) {
      console.error("Failed to load payment accounts for DPO:", error);
      setAccounts([]);
    }
  }, [mapPaymentAccounts]);

  const fetchBankCashAccounts = useCallback(async () => {
    try {
      const response = (await apiClient.getPaymentAccounts()) as any;
      const accountsData = Array.isArray(response)
        ? response
        : response.data || [];
      const { options, balanceMap } = mapPaymentAccounts(accountsData);
      setBankCashAccounts(options);
      setAccountBalanceMap((prev) => ({ ...prev, ...balanceMap }));
    } catch (error: any) {
      console.error("Failed to load bank/cash accounts for DPO:", error);
      setBankCashAccounts([]);
    }
  }, [mapPaymentAccounts]);

  const fetchPayableAccounts = useCallback(async () => {
    // Expense payable account is fixed to "Local Purchase Freight" in the UI;
    // keep empty list so purchase users are not blocked by /accounting/accounts 403.
    setPayableAccounts([]);
  }, []);

  // Fetch expense types from API
  const fetchExpenseTypes = useCallback(async () => {
    try {
      const response = await apiClient.getExpenseTypes({
        status: 'Active',
        limit: 1000
      }) as any;

      // API returns { data: [...], pagination: {...} }
      const expenseTypesData = response.data ? (Array.isArray(response.data) ? response.data : []) : [];

      // Filter only active expense types with valid names
      const activeExpenseTypes = expenseTypesData
        .filter((type: any) => {
          const status = (type.status || '').toLowerCase();
          const name = (type.name || '').trim();
          return status === 'active' && name !== '' && type.id;
        })
        .map((type: any) => ({
          id: type.id,
          name: type.name.trim(),
          code: type.code || '',
        }));

      // Only use expense types from API - no default/fallback types
      setExpenseTypes(activeExpenseTypes);
    } catch (error: any) {
      // If API fails, show empty list (user must create expense types first)
      setExpenseTypes([]);
    }
  }, []);

  // Add item to form
  const handleAddItem = useCallback(() => {
    const newId = String(Date.now());
    setFormItems((prev) => [
      ...prev,
      {
        id: newId,
        partId: "",
        quantity: "",
        purchasePrice: "",
        priceA: "",
        priceB: "",
        priceN: "",
        weight: 0,
      },
    ]);
    setFocusItemSelectId(newId);
  }, []);

  // Shortcut key handling
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Alt + Z
      if (e.altKey && e.key.toLowerCase() === "z") {
        if (viewMode === "create" || viewMode === "edit") {
          e.preventDefault();
          handleAddItem();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [viewMode, handleAddItem]);

  useEffect(() => {
    fetchOrders();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPage, itemsPerPage, statusFilter]);

  useEffect(() => {
    if (viewMode === "list" || pageView === "list") {
      fetchOrders();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchTerm, pageView]);

  useEffect(() => {
    fetchStores();
    fetchParts();
    fetchBrands();
    if (!isTransferIn) {
      fetchSuppliers();
    }
    fetchAccounts();
    fetchPayableAccounts();
    fetchExpenseTypes();
    fetchBankCashAccounts();
  }, [
    isTransferIn,
    fetchStores,
    fetchParts,
    fetchBrands,
    fetchSuppliers,
    fetchAccounts,
    fetchPayableAccounts,
    fetchExpenseTypes,
    fetchBankCashAccounts,
  ]);

  useEffect(() => {
    if (!isTransferIn) return;
    fetchBranchAccountOptions("Current Liabilities")
      .then(setBranchAccounts)
      .catch(() => setBranchAccounts([]));
  }, [isTransferIn]);

  // Form tab opens on create — initialize default expense row like resetForm()
  useEffect(() => {
    if (pageView !== "form" || viewMode !== "create") return;
    setFormExpenses((prev) =>
      prev.length > 0 ? prev : [createDefaultDpoExpense()],
    );
  }, [pageView, viewMode]);

  // Filter and sort orders (client-side for search) — DPO serial (dpo number) descending
  const filteredOrders = useMemo(() => {
    return [...orders].sort((a, b) => {
      const byDpo = (b.dpoNo || "").localeCompare(a.dpoNo || "", undefined, { numeric: true, sensitivity: "base" });
      if (byDpo !== 0) return byDpo;
      const dateA = a.date ? new Date(a.date).getTime() : 0;
      const dateB = b.date ? new Date(b.date).getTime() : 0;
      if (dateB !== dateA) return dateB - dateA;
      return (b.id || "").localeCompare(a.id || "");
    });
  }, [orders]);

  // Pagination
  const totalPages = Math.ceil(totalRecords / itemsPerPage) || 1;
  const paginatedOrders = useMemo(() => {
    return filteredOrders;
  }, [filteredOrders]);

  // Generate new DPO number - backend will ensure uniqueness if duplicate
  const generateDpoNo = () => {
    const year = new Date().getFullYear();
    // Generate based on current year and records count
    // Backend will auto-correct if duplicate
    const nextNum = totalRecords + 1;
    return `${labels.numberPrefix}-${year}-${String(nextNum).padStart(3, "0")}`;
  };

  // Reset form
  const resetForm = () => {
    setFormStore("");
    setFormSupplier("");
    setFormBranch("");
    setFormRequestDate(new Date());
    setFormInvoiceNo("");
    setFormInvoiceDate(undefined);
    setFormDescription("");
    setFormAccount("");
    setFormDiscount("");
    setFormItems([]);
    setFormExpenses([createDefaultDpoExpense()]);
    setSelectedPartForHistory(null);
    setPartHistory(null);
    setHistoryBasePrices({ priceA: null, priceB: null });
  };

  useEffect(() => {
    const raw = sessionStorage.getItem("salesInquiryConversionDraft");
    if (!raw) return;
    try {
      const draft = JSON.parse(raw) as InquiryConversionDraft;
      if (!draft || draft.source !== "sales-inquiry" || draft.target !== "dpo") {
        return;
      }
      const mappedItems: OrderItemForm[] = (draft.items || [])
        .filter((item) => item.partId && Number(item.quantity) > 0)
        .map((item, idx) => ({
          id:
            typeof crypto !== "undefined" && (crypto as any).randomUUID
              ? (crypto as any).randomUUID()
              : `inq-dpo-${Date.now()}-${idx}`,
          partId: item.partId,
          quantity: Number(item.quantity) || "",
          purchasePrice: Number(item.purchasePrice || 0),
          priceA: Number(item.priceA || 0),
          priceB: Number(item.priceB || 0),
          priceN: Number(item.priceN || 0),
          weight: 0,
        }));
      if (mappedItems.length === 0) return;

      const seededParts = (draft.items || [])
        .filter((item) => item.partId)
        .map((item) => ({
          id: item.partId,
          partNo: item.partNo || `PART-${item.partId.slice(0, 6)}`,
          masterPartNo: item.partNo || "",
          description: item.description || "",
          brand: "",
          uom: "",
          price:
            Number(item.priceA || 0) ||
            Number(item.priceB || 0) ||
            Number(item.priceN || 0) ||
            Number(item.purchasePrice || 0) ||
            0,
          weight: 0,
        }));

      if (seededParts.length > 0) {
        setParts((prev) => {
          const existingIds = new Set(prev.map((p) => p.id));
          const toAdd = seededParts.filter((p) => !existingIds.has(p.id));
          return toAdd.length > 0 ? [...toAdd, ...prev] : prev;
        });
      }

      resetForm();
      setViewMode("create");
      setPageView("form");
      setFormDescription(String(draft.description || "").trim());
      setFormItems(mappedItems);
      setShowBackToInquiry(true);
      sessionStorage.removeItem("salesInquiryConversionDraft");
      toast.success(`Loaded ${mappedItems.length} item(s) from Sales Inquiry`);
    } catch {
      sessionStorage.removeItem("salesInquiryConversionDraft");
    }
  }, []);

  // Open create view
  const handleNewOrder = () => {
    resetForm();
    setViewMode("create");
    setPageView("form");
  };

  // Open edit view
  const handleEdit = async (order: DirectPurchaseOrder) => {
    try {
      setLoading(true);
      const response = await apiClient.getDirectPurchaseOrder(order.id) as any;

      if (response.error) {
        toast.error(response.error);
        return;
      }

      const dpo = response;
      setSelectedOrder(order);
      setFormStore(dpo.store_id || "");
      setFormSupplier(dpo.supplier_id || "");
      setFormBranch(dpo.branch_account_id || "");
      setFormDescription(dpo.description || "");
      setFormInvoiceNo(dpo.invoice_no || "");
      setFormInvoiceDate(dpo.invoice_date ? new Date(dpo.invoice_date) : undefined);
      const dDisc = dpo.discount;
      setFormDiscount(
        dDisc !== undefined && dDisc !== null && Number(dDisc) > 0
          ? Number(dDisc)
          : "",
      );

      // Find account ID if account is provided (could be name or ID)
      // Ensure we send Account ID for bank/cash accounts
      if (dpo.account) {
        // First try to find by ID in the accounts list
        const accountById = accounts.find(acc => acc.id === dpo.account || acc.value === dpo.account);
        if (accountById) {
          setFormAccount(accountById.id || accountById.value);
        } else {
          // Try to find by name (label) in accounts list
          const accountByName = accounts.find(acc => acc.label === dpo.account);
          if (accountByName) {
            setFormAccount(accountByName.id || accountByName.value);
          } else {
            // If not found in accounts list yet, set the value as-is (will be resolved when accounts load)
            setFormAccount(dpo.account);
          }
        }
      } else {
        setFormAccount("");
      }

      setFormRequestDate(new Date(dpo.date));

      // Load expenses
      if (dpo.expenses && Array.isArray(dpo.expenses)) {
        const loadedExpenses: ExpenseForm[] = dpo.expenses.map((exp: any) => ({
          id: exp.id || String(Date.now() + Math.random()),
          expenseType: DPO_FIXED_EXPENSE_ACCOUNT,
          payableAccount: DPO_FIXED_EXPENSE_ACCOUNT,
          description: exp.description || "",
          amount: exp.amount || 0,
        }));
        setFormExpenses(loadedExpenses.length > 0 ? loadedExpenses : [createDefaultDpoExpense()]);
      } else {
        setFormExpenses([createDefaultDpoExpense()]);
      }

      // Load items with prices from DPO item (or fallback to part prices)
      const itemsWithDetails = await Promise.all(
        (dpo.items || []).map(async (item: any, idx: number) => {
          // Use prices from DPO item first (they may have been customized)
          let priceA = item.price_a !== undefined && item.price_a !== null ? item.price_a : null;
          let priceB = item.price_b !== undefined && item.price_b !== null ? item.price_b : null;
          let priceN = item.price_n !== undefined && item.price_n !== null ? item.price_n : null;
          let weight = typeof item.weight === "number" ? item.weight : parseFloat(item.weight) || 0;

          // If DPO item doesn't have prices, fetch from part as fallback
          if ((priceA === null || priceB === null || priceN === null) && item.part_id) {
            try {
              const partResponse = await apiClient.getPart(item.part_id) as any;
              if (!partResponse.error && partResponse) {
                if (priceA === null) priceA = partResponse.price_a || null;
                if (priceB === null) priceB = partResponse.price_b || null;
                if (priceN === null) priceN = partResponse.price_n || null;
                if (!weight || weight <= 0) weight = parseFloat(partResponse.weight) || 0;
              }
            } catch (error) {
              // Ignore fallback errors and continue with available row values.
            }
          }

          // If still missing, use weight from already loaded parts list
          if ((!weight || weight <= 0) && item.part_id) {
            const selectedPart = parts.find((p) => p.id === item.part_id);
            if (selectedPart) {
              weight = selectedPart.weight || 0;
            }
          }

          return {
            id: String(idx + 1),
            partId: item.part_id,
            quantity: item.quantity || "",
            purchasePrice: item.purchase_price || "",
            priceA: priceA !== null && priceA !== undefined ? priceA : "",
            priceB: priceB !== null && priceB !== undefined ? priceB : "",
            priceN: priceN !== null && priceN !== undefined ? priceN : "",
            weight,
          };
        })
      );

      setFormItems(itemsWithDetails);

      const mappedExpenses = (dpo.expenses || []).map((exp: any, idx: number) => ({
        id: String(idx + 1),
        expenseType: DPO_FIXED_EXPENSE_ACCOUNT,
        payableAccount: DPO_FIXED_EXPENSE_ACCOUNT,
        description: exp.description || "",
        amount: exp.amount,
      }));
      setFormExpenses(mappedExpenses.length > 0 ? mappedExpenses : [createDefaultDpoExpense()]);

      setViewMode("edit");
      setPageView("form");
    } catch (error: any) {
      toast.error(`Error fetching order: ${error.message}`);
    } finally {
      setLoading(false);
    }
  };

  const handlePageViewChange = (value: string) => {
    if (value === "form") {
      if (!canCreate) return;
      handleNewOrder();
      return;
    }
    setPageView("list");
    setViewMode("list");
  };

  const mapDpoToViewOrder = (dpo: any): DirectPurchaseOrder => ({
    id: dpo.id,
    dpoNo: dpo.dpo_no,
    invoiceNo: dpo.invoice_no || "",
    invoiceDate: dpo.invoice_date
      ? formatUiDate(dpo.invoice_date) || "-"
      : "",
    store: dpo.store_name || "N/A",
    supplier: dpo.supplier_name || dpo.branch_account_name || "N/A",
    requestDate: formatUiDate(dpo.date) || "-",
    date: dpo.date,
    description: dpo.description || "",
    grandTotal: dpo.total_amount || 0,
    discount: Number(dpo.discount) || 0,
    totalExpenses: (dpo.expenses || []).reduce(
      (sum: number, exp: any) => sum + (Number(exp.amount) || 0),
      0,
    ),
    status: dpo.status as "Draft" | "Order Receivable Pending" | "Completed" | "Cancelled",
    receivedBy: String(
      dpo.received_by ?? dpo.receivedBy ?? "",
    ).trim(),
    receivedAt: dpo.received_at
      ? formatUiDate(dpo.received_at) || ""
      : dpo.receivedAt
        ? formatUiDate(dpo.receivedAt) || ""
        : "",
    createdBy: dpo.createdBy || dpo.created_by || null,
    account: dpo.account || "",
    items: (dpo.items || []).map((item: any) => ({
      id: item.id,
      partId: item.part_id || item.partId || "",
      partNo: item.part_no,
      masterPartNo: item.master_part_no || item.masterPartNo || "",
      description: item.part_description || item.part_no,
      brand: item.brand || "",
      origin: item.origin || item.Part?.origin || "",
      uom: item.uom || "pcs",
      quantity: item.quantity,
      returnedQuantity: item.returned_quantity || 0,
      purchasePrice: item.purchase_price,
      amount: item.amount,
      weight: Number(item.weight ?? item.part_weight ?? 0) || 0,
      priceA:
        item.price_a !== undefined && item.price_a !== null
          ? Number(item.price_a)
          : item.priceA !== undefined && item.priceA !== null
            ? Number(item.priceA)
            : null,
      priceB:
        item.price_b !== undefined && item.price_b !== null
          ? Number(item.price_b)
          : item.priceB !== undefined && item.priceB !== null
            ? Number(item.priceB)
            : null,
    })),
  });

  // Open view dialog
  const handleView = async (order: DirectPurchaseOrder) => {
    try {
      setLoading(true);
      const response = await apiClient.getDirectPurchaseOrder(order.id) as any;

      if (response.error) {
        toast.error(response.error);
        return;
      }

      let mapped = mapDpoToViewOrder(response?.data || response);

      const enrichedItems = await Promise.all(
        mapped.items.map(async (item) => {
          if (
            item.partId &&
            (item.priceA === null ||
              item.priceA === undefined ||
              item.priceB === null ||
              item.priceB === undefined)
          ) {
            try {
              const partResponse = (await apiClient.getPart(item.partId)) as any;
              const part = partResponse?.data || partResponse;
              if (part && !part.error) {
                return {
                  ...item,
                  weight:
                    item.weight && item.weight > 0
                      ? item.weight
                      : part.weight != null
                        ? Number(part.weight)
                        : part.weight_kg != null
                          ? Number(part.weight_kg)
                          : 0,
                  priceA:
                    item.priceA ??
                    (part.price_a != null ? Number(part.price_a) : null) ??
                    (part.priceA != null ? Number(part.priceA) : null),
                  priceB:
                    item.priceB ??
                    (part.price_b != null ? Number(part.price_b) : null) ??
                    (part.priceB != null ? Number(part.priceB) : null),
                  masterPartNo:
                    item.masterPartNo ||
                    part.master_part_no ||
                    part.masterPartNo ||
                    "",
                };
              }
            } catch {
              // keep mapped values
            }
          }
          return item;
        }),
      );
      mapped = { ...mapped, items: enrichedItems };
      const drafts: Record<string, { priceA: string; priceB: string }> = {};
      for (const item of enrichedItems) {
        drafts[item.id] = {
          priceA:
            item.priceA !== null && item.priceA !== undefined
              ? String(item.priceA)
              : "",
          priceB:
            item.priceB !== null && item.priceB !== undefined
              ? String(item.priceB)
              : "",
        };
      }
      setViewItemPriceDrafts(drafts);

      setSelectedOrder(mapped);
      setShowViewDialog(true);
    } catch (error: any) {
      toast.error(`Error fetching order: ${error.message}`);
    } finally {
      setLoading(false);
    }
  };

  // Back to list
  const handleBackToList = () => {
    setPageView("list");
    setViewMode("list");
    setSelectedOrder(null);
    resetForm();
  };

  // Delete order
  const handleDeleteClick = (order: DirectPurchaseOrder) => {
    setOrderToDelete(order.id);
    setDeleteDialogOpen(true);
  };

  const handleConfirmDelete = async () => {
    if (!orderToDelete) return;

    try {
      setLoading(true);
      const response = await apiClient.deleteDirectPurchaseOrder(orderToDelete) as any;

      if (response.error) {
        toast.error(response.error);
        return;
      }

      toast.success(labels.deletedToast);

      // Warning: Stock movements are not automatically reversed (backend issue)
      toast.warning("⚠️ Important: Please verify stock movements in Stock Movement page. Associated stock entries may need manual review.", {
        duration: 6000,
      });

      setOrderToDelete(null);
      fetchOrders();
    } catch (error: any) {
      toast.error(`Error deleting order: ${error.message}`);
    } finally {
      setLoading(false);
      setDeleteDialogOpen(false);
    }
  };

  // Remove item from form
  const handleRemoveItem = (id: string) => {
    const itemToRemove = formItems.find((item) => item.id === id);
    setFormItems((prev) => prev.filter((item) => item.id !== id));
    if (focusItemSelectId === id) {
      setFocusItemSelectId(null);
    }
    // Clear history if the removed item was the one being viewed
    if (itemToRemove && itemToRemove.partId === selectedPartForHistory) {
      setSelectedPartForHistory(null);
      setSelectedHistoryRowId(null);
      setPartHistory(null);
      setHistoryBasePrices({ priceA: null, priceB: null });
    }
  };

  // Fetch part history (optional itemRowId: apply last purchase / catalog price to that line)
  const fetchPartHistory = async (
    partId: string,
    itemRowId?: string | null,
    shouldApplySuggestedPurchasePrice: boolean = true,
  ) => {
    if (!partId) {
      setPartHistory(null);
      return;
    }

    const requestId = ++partHistoryRequestIdRef.current;
    const cachedPart = parts.find((p) => p.id === partId);
    const cachedPriceA =
      cachedPart?.priceA != null ? Number(cachedPart.priceA) : null;
    const cachedPriceB =
      cachedPart?.priceB != null ? Number(cachedPart.priceB) : null;
    const cachedPriceN =
      cachedPart?.priceN != null ? Number(cachedPart.priceN) : null;

    try {
      setLoadingHistory(true);

      if (itemRowId && (cachedPriceA != null || cachedPriceB != null)) {
        setFormItems((prev) =>
          prev.map((row) =>
            row.id === itemRowId
              ? {
                  ...row,
                  priceA: cachedPriceA ?? row.priceA,
                  priceB: cachedPriceB ?? row.priceB,
                }
              : row,
          ),
        );
        setRowPriceBaselines((prev) => ({
          ...prev,
          [itemRowId]: { priceA: cachedPriceA, priceB: cachedPriceB },
        }));
        setPartHistory({
          priceA: cachedPriceA,
          priceB: cachedPriceB,
          priceN: cachedPriceN,
          lastPurchasePrice: null,
          lastPurchaseDate: null,
          lastPurchaseDpoNo: null,
        });
        setHistoryBasePrices({ priceA: cachedPriceA, priceB: cachedPriceB });
      }

      const response = (await apiClient.getLastDirectPurchaseByPart(partId, {
        order_type: isTransferIn ? "transfer_in" : "local_purchase",
      })) as any;

      if (requestId !== partHistoryRequestIdRef.current) return;
      if (response?.error) {
        throw new Error(response.error);
      }

      const priceA =
        response?.price_a != null ? Number(response.price_a) : cachedPriceA;
      const priceB =
        response?.price_b != null ? Number(response.price_b) : cachedPriceB;
      const priceN =
        response?.price_n != null ? Number(response.price_n) : cachedPriceN;
      const lastPurchasePrice =
        response?.last_purchase_price != null
          ? roundPurchasePrice(Number(response.last_purchase_price))
          : null;
      const lastPurchaseDate = response?.last_purchase_date || null;
      const lastPurchaseDpoNo = response?.last_purchase_dpo_no || null;
      const partCatalogPurchase =
        response?.catalog_purchase_price != null
          ? Number(response.catalog_purchase_price)
          : cachedPart?.purchasePrice != null
            ? Number(cachedPart.purchasePrice)
            : null;

      if (response?.brand_name) {
        setParts((currentParts) =>
          currentParts.map((p) =>
            p.id === partId && !p.brand
              ? {
                  ...p,
                  brand: response.brand_name,
                  origin: response.origin || p.origin,
                }
              : p,
          ),
        );
      }

      setPartHistory({
        priceA: priceA !== null && priceA !== undefined ? Number(priceA) : null,
        priceB: priceB !== null && priceB !== undefined ? Number(priceB) : null,
        priceN: priceN !== null && priceN !== undefined ? Number(priceN) : null,
        lastPurchasePrice: lastPurchasePrice !== null && lastPurchasePrice !== undefined ? Number(lastPurchasePrice) : null,
        lastPurchaseDate,
        lastPurchaseDpoNo,
      });
      setHistoryBasePrices({
        priceA: priceA !== null && priceA !== undefined ? Number(priceA) : null,
        priceB: priceB !== null && priceB !== undefined ? Number(priceB) : null,
      });

      // Populate the row's inline Price A / Price B inputs with the values
      // currently stored on the Part record, and remember those as the
      // baseline so we can detect user edits later. Only fill in the row
      // referenced by `itemRowId`; if the same part appears on another row
      // it keeps whatever value the user typed there.
      if (itemRowId) {
        const numericPriceA =
          priceA !== null && priceA !== undefined ? Number(priceA) : null;
        const numericPriceB =
          priceB !== null && priceB !== undefined ? Number(priceB) : null;
        setFormItems((prev) =>
          prev.map((row) =>
            row.id === itemRowId
              ? {
                  ...row,
                  priceA: numericPriceA ?? "",
                  priceB: numericPriceB ?? "",
                }
              : row,
          ),
        );
        setRowPriceBaselines((prev) => ({
          ...prev,
          [itemRowId]: {
            priceA: numericPriceA,
            priceB: numericPriceB,
          },
        }));
      }

      const suggestPurchase: number | null =
        lastPurchasePrice !== null && lastPurchasePrice !== undefined
          ? roundPurchasePrice(lastPurchasePrice)
          : partCatalogPurchase !== null && partCatalogPurchase !== undefined
            ? roundPurchasePrice(partCatalogPurchase)
            : null;

      if (
        shouldApplySuggestedPurchasePrice &&
        itemRowId &&
        suggestPurchase !== null &&
        !Number.isNaN(suggestPurchase)
      ) {
        setFormItems((prev) =>
          prev.map((row) => {
            if (row.id !== itemRowId || row.partId !== partId) {
              return row;
            }
            return { ...row, purchasePrice: suggestPurchase };
          }),
        );
      }
    } catch (error: any) {
      if (requestId !== partHistoryRequestIdRef.current) return;
      setPartHistory({
        priceA: cachedPriceA,
        priceB: cachedPriceB,
        priceN: cachedPriceN,
        lastPurchasePrice: null,
        lastPurchaseDate: null,
        lastPurchaseDpoNo: null,
      });
      setHistoryBasePrices({ priceA: cachedPriceA, priceB: cachedPriceB });
    } finally {
      if (requestId === partHistoryRequestIdRef.current) {
        setLoadingHistory(false);
      }
    }
  };

  // Update form item
  const handleUpdateItem = (id: string, field: keyof OrderItemForm, value: string | number) => {
    setFormItems((prev) =>
      prev.map((item) => {
        if (item.id === id) {
          let nextValue = value;
          if (
            field === "purchasePrice" &&
            typeof value === "number" &&
            Number.isFinite(value)
          ) {
            nextValue = roundPurchasePrice(value);
          }
          const updated = { ...item, [field]: nextValue };

          // When part is selected, also set its weight and clear purchase price so last price can apply
          if (field === "partId" && typeof value === "string") {
            if (value) {
              updated.purchasePrice = "";
              const selectedPart = parts.find((p) => p.id === value);
              if (selectedPart) {
                updated.weight = selectedPart.weight || 0;
              }
            } else {
              updated.purchasePrice = "";
              updated.weight = 0;
              setSelectedPartForHistory(null);
              setSelectedHistoryRowId(null);
              setPartHistory(null);
              setHistoryBasePrices({ priceA: null, priceB: null });
            }
          }

          // Fetch last purchase + catalog Price A/B for the selected part
          if (field === "partId") {
            if (typeof value === "string" && value) {
              setSelectedHistoryRowId(id);
              setSelectedPartForHistory(value);
              void fetchPartHistory(value, id);
            }
          }
          return updated;
        }
        return item;
      })
    );
  };

  const handleUpdatePriceFromHistory = (
    field: "priceA" | "priceB",
    value: string,
  ) => {
    const parsedValue = value === "" ? "" : Number(value);
    const normalizedValue =
      parsedValue === "" || Number.isNaN(parsedValue) ? "" : parsedValue;

    setFormItems((prev) =>
      prev.map((item) => {
        if (selectedHistoryRowId) {
          return item.id === selectedHistoryRowId
            ? { ...item, [field]: normalizedValue }
            : item;
        }
        if (selectedPartForHistory && item.partId === selectedPartForHistory) {
          return { ...item, [field]: normalizedValue };
        }
        return item;
      }),
    );

    setPartHistory((prev) => {
      if (!prev) return prev;
      const historyKey = field === "priceA" ? "priceA" : "priceB";
      return {
        ...prev,
        [historyKey]:
          normalizedValue === "" ? null : Number(normalizedValue),
      };
    });
  };

  const handleSelectHistoryRow = (item: OrderItemForm) => {
    setSelectedHistoryRowId(item.id);
    if (!item.partId) {
      setSelectedPartForHistory(null);
      setPartHistory(null);
      setHistoryBasePrices({ priceA: null, priceB: null });
      return;
    }
    setSelectedPartForHistory(item.partId);
    // Row click should not overwrite purchase price in edit/create form.
    void fetchPartHistory(item.partId, item.id, false);
  };

  // Push the row's current Price A / Price B back to the underlying Part
  // record. Skips the call when nothing has changed since the part was
  // loaded (compared against `rowPriceBaselines[rowId]`).
  const handleSaveRowPrice = async (rowId: string) => {
    const item = formItems.find((it) => it.id === rowId);
    if (!item || !item.partId) return;
    const baseline = rowPriceBaselines[rowId] || {
      priceA: null,
      priceB: null,
    };
    const currentA =
      item.priceA === "" || item.priceA === null
        ? null
        : Number(item.priceA);
    const currentB =
      item.priceB === "" || item.priceB === null
        ? null
        : Number(item.priceB);
    const aChanged = (currentA ?? null) !== (baseline.priceA ?? null);
    const bChanged = (currentB ?? null) !== (baseline.priceB ?? null);
    if (!aChanged && !bChanged) return;

    setSavingRowPrice((prev) => ({ ...prev, [rowId]: true }));
    try {
      const payload: { priceA?: number; priceB?: number } = {};
      if (aChanged && currentA !== null) payload.priceA = currentA;
      if (bChanged && currentB !== null) payload.priceB = currentB;
      if (Object.keys(payload).length === 0) return;

      const response = (await apiClient.updatePartPrices(
        item.partId,
        payload,
      )) as any;
      if (response?.error) {
        toast.error(response.error);
        return;
      }
      setRowPriceBaselines((prev) => ({
        ...prev,
        [rowId]: { priceA: currentA, priceB: currentB },
      }));
      // Keep the History sidebar's mirror of these values in sync if it's
      // still pointed at this part.
      if (selectedPartForHistory && selectedPartForHistory === item.partId) {
        setHistoryBasePrices({ priceA: currentA, priceB: currentB });
        setPartHistory((prev) =>
          prev ? { ...prev, priceA: currentA, priceB: currentB } : prev,
        );
      }
      toast.success("Price updated");
    } catch (error: any) {
      toast.error(`Error updating prices: ${error?.message || error}`);
    } finally {
      setSavingRowPrice((prev) => {
        const next = { ...prev };
        delete next[rowId];
        return next;
      });
    }
  };

  const handleSaveHistoryPrices = async () => {
    if (!selectedPartForHistory || !partHistory) return;
    try {
      const payload: { priceA?: number; priceB?: number } = {};

      if (partHistory.priceA !== null && partHistory.priceA !== undefined) {
        payload.priceA = Number(partHistory.priceA);
      }
      if (partHistory.priceB !== null && partHistory.priceB !== undefined) {
        payload.priceB = Number(partHistory.priceB);
      }

      const response = await apiClient.updatePartPrices(
        selectedPartForHistory,
        payload,
      ) as any;
      if (response?.error) {
        toast.error(response.error);
        return;
      }

      setHistoryBasePrices({
        priceA: partHistory.priceA !== null ? Number(partHistory.priceA) : null,
        priceB: partHistory.priceB !== null ? Number(partHistory.priceB) : null,
      });
      toast.success("Price updated successfully");
    } catch (error: any) {
      toast.error(`Error updating prices: ${error.message}`);
    }
  };

  // Calculate total
  // Calculate items total
  const calculateItemsTotal = () => {
    return formItems.reduce((sum, item) => {
      const price = typeof item.purchasePrice === "number" ? item.purchasePrice : 0;
      const qty = typeof item.quantity === "number" ? item.quantity : 0;
      return sum + price * qty;
    }, 0);
  };

  const calculateTotalExpenses = () => {
    return formExpenses.reduce((sum, expense) => sum + expense.amount, 0);
  };

  // Distribute total expenses across items proportionally to qty × weight
  // (or qty alone when weight is missing). Falls back to an equal split if
  // every line has zero quantity.
  const calculateDistributedExpenses = useMemo(() => {
    const totalExpenses = formExpenses.reduce((sum, expense) => sum + expense.amount, 0);
    return distributeDpoExpenses(
      formItems.map((item) => ({
        quantity: typeof item.quantity === "number" ? item.quantity : 0,
        weight: typeof item.weight === "number" ? item.weight : 0,
      })),
      totalExpenses,
    );
  }, [formItems, formExpenses]);

  const itemPartTotals = useMemo(() => {
    const totalExpenses = formExpenses.reduce((sum, expense) => sum + expense.amount, 0);

    return formItems.reduce(
      (acc, item, index) => {
        const qty = typeof item.quantity === "number" ? item.quantity : 0;
        const price = typeof item.purchasePrice === "number" ? item.purchasePrice : 0;
        const unitWeight = typeof item.weight === "number" ? item.weight : 0;
        const distributedExpense = calculateDistributedExpenses[index] || 0;
        const expensePerUnit = qty > 0 ? distributedExpense / qty : 0;
        const itemValue =
          totalExpenses > 0
            ? qty * (price + expensePerUnit)
            : qty * price;

        acc.totalQty += qty;
        acc.totalWeight += unitWeight * qty;
        acc.totalAmount += itemValue;
        return acc;
      },
      { totalQty: 0, totalWeight: 0, totalAmount: 0 },
    );
  }, [formItems, formExpenses, calculateDistributedExpenses]);

  const formExpenseLines = useMemo(
    () =>
      formItems.map((row) => ({
        quantity: typeof row.quantity === "number" ? row.quantity : 0,
        weight: typeof row.weight === "number" ? row.weight : 0,
      })),
    [formItems],
  );

  const viewItemCostPerUnit = useMemo(() => {
    if (!selectedOrder) return [];
    const totalExpenses = selectedOrder.totalExpenses ?? 0;
    const discount = Number(selectedOrder.discount) || 0;
    const discountLines = selectedOrder.items.map((item) => ({
      quantity: item.quantity,
      purchasePrice: item.purchasePrice,
    }));
    const lines = selectedOrder.items.map((item) => ({
      quantity: item.quantity,
      weight: item.weight ?? 0,
    }));
    return selectedOrder.items.map((_, index) =>
      getDpoCostPerUnit(
        getDpoDiscountedUnitPrice(discountLines, discount, index),
        lines,
        totalExpenses,
        index,
      ),
    );
  }, [selectedOrder]);

  const viewItemDiscountedUnitPrice = useMemo(() => {
    if (!selectedOrder) return [];
    const discount = Number(selectedOrder.discount) || 0;
    const discountLines = selectedOrder.items.map((item) => ({
      quantity: item.quantity,
      purchasePrice: item.purchasePrice,
    }));
    return selectedOrder.items.map((_, index) =>
      getDpoDiscountedUnitPrice(discountLines, discount, index),
    );
  }, [selectedOrder]);

  const viewItemExpensePerUnit = useMemo(() => {
    if (!selectedOrder) return [];
    const totalExpenses = selectedOrder.totalExpenses ?? 0;
    const lines = selectedOrder.items.map((item) => ({
      quantity: item.quantity,
      weight: item.weight ?? 0,
    }));
    return selectedOrder.items.map((_, index) =>
      getDpoExpensePerUnit(lines, totalExpenses, index),
    );
  }, [selectedOrder]);

  const partSelectOptions = useMemo(
    () =>
      parts.map((p) => ({
        value: p.id,
        label: [p.masterPartNo, p.partNo].filter(Boolean).join(" / "),
        description: [
          p.description || null,
          p.brand ? `Brand: ${p.brand}` : null,
          p.partNo ? `Master: ${p.partNo}` : null,
        ]
          .filter(Boolean)
          .join(" / "),
        ...buildPartSearchableSelectFields(p),
      })),
    [parts],
  );

  // Grand total: items − discount (capped at items) + expenses
  const calculateDiscountAmount = (itemsSub: number) => {
    let discountValue = formDiscount === "" ? 0 : Number(formDiscount);
    if (!Number.isFinite(discountValue) || discountValue < 0) discountValue = 0;
    discountValue = Math.min(discountValue, itemsSub);
    return Math.round(discountValue * 100) / 100;
  };

  const formDiscountLines = useMemo(
    () =>
      formItems.map((row) => ({
        quantity: typeof row.quantity === "number" ? row.quantity : 0,
        purchasePrice:
          typeof row.purchasePrice === "number" ? row.purchasePrice : 0,
      })),
    [formItems],
  );

  const formItemsSubtotal = useMemo(
    () =>
      formDiscountLines.reduce(
        (sum, row) => sum + row.quantity * row.purchasePrice,
        0,
      ),
    [formDiscountLines],
  );

  const formDiscountAmount = useMemo(
    () => calculateDiscountAmount(formItemsSubtotal),
    // formDiscount is read inside calculateDiscountAmount
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [formDiscount, formItemsSubtotal],
  );

  const calculateTotal = () => {
    const itemsSub = calculateItemsTotal();
    const disc = calculateDiscountAmount(itemsSub);
    return Math.round((itemsSub - disc + calculateTotalExpenses()) * 100) / 100;
  };

  // Add expense
  const handleAddExpense = () => {
    setFormExpenses((prev) => [
      ...prev,
      createDefaultDpoExpense(),
    ]);
  };

  // Remove expense
  const handleRemoveExpense = (id: string) => {
    setFormExpenses((prev) => prev.filter((expense) => expense.id !== id));
  };

  // Update expense
  const handleUpdateExpense = (id: string, field: keyof ExpenseForm, value: string | number) => {
    setFormExpenses((prev) =>
      prev.map((expense) =>
        expense.id === id ? { ...expense, [field]: value } : expense
      )
    );
  };

  // Save order
  const handleSave = async () => {
    if (isTransferIn) {
      if (!formBranch) {
        toast.error("Please select a branch");
        return;
      }
    } else if (!formSupplier) {
      toast.error("Please select a supplier");
      return;
    }
    if (formItems.length === 0) {
      toast.error("Please add at least one item");
      return;
    }

    const validItems = formItems.filter((item) => {
      const qty = typeof item.quantity === "number" ? item.quantity : 0;
      return item.partId && qty > 0;
    });
    if (validItems.length === 0) {
      toast.error("Please select at least one part with quantity");
      return;
    }

    // Validate expenses: description is required when amount > 0
    const invalidExpenses = formExpenses.filter((exp) => {
      const amount = Number(exp.amount) || 0;
      const hasDescription = !!exp.description && exp.description.trim() !== "";
      return amount > 0 && !hasDescription;
    });
    if (invalidExpenses.length > 0) {
      toast.error("Please enter expense description when amount is greater than zero");
      return;
    }

    try {
      setLoading(true);

      // Store current part ID for history refresh
      const currentPartId = selectedPartForHistory;

      const itemsSubtotal = validItems.reduce((sum, item) => {
        const qty = typeof item.quantity === "number" ? item.quantity : 0;
        const price = typeof item.purchasePrice === "number" ? item.purchasePrice : 0;
        return sum + qty * price;
      }, 0);
      const discountVal = calculateDiscountAmount(itemsSubtotal);

      const dpoData = {
        dpo_number: viewMode === "edit" && selectedOrder ? selectedOrder.dpoNo : (formItems.length > 0 ? generateDpoNo() : undefined),
        date: format(formRequestDate, "yyyy-MM-dd"),
        invoice_no: formInvoiceNo || undefined,
        invoice_date: formInvoiceDate
          ? format(formInvoiceDate, "yyyy-MM-dd")
          : undefined,
        store_id: formStore || undefined,
        order_type: isTransferIn ? "transfer_in" : "local_purchase",
        branch_account_id: isTransferIn ? formBranch || undefined : undefined,
        supplier_id: isTransferIn ? undefined : formSupplier || undefined,
        account: isTransferIn ? undefined : formAccount || undefined,
        description: formDescription || undefined,
        status: "Order Receivable Pending",
        discount: discountVal,
        items: validItems.map((item) => {
          const qty = typeof item.quantity === "number" ? item.quantity : 0;
          const price = roundPurchasePrice(
            typeof item.purchasePrice === "number" ? item.purchasePrice : 0,
          );

          // Price A / Price B / Price N are persisted to the Part record by
          // the inline blur handler (`handleSaveRowPrice`), so they are
          // intentionally NOT included here to avoid a second write/snapshot
          // on the DPO line item every time the form is saved.
          return {
            part_id: item.partId,
            quantity: qty,
            purchase_price: price,
            amount: price * qty,
          };
        }),
        expenses: formExpenses.length > 0 ? formExpenses
          .filter((exp) => exp.expenseType && exp.payableAccount && exp.amount > 0)
          .map((exp) => ({
            expense_type: exp.expenseType,
            payable_account: exp.payableAccount,
            description: exp.description || undefined,
            amount: exp.amount,
          })) : undefined,
      };

      let response: any;
      if (viewMode === "edit" && selectedOrder) {
        response = await apiClient.updateDirectPurchaseOrder(selectedOrder.id, dpoData) as any;
      } else {
        response = await apiClient.createDirectPurchaseOrder(dpoData) as any;
      }

      if (response.error) {
        toast.error(response.error);
        return;
      }

      // Show simple success message
      // Vouchers (JV/PV) are only created when the store manager receives/approves the order
      const successMessage = viewMode === "edit"
        ? labels.updatedToast
        : labels.createdToast;
      toast.success(successMessage);

      // Refresh history if a part was selected
      if (currentPartId) {
        // Wait a bit for the database to update, then refresh history
        setTimeout(() => {
          fetchPartHistory(currentPartId);
        }, 500);
      }

      handleBackToList();
      fetchOrders();
    } catch (error: any) {
      toast.error(`Error saving order: ${error.message}`);
    } finally {
      setLoading(false);
    }
  };

  // Handle payment - create Payment Voucher (PV)
  const handlePaymentClick = (order: DirectPurchaseOrder) => {
    setSelectedOrder(order);
    setPaymentAmount(order.grandTotal);
    setPaymentBankAccount("");
    setPaymentDate(new Date());
    setPaymentDescription(`Payment for DPO ${order.dpoNo}`);
    setShowPaymentDialog(true);
  };

  const handlePaymentSubmit = async () => {
    if (!selectedOrder) {
      toast.error("No order selected");
      return;
    }

    if (!paymentBankAccount) {
      toast.error("Please select a Bank or Cash account");
      return;
    }

    const amount = typeof paymentAmount === "number" ? paymentAmount : parseFloat(String(paymentAmount)) || 0;
    if (amount <= 0) {
      toast.error("Payment amount must be greater than 0");
      return;
    }

    try {
      setLoading(true);

      // Use shared base URL so Dev-Koncepts hits /dev-koncepts/api, not main app /api
      const API_BASE_URL = getApiBaseUrl();

      const paymentPayload = {
        amount,
        cashBankAccountId: paymentBankAccount,
        paymentDate: format(paymentDate, "yyyy-MM-dd"),
        description: paymentDescription || undefined,
      };

      const response = await fetch(`${API_BASE_URL}/inventory/direct-purchase-orders/${selectedOrder.id}/payment`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        credentials: 'include',
        body: JSON.stringify(paymentPayload),
      });

      const result = await response.json();

      if (!response.ok || result.error) {
        const errorMsg = result.error || result.message || `HTTP ${response.status}: ${response.statusText}` || "Failed to create payment voucher";
        toast.error(errorMsg);
        setLoading(false);
        return;
      }

      const voucherData = result.data || result;
      const voucherNumber = voucherData?.voucherNumber || 'PV';
      toast.success(`Payment Voucher ${voucherNumber} created successfully!`);

      // Reset payment form
      setPaymentAmount("");
      setPaymentBankAccount("");
      setPaymentDate(new Date());
      setPaymentDescription("");
      setShowPaymentDialog(false);
      setLoading(false);

      // Refresh orders
      fetchOrders();

      // Refresh view if dialog is open
      if (showViewDialog && selectedOrder) {
        const updatedOrder = await apiClient.getDirectPurchaseOrder(selectedOrder.id) as any;
        if (!updatedOrder.error) {
          setSelectedOrder(mapDpoToViewOrder(updatedOrder?.data || updatedOrder));
        }
      }
    } catch (error: any) {
      toast.error(`Error processing payment: ${error.message}`);
    } finally {
      setLoading(false);
    }
  };

  // Handle print - change status to Completed and create stock
  const handlePrint = async (order: DirectPurchaseOrder) => {
    if (order.status === "Completed") {
      toast.info("Order is already completed");
      return;
    }

    try {
      setLoading(true);
      // Update status to Completed
      const detail = (await apiClient.getDirectPurchaseOrder(order.id)) as any;
      const dpo = detail?.data || detail;

      const response = await apiClient.updateDirectPurchaseOrder(order.id, {
        status: "Completed",
        order_type: dpo?.order_type || dpo?.orderType,
        branch_account_id: dpo?.branch_account_id || dpo?.branchAccountId,
      }) as any;

      if (response.error) {
        toast.error(response.error);
        return;
      }

      toast.success("Order marked as Completed. Stock has been added.");
      fetchOrders();

      // Close view dialog if open and refresh selected order
      if (showViewDialog && selectedOrder) {
        const updatedOrder = await apiClient.getDirectPurchaseOrder(order.id) as any;
        if (!updatedOrder.error) {
          setSelectedOrder(mapDpoToViewOrder(updatedOrder?.data || updatedOrder));
        }
      }
    } catch (error: any) {
      toast.error(`Error updating order: ${error.message}`);
    } finally {
      setLoading(false);
    }
  };

  const handlePrintDocument = (order: DirectPurchaseOrder) => {
    const printInput = {
      title: isTransferIn ? "Stock In" : "Local Purchase Order",
      orderNumberLabel: labels.orderNumberLabel,
      partyFieldLabel: labels.partyFieldLabel,
      orderNo: order.dpoNo,
      store: order.store,
      branch: order.supplier,
      requestDate: order.date || order.requestDate,
      invoiceNo: order.invoiceNo,
      invoiceDate: order.invoiceDate,
      status: order.status,
      remarks: order.description,
      discount: order.discount,
      totalExpenses: order.totalExpenses,
      grandTotal: order.grandTotal,
      createdBy: order.createdBy || null,
      receivedBy: order.receivedBy || null,
      items: order.items.map((item) => ({
        partNo: item.partNo,
        masterPartNo: item.masterPartNo,
        description: item.description,
        brand: item.brand,
        uom: item.uom,
        quantity: item.quantity,
        purchasePrice: item.purchasePrice,
        amount: item.amount,
      })),
    };
    const opened = isTransferIn
      ? printTransferInPdf(printInput)
      : printLocalPurchaseOrderPdf(printInput);
    if (!opened) {
      toast.error("Please allow pop-ups to print");
    }
  };

  const handlePrintOrderFromList = async (order: DirectPurchaseOrder) => {
    try {
      setLoading(true);
      const response = (await apiClient.getDirectPurchaseOrder(order.id)) as any;
      if (response?.error) {
        toast.error(response.error);
        return;
      }
      handlePrintDocument(mapDpoToViewOrder(response?.data || response));
    } catch (error: any) {
      toast.error(error?.message || "Failed to load order for print");
    } finally {
      setLoading(false);
    }
  };

  const handleViewItemPriceChange = (
    itemId: string,
    field: "priceA" | "priceB",
    value: string,
  ) => {
    setViewItemPriceDrafts((prev) => ({
      ...prev,
      [itemId]: {
        priceA: prev[itemId]?.priceA ?? "",
        priceB: prev[itemId]?.priceB ?? "",
        [field]: value,
      },
    }));
  };

  const handleUpdateAllViewItemPrices = async () => {
    if (!selectedOrder) return;

    type PriceChange = {
      itemId: string;
      partId: string;
      priceA: number;
      priceB: number;
      label: string;
    };

    const changes: PriceChange[] = [];
    for (const item of selectedOrder.items) {
      const partId = String(item.partId || "").trim();
      if (!partId) continue;
      const draft = viewItemPriceDrafts[item.id];
      if (!draft) continue;

      const priceA = Number.parseFloat(draft.priceA);
      const priceB = Number.parseFloat(draft.priceB);
      if (
        !Number.isFinite(priceA) ||
        priceA < 0 ||
        !Number.isFinite(priceB) ||
        priceB < 0
      ) {
        toast.error(
          `Enter valid non-negative Price A / B for ${
            item.masterPartNo || item.partNo || "item"
          }.`,
        );
        return;
      }

      const originalA = Number(item.priceA ?? 0) || 0;
      const originalB = Number(item.priceB ?? 0) || 0;
      if (
        Math.abs(priceA - originalA) < 0.00005 &&
        Math.abs(priceB - originalB) < 0.00005
      ) {
        continue;
      }

      changes.push({
        itemId: item.id,
        partId,
        priceA,
        priceB,
        label:
          [item.masterPartNo, item.partNo].filter(Boolean).join(" | ") ||
          partId,
      });
    }

    if (changes.length === 0) {
      toast.info("Edit Price A or Price B on one or more items first.");
      return;
    }

    setUpdatingViewPrices(true);
    try {
      const results = await Promise.allSettled(
        changes.map((change) =>
          apiClient.updatePartPrices(change.partId, {
            priceA: change.priceA,
            priceB: change.priceB,
          }),
        ),
      );

      const failed: string[] = [];
      const succeeded = new Set<string>();
      results.forEach((result, index) => {
        const change = changes[index];
        if (result.status === "rejected") {
          failed.push(change.label);
          return;
        }
        const value = result.value as any;
        if (value?.error) {
          failed.push(change.label);
          return;
        }
        succeeded.add(change.itemId);
      });

      if (succeeded.size > 0) {
        setSelectedOrder((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            items: prev.items.map((item) => {
              const change = changes.find((c) => c.itemId === item.id);
              if (!change || !succeeded.has(item.id)) return item;
              return {
                ...item,
                priceA: change.priceA,
                priceB: change.priceB,
              };
            }),
          };
        });
        setViewItemPriceDrafts((prev) => {
          const next = { ...prev };
          for (const change of changes) {
            if (!succeeded.has(change.itemId)) continue;
            next[change.itemId] = {
              priceA: String(change.priceA),
              priceB: String(change.priceB),
            };
          }
          return next;
        });
      }

      if (failed.length > 0) {
        toast.error(`Failed to update prices for: ${failed.join(", ")}`);
      } else {
        toast.success(
          `Updated Price A / B for ${succeeded.size} item${
            succeeded.size === 1 ? "" : "s"
          }.`,
        );
      }
    } catch (error: any) {
      toast.error(error?.message || "Failed to update prices");
    } finally {
      setUpdatingViewPrices(false);
    }
  };

  // Handle return click
  const handleReturnClick = async (order: DirectPurchaseOrder) => {
    try {
      setLoading(true);
      const response = await apiClient.getDirectPurchaseOrder(order.id) as any;
      if (response.error) {
        toast.error(response.error);
        return;
      }

      const dpo = response;
      setReturnDpoData(dpo);
      setReturnDate(new Date());
      setReturnReason("");
      setReturnAccount(dpo.account_id || "");
      setReturnDeduction(0);

      // Fetch existing returns to calculate available qty
      const returnsRes = await apiClient.getDpoReturns({ dpo_id: order.id, status: "approved" }) as any;
      const approvedReturns = returnsRes.data || [];
      const completedRes = await apiClient.getDpoReturns({ dpo_id: order.id, status: "completed" }) as any;
      const completedReturns = completedRes.data || [];
      const allReturns = [...approvedReturns, ...completedReturns];

      const returnedQtys: Record<string, number> = {};
      allReturns.forEach((ret: any) => {
        (ret.DirectPurchaseOrderReturnItem || []).forEach((item: any) => {
          returnedQtys[item.partId] = (returnedQtys[item.partId] || 0) + item.returnQuantity;
        });
      });

      const partIds = (dpo.items || []).map((item: any) => item.part_id).filter(Boolean);
      const stockByPart: Record<string, number> = {};
      await Promise.all(
        partIds.map(async (partId: string) => {
          try {
            const balanceRes: any = await apiClient.getStockBalance(partId);
            const balanceData = balanceRes?.data || balanceRes;
            stockByPart[partId] = Number(
              balanceData?.current_stock ?? balanceData?.currentStock ?? 0,
            );
          } catch {
            stockByPart[partId] = 0;
          }
        }),
      );

      setReturnItems((dpo.items || []).map((item: any) => {
        const alreadyReturned = returnedQtys[item.part_id] || 0;
        const currentStock = stockByPart[item.part_id] ?? 0;
        return {
          partId: item.part_id,
          partNo: item.part_no,
          masterPartNo: item.master_part_no || item.masterPartNo || "",
          description: item.part_description || "",
          brand: item.brand || "",
          purchasedQty: item.quantity,
          alreadyReturned,
          availableToReturn: item.quantity - alreadyReturned,
          currentStock,
          purchasePrice: item.purchase_price,
          returnQty: 0,
          total: 0,
          remarks: "",
        };
      }));

      setShowReturnDialog(true);
    } catch (error: any) {
      toast.error(`Error fetching DPO details: ${error.message}`);
    } finally {
      setLoading(false);
    }
  };

  const handleReturnSubmit = async () => {
    const itemsToReturn = returnItems.filter(item => item.returnQty > 0);
    if (itemsToReturn.length === 0) {
      toast.error("Please enter return quantity for at least one item");
      return;
    }

    const overStock = itemsToReturn.find(
      (item) => item.returnQty > Number(item.currentStock ?? 0),
    );
    if (overStock) {
      toast.error(
        `Return qty for ${overStock.partNo} (${overStock.returnQty}) exceeds item stock (${overStock.currentStock ?? 0})`,
      );
      return;
    }

    try {
      setLoading(true);
      const payload = {
        dpo_id: returnDpoData.id,
        return_date: returnDate.toISOString(),
        reason: returnReason,
        account_id: returnAccount,
        deduction: returnDeduction,
        items: itemsToReturn.map(item => ({
          part_id: item.partId,
          return_quantity: item.returnQty,
        })),
      };

      const response = await apiClient.createDpoReturn(payload) as any;
      if (response.error) {
        toast.error(response.error);
        return;
      }

      toast.success(
        response.jvVoucherNumber
          ? response.rvVoucherNumber
            ? `LPO Return created — ${response.jvVoucherNumber}, ${response.rvVoucherNumber}`
            : `LPO Return created — ${response.jvVoucherNumber}`
          : returnAccount
            ? "LPO Return created with JV and receipt voucher"
            : "LPO Return created with JV (supplier payable / inventory)",
      );
      setShowReturnDialog(false);
      navigate("/inventory/dpo-return");
    } catch (error: any) {
      toast.error(`Error creating return: ${error.message}`);
    } finally {
      setLoading(false);
    }
  };

  const updateReturnQty = (partId: string, qty: number) => {
    const target = returnItems.find((item) => item.partId === partId);
    if (!target) return;

    const stock = Number(target.currentStock ?? 0);
    const maxAllowed = Math.min(target.availableToReturn, stock);
    let finalQty = Math.max(0, qty);

    if (qty > stock) {
      toast.error(
        `Return quantity cannot exceed item stock (${stock}) for ${target.partNo}`,
      );
      finalQty = maxAllowed;
    } else if (qty > target.availableToReturn) {
      toast.error(
        `Return quantity cannot exceed remaining qty (${target.availableToReturn}) for ${target.partNo}`,
      );
      finalQty = maxAllowed;
    } else {
      finalQty = Math.min(finalQty, maxAllowed);
    }

    setReturnItems((prev) =>
      prev.map((item) =>
        item.partId === partId
          ? {
              ...item,
              returnQty: finalQty,
              total: finalQty * item.purchasePrice,
            }
          : item,
      ),
    );
  };

  const totalReturnAmount = useMemo(() => {
    return returnItems.reduce((sum, item) => sum + item.total, 0);
  }, [returnItems]);

  // Get status badge variant
  const getStatusBadge = (status: string) => {
    switch (status) {
      case "Completed":
      case "Received":
        return <Badge className="bg-emerald-500/10 text-emerald-500 hover:bg-emerald-500/20">{status}</Badge>;
      case "Order Receivable Pending":
        return <Badge className="bg-primary/10 text-primary hover:bg-primary/20">{status}</Badge>;
      case "Draft":
        return <Badge variant="secondary">{status}</Badge>;
      case "Cancelled":
        return <Badge variant="destructive">{status}</Badge>;
      default:
        return <Badge variant="outline">{status}</Badge>;
    }
  };

  // Render list view
  const renderListView = () => (
    <div className="space-y-4">

      {/* Orders Card */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between gap-3">
            <CardTitle className="text-lg font-semibold">
              {labels.allOrdersTitle} ({filteredOrders.length})
            </CardTitle>
            {canCreate && (
              <Button type="button" size="sm" onClick={handleNewOrder}>
                <Plus className="w-4 h-4 mr-1" />
                {labels.newButton}
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {/* Search and Filter */}
          <div className="flex flex-col sm:flex-row gap-3 mb-4">
            <div className="relative flex-1 max-w-xs w-full sm:w-auto">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="pl-9 w-full"
              />
            </div>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-full sm:w-40">
                <SelectValue placeholder="All Status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Status</SelectItem>
                <SelectItem value="Order Receivable Pending">Order Receivable Pending</SelectItem>
                <SelectItem value="Completed">Completed</SelectItem>
                <SelectItem value="Received">Received</SelectItem>
                <SelectItem value="Draft">Draft</SelectItem>
                <SelectItem value="Cancelled">Cancelled</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Table */}
          {loading ? (
            <div className="text-center py-12 text-muted-foreground">
              Loading...
            </div>
          ) : paginatedOrders.length > 0 ? (
            <div className="rounded-md border overflow-x-auto -mx-1 sm:mx-0">
              <div className="min-w-[800px] sm:min-w-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <ListNumberHeader />
                      <TableHead className="min-w-[120px]">{labels.orderNumberLabel}</TableHead>
                      <TableHead className="min-w-[120px]">Invoice No.</TableHead>
                      <TableHead className="min-w-[110px]">Invoice Date</TableHead>
                      <TableHead className="min-w-[140px]">{labels.partyColumnLabel}</TableHead>
                      <TableHead className="min-w-[110px]">Request Date</TableHead>
                      <TableHead className="min-w-[150px]">Remarks</TableHead>
                      <TableHead className="text-right min-w-[120px]">Grand Total</TableHead>
                      {!isTransferIn ? (
                        <TableHead className="min-w-[140px]">Receiver</TableHead>
                      ) : null}
                      <TableHead className="min-w-[140px]">Status</TableHead>
                      <TableHead className="text-center min-w-[120px]">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {paginatedOrders.map((order, index) => (
                      <TableRow key={order.id}>
                        <ListNumberCell
                          index={index}
                          page={currentPage}
                          pageSize={itemsPerPage}
                          total={totalRecords}
                        />
                        <TableCell className="font-medium">
                          {isTransferIn
                            ? order.dpoNo
                            : formatLocalPurchaseListNo(order.dpoNo)}
                        </TableCell>
                        <TableCell>{order.invoiceNo || "-"}</TableCell>
                        <TableCell>{order.invoiceDate || "-"}</TableCell>
                        <TableCell>{order.supplier || "-"}</TableCell>
                        <TableCell>{order.requestDate}</TableCell>
                        <TableCell className="max-w-[200px] truncate">{order.description || "-"}</TableCell>
                        <TableCell className="text-right font-medium">
                          {order.grandTotal.toLocaleString("en-PK", {
                            style: "currency",
                            currency: "PKR",
                            minimumFractionDigits: isTransferIn ? 0 : 2,
                            maximumFractionDigits: isTransferIn ? 0 : 2,
                          })}
                        </TableCell>
                        {!isTransferIn ? (
                          <TableCell>
                            {order.receivedBy?.trim() || "-"}
                          </TableCell>
                        ) : null}
                        <TableCell>{getStatusBadge(order.status)}</TableCell>
                        <TableCell>
                          <div className="flex items-center justify-center gap-1">
                            <ActionButtonTooltip label="View" variant="view">
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => handleView(order)}
                                className="h-8 w-8"
                              >
                                <Eye className="h-4 w-4" />
                              </Button>
                            </ActionButtonTooltip>
                            <ActionButtonTooltip label="Print" variant="view">
                              <Button
                                variant="outline"
                                size="icon"
                                onClick={() => void handlePrintOrderFromList(order)}
                                className={PRINT_ICON_BUTTON_CLASS}
                                disabled={loading}
                              >
                                <Printer className="h-4 w-4" />
                              </Button>
                            </ActionButtonTooltip>
                            {(order.status === "Completed" || order.status === "Received") && (
                              <ActionButtonTooltip label="Return" variant="edit">
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  onClick={() => handleReturnClick(order)}
                                  className="h-8 w-8 text-primary hover:text-primary"
                                >
                                  <Undo2 className="h-4 w-4" />
                                </Button>
                              </ActionButtonTooltip>
                            )}
                            {canEdit && order.status !== "Completed" && order.status !== "Received" && (
                              <ActionButtonTooltip label="Edit" variant="edit">
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  onClick={() => handleEdit(order)}
                                  className="h-8 w-8"
                                >
                                  <Edit className="h-4 w-4" />
                                </Button>
                              </ActionButtonTooltip>
                            )}
                            {canDelete && order.status !== "Completed" && order.status !== "Received" && (
                              <ActionButtonTooltip label="Delete" variant="delete">
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  onClick={() => handleDeleteClick(order)}
                                  className="h-8 w-8 text-destructive hover:text-destructive"
                                >
                                  <Trash className="h-4 w-4" />
                                </Button>
                              </ActionButtonTooltip>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
          ) : (
            <div className="text-center py-12 text-muted-foreground">
              No local purchase orders found. Create one to get started.
            </div>
          )}

          {/* Pagination */}
          {totalRecords > 0 && (
            <div className="flex flex-col sm:flex-row items-center justify-between gap-4 mt-4">
              <p className="text-sm text-muted-foreground text-center sm:text-left">
                Showing {(currentPage - 1) * itemsPerPage + 1} to{" "}
                {Math.min(currentPage * itemsPerPage, totalRecords)} of {totalRecords} entries
              </p>
              <div className="flex items-center gap-2">
                <span className="text-sm text-muted-foreground">Rows per page:</span>
                <Select
                  value={String(itemsPerPage)}
                  onValueChange={(value) => {
                    setItemsPerPage(Number(value));
                    setCurrentPage(1);
                  }}
                >
                  <SelectTrigger className="w-24 h-8">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {DPO_LIST_PAGE_SIZE_OPTIONS.map((size) => (
                      <SelectItem key={size} value={String(size)}>
                        {size}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  disabled={currentPage === 1}
                >
                  Previous
                </Button>
                <span className="text-sm px-2">
                  Page {currentPage} of {totalPages}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                  disabled={currentPage === totalPages}
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );

  // Render history sidebar
  const renderHistorySidebar = () => {
    const selectedPart = selectedPartForHistory ? parts.find((p) => p.id === selectedPartForHistory) : null;
    const hasHistoryPriceChanges =
      !!partHistory &&
      ((partHistory.priceA ?? null) !== (historyBasePrices.priceA ?? null) ||
        (partHistory.priceB ?? null) !== (historyBasePrices.priceB ?? null));

    return (
      <Card className="w-full lg:w-80 h-fit lg:sticky lg:top-4">
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold">Purchase History</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {selectedPart ? (
            <div className="pb-3 border-b">
              <p className="text-sm font-medium text-foreground">{selectedPart.partNo}</p>
              <p className="text-xs text-muted-foreground">{selectedPart.description}</p>
            </div>
          ) : (
            <div className="pb-3 border-b">
              <p className="text-sm text-muted-foreground">Select a part to view history</p>
            </div>
          )}

          {loadingHistory ? (
            <div className="text-center py-4 text-muted-foreground text-sm">Loading...</div>
          ) : !selectedPartForHistory || !partHistory ? (
            <div className="text-center py-8 text-muted-foreground text-sm">
              <p>No part selected</p>
              <p className="text-xs mt-1">Select a part from the items table to view purchase history</p>
            </div>
          ) : (
            <div className="space-y-3">
              {/* Last Direct Purchase Cost Price (including expenses) */}
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Cost Price</Label>
                <div className="flex items-center justify-between">
                  <p className="text-sm font-medium">
                    {partHistory.lastPurchasePrice !== null
                      ? `Rs ${formatPurchasePrice(partHistory.lastPurchasePrice)}`
                      : "N/A"}
                  </p>
                  {partHistory.lastPurchaseDpoNo && (
                    <p className="text-xs text-muted-foreground">{partHistory.lastPurchaseDpoNo}</p>
                  )}
                </div>
                <p className="text-[10px] text-muted-foreground italic">Includes distributed expenses</p>
                {partHistory.lastPurchaseDate && (
                  <p className="text-xs text-muted-foreground">
                    {formatUiDate(partHistory.lastPurchaseDate) || "-"}
                  </p>
                )}
              </div>

              <div className="border-t pt-3 space-y-2">
                {/* Price A */}
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">Price A</Label>
                  <Input
                    type="number"
                    min="0"
                    step="0.01"
                    value={partHistory.priceA ?? ""}
                    onChange={(e) =>
                      handleUpdatePriceFromHistory("priceA", e.target.value)
                    }
                    placeholder="Enter Price A"
                    className="h-8"
                  />
                </div>

                {/* Price B */}
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">Price B</Label>
                  <Input
                    type="number"
                    min="0"
                    step="0.01"
                    value={partHistory.priceB ?? ""}
                    onChange={(e) =>
                      handleUpdatePriceFromHistory("priceB", e.target.value)
                    }
                    placeholder="Enter Price B"
                    className="h-8"
                  />
                </div>

                {/* Price N */}
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">Price N</Label>
                  <p className="text-sm font-medium">
                    {(partHistory.priceN !== null && partHistory.priceN !== undefined && !isNaN(Number(partHistory.priceN)))
                      ? Number(partHistory.priceN).toLocaleString("en-PK", { style: "currency", currency: "PKR" })
                      : "N/A"}
                  </p>
                </div>
              </div>

              {/* Update Price Button */}
              {selectedPart && (
                <div className="border-t pt-3">
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full gap-2"
                    onClick={handleSaveHistoryPrices}
                    disabled={!hasHistoryPriceChanges}
                  >
                    <Edit className="w-4 h-4" />
                    Update Price
                  </Button>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    );
  };

  // Render create/edit view
  const renderCreateEditView = () => (
    <div className="flex flex-col gap-4">
      <div className="flex-1 space-y-4 min-w-0">

        {/* Form Card */}
        <Card>
          <CardContent className="pt-6">
            {/* Header Fields */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4 mb-6">
              {!isTransferIn && (
                <div className="space-y-2">
                  <Label>PO NO</Label>
                  <Input
                    value={viewMode === "edit" && selectedOrder ? selectedOrder.dpoNo : generateDpoNo()}
                    disabled
                    className="bg-muted"
                  />
                </div>
              )}
              <div className="space-y-2">
                <Label>Request Date</Label>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      variant="outline"
                      className={cn(
                        "w-full justify-start text-left font-normal",
                        !formRequestDate && "text-muted-foreground"
                      )}
                    >
                      <Calendar className="mr-2 h-4 w-4" />
                      {formRequestDate ? formatUiDate(formRequestDate) : "Select date"}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0" align="start">
                    <CalendarComponent
                      mode="single"
                      selected={formRequestDate}
                      onSelect={(date) => date && setFormRequestDate(date)}
                      initialFocus
                    />
                  </PopoverContent>
                </Popover>
              </div>
              <div className="space-y-2">
                <Label>Invoice No</Label>
                <Input
                  value={formInvoiceNo}
                  onChange={(e) => setFormInvoiceNo(e.target.value)}
                  placeholder="Enter invoice no..."
                />
              </div>
              <div className="space-y-2">
                <Label>Invoice Date</Label>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      variant="outline"
                      className={cn(
                        "w-full justify-start text-left font-normal",
                        !formInvoiceDate && "text-muted-foreground",
                      )}
                    >
                      <Calendar className="mr-2 h-4 w-4" />
                      {formInvoiceDate
                        ? formatUiDate(formInvoiceDate)
                        : "Select date"}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0" align="start">
                    <CalendarComponent
                      mode="single"
                      selected={formInvoiceDate}
                      onSelect={(date) => setFormInvoiceDate(date)}
                      initialFocus
                    />
                  </PopoverContent>
                </Popover>
              </div>
              <div className="space-y-2">
                <Label>{labels.partyFieldLabel}</Label>
                {isTransferIn ? (
                  <SearchableSelect
                    options={branchAccounts}
                    value={formBranch}
                    onValueChange={setFormBranch}
                    placeholder="Select branch..."
                  />
                ) : (
                  <SearchableSelect
                    options={suppliers}
                    value={formSupplier}
                    onValueChange={setFormSupplier}
                    placeholder="Select supplier..."
                  />
                )}
              </div>
              <div className="space-y-2">
                <Label>Remarks</Label>
                <Input
                  value={formDescription}
                  onChange={(e) => setFormDescription(e.target.value)}
                  placeholder="Enter remarks..."
                />
              </div>
            </div>

            {/* Item Parts Section */}
            <Card className="mb-6">
              <CardHeader className="py-3">
                <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                  <CardTitle className="text-base font-medium">Item Parts</CardTitle>
                  <Button onClick={handleAddItem} className="bg-primary hover:bg-primary/90 text-primary-foreground w-full sm:w-auto">
                    <Plus className="w-4 h-4 mr-2" />
                    <span className="hidden sm:inline">Add New Item (Alt + Z)</span>
                    <span className="sm:hidden">Add Item (Alt + Z)</span>
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                {formItems.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground">
                    <p>No items added yet</p>
                    {/* <p className="text-sm">Click "Add New Item" to add items</p> */}
                  </div>
                ) : (
                  <div className="space-y-3">
                    {/* Mobile / tablet: stacked item cards */}
                    <div className="space-y-3 lg:hidden">
                      {formItems.map((item, index) => {
                        const selectedPart = parts.find((p) => p.id === item.partId);
                        const qty = typeof item.quantity === "number" ? item.quantity : 0;
                        const price = typeof item.purchasePrice === "number" ? item.purchasePrice : 0;
                        const unitWeight = typeof item.weight === "number" ? item.weight : 0;
                        const lineTotalWeight = qty * unitWeight;
                        const distributedExpense = calculateDistributedExpenses[index] || 0;
                        const expensePerUnit = qty > 0 ? distributedExpense / qty : 0;
                        const totalExpenses = calculateTotalExpenses();
                        const itemValue =
                          totalExpenses > 0
                            ? qty * (price + expensePerUnit)
                            : qty * price;

                        return (
                          <div
                            key={item.id}
                            onClick={() => handleSelectHistoryRow(item)}
                            className={cn(
                              "rounded-lg border border-border p-3 space-y-3 cursor-pointer",
                              selectedHistoryRowId === item.id && "bg-muted/40 ring-1 ring-primary/30",
                            )}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-semibold text-muted-foreground">
                                #{index + 1}
                              </span>
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleRemoveItem(item.id);
                                }}
                                className="h-8 w-8 text-destructive hover:text-destructive shrink-0"
                              >
                                <Trash className="h-4 w-4" />
                              </Button>
                            </div>

                            <div className="space-y-1.5">
                              <Label className="text-xs text-muted-foreground">Part</Label>
                              <SearchableSelect
                                options={partSelectOptions}
                                value={item.partId}
                                onValueChange={(value) => handleUpdateItem(item.id, "partId", value)}
                                placeholder="Select part..."
                                autoOpen={focusItemSelectId === item.id}
                                onAutoOpenHandled={() => setFocusItemSelectId(null)}
                              />
                            </div>

                            <div className="grid grid-cols-2 gap-2 text-xs text-muted-foreground">
                              <div>
                                <span className="block mb-0.5">Brand</span>
                                <BrandOriginCell
                                  brand={selectedPart?.brand}
                                  origin={selectedPart?.origin}
                                />
                              </div>
                              <div>
                                <span className="block mb-0.5">UoM</span>
                                <span className="text-foreground font-medium">
                                  {selectedPart?.uom || "-"}
                                </span>
                              </div>
                            </div>

                            <div className="grid grid-cols-2 gap-2">
                              <div className="space-y-1.5">
                                <Label className="text-xs text-muted-foreground">Qty</Label>
                                <Input
                                  type="number"
                                  min="1"
                                  value={item.quantity === "" ? "" : item.quantity}
                                  onChange={(e) =>
                                    handleUpdateItem(
                                      item.id,
                                      "quantity",
                                      e.target.value === "" ? "" : parseInt(e.target.value) || "",
                                    )
                                  }
                                  onClick={(e) => e.stopPropagation()}
                                  className="w-full"
                                />
                              </div>
                              <div className="space-y-1.5">
                                <Label className="text-xs text-muted-foreground">Purchase Price</Label>
                                <Input
                                  type="number"
                                  min="0"
                                  step="1"
                                  value={item.purchasePrice === "" ? "" : item.purchasePrice}
                                  onChange={(e) =>
                                    handleUpdateItem(
                                      item.id,
                                      "purchasePrice",
                                      e.target.value === ""
                                        ? ""
                                        : roundPurchasePrice(parseFloat(e.target.value) || 0),
                                    )
                                  }
                                  onClick={(e) => e.stopPropagation()}
                                  className="w-full"
                                />
                              </div>
                              <div className="space-y-1.5">
                                <Label className="text-xs text-muted-foreground">Disc. Price</Label>
                                <div className="h-10 flex items-center rounded-md border border-input bg-muted/40 px-3 text-sm tabular-nums font-medium">
                                  {formatDpoMoney(
                                    getDpoDiscountedUnitPrice(
                                      formDiscountLines,
                                      formDiscountAmount,
                                      index,
                                    ),
                                  )}
                                </div>
                              </div>
                              <div className="space-y-1.5">
                                <Label className="text-xs text-muted-foreground">Cost / Unit</Label>
                                <div className="h-10 flex items-center rounded-md border border-input bg-muted/40 px-3 text-sm tabular-nums font-medium">
                                  {formatDpoMoney(
                                    getDpoCostPerUnit(
                                      getDpoDiscountedUnitPrice(
                                        formDiscountLines,
                                        formDiscountAmount,
                                        index,
                                      ),
                                      formExpenseLines,
                                      calculateTotalExpenses(),
                                      index,
                                    ),
                                  )}
                                </div>
                              </div>
                              <div className="space-y-1.5">
                                <Label className="text-xs text-muted-foreground">Price A</Label>
                                <Input
                                  type="number"
                                  min="0"
                                  step="0.01"
                                  value={item.priceA === "" ? "" : item.priceA}
                                  onChange={(e) =>
                                    handleUpdateItem(
                                      item.id,
                                      "priceA",
                                      e.target.value === "" ? "" : parseFloat(e.target.value) || "",
                                    )
                                  }
                                  onBlur={() => handleSaveRowPrice(item.id)}
                                  onClick={(e) => e.stopPropagation()}
                                  placeholder="A"
                                  disabled={!item.partId || !!savingRowPrice[item.id]}
                                  className="w-full"
                                />
                              </div>
                              <div className="space-y-1.5">
                                <Label className="text-xs text-muted-foreground">Price B</Label>
                                <Input
                                  type="number"
                                  min="0"
                                  step="0.01"
                                  value={item.priceB === "" ? "" : item.priceB}
                                  onChange={(e) =>
                                    handleUpdateItem(
                                      item.id,
                                      "priceB",
                                      e.target.value === "" ? "" : parseFloat(e.target.value) || "",
                                    )
                                  }
                                  onBlur={() => handleSaveRowPrice(item.id)}
                                  onClick={(e) => e.stopPropagation()}
                                  placeholder="B"
                                  disabled={!item.partId || !!savingRowPrice[item.id]}
                                  className="w-full"
                                />
                              </div>
                            </div>

                            <div className="grid grid-cols-2 gap-2 pt-1 border-t border-border text-xs">
                              <div>
                                <span className="text-muted-foreground block mb-0.5">Weight</span>
                                <span className="tabular-nums font-medium">
                                  {unitWeight > 0
                                    ? unitWeight.toLocaleString("en-PK", {
                                        minimumFractionDigits: 0,
                                        maximumFractionDigits: 4,
                                      })
                                    : "-"}
                                </span>
                              </div>
                              <div>
                                <span className="text-muted-foreground block mb-0.5">Total Weight</span>
                                <span className="tabular-nums font-medium">
                                  {lineTotalWeight > 0
                                    ? lineTotalWeight.toLocaleString("en-PK", {
                                        minimumFractionDigits: 0,
                                        maximumFractionDigits: 4,
                                      })
                                    : "-"}
                                </span>
                              </div>
                              <div>
                                <span className="text-muted-foreground block mb-0.5">Total Amount</span>
                                <span className="tabular-nums font-semibold">
                                  {formatDpoMoney(itemValue, isTransferIn)}
                                </span>
                              </div>
                              <div>
                                <span className="text-muted-foreground block mb-0.5">EXP / unit</span>
                                <span className="tabular-nums font-medium">
                                  {expensePerUnit.toLocaleString("en-PK", {
                                    minimumFractionDigits: 2,
                                    maximumFractionDigits: 2,
                                  })}
                                </span>
                              </div>
                            </div>
                          </div>
                        );
                      })}

                      <div className="rounded-lg border border-border bg-muted/30 p-3 grid grid-cols-3 gap-2 text-xs">
                        <div>
                          <span className="text-muted-foreground block mb-0.5">Total Qty</span>
                          <span className="font-semibold tabular-nums">
                            {itemPartTotals.totalQty.toLocaleString("en-PK")}
                          </span>
                        </div>
                        <div>
                          <span className="text-muted-foreground block mb-0.5">Total Weight</span>
                          <span className="font-semibold tabular-nums">
                            {itemPartTotals.totalWeight.toLocaleString("en-PK", {
                              minimumFractionDigits: 0,
                              maximumFractionDigits: 4,
                            })}
                          </span>
                        </div>
                        <div>
                          <span className="text-muted-foreground block mb-0.5">Total Amount</span>
                          <span className="font-semibold tabular-nums">
                            {formatDpoMoney(itemPartTotals.totalAmount, isTransferIn)}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Desktop: Table component provides the only horizontal scroller */}
                    <div className="hidden lg:block rounded-md border">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <ListNumberHeader />
                              <TableHead className="min-w-[360px]">
                                Part
                              </TableHead>
                              <TableHead className="min-w-[80px]">Brand</TableHead>
                              <TableHead className="min-w-[60px]">UoM</TableHead>
                              <TableHead className="w-24">Qty</TableHead>
                              <TableHead className="w-28">Purchase Price</TableHead>
                              <TableHead className="text-right min-w-[100px]">Disc. Price</TableHead>
                              <TableHead className="text-right min-w-[100px]">Cost / Unit</TableHead>
                              <TableHead className="w-24">Price A</TableHead>
                              <TableHead className="w-24">Price B</TableHead>
                              <TableHead className="w-16 text-right">Weight</TableHead>
                              <TableHead className="w-24 text-right">Total Weight</TableHead>
                              <TableHead className="text-right min-w-[100px]">Total Amount</TableHead>
                              <TableHead className="text-right min-w-[100px]">EXP / unit</TableHead>
                              <TableHead className="w-12"></TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {formItems.map((item, index) => {
                              const selectedPart = parts.find((p) => p.id === item.partId);
                              return (
                                <TableRow
                                  key={item.id}
                                  onClick={() => handleSelectHistoryRow(item)}
                                  className={cn(
                                    "cursor-pointer",
                                    selectedHistoryRowId === item.id && "bg-muted/40",
                                  )}
                                >
                                  <ListNumberCell index={index} total={formItems.length} />
                                  <TableCell className="min-w-[360px]">
                                    <SearchableSelect
                                      options={partSelectOptions}
                                      value={item.partId}
                                      onValueChange={(value) => handleUpdateItem(item.id, "partId", value)}
                                      placeholder="Select part..."
                                      autoOpen={focusItemSelectId === item.id}
                                      onAutoOpenHandled={() => setFocusItemSelectId(null)}
                                      className="min-w-[340px]"
                                    />
                                  </TableCell>
                                  <TableCell>
                                    <BrandOriginCell
                                      brand={selectedPart?.brand}
                                      origin={selectedPart?.origin}
                                    />
                                  </TableCell>
                                  <TableCell>{selectedPart?.uom || "-"}</TableCell>
                                  <TableCell>
                                    <Input
                                      type="number"
                                      min="1"
                                      value={item.quantity === "" ? "" : item.quantity}
                                      onChange={(e) =>
                                        handleUpdateItem(
                                          item.id,
                                          "quantity",
                                          e.target.value === "" ? "" : parseInt(e.target.value) || "",
                                        )
                                      }
                                      placeholder=""
                                      className="w-full min-w-[60px]"
                                    />
                                  </TableCell>
                                  <TableCell>
                                    <Input
                                      type="number"
                                      min="0"
                                      step="1"
                                      value={item.purchasePrice === "" ? "" : item.purchasePrice}
                                      onChange={(e) =>
                                        handleUpdateItem(
                                          item.id,
                                          "purchasePrice",
                                          e.target.value === ""
                                            ? ""
                                            : roundPurchasePrice(parseFloat(e.target.value) || 0),
                                        )
                                      }
                                      placeholder=""
                                      className="w-full min-w-[100px]"
                                    />
                                  </TableCell>
                                  <TableCell className="text-right font-medium tabular-nums">
                                    {formatDpoMoney(
                                      getDpoDiscountedUnitPrice(
                                        formDiscountLines,
                                        formDiscountAmount,
                                        index,
                                      ),
                                    )}
                                  </TableCell>
                                  <TableCell className="text-right font-medium tabular-nums">
                                    {formatDpoMoney(
                                      getDpoCostPerUnit(
                                        getDpoDiscountedUnitPrice(
                                          formDiscountLines,
                                          formDiscountAmount,
                                          index,
                                        ),
                                        formExpenseLines,
                                        calculateTotalExpenses(),
                                        index,
                                      ),
                                    )}
                                  </TableCell>
                                  <TableCell>
                                    <Input
                                      type="number"
                                      min="0"
                                      step="0.01"
                                      value={item.priceA === "" ? "" : item.priceA}
                                      onChange={(e) =>
                                        handleUpdateItem(
                                          item.id,
                                          "priceA",
                                          e.target.value === "" ? "" : parseFloat(e.target.value) || "",
                                        )
                                      }
                                      onBlur={() => handleSaveRowPrice(item.id)}
                                      onClick={(e) => e.stopPropagation()}
                                      placeholder="A"
                                      disabled={!item.partId || !!savingRowPrice[item.id]}
                                      className="w-full min-w-[80px]"
                                    />
                                  </TableCell>
                                  <TableCell>
                                    <Input
                                      type="number"
                                      min="0"
                                      step="0.01"
                                      value={item.priceB === "" ? "" : item.priceB}
                                      onChange={(e) =>
                                        handleUpdateItem(
                                          item.id,
                                          "priceB",
                                          e.target.value === "" ? "" : parseFloat(e.target.value) || "",
                                        )
                                      }
                                      onBlur={() => handleSaveRowPrice(item.id)}
                                      onClick={(e) => e.stopPropagation()}
                                      placeholder="B"
                                      disabled={!item.partId || !!savingRowPrice[item.id]}
                                      className="w-full min-w-[80px]"
                                    />
                                  </TableCell>
                                  <TableCell className="text-right text-xs text-muted-foreground tabular-nums">
                                    {item.weight > 0
                                      ? item.weight.toLocaleString("en-PK", {
                                          minimumFractionDigits: 0,
                                          maximumFractionDigits: 4,
                                        })
                                      : "-"}
                                  </TableCell>
                                  <TableCell className="text-right text-xs text-muted-foreground tabular-nums">
                                    {(() => {
                                      const qty =
                                        typeof item.quantity === "number" ? item.quantity : 0;
                                      const unitWeight =
                                        typeof item.weight === "number" ? item.weight : 0;
                                      const lineTotalWeight = qty * unitWeight;
                                      return lineTotalWeight > 0
                                        ? lineTotalWeight.toLocaleString("en-PK", {
                                            minimumFractionDigits: 0,
                                            maximumFractionDigits: 4,
                                          })
                                        : "-";
                                    })()}
                                  </TableCell>
                                  <TableCell className="text-right font-medium">
                                      {(() => {
                                        const price =
                                          typeof item.purchasePrice === "number"
                                            ? item.purchasePrice
                                            : 0;
                                        const qty =
                                          typeof item.quantity === "number" ? item.quantity : 0;
                                        const distributedExpense =
                                          calculateDistributedExpenses[index] || 0;
                                        const expensePerUnit =
                                          qty > 0 ? distributedExpense / qty : 0;
                                        const totalExpenses = calculateTotalExpenses();
                                        const itemValue =
                                          totalExpenses > 0
                                            ? qty * (price + expensePerUnit)
                                            : qty * price;
                                        return formatDpoMoney(itemValue, isTransferIn);
                                      })()}
                                    </TableCell>
                                  <TableCell className="text-right">
                                    {(() => {
                                      const qty =
                                        typeof item.quantity === "number" ? item.quantity : 0;
                                      const distributedExpense =
                                        calculateDistributedExpenses[index] || 0;
                                      const perPartExpense =
                                        qty > 0 ? distributedExpense / qty : 0;

                                      return (
                                        <span className="text-sm font-medium tabular-nums">
                                          {perPartExpense.toLocaleString("en-PK", {
                                            minimumFractionDigits: 2,
                                            maximumFractionDigits: 2,
                                          })}
                                        </span>
                                      );
                                    })()}
                                  </TableCell>
                                  <TableCell>
                                    <Button
                                      variant="ghost"
                                      size="icon"
                                      onClick={() => handleRemoveItem(item.id)}
                                      className="h-8 w-8 text-destructive hover:text-destructive"
                                    >
                                      <Trash className="h-4 w-4" />
                                    </Button>
                                  </TableCell>
                                </TableRow>
                              );
                            })}
                          </TableBody>
                          <TableFooter className="bg-muted/30">
                            <TableRow className="hover:bg-transparent">
                              <TableCell className="font-semibold text-xs uppercase text-muted-foreground">
                                Totals
                              </TableCell>
                              <TableCell />
                              <TableCell />
                              <TableCell />
                              <TableCell className="font-semibold tabular-nums">
                                {itemPartTotals.totalQty.toLocaleString("en-PK")}
                              </TableCell>
                              <TableCell />
                              <TableCell />
                              <TableCell />
                              <TableCell />
                              <TableCell />
                              <TableCell />
                              <TableCell className="text-right font-semibold tabular-nums text-xs">
                                {itemPartTotals.totalWeight.toLocaleString("en-PK", {
                                  minimumFractionDigits: 0,
                                  maximumFractionDigits: 4,
                                })}
                              </TableCell>
                              <TableCell className="text-right font-semibold tabular-nums">
                                {formatDpoMoney(itemPartTotals.totalAmount, isTransferIn)}
                              </TableCell>
                              <TableCell />
                              <TableCell />
                            </TableRow>
                          </TableFooter>
                        </Table>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            {SHOW_EXPENSES_UI && (
              <>
                {/* Expense Section */}
                <Card className="mb-6">
                  <CardHeader className="py-3">
                    <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                      <CardTitle className="text-base font-medium">Expenses</CardTitle>
                      <Button
                        type="button"
                        onClick={handleAddExpense}
                        variant="outline"
                        size="sm"
                        className="w-full sm:w-auto"
                      >
                        <Plus className="w-4 h-4 mr-2" />
                        Add Expense
                      </Button>
                    </div>
                  </CardHeader>
                  <CardContent>
                    {formExpenses.length === 0 ? (
                      <div className="text-center py-4 text-muted-foreground">
                        <p className="text-sm">No expenses added yet</p>
                        <Button
                          type="button"
                          onClick={handleAddExpense}
                          variant="outline"
                          size="sm"
                          className="mt-2"
                        >
                          <Plus className="w-4 h-4 mr-2" />
                          Add Expense
                        </Button>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <div className="hidden sm:grid grid-cols-12 gap-2 text-sm font-medium text-muted-foreground pb-2 border-b">
                          <div className="col-span-12 sm:col-span-4">Expense Account</div>
                          <div className="col-span-12 sm:col-span-5">Description</div>
                          <div className="col-span-12 sm:col-span-3 text-right">Amount</div>
                        </div>
                        {formExpenses.map((expense) => (
                          <div
                            key={expense.id}
                            className="grid grid-cols-1 sm:grid-cols-12 gap-2 sm:gap-2 items-start sm:items-center p-2 sm:p-0 border sm:border-0 rounded-lg sm:rounded-none"
                          >
                            <div className="col-span-12 sm:col-span-4">
                              <Label className="text-xs text-muted-foreground sm:hidden mb-1 block">
                                Expense Account
                              </Label>
                              <Input value={DPO_FIXED_EXPENSE_ACCOUNT} disabled className="bg-muted" />
                            </div>
                            <div className="col-span-12 sm:col-span-5">
                              <Label className="text-xs text-muted-foreground sm:hidden mb-1 block">
                                Description
                              </Label>
                              <Input
                                value={expense.description}
                                onChange={(e) => handleUpdateExpense(expense.id, "description", e.target.value)}
                                placeholder="Enter description..."
                                className={cn(
                                  (Number(expense.amount) || 0) > 0 &&
                                    (!expense.description || expense.description.trim() === "") &&
                                    "border-primary"
                                )}
                              />
                            </div>
                            <div className="col-span-12 sm:col-span-3">
                              <Label className="text-xs text-muted-foreground sm:hidden mb-1 block">Amount</Label>
                              <Input
                                type="number"
                                min="0"
                                step="0.01"
                                value={expense.amount || ""}
                                onChange={(e) => {
                                  const value = e.target.value === "" ? 0 : parseFloat(e.target.value) || 0;
                                  handleUpdateExpense(expense.id, "amount", value);
                                }}
                                className={cn("text-right", expense.amount <= 0 && "border-primary")}
                                placeholder="0.00"
                              />
                            </div>
                          </div>
                        ))}
                        <div className="flex justify-end pt-2 border-t mt-2">
                          <div className="text-sm font-medium">
                            Total Expenses:{" "}
                            <span className="text-primary">{calculateTotalExpenses().toLocaleString("en-PK")}</span>
                          </div>
                        </div>
                      </div>
                    )}
                  </CardContent>
                </Card>
              </>
            )}

            {/* Account and Totals (single horizontal row) */}
            <div className="flex flex-col gap-4 mb-6">
              {!isTransferIn && (
                <div className="flex flex-wrap items-end gap-3">
                  <div className="space-y-2 w-full sm:w-64">
                    <Label>Account</Label>
                    <SearchableSelect
                      options={accounts}
                      value={formAccount}
                      onValueChange={setFormAccount}
                      placeholder="Select account..."
                      className="w-full"
                    />
                  </div>
                  {formAccount ? (
                    <div className="space-y-2 w-full sm:w-40">
                      <Label>Amount</Label>
                      <Input
                        readOnly
                        value={(() => {
                          const bal = accountBalanceMap[formAccount];
                          if (bal == null || !Number.isFinite(bal)) return "—";
                          const isNeg = bal < 0;
                          const formatted = Math.abs(bal).toLocaleString("en-PK", {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          });
                          return `${formatted} ${isNeg ? "Cr" : "Dr"}`;
                        })()}
                        className={cn(
                          "bg-muted/30 font-medium",
                          accountBalanceMap[formAccount] != null &&
                            accountBalanceMap[formAccount] < 0
                            ? "text-destructive"
                            : "text-green-600",
                        )}
                      />
                    </div>
                  ) : null}
                </div>
              )}

              <div className="flex flex-wrap items-end gap-3 justify-end">
                {/* Items Total */}
                <div className="space-y-1 w-32">
                    <Label className="text-xs">Items Total</Label>
                    <Input
                      value={formatDpoMoney(calculateItemsTotal(), isTransferIn)}
                      disabled
                      className="w-full text-right bg-muted"
                    />
                  </div>

                {/* Discount (on items): Percentage + Amount inline */}
                <div className="space-y-1">
                  <Label className="text-xs">Discount (on items)</Label>
                  <div className="flex items-stretch gap-2">
                    <Input
                      type="number"
                      min={0}
                      step="0.01"
                      className="w-20 text-right"
                      placeholder="0%"
                      title="Percentage"
                      value={(() => {
                        const itemsSub = calculateItemsTotal();
                        const disc = calculateDiscountAmount(itemsSub);
                        if (disc === 0 || itemsSub <= 0) return "";
                        return (
                          Math.round((disc / itemsSub) * 100 * 100) / 100
                        );
                      })()}
                      onChange={(e) => {
                        const v = e.target.value;
                        if (v === "") {
                          setFormDiscount("");
                          return;
                        }
                        const p = parseFloat(v);
                        if (!Number.isFinite(p)) {
                          setFormDiscount("");
                          return;
                        }
                        const pct = Math.min(Math.max(p, 0), 100);
                        const itemsSub = calculateItemsTotal();
                        const amount = (itemsSub * pct) / 100;
                        setFormDiscount(
                          amount === 0
                            ? ""
                            : Math.round(amount * 100) / 100,
                        );
                      }}
                    />
                    <Input
                      type="number"
                      min={0}
                      step="0.01"
                      className="w-28 text-right"
                      placeholder="0"
                      title="Amount"
                      value={formDiscount === "" ? "" : formDiscount}
                      onChange={(e) => {
                        const v = e.target.value;
                        if (v === "") {
                          setFormDiscount("");
                          return;
                        }
                        const n = parseFloat(v);
                        setFormDiscount(Number.isFinite(n) ? n : "");
                      }}
                      onBlur={() => {
                        let d =
                          formDiscount === "" ? 0 : Number(formDiscount);
                        if (!Number.isFinite(d) || d < 0) d = 0;
                        d = Math.min(d, calculateItemsTotal());
                        setFormDiscount(
                          d === 0 ? "" : Math.round(d * 100) / 100,
                        );
                      }}
                    />
                  </div>
                </div>

                {/* Total After Discount */}
                <div className="space-y-1 w-36">
                  <Label className="text-xs">Total After Discount</Label>
                  <Input
                    value={formatDpoMoney(
                      (() => {
                        const itemsSub = calculateItemsTotal();
                        const disc = calculateDiscountAmount(itemsSub);
                        return itemsSub - disc;
                      })(),
                      isTransferIn,
                    )}
                    disabled
                    className="w-full text-right bg-muted"
                  />
                </div>

                {/* Expense Amount */}
                {SHOW_EXPENSES_UI && (
                  <div className="space-y-1 w-32">
                    <Label className="text-xs">Expense Amount</Label>
                    <Input
                      value={formatDpoMoney(calculateTotalExpenses(), isTransferIn)}
                      disabled
                      className="w-full text-right bg-muted"
                    />
                  </div>
                )}

                {/* Grand Total */}
                <div className="space-y-1 w-36">
                  <Label className="text-xs">Grand Total</Label>
                  <Input
                    value={formatDpoMoney(calculateTotal(), isTransferIn)}
                    disabled
                    className="w-full text-right bg-muted font-semibold"
                  />
                </div>
              </div>
            </div>

            {/* Actions */}
            <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-4 border-t">
              <Button variant="destructive" onClick={resetForm} className="w-full sm:w-auto">
                <RotateCcw className="w-4 h-4 mr-2" />
                Reset
              </Button>
              <div className="flex items-center gap-2 w-full sm:w-auto">
                {((viewMode === "edit" && canEdit) || (viewMode !== "edit" && canCreate)) && (
                  <Button onClick={handleSave} className="bg-primary hover:bg-primary/90 text-white flex-1 sm:flex-initial">
                    <Save className="w-4 h-4 mr-2" />
                    Save
                  </Button>
                )}
                <Button variant="link" onClick={handleBackToList} className="text-muted-foreground">
                  Close
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

    </div>
  );

  // Render view dialog
  const renderViewDialog = () => (
    <Dialog
      open={showViewDialog}
      onOpenChange={(open) => {
        setShowViewDialog(open);
        if (!open) {
          setViewItemPriceDrafts({});
          setSalesInquiryPopupPartId(null);
        }
      }}
    >
      <DialogContent className="left-0 top-0 flex h-screen w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none p-0 sm:rounded-none">
        <DialogHeader className="p-4 border-b bg-muted/30 shrink-0">
          <DialogTitle>{labels.viewDialogTitle}</DialogTitle>
          <DialogDescription>
            {selectedOrder?.dpoNo} - {selectedOrder?.requestDate}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-1 flex-col min-h-0 overflow-y-auto">
          {selectedOrder && (
            <>
              {/* Top Info */}
              <div className="p-6 pb-2 shrink-0">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-4">
                  <div>
                    <Label className="text-muted-foreground">{labels.orderNumberLabel}</Label>
                    <p className="font-medium">{selectedOrder.dpoNo}</p>
                  </div>
                  <div>
                    <Label className="text-muted-foreground">Store</Label>
                    <p className="font-medium">{selectedOrder.store}</p>
                  </div>
                  <div>
                    <Label className="text-muted-foreground">{labels.partyFieldLabel}</Label>
                    <p className="font-medium">{selectedOrder.supplier || "-"}</p>
                  </div>
                  <div>
                    <Label className="text-muted-foreground">Request Date</Label>
                    <p className="font-medium">{selectedOrder.requestDate}</p>
                  </div>
                  <div>
                    <Label className="text-muted-foreground">Status</Label>
                    <div>{getStatusBadge(selectedOrder.status)}</div>
                  </div>
                  <div>
                    <Label className="text-muted-foreground">Receiver</Label>
                    <p className="font-medium">{selectedOrder.receivedBy || "-"}</p>
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <Label className="text-muted-foreground">Remarks</Label>
                    <p className="font-medium">{selectedOrder.description || "-"}</p>
                  </div>
                </div>
              </div>

              {/* Items */}
              <div className="px-6 py-2 shrink-0 space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <p className="text-xs text-muted-foreground">
                    Edit Price A / B on items, then update all changed prices.
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    disabled={updatingViewPrices}
                    onClick={() => void handleUpdateAllViewItemPrices()}
                  >
                    {updatingViewPrices ? "Updating..." : "Update Prices"}
                  </Button>
                </div>
                <div className="border rounded-md bg-card overflow-x-auto">
                  <table className="w-full caption-bottom text-sm">
                    <TableHeader className="bg-muted/95 backdrop-blur-sm shadow-sm">
                      <TableRow>
                        <ListNumberHeader />
                        <TableHead className="min-w-[120px]">Part No | Master Part</TableHead>
                        <TableHead className="min-w-[150px]">Description</TableHead>
                        <TableHead className="min-w-[80px]">Brand</TableHead>
                        <TableHead className="min-w-[60px]">UoM</TableHead>
                        <TableHead className="min-w-[60px]">Qty</TableHead>
                        <TableHead className="min-w-[120px]">Purchase Price</TableHead>
                        <TableHead className="text-right min-w-[100px]">Disc. Price</TableHead>
                        <TableHead className="text-right min-w-[100px]">Amount</TableHead>
                        <TableHead className="text-right min-w-[100px]">EXP / unit</TableHead>
                        <TableHead className="text-right min-w-[100px]">Cost / Unit</TableHead>
                        <TableHead className="min-w-[100px]">Price A</TableHead>
                        <TableHead className="min-w-[100px]">Price B</TableHead>
                        <TableHead className="text-right min-w-[80px]">Weight</TableHead>
                        <TableHead className="text-right min-w-[100px]">Total Weight</TableHead>
                        <TableHead className="text-center min-w-[72px]">Action</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {selectedOrder.items.map((item, index) => {
                        const priceDraft = viewItemPriceDrafts[item.id] || {
                          priceA:
                            item.priceA !== null && item.priceA !== undefined
                              ? String(item.priceA)
                              : "",
                          priceB:
                            item.priceB !== null && item.priceB !== undefined
                              ? String(item.priceB)
                              : "",
                        };
                        const unitWeight = Number(item.weight) || 0;
                        const lineTotalWeight =
                          (Number(item.quantity) || 0) * unitWeight;
                        return (
                        <TableRow key={item.id} className="hover:bg-muted/30">
                          <ListNumberCell index={index} total={selectedOrder.items.length} />
                          <TableCell className="font-medium">
                            {formatPartIdentityFromDb({
                              partNo: item.partNo,
                              masterPartNo: item.masterPartNo,
                            })}
                            {item.returnedQuantity > 0 && (
                              <Badge variant="destructive" className="ml-2 text-[10px] h-5 px-1.5">
                                Returned {item.returnedQuantity === item.quantity ? "(All)" : `(${item.returnedQuantity})`}
                              </Badge>
                            )}
                          </TableCell>
                          <TableCell>{item.description}</TableCell>
                          <TableCell>
                            <BrandOriginCell brand={item.brand} origin={item.origin} />
                          </TableCell>
                          <TableCell>{item.uom || "-"}</TableCell>
                          <TableCell className="tabular-nums">
                            {Number(item.quantity || 0).toLocaleString("en-PK")}
                          </TableCell>
                          <TableCell>{formatPurchasePrice(item.purchasePrice)}</TableCell>
                          <TableCell className="text-right font-medium tabular-nums">
                            {formatDpoMoney(
                              viewItemDiscountedUnitPrice[index] ?? item.purchasePrice,
                              isTransferIn,
                            )}
                          </TableCell>
                          <TableCell className="text-right font-medium">
                            {formatDpoMoney(item.amount, isTransferIn)}
                          </TableCell>
                          <TableCell className="text-right font-medium tabular-nums">
                            {formatDpoMoney(viewItemExpensePerUnit[index] ?? 0, isTransferIn)}
                          </TableCell>
                          <TableCell className="text-right font-medium tabular-nums">
                            {formatDpoMoney(viewItemCostPerUnit[index] ?? item.purchasePrice, isTransferIn)}
                          </TableCell>
                          <TableCell>
                            <Input
                              className="h-8 w-[6.5rem] text-right tabular-nums"
                              value={priceDraft.priceA}
                              disabled={updatingViewPrices}
                              onChange={(e) =>
                                handleViewItemPriceChange(
                                  item.id,
                                  "priceA",
                                  e.target.value,
                                )
                              }
                            />
                          </TableCell>
                          <TableCell>
                            <Input
                              className="h-8 w-[6.5rem] text-right tabular-nums"
                              value={priceDraft.priceB}
                              disabled={updatingViewPrices}
                              onChange={(e) =>
                                handleViewItemPriceChange(
                                  item.id,
                                  "priceB",
                                  e.target.value,
                                )
                              }
                            />
                          </TableCell>
                          <TableCell className="text-right text-xs tabular-nums">
                            {unitWeight > 0
                              ? unitWeight.toLocaleString("en-PK", {
                                  minimumFractionDigits: 0,
                                  maximumFractionDigits: 4,
                                })
                              : "-"}
                          </TableCell>
                          <TableCell className="text-right text-xs tabular-nums">
                            {lineTotalWeight > 0
                              ? lineTotalWeight.toLocaleString("en-PK", {
                                  minimumFractionDigits: 0,
                                  maximumFractionDigits: 4,
                                })
                              : "-"}
                          </TableCell>
                          <TableCell className="text-center">
                            {item.partId ? (
                              <Button
                                type="button"
                                size="icon"
                                variant="outline"
                                className="h-8 w-8"
                                title="View Sales Inquiry for this item"
                                onClick={() =>
                                  setSalesInquiryPopupPartId(item.partId!)
                                }
                              >
                                <Eye className="h-4 w-4" />
                              </Button>
                            ) : (
                              <span className="text-muted-foreground">-</span>
                            )}
                          </TableCell>
                        </TableRow>
                        );
                      })}
                    </TableBody>
                    <TableFooter className="bg-muted/30">
                      <TableRow className="hover:bg-transparent">
                        <TableCell className="font-semibold text-xs uppercase text-muted-foreground">
                          Totals
                        </TableCell>
                        <TableCell />
                        <TableCell />
                        <TableCell />
                        <TableCell />
                        <TableCell className="font-semibold tabular-nums">
                          {selectedOrder.items
                            .reduce((s, i) => s + (Number(i.quantity) || 0), 0)
                            .toLocaleString("en-PK")}
                        </TableCell>
                        <TableCell />
                        <TableCell />
                          <TableCell className="text-right font-semibold tabular-nums">
                            {formatDpoMoney(
                              selectedOrder.items
                                .reduce((s, i) => s + (Number(i.amount) || 0), 0),
                              isTransferIn,
                            )}
                          </TableCell>
                        <TableCell />
                        <TableCell />
                        <TableCell />
                        <TableCell />
                        <TableCell />
                        <TableCell className="text-right font-semibold tabular-nums text-xs">
                          {selectedOrder.items
                            .reduce(
                              (s, i) =>
                                s +
                                (Number(i.quantity) || 0) *
                                  (Number(i.weight) || 0),
                              0,
                            )
                            .toLocaleString("en-PK", {
                              minimumFractionDigits: 0,
                              maximumFractionDigits: 4,
                            })}
                        </TableCell>
                        <TableCell />
                      </TableRow>
                    </TableFooter>
                  </table>
                </div>
              </div>

              {/* Totals: items subtotal, discount, grand total */}
              <div className="px-6 py-4 bg-muted/10 border-t shrink-0 relative z-10">
                <div className="flex justify-end">
                  <div className="text-right space-y-1 min-w-[280px]">
                    <div className="flex justify-between gap-8 text-sm">
                      <span className="text-muted-foreground">Items subtotal</span>
                      <span className="font-medium tabular-nums">
                        {selectedOrder.items
                          .reduce((s, i) => s + (Number(i.amount) || 0), 0)
                          .toLocaleString("en-PK", {
                            style: "currency",
                            currency: "PKR",
                            minimumFractionDigits: isTransferIn ? 0 : 2,
                            maximumFractionDigits: isTransferIn ? 0 : 2,
                          })}
                      </span>
                    </div>
                    {(selectedOrder.discount ?? 0) > 0 && (
                      <div className="flex justify-between gap-8 text-sm">
                        <span className="text-muted-foreground">Discount (on items)</span>
                        <span className="font-medium tabular-nums text-destructive">
                          -
                          {(selectedOrder.discount ?? 0).toLocaleString("en-PK", {
                            style: "currency",
                            currency: "PKR",
                            minimumFractionDigits: isTransferIn ? 0 : 2,
                            maximumFractionDigits: isTransferIn ? 0 : 2,
                          })}
                        </span>
                      </div>
                    )}
                    {(selectedOrder.totalExpenses ?? 0) > 0 && (
                      <div className="flex justify-between gap-8 text-sm">
                        <span className="text-muted-foreground">Expense amount</span>
                        <span className="font-medium tabular-nums">
                          {(selectedOrder.totalExpenses ?? 0).toLocaleString("en-PK", {
                            style: "currency",
                            currency: "PKR",
                            minimumFractionDigits: isTransferIn ? 0 : 2,
                            maximumFractionDigits: isTransferIn ? 0 : 2,
                          })}
                        </span>
                      </div>
                    )}
                    <div className="flex items-baseline justify-between gap-8 pt-2 mt-2 border-t border-border/60">
                      <span className="text-sm uppercase font-semibold text-muted-foreground">
                        Grand total
                      </span>
                      <span className="text-xl sm:text-2xl font-bold text-primary tabular-nums">
                        {selectedOrder.grandTotal.toLocaleString("en-PK", {
                          style: "currency",
                          currency: "PKR",
                          minimumFractionDigits: isTransferIn ? 0 : 2,
                          maximumFractionDigits: isTransferIn ? 0 : 2,
                        })}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
        <DialogFooter className="shrink-0 border-t bg-background p-4">
          <div className="flex gap-2">
            {selectedOrder && (
              <Button className={PRINT_BUTTON_CLASS}
                type="button"
                variant="outline"
                onClick={() => void handlePrintOrderFromList(selectedOrder)}
              >
                <Printer className="w-4 h-4 mr-2" />
                Print
              </Button>
            )}
            {selectedOrder && (selectedOrder.status === "Order Receivable Pending" || selectedOrder.status === "Completed") && (
              <>
                {!isTransferIn && (
                  <Button
                    onClick={() => handlePaymentClick(selectedOrder)}
                    className="bg-green-600 hover:bg-green-700 text-white"
                  >
                    <Save className="w-4 h-4 mr-2" />
                    Pay Supplier
                  </Button>
                )}
                {selectedOrder.status === "Order Receivable Pending" &&
                  (canPrint || canStatus) && (
                  <Button className={PRINT_BUTTON_CLASS} variant="outline" onClick={() => handlePrint(selectedOrder)} >
                    <Printer className="w-4 h-4 mr-2" />
                    Print & Complete
                  </Button>
                )}
              </>
            )}
            <Button variant="outline" onClick={() => setShowViewDialog(false)}>
              Close
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  // Render return dialog
  const renderReturnDialog = () => (
    <Dialog open={showReturnDialog} onOpenChange={setShowReturnDialog}>
      <DialogContent className="max-w-6xl max-h-[95vh] h-[min(850px,95vh)] overflow-hidden flex flex-col gap-0 p-0">
        <DialogHeader className="p-4 border-b bg-muted/30 shrink-0">
          <div className="flex items-center gap-2">
            <Edit className="w-5 h-5 text-primary" />
            <DialogTitle className="text-xl font-bold">Simple Purchase Return Order</DialogTitle>
          </div>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="p-6 space-y-6">
            {/* Header Info */}
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4 p-4 border rounded-lg bg-card shadow-sm">
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground uppercase font-semibold">LPO No</Label>
                <Input
                  value={
                    String(returnDpoData?.dpo_no || "")
                      .replace(/^DPO-\d{4}-/i, "") ||
                    returnDpoData?.dpo_no ||
                    ""
                  }
                  disabled
                  className="bg-muted/50 border-muted"
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground uppercase font-semibold">Supplier Name</Label>
                <Input
                  value={returnDpoData?.supplier_name || ""}
                  disabled
                  className="bg-muted/50 border-muted"
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground uppercase font-semibold">Return Date</Label>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      variant="outline"
                      className={cn(
                        "w-full justify-between text-left font-normal border-primary/20 hover:border-primary/50",
                        !returnDate && "text-muted-foreground"
                      )}
                    >
                      {returnDate ? formatUiDate(returnDate) : <span>Pick a date</span>}
                      <Calendar className="h-4 w-4 opacity-50" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0" align="start">
                    <CalendarComponent
                      mode="single"
                      selected={returnDate}
                      onSelect={(date) => date && setReturnDate(date)}
                      initialFocus
                    />
                  </PopoverContent>
                </Popover>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground uppercase font-semibold">Description</Label>
                <Input
                  value={returnReason}
                  onChange={(e) => setReturnReason(e.target.value)}
                  placeholder="Reason for return..."
                  className="border-primary/20 focus-visible:ring-primary"
                />
              </div>
            </div>

            {/* Items Table */}
            <div className="border rounded-lg overflow-hidden shadow-premium bg-card">
              <Table>
                <TableHeader className="bg-muted/50 border-b">
                  <TableRow>
                    <TableHead className="w-[30%]">Items</TableHead>
                    <TableHead className="text-right">Price</TableHead>
                    <TableHead className="text-center w-[150px]">Qty</TableHead>
                    <TableHead className="text-right">Total</TableHead>
                    <TableHead className="min-w-[150px]">Remarks</TableHead>
                    <TableHead className="w-12"></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {returnItems.map((item) => (
                    <TableRow key={item.partId} className="group hover:bg-muted/20 transition-colors">
                      <TableCell>
                        <div className="font-medium text-foreground">
                          {formatPartIdentityFromDb({
                            partNo: item.partNo,
                            masterPartNo: item.masterPartNo,
                          })} / {item.brand}
                        </div>
                        <div className="text-xs text-muted-foreground truncate max-w-[300px]">{item.description}</div>
                      </TableCell>
                      <TableCell className="text-right font-mono text-sm">
                        {formatPurchasePrice(item.purchasePrice)}
                      </TableCell>
                      <TableCell>
                        <div className="space-y-1">
                          <Input
                            type="number"
                            value={item.returnQty || ""}
                            onChange={(e) => updateReturnQty(item.partId, parseFloat(e.target.value) || 0)}
                            className="h-8 text-center font-semibold border-primary/30"
                            placeholder="0"
                          />
                          <div className="text-[10px] text-center space-y-0.5 font-medium">
                            <div className="text-muted-foreground">Purchased Qty: {item.purchasedQty}</div>
                            <div className="text-primary">Returned Qty: {item.alreadyReturned}</div>
                            <div className="text-emerald-600">Remaining Qty: {item.availableToReturn}</div>
                            <div className={cn(
                              Number(item.currentStock ?? 0) <= 0 ? "text-red-600" : "text-sky-600",
                            )}>
                              Item Stock: {item.currentStock ?? 0}
                            </div>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className="text-right font-bold text-primary">
                        {item.total.toLocaleString()}
                      </TableCell>
                      <TableCell>
                        <Input
                          value={item.remarks}
                          onChange={(e) => {
                            const val = e.target.value;
                            setReturnItems(prev => prev.map(i => i.partId === item.partId ? { ...i, remarks: val } : i));
                          }}
                          placeholder="Remarks..."
                          className="h-8 text-xs border-muted focus-visible:ring-primary"
                        />
                      </TableCell>
                      <TableCell>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 text-red-500 hover:text-red-700 hover:bg-red-50 opacity-0 group-hover:opacity-100 transition-opacity"
                          onClick={() => setReturnItems(prev => prev.filter(i => i.partId !== item.partId))}
                        >
                          <Trash className="h-4 w-4" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>

            {/* Summary */}
            <div className="grid grid-cols-1 md:grid-cols-4 gap-6 p-6 border rounded-lg bg-muted/20 shadow-inner">
              <div className="space-y-2">
                <Label className="text-xs font-bold text-muted-foreground">Total</Label>
                <div className="h-10 flex items-center px-3 font-bold text-lg bg-background border rounded font-mono">
                  {totalReturnAmount.toLocaleString()}
                </div>
              </div>
              <div className="space-y-2">
                <Label className="text-xs font-bold text-muted-foreground">Deduction</Label>
                <Input
                  type="number"
                  value={returnDeduction || ""}
                  onChange={(e) => setReturnDeduction(parseFloat(e.target.value) || 0)}
                  className="h-10 font-bold text-red-500"
                  placeholder="0"
                />
              </div>
              <div className="space-y-2">
                <Label className="text-xs font-bold text-muted-foreground">Total after Deduction</Label>
                <div className="h-10 flex items-center px-3 font-bold text-lg text-emerald-600 bg-emerald-50 border-emerald-200 border rounded font-mono">
                  {(totalReturnAmount - returnDeduction).toLocaleString()}
                </div>
              </div>
              <div className="space-y-2">
                <Label className="text-xs font-bold text-muted-foreground">
                  Cash/Bank (Receipt Voucher — optional)
                </Label>
                <SearchableSelect
                  options={bankCashAccounts}
                  value={returnAccount}
                  onValueChange={setReturnAccount}
                  placeholder="Select cash/bank for refund..."
                  className="h-10"
                />
              </div>
            </div>
          </div>
        </div>

        <div className="p-4 border-t bg-muted/30 shrink-0 flex items-center justify-between">
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              className="bg-primary/10 text-primary border-primary/20 hover:bg-primary/20"
              onClick={() => {
                setReturnItems(prev => prev.map(i => ({ ...i, returnQty: 0, total: 0 })));
                setReturnDeduction(0);
              }}
            >
              Reset
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setShowReturnDialog(false)}>
              <Trash className="w-4 h-4 mr-1" />
              Cancel
            </Button>
          </div>
          <Button
            className="bg-emerald-600 hover:bg-emerald-700 text-white shadow-premium"
            onClick={handleReturnSubmit}
            disabled={loading || totalReturnAmount === 0}
          >
            <Undo2 className="w-4 h-4 mr-2" />
            {loading ? "Processing..." : "Return"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );

  const showForm =
    pageView === "form" && (viewMode === "create" || viewMode === "edit");
  const showList = pageView === "list";

  return (
    <div className="space-y-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <Tabs value={pageView} onValueChange={handlePageViewChange}>
          <TabsList className="grid w-full max-w-md grid-cols-2">
            <TabsTrigger value="list">{labels.listTabLabel}</TabsTrigger>
            <TabsTrigger value="form">{labels.formTabLabel}</TabsTrigger>
          </TabsList>
        </Tabs>
        {showBackToInquiry && showForm && (
          <Button variant="outline" size="sm" onClick={() => navigate("/sales/inquiry")}>
            Back to Inquiry
          </Button>
        )}
      </div>

      {showList && renderListView()}
      {showForm && renderCreateEditView()}
      {renderViewDialog()}
      {renderReturnDialog()}

      <Dialog
        open={Boolean(salesInquiryPopupPartId)}
        onOpenChange={(open) => {
          if (!open) setSalesInquiryPopupPartId(null);
        }}
      >
        <DialogContent className="left-0 top-0 flex h-screen w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none p-0 sm:rounded-none">
          <DialogHeader className="shrink-0 border-b px-6 py-4 pr-14">
            <DialogTitle>Sales Inquiry</DialogTitle>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 md:px-6">
            {salesInquiryPopupPartId ? (
              <SalesInquiry
                key={salesInquiryPopupPartId}
                initialPartId={salesInquiryPopupPartId}
              />
            ) : null}
          </div>
        </DialogContent>
      </Dialog>

      {/* Payment Dialog */}
      <Dialog open={showPaymentDialog} onOpenChange={setShowPaymentDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Pay Supplier</DialogTitle>
            <DialogDescription>
              Create Payment Voucher (PV) for {selectedOrder?.dpoNo}
            </DialogDescription>
          </DialogHeader>
          {selectedOrder && (
            <div className="space-y-4">
              <div className="bg-muted/30 p-3 rounded-lg text-sm space-y-1">
                <p><span className="text-muted-foreground">{labels.orderNumberLabel}:</span> {selectedOrder.dpoNo}</p>
                <p>
                  <span className="text-muted-foreground">Items subtotal:</span>{" "}
                  <span className="font-medium tabular-nums">
                    {selectedOrder.items
                      .reduce((s, i) => s + (Number(i.amount) || 0), 0)
                      .toLocaleString("en-PK", { style: "currency", currency: "PKR" })}
                  </span>
                </p>
                {(selectedOrder.discount ?? 0) > 0 && (
                  <p>
                    <span className="text-muted-foreground">Discount (on items):</span>{" "}
                    <span className="font-medium tabular-nums text-destructive">
                      -
                      {(selectedOrder.discount ?? 0).toLocaleString("en-PK", { style: "currency", currency: "PKR" })}
                    </span>
                  </p>
                )}
                {(selectedOrder.totalExpenses ?? 0) > 0 && (
                  <p>
                    <span className="text-muted-foreground">Expense amount:</span>{" "}
                    <span className="font-medium tabular-nums">
                      {(selectedOrder.totalExpenses ?? 0).toLocaleString("en-PK", { style: "currency", currency: "PKR" })}
                    </span>
                  </p>
                )}
                <p>
                  <span className="text-muted-foreground">Grand total:</span>{" "}
                  <span className="font-semibold tabular-nums">
                    {selectedOrder.grandTotal.toLocaleString("en-PK", { style: "currency", currency: "PKR" })}
                  </span>
                </p>
              </div>

              <div className="space-y-2">
                <Label>Payment Amount *</Label>
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  value={paymentAmount}
                  onChange={(e) => setPaymentAmount(e.target.value === "" ? "" : parseFloat(e.target.value) || "")}
                  placeholder="0.00"
                />
              </div>

              <div className="space-y-2">
                <Label>Bank/Cash Account *</Label>
                <SearchableSelect
                  options={bankCashAccounts}
                  value={paymentBankAccount}
                  onValueChange={setPaymentBankAccount}
                  placeholder="Select bank or cash account..."
                />
              </div>
              {paymentBankAccount ? (
                <div className="space-y-2">
                  <Label>Account Amount</Label>
                  <Input
                    readOnly
                    value={(() => {
                      const bal = accountBalanceMap[paymentBankAccount];
                      if (bal == null || !Number.isFinite(bal)) return "—";
                      const isNeg = bal < 0;
                      const formatted = Math.abs(bal).toLocaleString("en-PK", {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      });
                      return `${formatted} ${isNeg ? "Cr" : "Dr"}`;
                    })()}
                    className={cn(
                      "bg-muted/30 font-medium",
                      accountBalanceMap[paymentBankAccount] != null &&
                        accountBalanceMap[paymentBankAccount] < 0
                        ? "text-destructive"
                        : "text-green-600",
                    )}
                  />
                </div>
              ) : null}

              <div className="space-y-2">
                <Label>Payment Date</Label>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      variant="outline"
                      className={cn(
                        "w-full justify-start text-left font-normal",
                        !paymentDate && "text-muted-foreground"
                      )}
                    >
                      <Calendar className="mr-2 h-4 w-4" />
                      {paymentDate ? formatUiDate(paymentDate) : "Select date"}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0" align="start">
                    <CalendarComponent
                      mode="single"
                      selected={paymentDate}
                      onSelect={(date) => date && setPaymentDate(date)}
                      initialFocus
                    />
                  </PopoverContent>
                </Popover>
              </div>

              <div className="space-y-2">
                <Label>Description (Optional)</Label>
                <Input
                  value={paymentDescription}
                  onChange={(e) => setPaymentDescription(e.target.value)}
                  placeholder="Payment description..."
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowPaymentDialog(false)}>
              Cancel
            </Button>
            <Button
              onClick={handlePaymentSubmit}
              disabled={loading || !paymentBankAccount || !paymentAmount || (typeof paymentAmount === "number" ? paymentAmount <= 0 : parseFloat(String(paymentAmount)) <= 0)}
              className="bg-green-600 hover:bg-green-700 text-white disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Save className="w-4 h-4 mr-2" />
              {loading ? "Creating PV..." : "Create Payment Voucher (PV)"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation Dialog */}
      <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirm Delete</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete this local purchase order? This action cannot be undone.
              <br /><br />
              <strong className="text-yellow-600">⚠️ Warning:</strong> Stock movements associated with this DPO will NOT be automatically deleted. You will need to manually verify and adjust stock entries in the Stock Movement page.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleConfirmDelete}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};
