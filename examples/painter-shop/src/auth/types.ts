export interface User {
  id: string;
  email: string;
}

export interface Session {
  token: string;
  userId: string;
  email: string;
}
