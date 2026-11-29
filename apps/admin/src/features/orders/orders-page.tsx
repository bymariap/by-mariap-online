import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import type { OrderListItemDTO, OrderStatus, PaymentStatus } from "@bymariap/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { formatCop } from "@/lib/utils";
import { ordersApi, type OrderListFilters } from "./api";
import { OrderStatusBadge } from "./order-status-badge";

const pageSize = 20;

const statusOptions: Array<{ value: OrderStatus | ""; label: string }> = [
  { value: "", label: "Todos los estados" },
  { value: "pending", label: "Esperando pago" },
  { value: "payment_review", label: "Pago aprobado: revisar inventario" },
  { value: "expired", label: "Vencido" },
  { value: "paid", label: "Pagado" },
  { value: "preparing", label: "En preparación" },
  { value: "shipped", label: "Enviado" },
  { value: "delivered", label: "Entregado" },
  { value: "cancelled", label: "Cancelado" },
];

const paymentLabels: Record<PaymentStatus, string> = {
  pending: "Pago pendiente",
  approved: "Pago aprobado",
  declined: "Pago rechazado",
  voided: "Pago anulado",
  error: "Error de pago",
  expired: "Pago vencido",
  cancelled: "Pago cancelado",
  refund_pending: "Reembolso pendiente",
  refunded: "Reembolsado",
};

const dateFormatter = new Intl.DateTimeFormat("es-CO", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "America/Bogota",
});

interface FilterDraft {
  search: string;
  status: OrderStatus | "";
  from: string;
  to: string;
}

const emptyDraft: FilterDraft = { search: "", status: "", from: "", to: "" };

function asQueryFilters(filters: FilterDraft, page: number): OrderListFilters {
  const query: OrderListFilters = { page, pageSize };
  if (filters.search.trim()) query.search = filters.search.trim();
  if (filters.status) query.status = filters.status;
  if (filters.from) query.from = filters.from;
  if (filters.to) query.to = filters.to;
  return query;
}

function draftFromSearchParams(searchParams: URLSearchParams): FilterDraft {
  const status = searchParams.get("status");
  return {
    search: searchParams.get("search") ?? "",
    status: statusOptions.some((option) => option.value === status) ? status as OrderStatus | "" : "",
    from: searchParams.get("from") ?? "",
    to: searchParams.get("to") ?? "",
  };
}

function pageFromSearchParams(searchParams: URLSearchParams) {
  const page = Number(searchParams.get("page"));
  return Number.isInteger(page) && page > 0 ? page : 1;
}

function searchParamsFromFilters(filters: FilterDraft, page: number) {
  const searchParams = new URLSearchParams();
  if (filters.search.trim()) searchParams.set("search", filters.search.trim());
  if (filters.status) searchParams.set("status", filters.status);
  if (filters.from) searchParams.set("from", filters.from);
  if (filters.to) searchParams.set("to", filters.to);
  if (page > 1) searchParams.set("page", String(page));
  return searchParams;
}

function errorMessage(error: unknown) {
  const status = (error as { status?: number; response?: { status?: number } })?.status
    ?? (error as { response?: { status?: number } })?.response?.status;
  if (status === 403) return {
    title: "No tienes permiso para consultar pedidos.",
    detail: "Solicita acceso al administrador de la cuenta.",
  };
  if (status === 400) return {
    title: "No pudimos aplicar esos filtros.",
    detail: "Revisa y corrige las fechas o los demás filtros antes de reintentar.",
  };
  return {
    title: "No pudimos cargar los pedidos.",
    detail: "Revisa tu conexión e inténtalo de nuevo.",
  };
}

function PaymentState({ item }: { item: OrderListItemDTO }) {
  if (!item.payment) {
    return <span className="text-sm text-muted-foreground">Pago no disponible</span>;
  }

  return <span className="text-sm text-muted-foreground">{paymentLabels[item.payment.status]}</span>;
}

function DetailLink({ item }: { item: OrderListItemDTO }) {
  const location = useLocation();
  return (
    <Link
      className="inline-flex min-h-11 items-center rounded-md px-3 text-sm font-medium underline underline-offset-4 hover:bg-muted focus:outline-none focus:ring-2 focus:ring-primary/30"
      to={`/pedidos/${item.id}`}
      state={{ backTo: `${location.pathname}${location.search}` }}
      aria-label={`Ver detalle de ${item.reference}`}
    >
      Ver detalle
    </Link>
  );
}

