import { randomBytes, pbkdf2 as derive, timingSafeEqual, randomUUID } from "node:crypto";
import { promisify } from "node:util";

const pbkdf2 = promisify(derive);
const iterations = 600000;

export async function passwordAccount(store, mode, body) {
  const username = typeof body?.username === "string" ? body.username.trim().toLowerCase() : "";
  const password = body?.password;
  if (!/^[a-z0-9_]{4,30}$/.test(username) || typeof password !== "string"
      || password.length < 10 || password.length > 128) {
    return { status: 400, error: "아이디는 영문·숫자·밑줄 4~30자, 비밀번호는 10~128자로 입력해 주세요." };
  }
  const attempts = await store.passwordAttempt(username);
  if (attempts > 15) return { status: 429, error: "시도가 많아요. 15분 후 다시 시도해 주세요." };
  const existing = await store.passwordUser(username);
  if (mode === "register" && existing) return { status: 409, error: "이미 사용 중인 아이디예요." };
  const salt = existing?.salt ?? randomBytes(16).toString("hex");
  const hash = await pbkdf2(password, salt, iterations, 32, "sha256");
  if (mode === "register") {
    const userId = "local:" + randomUUID();
    const created = await store.passwordRegister(username, userId, hash.toString("hex"), salt);
    if (!created) return { status: 409, error: "이미 사용 중인 아이디예요." };
    return { claims: { sub: userId, email: "", name: username } };
  }
  if (!existing || !/^[a-f0-9]{64}$/.test(existing.password_hash)
      || !timingSafeEqual(hash, Buffer.from(existing.password_hash, "hex"))) {
    return { status: 401, error: "아이디 또는 비밀번호를 확인해 주세요." };
  }
  return { claims: { sub: existing.user_id, email: "", name: username } };
}

export const passwordTables = [
  "CREATE TABLE IF NOT EXISTS password_accounts (username TEXT PRIMARY KEY, user_id TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, salt TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS password_attempts (username TEXT PRIMARY KEY, count INTEGER NOT NULL, expires BIGINT NOT NULL)",
];
export const attemptSQL = "INSERT INTO password_attempts (username,count,expires) VALUES (?,1,?) ON CONFLICT(username) DO UPDATE SET count=CASE WHEN password_attempts.expires<=? THEN 1 ELSE password_attempts.count+1 END, expires=CASE WHEN password_attempts.expires<=? THEN excluded.expires ELSE password_attempts.expires END RETURNING count";
