import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setAnimations } from "@/lib/motion";
import { Avatar } from "./ui";

describe("Avatar", () => {
  it("shows the profile photo and falls back to initials when it fails", () => {
    const { container } = render(<Avatar name="Ana Souza" src="https://lh3.googleusercontent.com/a/x=s256-c" />);
    const photo = container.querySelector("img")!;
    expect(photo).toHaveAttribute("src", "https://lh3.googleusercontent.com/a/x=s256-c");
    expect(photo).toHaveAttribute("referrerpolicy", "no-referrer");
    fireEvent.error(photo);
    expect(container.querySelector("img")).toBeNull();
    expect(container).toHaveTextContent("AS");
  });

  it("uses initials without a photo", () => {
    const { container } = render(<Avatar name="Ana Souza" src={null} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container).toHaveTextContent("AS");
  });
});

describe("Avatar GIF", () => {
  const gif = "https://static.klipy.com/ii/1/md.webp";
  const still = "https://static.klipy.com/ii/1/md.jpg";
  const systemReducesMotion = (reduce: boolean) => vi.stubGlobal("matchMedia", (query: string) => ({
    matches: reduce && query.includes("reduce"), media: query, addEventListener: () => {}, removeEventListener: () => {},
  }));

  afterEach(() => {
    act(() => setAnimations(true));
    vi.unstubAllGlobals();
  });

  it("plays with the app's animations on", () => {
    systemReducesMotion(false);
    const { container } = render(<Avatar name="Ana Souza" src={gif} still={still} />);
    expect(container.querySelector("img")).toHaveAttribute("src", gif);
  });

  it("shows the still frame with the app's animations off, and plays under the pointer", () => {
    systemReducesMotion(false);
    act(() => setAnimations(false));
    const { container } = render(<Avatar name="Ana Souza" src={gif} still={still} />);
    const avatar = container.querySelector(".avatar")!;
    expect(container.querySelector("img")).toHaveAttribute("src", still);
    fireEvent.pointerEnter(avatar);
    expect(container.querySelector("img")).toHaveAttribute("src", gif);
    fireEvent.pointerLeave(avatar);
    expect(container.querySelector("img")).toHaveAttribute("src", still);
  });

  it("never plays when the system asks for less motion", () => {
    systemReducesMotion(true);
    act(() => setAnimations(false));
    const { container } = render(<Avatar name="Ana Souza" src={gif} still={still} />);
    fireEvent.pointerEnter(container.querySelector(".avatar")!);
    expect(container.querySelector("img")).toHaveAttribute("src", still);
  });

  it("keeps the photo without a still frame", () => {
    systemReducesMotion(false);
    act(() => setAnimations(false));
    const { container } = render(<Avatar name="Servidor" src={gif} />);
    expect(container.querySelector("img")).toHaveAttribute("src", gif);
  });
});