function OrdersLoading() {
  return (
    <div className="space-y-3" role="status" aria-label="Cargando pedidos">
      <div className="h-10 w-full animate-pulse rounded-md bg-muted" />
      <div className="h-56 w-full animate-pulse rounded-md bg-muted" />
      <span className="sr-only">Cargando pedidos…</span>
    </div>
  );
}

function EmptyState({ filtered, onClear }: { filtered: boolean; onClear: () => void }) {
  if (filtered) {
    return (
      <div className="rounded-md border border-border p-6 text-center">
        <h2 className="font-medium">No encontramos pedidos con esos filtros.</h2>
        <p className="mt-1 text-sm text-muted-foreground">Prueba con otra búsqueda o limpia los filtros.</p>
        <Button className="mt-4" onClick={onClear} variant="outline">Limpiar filtros</Button>
      </div>
    );
  }
  return (
    <div className="rounded-md border border-border p-6 text-center">
      <h2 className="font-medium">Aún no hay pedidos para consultar.</h2>
      <p className="mt-1 text-sm text-muted-foreground">Las nuevas compras aparecerán aquí.</p>
    </div>
  );
}

function OrdersTable({ items }: { items: OrderListItemDTO[] }) {
  return (
    <div className="hidden md:block">
      <Table>
        <THead>
          <TR>
            <TH>Referencia</TH>
            <TH>Fecha</TH>
            <TH>Cliente</TH>
            <TH>Pago</TH>
            <TH>Estado del pedido</TH>
            <TH>Total</TH>
            <TH><span className="sr-only">Acciones</span></TH>
          </TR>
        </THead>
        <TBody>
          {items.map((item) => (
            <TR key={item.id}>
              <TD className="font-medium whitespace-nowrap">{item.reference}</TD>
              <TD className="whitespace-nowrap text-muted-foreground">{dateFormatter.format(new Date(item.createdAt))}</TD>
              <TD>
                <div>{item.customer.fullName}</div>
                {item.customer.email && <div className="text-xs text-muted-foreground">{item.customer.email}</div>}
              </TD>
              <TD><PaymentState item={item} /></TD>
              <TD><OrderStatusBadge status={item.status} /></TD>
              <TD className="whitespace-nowrap font-medium">{formatCop(item.total)}</TD>
              <TD><DetailLink item={item} /></TD>
            </TR>
          ))}
        </TBody>
      </Table>
    </div>
  );
}

function OrderCards({ items }: { items: OrderListItemDTO[] }) {
  return (
    <ul className="space-y-3 md:hidden" aria-label="Pedidos">
      {items.map((item) => (
        <li className="rounded-md border border-border p-4" key={item.id}>
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="font-medium">{item.reference}</p>
              <p className="mt-1 text-sm text-muted-foreground">{dateFormatter.format(new Date(item.createdAt))}</p>
            </div>
            <OrderStatusBadge status={item.status} />
          </div>
          <dl className="mt-4 grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
            <div><dt className="text-muted-foreground">Cliente</dt><dd>{item.customer.fullName}</dd></div>
            <div><dt className="text-muted-foreground">Pago</dt><dd><PaymentState item={item} /></dd></div>
            <div><dt className="text-muted-foreground">Total</dt><dd className="font-medium">{formatCop(item.total)}</dd></div>
          </dl>
          <DetailLink item={item} />
        </li>
      ))}
    </ul>
  );
}

