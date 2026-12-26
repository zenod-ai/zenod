// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  App,
  PhylaxCustomerShell,
  PhylaxOperatorShell,
  PhylaxSignIn,
} from "./App";

vi.mock("qrcode", () => ({
  default: { toDataURL: vi.fn().mockResolvedValue("data:image/png;base64,qr") },
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("dedicated Phylax shells", () => {
  it("renders a Phylax-only anonymous sign-in with no Zenod product copy", () => {
    const { container } = render(<PhylaxSignIn />);
    expect(screen.getByRole("heading", { name: "Phylax" })).not.toBeNull();
    expect(container.textContent).not.toMatch(/Zenod|vault|memory repo/i);
  });

  it.each([360, 736, 1024])(
    "keeps the native customer shell bounded at %ipx",
    (width) => {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: width,
      });
      const { container } = render(
        <PhylaxCustomerShell
          me={{ login: "alpha", avatar_url: "" }}
          account={null}
        />,
      );
      expect(container.querySelector(".max-w-6xl")).not.toBeNull();
      expect(container.querySelector("nav.grid-cols-3")).not.toBeNull();
      expect(container.textContent).not.toMatch(/Zenod|PM workspace/i);
    },
  );

  it("keeps operator controls on the explicit owner shell", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const path = String(input);
        if (path.endsWith("/api/whatsapp/status")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                state: "connected",
                linkedNumber: "+34600",
                qr: null,
                lastActivity: null,
                lastError: null,
              }),
              { status: 200 },
            ),
          );
        }
        if (path.endsWith("/api/telegram/status")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                state: "connected",
                botUsername: "phylax",
                lastActivity: null,
                lastError: null,
              }),
              { status: 200 },
            ),
          );
        }
        if (path.endsWith("/api/phylax/admin/metering")) {
          return Promise.resolve(
            new Response(JSON.stringify({ tenants: [] }), { status: 200 }),
          );
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      }),
    );
    const { container } = render(<PhylaxOperatorShell />);
    expect(await screen.findByText("+34600")).not.toBeNull();
    expect(
      container.querySelector("[data-owner-surface='true']"),
    ).not.toBeNull();
    expect(screen.getByRole("button", { name: /Pair number/i })).not.toBeNull();
    expect(screen.getByText("No metered tenant periods yet.")).not.toBeNull();
  });

  function stubOperatorFetch(whatsapp: () => Record<string, unknown>) {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const path = String(input);
      const json = (body: unknown) =>
        Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
      if (path.endsWith("/api/whatsapp/status")) return json(whatsapp());
      if (path.endsWith("/api/telegram/status")) {
        return json({ state: "connected", botUsername: "phylax", lastActivity: null, lastError: null });
      }
      if (path.endsWith("/api/phylax/admin/metering")) return json({ tenants: [] });
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("says WhatsApp logged out and offers Pair number", async () => {
    stubOperatorFetch(() => ({
      state: "error",
      linkedNumber: null,
      qr: null,
      lastActivity: null,
      lastError: "WhatsApp logged out. Reset the session and pair again.",
      receivePath: { terminalKind: "logged_out" },
    }));
    render(<PhylaxOperatorShell />);
    expect(await screen.findByText("WhatsApp logged out, pair again.")).not.toBeNull();
    expect(screen.getByRole("button", { name: /Pair number/i })).not.toBeNull();
  });

  it("follows the rotating QR by itself while pairing and tells what to do on the phone", async () => {
    let qr = "qr-one";
    const fetchMock = stubOperatorFetch(() => ({
      state: "pairing",
      linkedNumber: null,
      qr,
      lastActivity: null,
      lastError: null,
    }));
    render(<PhylaxOperatorShell />);
    expect(await screen.findByText(/Linked devices, Link a device/)).not.toBeNull();
    expect(screen.getByText(/changes every few seconds/)).not.toBeNull();
    const statusCalls = () =>
      fetchMock.mock.calls.filter(([input]) => String(input).endsWith("/api/whatsapp/status")).length;
    const before = statusCalls();
    qr = "qr-two";
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 3200));
    });
    expect(statusCalls()).toBeGreaterThan(before);
  });

  const status = (state: string, extra: Record<string, unknown> = {}) => ({
    state,
    linkedNumber: null,
    qr: null,
    lastActivity: null,
    lastError: null,
    ...extra,
  });

  it("links to the chat beside the number only while connected", async () => {
    stubOperatorFetch(() =>
      status("connected", { linkedNumber: "••••0001", sharedNumber: "+34600000001" }),
    );
    render(<PhylaxOperatorShell />);
    const link = await screen.findByRole("link", { name: "Open WhatsApp +34600000001" });
    expect(link.getAttribute("href")).toBe("https://wa.me/34600000001");
    cleanup();
    stubOperatorFetch(() => status("disconnected", { sharedNumber: "+34600000001" }));
    render(<PhylaxOperatorShell />);
    expect(await screen.findByText("disconnected")).not.toBeNull();
    expect(screen.queryByRole("link", { name: /Open WhatsApp/ })).toBeNull();
  });

  const tick = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  it("keeps polling after the scan until connected, then stops", async () => {
    vi.useFakeTimers();
    try {
      let current = status("pairing", { qr: "qr" });
      const fetchMock = stubOperatorFetch(() => current);
      render(<PhylaxOperatorShell />);
      await tick(10);
      current = status("disconnected");
      await tick(9_000);
      current = status("connected", { sharedNumber: "+34600000001" });
      await tick(3_000);
      expect(screen.getByRole("link", { name: /Open WhatsApp/ })).not.toBeNull();
      const calls = fetchMock.mock.calls.length;
      await tick(30_000);
      expect(fetchMock.mock.calls.length).toBe(calls);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["a terminal error", status("error", { receivePath: { terminalKind: "bad_session" } }), 3_000],
    ["two minutes without a connection", status("disconnected"), 123_000],
  ])("stops polling after %s", async (_name, after, wait) => {
    vi.useFakeTimers();
    try {
      let current: Record<string, unknown> = status("pairing", { qr: "qr" });
      const fetchMock = stubOperatorFetch(() => current);
      render(<PhylaxOperatorShell />);
      await tick(10);
      current = after;
      await tick(3_000);
      await tick(wait);
      const calls = fetchMock.mock.calls.length;
      await tick(30_000);
      expect(fetchMock.mock.calls.length).toBe(calls);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not render the operator shell on a product route", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify({ error: "unauthorized" }), {
            status: 401,
          }),
        ),
      ),
    );
    window.history.replaceState(null, "", "/app");
    const { container } = render(<App />);
    await waitFor(() =>
      expect(screen.getByText("Sign in with GitHub")).not.toBeNull(),
    );
    expect(container.querySelector("[data-owner-surface='true']")).toBeNull();
  });
});
