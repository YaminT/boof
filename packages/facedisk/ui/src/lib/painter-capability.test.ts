import { afterEach, describe, expect, it, vi } from "vitest";
import type { Whoami } from "../api-types.js";
import {
  capabilityFromWhoami,
  painterEnabled,
  resetServerPainterCapability,
  setServerPainterCapability,
  painterCapabilityKnown,
  storiesHref,
} from "./painter-capability.js";

function who(over: {
  painterEnabled?: boolean;
  kind?: "local" | "client";
  scopes?: string[];
  projects?: "*" | string[];
}): Whoami {
  return {
    principal: {
      kind: over.kind ?? "client",
      id: "x",
      name: "x",
      trust: "trusted",
      scopes: (over.scopes ?? []) as never,
      projects: over.projects ?? "*",
    },
    server: {
      version: "1",
      authMode: "local-trust",
      mcpEnabled: false,
      painterEnabled: over.painterEnabled ?? false,
    },
  };
}

afterEach(() => {
  resetServerPainterCapability();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Painter capability", () => {
  it("keeps navigation hidden when the server capability is unknown", () => {
    expect(painterEnabled()).toBe(false);
    expect(painterCapabilityKnown()).toBe(false);
    expect(storiesHref()).toBeNull();
  });

  it("is off when the server setting is absent or false, whatever the scopes", () => {
    expect(capabilityFromWhoami(who({ kind: "local", scopes: ["admin"] })).enabled).toBe(false);
    expect(capabilityFromWhoami(who({ painterEnabled: false, scopes: ["admin"] })).enabled).toBe(
      false,
    );
  });

  it("treats the local owner (admin) as holding every Painter scope", () => {
    expect(
      capabilityFromWhoami(who({ painterEnabled: true, kind: "local", scopes: ["admin"] })),
    ).toEqual({ enabled: true, projects: "*" });
  });

  it("needs projects:read and painter:read on a scoped client", () => {
    const on = (scopes: string[]) =>
      capabilityFromWhoami(who({ painterEnabled: true, scopes })).enabled;
    expect(on(["painter:read"])).toBe(false);
    expect(on(["projects:read"])).toBe(false);
    expect(on(["projects:read", "painter:read"])).toBe(true);
    expect(on(["admin"])).toBe(true);
  });

  it("is limited to the projects the client reaches", () => {
    const cap = capabilityFromWhoami(
      who({ painterEnabled: true, scopes: ["projects:read", "painter:read"], projects: ["a"] }),
    );
    setServerPainterCapability(cap);
    expect(painterEnabled("a")).toBe(true);
    expect(painterEnabled("b")).toBe(false);
    expect(painterCapabilityKnown()).toBe(true);
  });

  it("an unreadable whoami leaves Painter hidden but known", () => {
    setServerPainterCapability(capabilityFromWhoami(null));
    expect(painterEnabled("a")).toBe(false);
    expect(painterCapabilityKnown()).toBe(true);
  });

  it("production builds never read the window test flag", () => {
    vi.stubEnv("DEV", false);
    vi.stubGlobal("window", {
      __BOOF_UI_TEST_CAPABILITIES__: {
        painterEnabled: true,
        painterFixture: true,
        storiesHref: "p/x/stories",
      },
    });
    expect(painterEnabled("a")).toBe(false);
    expect(storiesHref()).toBeNull();
  });

  it("the test flag is honoured only outside production builds", () => {
    vi.stubEnv("DEV", true);
    vi.stubGlobal("window", { __BOOF_UI_TEST_CAPABILITIES__: { painterEnabled: true } });
    expect(painterEnabled("a")).toBe(true);
  });
});
