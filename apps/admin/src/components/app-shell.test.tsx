import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "@/components/app-shell";
import type { Me } from "@/features/auth/use-me";

const auth = vi.hoisted(() => ({
  useAuth: vi.fn(),
}));

vi.mock("@/features/auth/auth-context", () => auth);

const adminUser: Me = {
  id: "admin-1",
  email: "admin@example.com",
  fullName: "Admin",
  phone: null,
  role: { id: "role-admin", name: "admin" },
  specialist: null,
  permissions: ["*"],
};

function renderShell(user: Me | undefined) {
  auth.useAuth.mockReturnValue({
    user,
    loading: false,
    logout: vi.fn(),
    login: vi.fn(),
  });

  return render(
    <MemoryRouter>
      <AppShell />
    </MemoryRouter>,
  );
}

describe("AppShell navigation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows Pedidos to an operator with orders:read", () => {
    renderShell({ ...adminUser, role: { id: "finance", name: "finance" }, permissions: ["orders:read"] });

    expect(screen.getByRole("link", { name: "Pedidos" })).toBeInTheDocument();
  });

  it("shows Pedidos to a wildcard operator", () => {
    renderShell(adminUser);

    expect(screen.getByRole("link", { name: "Pedidos" })).toBeInTheDocument();
  });

  it("hides Pedidos and admin-only legacy links without permission", () => {
    renderShell({ ...adminUser, role: { id: "finance", name: "finance" }, permissions: [] });

    expect(screen.queryByRole("link", { name: "Pedidos" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Productos" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Usuarios" })).not.toBeInTheDocument();
  });

  it("keeps specialist navigation rules for legacy links", () => {
    renderShell({
      ...adminUser,
      role: { id: "specialist", name: "specialist" },
      specialist: { id: "specialist-1" },
      permissions: [],
    });

    expect(screen.getByRole("link", { name: "Mi agenda" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Citas" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Productos" })).not.toBeInTheDocument();
  });

  it("shows Citas to the specialist role without a profile", () => {
    renderShell({
      ...adminUser,
      role: { id: "specialist", name: "specialist" },
      specialist: null,
      permissions: [],
    });

    expect(screen.getByRole("link", { name: "Citas" })).toBeInTheDocument();
  });

  it("does not show Citas to a non-specialist profile without permission", () => {
    renderShell({
      ...adminUser,
      role: { id: "finance", name: "finance" },
      specialist: { id: "specialist-1" },
      permissions: [],
    });

    expect(screen.queryByRole("link", { name: "Citas" })).not.toBeInTheDocument();
  });
});
