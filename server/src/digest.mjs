export function digestHex(bytes) {
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function sha256Text(text) {
  return digestHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}
