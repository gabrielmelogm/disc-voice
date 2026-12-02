import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { GlideSelect, type GlideOption } from "./GlideSelect";

const mics: GlideOption[] = [
  { value: "", label: "Padrão do sistema" },
  { value: "usb", label: "Microfone USB", tag: "Padrão" },
  { value: "headset", label: "Headset" },
];

function Field({ onChange = () => {}, disabled = false }: { onChange?: (value: string) => void; disabled?: boolean }) {
  const [value, setValue] = useState("");
  return <>
    <label htmlFor="mic">Microfone</label>
    <GlideSelect id="mic" options={mics} value={value} disabled={disabled} onChange={next => { setValue(next); onChange(next); }} />
    <button>fora</button>
  </>;
}

describe("GlideSelect", () => {
  it("is named by its label and picks an option with the pointer", async () => {
    const user = userEvent.setup();
    const change = vi.fn();
    render(<Field onChange={change} />);
    const select = screen.getByRole("combobox", { name: "Microfone" });
    expect(select).toHaveTextContent("Padrão do sistema");
    expect(select).toHaveAttribute("aria-expanded", "false");
    await user.click(select);
    expect(select).toHaveAttribute("aria-expanded", "true");
    const list = screen.getByRole("listbox", { name: "Microfone" });
    expect(screen.getByRole("option", { name: "Padrão do sistema" })).toHaveAttribute("aria-selected", "true");
    expect(list).toHaveTextContent("Padrão");
    await user.click(screen.getByRole("option", { name: /Headset/ }));
    expect(change).toHaveBeenCalledWith("headset");
    expect(select).toHaveTextContent("Headset");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(select).toHaveFocus();
  });

  it("works from the keyboard: arrows, letters, Enter and Esc", () => {
    const change = vi.fn();
    render(<Field onChange={change} />);
    const select = screen.getByRole("combobox", { name: "Microfone" });
    fireEvent.keyDown(select, { key: "ArrowDown" });
    expect(select).toHaveAttribute("aria-expanded", "true");
    const active = () => document.getElementById(select.getAttribute("aria-activedescendant")!);
    expect(active()).toHaveTextContent("Padrão do sistema");
    fireEvent.keyDown(select, { key: "ArrowDown" });
    expect(active()).toHaveTextContent("Microfone USB");
    fireEvent.keyDown(select, { key: "h" });
    expect(active()).toHaveTextContent("Headset");
    fireEvent.keyDown(select, { key: "Escape" });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(change).not.toHaveBeenCalled();
    fireEvent.keyDown(select, { key: "Enter" });
    fireEvent.keyDown(select, { key: "End" });
    fireEvent.keyDown(select, { key: "Enter" });
    expect(change).toHaveBeenCalledWith("headset");
  });

  it("closes on a press outside, without picking", async () => {
    const user = userEvent.setup();
    const change = vi.fn();
    render(<Field onChange={change} />);
    await user.click(screen.getByRole("combobox", { name: "Microfone" }));
    await user.click(screen.getByRole("button", { name: "fora" }));
    // It shrinks back into the trigger, then goes.
    expect(screen.getByRole("combobox", { name: "Microfone" })).toHaveAttribute("aria-expanded", "false");
    await waitFor(() => expect(screen.queryByRole("listbox")).not.toBeInTheDocument());
    expect(change).not.toHaveBeenCalled();
  });

  it("doesn't open while disabled", async () => {
    const user = userEvent.setup();
    render(<Field disabled />);
    const select = screen.getByRole("combobox", { name: "Microfone" });
    expect(select).toBeDisabled();
    await user.click(select);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });
});
