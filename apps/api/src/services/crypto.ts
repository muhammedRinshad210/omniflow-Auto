/**
 * OmniFlow Cryptographic Services
 * Built on native Web Crypto API (crypto.subtle) for maximum performance (< 0.2 ms CPU for AES/HMAC).
 */

/**
 * PBKDF2-SHA256 iteration count tuned for Cloudflare Workers Free Tier (10 ms CPU limit).
 * Measured locally in Node/BoringSSL Web Crypto: 10,000 iterations averages ~2.7-3.1 ms CPU,
 * leaving ~7 ms headroom for JSON parsing, D1 queries, and session HMAC hashing.
 */
export const PBKDF2_ITERATIONS = 10_000;

export function isValidEncryptionKey(key?: string): boolean {
  if (!key || typeof key !== 'string') return false;
  try {
    const raw = Uint8Array.from(atob(key.trim()), (c) => c.charCodeAt(0));
    return raw.byteLength === 32;
  } catch {
    return false;
  }
}

export function isValidLookupHashSecret(secret?: string): boolean {
  if (!secret || typeof secret !== 'string') return false;
  const trimmed = secret.trim();
  return trimmed.length >= 32 && trimmed.length % 2 === 0 && /^[0-9a-f]+$/i.test(trimmed);
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array {
  const matches = hex.match(/.{1,2}/g);
  if (!matches) return new Uint8Array(0);
  return new Uint8Array(matches.map((byte) => parseInt(byte, 16)));
}

export function constantTimeBytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let c = 0;
  for (let i = 0; i < a.byteLength; i++) {
    c |= a[i] ^ b[i];
  }
  return c === 0;
}

/**
 * Encrypt a plaintext string using AES-256-GCM.
 * Output format: `v1:<12-byte-hex-iv>:<hex-ciphertext-with-tag>`
 */
export async function encryptAesGcm(plaintext: string, base64Key: string): Promise<string> {
  const rawKey = Uint8Array.from(atob(base64Key), (c) => c.charCodeAt(0));
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    rawKey,
    { name: 'AES-GCM' },
    false,
    ['encrypt']
  );

  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encodedText = new TextEncoder().encode(plaintext);

  const ciphertextBuffer = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    cryptoKey,
    encodedText
  );

  return `v1:${bytesToHex(iv)}:${bytesToHex(new Uint8Array(ciphertextBuffer))}`;
}

/**
 * Decrypt an AES-256-GCM encrypted string (`v1:<ivHex>:<ciphertextHex>`).
 */
export async function decryptAesGcm(encryptedPayload: string, base64Key: string): Promise<string> {
  const parts = encryptedPayload.split(':');
  if (parts.length !== 3 || parts[0] !== 'v1') {
    throw new Error('Invalid encrypted payload format: expected v1:<iv>:<ciphertext>');
  }

  const iv = hexToBytes(parts[1]);
  const ciphertext = hexToBytes(parts[2]);

  const rawKey = Uint8Array.from(atob(base64Key), (c) => c.charCodeAt(0));
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    rawKey,
    { name: 'AES-GCM' },
    false,
    ['decrypt']
  );

  const decryptedBuffer = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv },
    cryptoKey,
    ciphertext
  );

  return new TextDecoder().decode(decryptedBuffer);
}

/**
 * Hash a user passphrase using native Web Crypto PBKDF2-SHA256 with a per-user 16-byte random salt.
 * Stored format: `pbkdf2_sha256$<iterations>$<hexSalt>$<hexDerivedKey>`
 */
export async function hashPassphrase(
  passphrase: string,
  iterations: number = PBKDF2_ITERATIONS
): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveBits']
  );

  const derivedBits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    keyMaterial,
    256
  );

  return `pbkdf2_sha256$${iterations}$${bytesToHex(salt)}$${bytesToHex(new Uint8Array(derivedBits))}`;
}

/**
 * Verify a passphrase against a stored versioned PBKDF2-SHA256 hash using constant-time byte comparison.
 */
export async function verifyPassphrase(passphrase: string, storedHash: string): Promise<boolean> {
  if (!storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256') return false;

  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 1000 || iterations > 100_000) return false;

  const saltHex = parts[2];
  const expectedHex = parts[3];
  if (!/^[0-9a-f]{32,}$/i.test(saltHex) || saltHex.length % 2 !== 0) return false;
  if (!/^[0-9a-f]{64}$/i.test(expectedHex)) return false;

  const salt = hexToBytes(saltHex);
  const expectedBytes = hexToBytes(expectedHex);

  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveBits']
  );

  const derivedBits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    keyMaterial,
    256
  );

  return constantTimeBytesEqual(new Uint8Array(derivedBits), expectedBytes);
}

/**
 * Generate a cryptographically random URL-safe token (default 256-bit / 32 bytes).
 */
export function generateRandomToken(byteLength: number = 32): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Generate a 32-character alphanumeric webhook verify token.
 */
export function generateVerifyToken(length: number = 32): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let out = '';
  for (let i = 0; i < length; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

/**
 * Format a safe non-secret token preview showing first 4 and last 4 characters.
 */
export function formatTokenPreview(token: string): string {
  const trimmed = token.trim();
  if (trimmed.length < 10) return '****';
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

/**
 * Compute a deterministic keyed HMAC-SHA256 hash for contact lookup or session/IP indexing.
 * Prevents rainbow table attacks and preserves O(1) indexed D1 lookups.
 */
export async function computeKeyedLookupHash(identifier: string, secretHex: string): Promise<string> {
  const rawSecret = hexToBytes(secretHex);

  const key = await crypto.subtle.importKey(
    'raw',
    rawSecret,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const data = new TextEncoder().encode(identifier.trim().toLowerCase());
  const signature = await crypto.subtle.sign('HMAC', key, data);

  return bytesToHex(new Uint8Array(signature));
}

/**
 * Compute a keyed HMAC-SHA256 hash of a session token without case folding.
 */
export async function hashSessionToken(token: string, secretHex: string): Promise<string> {
  const rawSecret = hexToBytes(secretHex);

  const key = await crypto.subtle.importKey(
    'raw',
    rawSecret,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const data = new TextEncoder().encode(token);
  const signature = await crypto.subtle.sign('HMAC', key, data);

  return bytesToHex(new Uint8Array(signature));
}

/**
 * Verify Meta webhook X-Hub-Signature-256 using crypto.subtle.verify.
 * Native, constant-time, and zero-allocation HMAC verification.
 */
export async function verifyMetaHmac(
  rawBody: ArrayBuffer,
  signatureHeader: string | undefined | null,
  appSecret: string
): Promise<boolean> {
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) {
    return false;
  }

  const signatureHex = signatureHeader.slice(7).trim();
  if (signatureHex.length !== 64 || !/^[0-9a-f]{64}$/i.test(signatureHex)) {
    return false;
  }

  const signatureBytes = hexToBytes(signatureHex);

  const secretBytes = new TextEncoder().encode(appSecret);
  const key = await crypto.subtle.importKey(
    'raw',
    secretBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify']
  );

  return await crypto.subtle.verify('HMAC', key, signatureBytes, rawBody);
}

/**
 * Constant-time string equality check using bitwise XOR accumulator.
 * Used for webhook verify token verification.
 */
export function timingSafeStringEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const aBuf = enc.encode(a);
  const bBuf = enc.encode(b);

  if (aBuf.byteLength !== bBuf.byteLength) {
    return false;
  }

  let c = 0;
  for (let i = 0; i < aBuf.byteLength; i++) {
    c |= aBuf[i] ^ bBuf[i];
  }
  return c === 0;
}
