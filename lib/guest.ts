import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";

// No accounts in v1: a random id in an httpOnly cookie owns the datasets this browser uploads.
const NAME = "guest";

export async function guestToken() {
  return (await cookies()).get(NAME)?.value;
}

// Route Handlers / Server Functions only (cookies can't be set while rendering).
export async function ensureGuestToken() {
  const store = await cookies();
  const token = store.get(NAME)?.value ?? randomUUID();
  store.set(NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 60 * 60 * 24 * 365,
  });
  return token;
}
