import { useEffect, useSyncExternalStore } from "react";
import type { Whoami } from "../api-types.js";
import { api } from "../api.js";
import { invalidateCache } from "./request-cache.js";

/**
 * The server's Painter capability, as the authenticated UI sees it.
 *
 * Source: `auth.whoami` (`server.painterEnabled` plus the caller's own scopes and project reach).
 * Unknown (not loaded yet, or the answer failed) keeps every Painter entry hidden. Only fixture
 * pages in development builds may use the window test seam below; production bundles never read it.
 */
export interface ServerPainterCapability {
  /** The server setting is on and the caller holds projects:read and painter:read. */
  enabled: boolean;
  /** The projects the caller reaches. */
  projects: "*" | string[];
}

/** Test-only seam for the fixture pages (development builds only; dead code in production). */
export interface UiTestCapabilities {
  painterEnabled?: boolean;
  painterFixture?: boolean;
  storiesHref?: string;
}

declare global {
  interface Window {
    __BOOF_UI_TEST_CAPABILITIES__?: UiTestCapabilities;
  }
}

function testSeam(): UiTestCapabilities | undefined {
  if (!import.meta.env.DEV) return undefined;
  return typeof window !== "undefined" ? window.__BOOF_UI_TEST_CAPABILITIES__ : undefined;
}

/** What a caller may do with Painter, derived only from its own whoami answer. */
export function capabilityFromWhoami(w: Whoami | null): ServerPainterCapability {
  if (!w || w.server?.painterEnabled !== true) return { enabled: false, projects: [] };
  const { principal } = w;
  const all = principal.kind === "local" || principal.scopes.includes("admin");
  const scopes = new Set<string>(principal.scopes);
  const enabled = all || (scopes.has("projects:read") && scopes.has("painter:read"));
  return { enabled, projects: principal.projects === "*" ? "*" : [...principal.projects] };
}

let state: { known: boolean; capability: ServerPainterCapability } = {
  known: false,
  capability: { enabled: false, projects: [] },
};
const listeners = new Set<() => void>();

export function setServerPainterCapability(capability: ServerPainterCapability): void {
  state = { known: true, capability };
  for (const l of listeners) l();
}

export function resetServerPainterCapability(): void {
  state = { known: false, capability: { enabled: false, projects: [] } };
  for (const l of listeners) l();
}

function reaches(c: ServerPainterCapability, pid?: string): boolean {
  if (!c.enabled) return false;
  if (c.projects === "*") return true;
  return pid === undefined ? c.projects.length > 0 : c.projects.includes(pid);
}

/** Is Painter available for this project (any reachable project when omitted)? Unknown => false. */
export function painterEnabled(pid?: string): boolean {
  if (testSeam()?.painterEnabled === true) return true;
  return state.known && reaches(state.capability, pid);
}

/** Has the server answered yet? Until then a Painter deep link shows nothing rather than "unavailable". */
export function painterCapabilityKnown(): boolean {
  return state.known || testSeam()?.painterEnabled === true;
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const snapshot = () => state;

/** Re-render when the capability changes. */
export function usePainterEnabled(pid?: string): boolean {
  useSyncExternalStore(subscribe, snapshot, snapshot);
  return painterEnabled(pid);
}

export function usePainterCapabilityKnown(): boolean {
  useSyncExternalStore(subscribe, snapshot, snapshot);
  return painterCapabilityKnown();
}

/**
 * Load the capability once signed in, and again whenever `refreshKey` changes (the settings
 * object is a new one after each settings load or save). Failure keeps Painter hidden.
 */
export function usePainterCapabilityLoader(signedIn: boolean, refreshKey: unknown): void {
  useEffect(() => {
    if (!signedIn) return;
    let live = true;
    invalidateCache("whoami");
    api
      .whoami()
      .then((w) => capabilityFromWhoami(w))
      .catch(() => capabilityFromWhoami(null))
      .then((c) => {
        if (live) setServerPainterCapability(c);
      });
    return () => {
      live = false;
    };
  }, [signedIn, refreshKey]);
}

export function storiesHref(): string | null {
  const href = testSeam()?.storiesHref;
  return href && /^(?:[./]|p\/)[A-Za-z0-9._/-]*$/.test(href) ? href : null;
}

export function painterFixtureEnabled(): boolean {
  return testSeam()?.painterFixture === true;
}
