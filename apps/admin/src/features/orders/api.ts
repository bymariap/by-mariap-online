import type {
  OrderAdminDTO,
  OrderPageDTO,
  OrderStatus,
} from "@bymariap/types";
import { api } from "@/lib/api";

export interface CancelOrderInput {
  reasonCode: string;
  note?: string;
}

export interface RecordRefundInput {
  refundReference: string;
  note?: string;
}

export interface OrderListFilters {
  search?: string;
  status?: OrderStatus;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

function addFilter(query: URLSearchParams, key: string, value: string | number | undefined) {
  if (value !== undefined && (typeof value !== "string" || value.trim())) {
    query.set(key, String(value).trim());
  }
}

export const ordersApi = {
  list: (filters: OrderListFilters = {}) => {
    const query = new URLSearchParams();
    addFilter(query, "search", filters.search);
    addFilter(query, "status", filters.status);
    addFilter(query, "from", filters.from);
    addFilter(query, "to", filters.to);
    addFilter(query, "page", filters.page);
    addFilter(query, "pageSize", filters.pageSize);
    const qs = query.toString();
    return api.get<OrderPageDTO>(`/admin/orders${qs ? `?${qs}` : ""}`);
  },
  get: (id: string) =>
    api.get<OrderAdminDTO>(`/admin/orders/${encodeURIComponent(id)}`),
  setStatus: (id: string, status: OrderStatus) =>
    api.patch<OrderAdminDTO>(`/admin/orders/${encodeURIComponent(id)}/status`, { status }),
  allocateInventory: (id: string) =>
    api.post<OrderAdminDTO>(`/admin/orders/${encodeURIComponent(id)}/allocate-inventory`),
  cancel: (id: string, input: CancelOrderInput) =>
    api.post<OrderAdminDTO>(`/admin/orders/${encodeURIComponent(id)}/cancel`, input),
  recordRefund: (id: string, input: RecordRefundInput) =>
    api.post<OrderAdminDTO>(`/admin/orders/${encodeURIComponent(id)}/refund`, input),
};
