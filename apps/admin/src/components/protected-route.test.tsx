import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProtectedRoute } from "./protected-route";

const auth = vi.hoisted(() => ({
  useAuth: vi.fn(),
}));

vi.mock("@/features/auth/auth-context", () => auth);

function renderRoute() {
  return render(
    <MemoryRouter
      initialEntries={["/products"]}
      future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
    >
      <Routes>
        <Route path="/login" element={<p>Login</p>} />
        <Route element={<ProtectedRoute />}>
          <Route path="/products" element={<p>Productos protegidos</p>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

describe("ProtectedRoute", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("redirects an unauthenticated visitor to login", () => {
    auth.useAuth.mockReturnValue({ user: undefined, loading: false });

    renderRoute();

    expect(screen.getByText("Login")).toBeInTheDocument();
    expect(screen.queryByText("Productos protegidos")).not.toBeInTheDocument();
  });

  it("keeps protected content hidden while the session is loading", () => {
    auth.useAuth.mockReturnValue({ user: undefined, loading: true });

    renderRoute();

    expect(screen.getByText("Cargando…")).toBeInTheDocument();
    expect(screen.queryByText("Login")).not.toBeInTheDocument();
    expect(screen.queryByText("Productos protegidos")).not.toBeInTheDocument();
  });

  it("renders protected content for an authenticated user", () => {
    auth.useAuth.mockReturnValue({ user: { id: "admin-1" }, loading: false });

    renderRoute();

    expect(screen.getByText("Productos protegidos")).toBeInTheDocument();
  });
});
