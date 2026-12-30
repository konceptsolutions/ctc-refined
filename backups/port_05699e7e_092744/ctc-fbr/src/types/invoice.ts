// Invoice Types for Sales Invoice System

export type CustomerType = "walking" | "registered" | "transfer";

/** Display label for sale / customer type (API values stay walking | registered). */
export function getCustomerTypeLabel(
  customerType: CustomerType | string | null | undefined,
): string {
  switch (customerType) {
    case "walking":
      return "Walk-in";
    case "registered":
      return "Party";
    case "transfer":
      return "Transfer Out";
    default:
      return customerType?.trim() ? String(customerType) : "N/A";
  }
}

export type StockStatus = "available" | "reserved" | "out";

export type InvoiceStatus =
  | "pending"
  | "on_hold"
  | "approved"
  | "partially_delivered"
  | "partially_delivered_reversed"
  | "delivered"
  | "cancelled"
  | "fully_delivered"
  | "partially_return"
  | "return";

export type PaymentStatus = "unpaid" | "partial" | "paid";

export type ItemGrade = "A" | "B" | "C" | "D";

export interface Customer {
  id: string;
  name: string;
  type: CustomerType;
  phone?: string;
  contactNo?: string;
  cellNumber?: string;
  address?: string;
  area?: string | null;
  balance?: number;
  /** Receivable ledger account for the customer (used for ledger-based previous balance). */
  accountId?: string | null;
  creditLimit?: number;
  creditDays?: number;
  priceType?: "A" | "B" | "M" | null;
  category?: "Reseller" | "EndUser" | string | null;
  gstNumber?: string | null;
  pstNumber?: string | null;
  ntn?: string | null;
}

export interface ItemBrand {
  id: string;
  name: string;
}

export interface ItemCategory {
  id: string;
  name: string;
}

export interface MachineModel {
  id: string;
  name: string;
  requiredQty?: number;
}

export interface PartItem {
  id: string;
  partNo: string; // Master Part No (Red Block) - displayed in dropdown
  masterPartNo?: string; // Part No (Blue Block) - stored but not displayed in dropdown
  description: string;
  hsCode?: string;
  application?: string;
  price: number;
  priceA?: number;
  priceB?: number;
  priceM?: number;
  stockQty: number;
  reservedQty: number;
  availableQty: number;
  grade: ItemGrade;
  category: string;
  brands: ItemBrand[];
  origin?: string;
  lastSaleQty?: number;
  lastSalePrice?: number;
  lastSaleCustomerName?: string;
  lastSaleDate?: string;
  machineModels?: MachineModel[];
  locations?: StockLocation[];
  unlocatedStock?: number;
  images?: string[];
  remarks?: string;
}

export interface StockLocation {
  id: string; // PartRackShelf ID
  storeId?: string;
  storeName?: string;
  rackId?: string;
  rackCode?: string;
  shelfId?: string;
  shelfNo?: string;
  quantity: number;
}

export interface InvoiceItem {
  id: string;
  partId: string;
  isTemporary?: boolean;
  tempMasterPartNo?: string;
  tempBrand?: string;
  partNo: string;
  description: string;
  hsCode?: string;
  orderedQty: number;
  deliveredQty: number;
  pendingQty: number;
  reversedQty?: number;
  unitPrice: number;
  avgCost?: number;
  discount: number;
  discountType: "percent" | "fixed";
  lineTotal: number;
  grade: ItemGrade;
  brand?: string;
  origin?: string;
  machineModel?: string;
  machineRequiredQty?: number;
  stockLocations?: StockLocation[];
  totalStock?: number;
  storeName?: string;
  rackCode?: string;
  shelfNo?: string;
  useUnlocatedStock?: boolean;
  /** Sales quotation: division note */
  divOn?: string;
  /** Sales quotation: qty to put on invoice at initiate */
  qtyDiv?: number;
}

export interface DeliveryLogEntry {
  id: string;
  deliveryDate: string;
  challanNo: string;
  items: {
    invoiceItemId: string;
    partId: string;
    partNo: string;
    quantity: number;
  }[];
  deliveredBy?: string;
  remarks?: string;
}

export interface Invoice {
  id: string;
  invoiceNo: string;
  invoiceDate: string;
  term?: string | null;
  customerType: CustomerType;
  customerId: string;
  customerName: string;
  salesPerson: string;
  items: InvoiceItem[];
  subtotal: number;
  overallDiscount: number;
  overallDiscountType: "percent" | "fixed";
  freightCharges?: number;
  tax: number;
  taxPercentage?: number | null;
  furtherTax?: number;
  furtherTaxPercentage?: number | null;
  incomeTaxWithheld?: number;
  incomeTaxWithheldPercentage?: number | null;
  grandTotal: number;
  paidAmount: number;
  accountId?: string;
  bankAccountId?: string | null;
  cashAccountId?: string | null;
  bankAmount?: number;
  cashAmount?: number;
  status: InvoiceStatus;
  paymentStatus: PaymentStatus;
  deliveryLog: DeliveryLogEntry[];
  holdReason?: string;
  holdSince?: string;
  createdAt: string;
  updatedAt: string;
  /** Quotation-only (when reused from sales quotation list) */
  validUntil?: string;
  quotationStatus?: string;
  quotationTerms?: string | null;
  deliveryDays?: number | null;
  /** Present on sales invoices converted from quotations */
  quotationId?: string | null;
  deliveredTo?: string | null;
  remarks?: string | null;
  refPoNo?: string | null;
  previousBalance?: number;
  customerBalance?: number;
}

export interface StockReservation {
  invoiceId: string;
  partId: string;
  reservedQty: number;
  reservedAt: string;
}
