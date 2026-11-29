import { cn } from '@/lib/cn';
import type { OrderStatus, PaymentStatus, PaymentSummaryDTO, OrderReservationSummaryDTO } from '@bymariap/types';

const styles: Record<OrderStatus, { label: string; className: string }> = {
  pending:   { label: 'Pago pendiente', className: 'bg-muted text-muted-foreground' },
  paid:      { label: 'Pagado',         className: 'bg-surface-high text-foreground' },
  preparing: { label: 'En preparación', className: 'bg-surface-high text-foreground' },
  shipped:   { label: 'Enviado',        className: 'bg-accent-container text-accent-container-foreground' },
  delivered: { label: 'Entregado',      className: 'bg-accent-container text-accent-container-foreground' },
  cancelled: { label: 'Cancelado',      className: 'bg-destructive/10 text-destructive' },
  expired: { label: 'Orden vencida', className: 'bg-muted text-muted-foreground' },
  payment_review: { label: 'Pedido en revisión', className: 'bg-surface-high text-foreground' },
};

const paymentLabels: Record<PaymentStatus, string> = {
  pending: 'Pago pendiente',
  approved: 'Pago recibido',
  declined: 'Pago rechazado',
  voided: 'Pago anulado',
  error: 'Error en el pago',
  expired: 'Pago vencido',
  cancelled: 'Pago cancelado',
  refund_pending: 'Reembolso en proceso',
  refunded: 'Reembolso registrado',
};

export function OrderPaymentStatus({ payment }: { payment: PaymentSummaryDTO | null }) {
  if (!payment) return null;
  return (
    <p className="text-sm font-body text-muted-foreground">
      <span className="sr-only">Estado del pago: </span>
      <span>{paymentLabels[payment.status]}</span>
    </p>
  );
}

export function OrderReservationStatus({ reservation }: { reservation: OrderReservationSummaryDTO | null }) {
  if (reservation?.status !== 'active' || !reservation.expiresAt) return null;
  return (
    <p className="text-sm font-body text-muted-foreground">
      Reserva vigente hasta{' '}
      <time dateTime={reservation.expiresAt}>{new Date(reservation.expiresAt).toLocaleString('es-CO')}</time>.
    </p>
  );
}

export function OrderStatusPill({ status }: { status: OrderStatus }) {
  const { label, className } = styles[status];
  return (
    <span className={cn('inline-block rounded-full px-4 py-1 text-xs font-body font-medium uppercase tracking-wide', className)}>
      {label}
    </span>
  );
}
