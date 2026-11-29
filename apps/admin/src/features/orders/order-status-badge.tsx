import type { OrderStatus } from "@bymariap/types";
import { Badge } from "@/components/ui/badge";

const labels: Record<OrderStatus, string> = {
  pending: "Esperando pago",
  expired: "Vencido",
  payment_review: "Pago aprobado: revisar inventario",
  paid: "Pagado",
  preparing: "En preparación",
  shipped: "Enviado",
  delivered: "Entregado",
  cancelled: "Cancelado",
};

const styles: Record<OrderStatus, string> = {
  pending: "bg-muted text-muted-foreground",
  expired: "bg-muted text-muted-foreground",
  payment_review: "bg-muted text-foreground",
  paid: "bg-primary text-primary-foreground",
  preparing: "bg-muted text-foreground",
  shipped: "bg-muted text-foreground",
  delivered: "bg-primary text-primary-foreground",
  cancelled: "bg-muted text-muted-foreground",
};

export function OrderStatusBadge({ status }: { status: OrderStatus }) {
  return <Badge className={styles[status]}>{labels[status]}</Badge>;
}
