import Link from "next/link";

export function SessionExpiredNotice({ next }: { next: string }) {
  return (
    <div className="py-8 text-center max-w-lg mx-auto">
      <h1 className="t-display text-foreground mb-3">Tu sesión expiró</h1>
      <p className="text-sm font-body text-muted-foreground mb-6">
        Tu sesión expiró. Inicia sesión para ver tu pedido.
      </p>
      <Link
        href={`/login?next=${encodeURIComponent(next)}`}
        className="inline-flex h-12 px-8 items-center justify-center rounded-full bg-primary text-primary-foreground font-body text-sm font-medium hover:opacity-90 transition-opacity"
      >
        Inicia sesión
      </Link>
    </div>
  );
}
