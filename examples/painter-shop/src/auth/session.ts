import type { Session, User } from "./types.js";

export interface SessionStore {
  open(user: User): Session;
  get(token: string): Session | undefined;
  close(token: string): void;
}

export function createSessionStore(): SessionStore {
  const sessions = new Map<string, Session>();
  let counter = 0;
  return {
    open(user) {
      counter += 1;
      const session = { token: `tok-${counter}`, userId: user.id, email: user.email };
      sessions.set(session.token, session);
      return session;
    },
    get: (token) => sessions.get(token),
    close: (token) => void sessions.delete(token),
  };
}
