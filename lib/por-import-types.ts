/** Shared TEST-import shapes. No server or Redis imports — safe for the client. */

export interface PorImportCustomerRow {
  id: string;
  name: string;
  phone?: string;
  email?: string;
  city?: string;
  inactive?: boolean;
  balance?: number;
}

export interface PorImportOrderRow {
  contractNumber: string;
  status: string;
  firm?: boolean;
  window: "upcoming" | "recent";
  delivery: string | null;
  pickup: string | null;
  eventEnd?: string | null;
  customerId?: string;
  customerName?: string;
  lines: Array<{ itemKey: string; qty: number; itemName?: string }>;
}

export interface PorImportPaymentRow {
  id: string;
  date: string | null;
  amount?: number;
  contractNumber?: string;
  customerId?: string;
}

export interface PorImportReviewPayload {
  present: boolean;
  appDataTarget: "test" | "live";
  financialsVisible: boolean;
  meta: {
    importedAt?: string;
    asOf?: string;
    recentDays?: number;
    promotedAt?: string | null;
    validation?: {
      ok?: boolean;
      errorCount?: number;
      warningCount?: number;
      problems?: Array<{ level: string; code: string; table: string; detail: string }>;
    };
    tables?: Array<{
      table: string;
      action: string;
      fileRows: number | null;
      manifestRows: number | null;
      checksum: string;
    }>;
    counts?: Record<string, number>;
    money?: {
      arOpenBalance: number;
      arCustomerCount: number;
      paymentsLast24h: { count: number; volume: number };
      revenue?: {
        last7Days: number;
        monthToDate: number;
        last30Days: number;
        yearToDate: number;
      };
    };
  } | null;
  categories: Array<{
    name: string;
    itemCount: number;
    quantity: number;
    available: number;
  }>;
  customers: PorImportCustomerRow[];
  orders: PorImportOrderRow[];
  payments: PorImportPaymentRow[];
  customerTotal: number;
  orderTotal: number;
  paymentTotal: number;
}
