function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

let cachedKey: { hex: string; key: CryptoKey } | undefined;

/** Prüft die Ed25519-Signatur, die Discord jeder Interaktion mitgibt. */
export async function verifyDiscordRequest(
  publicKeyHex: string,
  signatureHex: string | null,
  timestamp: string | null,
  body: string,
): Promise<boolean> {
  if (!signatureHex || !timestamp || !/^[0-9a-f]+$/i.test(signatureHex)) return false;
  try {
    if (!cachedKey || cachedKey.hex !== publicKeyHex) {
      const key = await crypto.subtle.importKey(
        "raw",
        hexToBytes(publicKeyHex),
        { name: "Ed25519" },
        false,
        ["verify"],
      );
      cachedKey = { hex: publicKeyHex, key };
    }
    return await crypto.subtle.verify(
      { name: "Ed25519" },
      cachedKey.key,
      hexToBytes(signatureHex),
      new TextEncoder().encode(timestamp + body),
    );
  } catch {
    return false;
  }
}
