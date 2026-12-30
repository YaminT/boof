import { createSessionStore, type SessionStore } from "./session.js";
import type { Session, User } from "./types.js";

export interface Auth {
  sessions: SessionStore;
  login(email: string): Session;
}

export function createAuth(users: User[]): Auth {
  const sessions = createSessionStore();
  return {
    sessions,
    login(email) {
      const user = users.find((u) => u.email === email);
      if (!user) throw new Error("unknown customer");
      return sessions.open(user);
    },
  };
}

export function requireSession<S>(
  sessions: { get(token: string): S | undefined },
  token: string,
): S {
  const session = sessions.get(token);
  if (!session) throw new Error("not signed in");
  return session;
}
