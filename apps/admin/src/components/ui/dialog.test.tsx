import { useRef, useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { Dialog } from "./dialog";

function Harness({ explicitFocus = false, dismissible = true }) {
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  return <><button onClick={() => setOpen(true)}>Abrir</button>
    <Dialog open={open} onOpenChange={setOpen} title="Ejemplo" initialFocusRef={explicitFocus ? input : undefined} dismissible={dismissible}>
      <input aria-label="Campo" ref={input} />
    </Dialog></>;
}

describe("Dialog", () => {
  it.each([false, true])("preserves existing consumers and restores trigger focus (explicit focus: %s)", async (explicitFocus) => {
    const user = userEvent.setup();
    render(<Harness explicitFocus={explicitFocus} />);
    const trigger = screen.getByRole("button", { name: "Abrir" });
    await user.click(trigger);
    expect(screen.getByRole("dialog", { name: "Ejemplo" })).toBeInTheDocument();
    if (explicitFocus) await waitFor(() => expect(screen.getByLabelText("Campo")).toHaveFocus());
    await user.click(screen.getByRole("button", { name: "Cerrar diálogo" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("prevents Escape and close while a command is pending", async () => {
    const user = userEvent.setup();
    render(<Harness dismissible={false} />);
    await user.click(screen.getByRole("button", { name: "Abrir" }));
    expect(screen.getByRole("button", { name: "Cerrar diálogo" })).toBeDisabled();
    const event = new Event("cancel", { cancelable: true, bubbles: true });
    fireEvent(screen.getByRole("dialog"), event);
    expect(event.defaultPrevented).toBe(true);
  });
});