export function OrdersPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const committed = useMemo(() => draftFromSearchParams(searchParams), [searchParams]);
  const page = pageFromSearchParams(searchParams);
  const [draft, setDraft] = useState<FilterDraft>(() => draftFromSearchParams(searchParams));
  const [formError, setFormError] = useState<string | null>(null);

  // URL is the source of truth: remember the last query string this page wrote
  // so only external changes (back, nav link) resync the draft.
  const lastWrittenRef = useRef(searchParams.toString());

  function updateUrl(nextFilters: FilterDraft, nextPage: number, options?: { replace?: boolean }) {
    const next = searchParamsFromFilters(nextFilters, nextPage);
    lastWrittenRef.current = next.toString();
    setSearchParams(next, options);
  }

  useEffect(() => {
    if (searchParams.toString() === lastWrittenRef.current) return;
    lastWrittenRef.current = searchParams.toString();
    setDraft(committed);
    setFormError(null);
  }, [searchParams, committed]);

  useEffect(() => {
    if (draft.search.trim() === committed.search) return;
    const timeout = window.setTimeout(() => {
      updateUrl({ ...committed, search: draft.search.trim() }, 1, { replace: true });
    }, 350);
    return () => window.clearTimeout(timeout);
  }, [committed, draft.search]);

  const filters = useMemo(() => asQueryFilters(committed, page), [committed, page]);
  const list = useQuery({
    queryKey: ["orders", filters],
    queryFn: () => ordersApi.list(filters),
  });
  const hasFilters = Boolean(committed.search || committed.status || committed.from || committed.to);
  const totalPages = list.data ? Math.max(1, Math.ceil(list.data.total / list.data.pageSize)) : 1;

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (draft.from && draft.to && draft.from > draft.to) {
      setFormError("La fecha inicial no puede ser posterior a la fecha final.");
      return;
    }
    const nextDraft = { ...draft, search: draft.search.trim() };
    setFormError(null);
    setDraft(nextDraft);
    updateUrl(nextDraft, 1);
  }

  function clearFilters() {
    setDraft(emptyDraft);
    setFormError(null);
    updateUrl(emptyDraft, 1);
  }

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold">Pedidos</h1>
        <p className="mt-1 text-sm text-muted-foreground">Consulta compras y gestiona su preparación y entrega</p>
      </header>

      <form className="grid gap-3 rounded-md border border-border p-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_180px_160px_160px_auto_auto]" onSubmit={applyFilters}>
        <div className="sm:col-span-2 lg:col-span-1">
          <label className="mb-1 block text-sm font-medium" htmlFor="orders-search">Buscar pedidos</label>
          <Input id="orders-search" placeholder="Referencia, cliente, correo o teléfono" value={draft.search} onChange={(event) => { setFormError(null); setDraft((current) => ({ ...current, search: event.target.value })); }} />
        </div>
        <div>
          <label className="mb-1 block text-sm font-medium" htmlFor="orders-status">Estado del pedido</label>
          <Select id="orders-status" value={draft.status} onChange={(event) => { setFormError(null); setDraft((current) => ({ ...current, status: event.target.value as OrderStatus | "" })); }}>
            {statusOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </Select>
        </div>
        <div>
          <label className="mb-1 block text-sm font-medium" htmlFor="orders-from">Desde</label>
          <Input id="orders-from" type="date" value={draft.from} onChange={(event) => { setFormError(null); setDraft((current) => ({ ...current, from: event.target.value })); }} />
        </div>
        <div>
          <label className="mb-1 block text-sm font-medium" htmlFor="orders-to">Hasta</label>
          <Input id="orders-to" type="date" value={draft.to} onChange={(event) => { setFormError(null); setDraft((current) => ({ ...current, to: event.target.value })); }} />
        </div>
        <div className="flex items-end"><Button className="w-full" type="submit" variant="outline">Aplicar filtros</Button></div>
        <div className="flex items-end"><Button className="w-full" type="button" variant="ghost" onClick={clearFilters}>Limpiar filtros</Button></div>
        {formError && <p className="sm:col-span-2 lg:col-span-6 text-sm text-destructive" role="alert">{formError}</p>}
      </form>

      {list.isLoading && <OrdersLoading />}
      {list.isError && (
        <div className="rounded-md border border-border p-6" role="alert">
          <p className="font-medium">{errorMessage(list.error).title}</p>
          <p className="mt-1 text-sm text-muted-foreground">{errorMessage(list.error).detail}</p>
          <Button className="mt-4" onClick={() => list.refetch()} variant="outline">Reintentar</Button>
        </div>
      )}
      {list.data && (
        <>
          {list.data.items.length === 0 ? <EmptyState filtered={hasFilters} onClear={clearFilters} /> : <><OrdersTable items={list.data.items} /><OrderCards items={list.data.items} /></>}
          <nav aria-label="Paginación de pedidos" className="flex items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">Página {list.data.page} de {totalPages} · {list.data.total} pedidos</p>
            <div className="flex gap-2">
              <Button aria-label="Página anterior" disabled={list.data.page <= 1 || list.isFetching} onClick={() => updateUrl(committed, Math.max(1, page - 1))} size="sm" variant="outline">Anterior</Button>
              <Button aria-label="Página siguiente" disabled={list.data.page >= totalPages || list.isFetching} onClick={() => updateUrl(committed, Math.min(totalPages, page + 1))} size="sm" variant="outline">Siguiente</Button>
            </div>
          </nav>
        </>
      )}
    </div>
  );
}
