export type UserRole = "admin" | "finance" | "specialist" | "customer";

export type ProductStatus = "draft" | "published" | "archived";

export interface CategoryDTO {
  id: string;
  name: string;
  slug: string;
}

export interface ProductDTO {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  priceCop: number;
  stockQuantity: number;
  imageUrls: string[];
  status: ProductStatus;
  categories: CategoryDTO[];
  createdAt: string;
  updatedAt: string;
}

export interface SpecialistDTO {
  id: string;
  userId: string;
  bio: string | null;
  specialties: string[];
  avatarUrl: string | null;
}

export type OrderStatus =
  | "pending"
  | "paid"
  | "preparing"
  | "shipped"
  | "delivered"
  | "cancelled"
  | "expired"
  | "payment_review";

export type InventoryReservationStatus =
  | "active"
  | "consumed"
  | "released"
  | "returned";

export type CancellationSource = "admin" | "provider" | "system";

export interface InventoryShortageLineDTO {
  productId: string;
  productName: string;
  required: number;
  available: number;
  missing: number;
}

export interface OrderReservationSummaryDTO {
  status: InventoryReservationStatus;
  expiresAt: string | null;
}

export interface OrderCancellationSummaryDTO {
  source: CancellationSource;
  reasonCode: string | null;
  note: string | null;
  cancelledAt: string;
  cancelledByUserId: string | null;
}

export interface PaymentRefundSummaryDTO {
  reference: string;
  note: string | null;
  recordedByUserId: string | null;
  recordedAt: string;
}

export interface CartItemDTO {
  id: string;
  productId: string;
  productName: string;
  productSlug: string;
  productImageUrl: string | null;
  quantity: number;
  unitPriceSnapshot: number;
  lineTotal: number;
}

export interface CartDTO {
  id: string;
  items: CartItemDTO[];
  subtotal: number;
}

export interface OrderItemDTO {
  id: string;
  productId: string;
  nameSnapshot: string;
  quantity: number;
  unitPriceSnapshot: number;
}

export interface ShippingAddressDTO {
  fullName: string;
  phone: string;
  address: string;
  city: string;
  notes?: string;
}

export interface OrderDTO {
  id: string;
  reference: string;
  status: OrderStatus;
  customerId: string | null;
  guestEmail: string | null;
  guestPhone: string | null;
  subtotal: number;
  shippingCost: number;
  total: number;
  shippingAddress: ShippingAddressDTO;
  shippingMethod: string;
  items: OrderItemDTO[];
  payment: PaymentSummaryDTO | null;
  reservation: OrderReservationSummaryDTO | null;
  createdAt: string;
  updatedAt: string;
}

export interface ShippingOptionDTO {
  id: string;
  name: string;
  priceCop: number;
  isPickup: boolean;
}

export interface PaymentIntentDTO {
  reference: string;
  amountInCents: number;
  currency: "COP";
  publicKey: string;
  integritySignature: string;
}

export type PaymentStatus =
  | "pending"
  | "approved"
  | "declined"
  | "voided"
  | "error"
  | "expired"
  | "cancelled"
  | "refund_pending"
  | "refunded";

export interface PaymentSummaryDTO {
  provider: string;
  status: PaymentStatus;
  providerTxId: string | null;
  amount: number;
  currency: string;
  updatedAt: string;
}

export interface OrderCustomerSummaryDTO {
  id: string | null;
  fullName: string;
  email: string | null;
  phone: string | null;
  kind: "registered" | "guest";
}

export interface OrderListItemDTO {
  id: string;
  reference: string;
  status: OrderStatus;
  customer: OrderCustomerSummaryDTO;
  payment: PaymentSummaryDTO | null;
  total: number;
  createdAt: string;
}

export interface OrderPageDTO {
  items: OrderListItemDTO[];
  total: number;
  page: number;
  pageSize: number;
}

export interface OrderAdminDTO extends OrderDTO {
  customer: OrderCustomerSummaryDTO;
  cancellation: OrderCancellationSummaryDTO | null;
  shortages: InventoryShortageLineDTO[];
  refund: PaymentRefundSummaryDTO | null;
  allowedNextStatuses: OrderStatus[];
}

export type ServiceStatus = 'draft' | 'published' | 'archived';

export interface ServiceDTO {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  durationMinutes: number;
  priceCop: number;
  status: ServiceStatus;
  createdAt: string;
  updatedAt: string;
}

export interface AvailabilityWindowDTO {
  id: string;
  specialistId: string;
  date: string;        // YYYY-MM-DD in America/Bogota
  startMinute: number; // local minute-of-day
  endMinute: number;
}

export interface AvailableSlotDTO {
  startAt: string;     // ISO UTC instant
  localTime: string;   // "HH:mm" in America/Bogota for display
}

export type AppointmentStatus = 'scheduled' | 'completed' | 'cancelled' | 'no_show';

export interface AppointmentDTO {
  id: string;
  customerId: string | null;
  guestEmail: string | null;
  guestPhone: string | null;
  guestFullName: string | null;
  specialistId: string;
  specialistName: string;
  serviceId: string;
  serviceName: string;
  scheduledAt: string;
  durationMinutes: number;
  status: AppointmentStatus;
  notes: string | null;
  createdAt: string;
}
