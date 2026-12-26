/** A request id: 22 random letters and digits (works on plain-http home servers too, unlike randomUUID). */
export function newRequestId(): string {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(22);
  try {
    crypto.getRandomValues(bytes);
  } catch {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return `ob-${Array.from(bytes, (b) => abc[b % abc.length]).join('')}`;
}
