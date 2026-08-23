import { useState } from "react";
import { NavLink, Outlet, useNavigate } from "react-router-dom";
import { Menu } from "lucide-react";
import { useAuth } from "@/features/auth/auth-context";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import type { Me } from "@/features/auth/use-me";

interface NavItem {
  to: string;
  label: string;
  visible: (user: Me) => boolean;
}

const hasPermission = (u: Me, permission: string) =>
  u.permissions.includes("*") || u.permissions.includes(permission);
const hasSpecialistProfile = (u: Me) => Boolean(u.specialist);
const isSpecialistRole = (u: Me) => u.role.name === "specialist";

const nav: NavItem[] = [
  { to: "/products", label: "Productos", visible: (u) => hasPermission(u, "products:read") },
  { to: "/categories", label: "Categorías", visible: (u) => hasPermission(u, "products:read") },
  { to: "/users", label: "Usuarios", visible: (u) => hasPermission(u, "users:read") },
  { to: "/specialists", label: "Especialistas", visible: (u) => hasPermission(u, "users:read") },
  { to: "/services", label: "Servicios", visible: (u) => hasPermission(u, "services:read") },
  { to: "/pedidos", label: "Pedidos", visible: (u) => hasPermission(u, "orders:read") },
  // "Mi agenda": specialists manage their own; admins manage any specialist's
  // agenda via the in-page selector, even without a profile of their own.
  {
    to: "/mi-agenda",
    label: "Mi agenda",
    visible: (u) => hasPermission(u, "availability:read") || hasSpecialistProfile(u),
  },
  // Admin sees all appointments; a specialist sees their own.
  {
    to: "/citas",
    label: "Citas",
    visible: (u) => hasPermission(u, "appointments:read") || isSpecialistRole(u),
  },
];

export function AppShell() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const visibleNav = user ? nav.filter((n) => n.visible(user)) : [];

  async function handleLogout() {
    await logout();
    navigate("/login", { replace: true });
  }

  function navList(onNavigate?: () => void) {
    return (
      <nav className="flex flex-col gap-1">
        {visibleNav.map((n) => (
          <NavLink
            key={n.to}
            to={n.to}
            onClick={onNavigate}
            className={({ isActive }) =>
              cn(
                "px-3 py-2 rounded-md text-sm",
                isActive
                  ? "bg-background text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )
            }
          >
            {n.label}
          </NavLink>
        ))}
      </nav>
    );
  }

  return (
    <div className="min-h-screen flex flex-col md:grid md:grid-cols-[220px_1fr]">
      {/* Mobile top bar */}
      <div className="flex items-center justify-between p-4 border-b border-border md:hidden">
        <div className="font-semibold">By MariaP - Admin</div>
        <button
          type="button"
          onClick={() => setMobileNavOpen(true)}
          aria-label="Abrir menú"
          className="p-1 text-foreground"
        >
          <Menu className="h-6 w-6" strokeWidth={1.5} />
        </button>
      </div>

      <Dialog open={mobileNavOpen} onOpenChange={setMobileNavOpen} title="Menú">
        <div className="flex flex-col gap-4">
          {navList(() => setMobileNavOpen(false))}
          <div className="pt-4 border-t border-border space-y-2">
            <div
              className="text-xs text-muted-foreground truncate"
              title={user?.email}
            >
              {user?.email}
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={handleLogout}
              className="w-full"
            >
              Cerrar sesión
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Desktop sidebar */}
      <aside className="hidden md:flex bg-muted border-r border-border p-4 flex-col gap-4">
        <div className="font-semibold">By MariaP - Admin</div>
        {navList()}
        <div className="mt-auto pt-4 border-t border-border space-y-2">
          <div
            className="text-xs text-muted-foreground truncate"
            title={user?.email}
          >
            {user?.email}
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={handleLogout}
            className="w-full"
          >
            Cerrar sesión
          </Button>
        </div>
      </aside>
      <main className="p-6 min-w-0">
        <Outlet />
      </main>
    </div>
  );
}
