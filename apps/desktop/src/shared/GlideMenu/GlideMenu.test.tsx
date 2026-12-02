import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { GlideMenu } from "./GlideMenu";

describe("GlideMenu", () => {
  it("starts on the chosen item and slides to the one pointed at or focused", () => {
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
      return this.parentElement ? Array.from(this.parentElement.children).indexOf(this) * 40 : 0;
    });
    const pick = vi.fn();
    const { container } = render(<GlideMenu className="popover-menu" role="menu" aria-label="Status">
      <button role="menuitemradio" aria-checked={false}>Online</button>
      <button role="menuitemradio" aria-checked>Ausente</button>
      <button role="menuitem" className="danger" onClick={pick}>Sair</button>
      <button role="menuitem" disabled>Indisponível</button>
    </GlideMenu>);
    const menu = screen.getByRole("menu", { name: "Status" });
    const pill = container.querySelector<HTMLElement>(".glide-menu__pill")!;
    // Items 1 to 4 come after the pill (child 0).
    expect(pill.style.transform).toBe("translate(0px, 80px)");
    expect(pill.style.opacity).toBe("1");
    expect(menu).toHaveAttribute("data-live");

    fireEvent.pointerOver(screen.getByRole("menuitemradio", { name: "Online" }));
    expect(pill.style.transform).toBe("translate(0px, 40px)");
    expect(pill).not.toHaveAttribute("data-danger");
    fireEvent.focus(screen.getByRole("menuitem", { name: "Sair" }));
    expect(pill.style.transform).toBe("translate(0px, 120px)");
    expect(pill).toHaveAttribute("data-danger");
    // Disabled items don't take it.
    fireEvent.pointerOver(screen.getByRole("menuitem", { name: "Indisponível" }));
    expect(pill.style.transform).toBe("translate(0px, 120px)");

    fireEvent.click(screen.getByRole("menuitem", { name: "Sair" }));
    expect(pick).toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
