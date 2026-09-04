import type { OrderStatus } from "@bymariap/types";

const fulfillmentSteps: Array<{ status: OrderStatus; label: string }> = [
  { status: "paid", label: "Pagado" },
  { status: "preparing", label: "En preparación" },
  { status: "shipped", label: "Enviado" },
  { status: "delivered", label: "Entregado" },
];

const stepIndex: Partial<Record<OrderStatus, number>> = {
  paid: 0,
  preparing: 1,
  shipped: 2,
  delivered: 3,
};

export function OrderProgress({ status }: { status: OrderStatus }) {
  if (status === "cancelled") {
    return <p className="rounded-md border border-border bg-muted px-3 py-2 text-sm" role="status">Este pedido fue cancelado.</p>;
  }

  if (status === "pending") {
    return <p className="rounded-md border border-border bg-muted px-3 py-2 text-sm" role="status">Esperando confirmación de Wompi para iniciar la preparación.</p>;
  }

  if (status === "payment_review") {
    return <p className="rounded-md border border-border bg-muted px-3 py-2 text-sm" role="status">El pago está aprobado; revisa y asigna el inventario antes de preparar el pedido.</p>;
  }

  if (status === "expired") {
    return <p className="rounded-md border border-border bg-muted px-3 py-2 text-sm" role="status">La reserva de inventario venció antes de continuar el pedido.</p>;
  }

  const currentIndex = stepIndex[status] ?? -1;
  return (
    <ol className="grid gap-2 sm:grid-cols-4" aria-label="Progreso del pedido">
      {fulfillmentSteps.map((step, index) => {
        const complete = index <= currentIndex;
        const current = index === currentIndex;
        return (
          <li className="flex items-center gap-2 text-sm" key={step.status} aria-current={current ? "step" : undefined}>
            <span aria-hidden="true" className={complete ? "h-2.5 w-2.5 rounded-full bg-primary" : "h-2.5 w-2.5 rounded-full border border-border"} />
            <span className={complete ? "font-medium text-foreground" : "text-muted-foreground"}>{step.label}</span>
          </li>
        );
      })}
    </ol>
  );
}
