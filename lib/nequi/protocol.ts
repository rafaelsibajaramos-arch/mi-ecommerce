import { createHash, createPublicKey, timingSafeEqual, verify } from "node:crypto";

export const UUID = /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
export const deviceActions = ["vincular", "notificaciones", "estado", "revocar"];
export const states = ["PENDIENTE", "COINCIDENCIA_ENCONTRADA", "REVISION_MANUAL", "POSIBLE_DUPLICADO",
  "VERIFICADO", "ACREDITADO", "DESCARTADO"];
export const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

export function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

// Todos los mensajes de este canal son objetos planos. Antes de aceptar
// cifras convertidas por JSON.parse, comprobar los literales originales para
// impedir que un decimal muy pequeño se redondee a un entero en JavaScript.
export function parseFlatMessage(raw: string): unknown {
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const shape = raw.replace(/"(?:\\.|[^"\\])*"/g, '""').replace(/\s/g, "");
    const fields = shape === "{}" ? [] : shape.slice(1, -1).split(",");
    if (fields.length !== Object.keys(value).length ||
        fields.some((field) => !/^"":(?:""|null|true|false|[0-9]{1,10})$/.test(field))) return null;
    return value;
  } catch { return null; }
}

export function validAmount(value: unknown, min = 1, max = 9999999999): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}

export function nameField(value: unknown, full = false): string | null {
  if (typeof value !== "string" || value.length > (full ? 150 : 80)) return null;
  const clean = value.normalize("NFC").replace(/[.,;:¡!¿?"“”()/–—]+/gu, " ").trim().replace(/[ \u00a0]+/g, " ");
  if (!/^[A-Za-zÁÉÍÓÚáéíóúÜüÑñ]+(?:[ '’\-][A-Za-zÁÉÍÓÚáéíóúÜüÑñ]+)*$/.test(clean)) return null;
  if (/\b(?:clave|contrase[nñ]a|token|OTP|PIN|autenticaci[oó]n|promoci[oó]n|c[oó]digo|seguridad|breb|bre[- ]b|llaves?|nequi|envi[oó]|recibiste|mandaste|publicidad)\b/iu.test(clean)) return null;
  if (clean.length < 2 || (full && !clean.includes(" "))) return null;
  return clean;
}

function isoInstant(value: unknown, now: number) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/.test(value)) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed > 0 && parsed <= now + 300_000 &&
    new Date(value.slice(0, 10) + "T00:00:00Z").toISOString().slice(0, 10) === value.slice(0, 10);
}

export function parseDeviceBody(action: string, body: unknown, now = Date.now()) {
  if (action === "notificaciones" && exact(body, ["event_id","sender_name","amount","currency","source","detected_at"])) {
    const name = nameField(body.sender_name, true);
    if (!name || typeof body.event_id !== "string" || !UUID.test(body.event_id) || !validAmount(body.amount) ||
        body.currency !== "COP" || body.source !== "nequi_directo" || !isoInstant(body.detected_at, now)) return null;
    return { ...body, sender_name: name };
  }
  if (action === "estado" && exact(body, ["pending","errors","last_error"]) &&
      validAmount(body.pending, 0, 2147483647) && validAmount(body.errors, 0, 2147483647) &&
      (body.last_error === null || (typeof body.last_error === "string" &&
      /^(RED|CLAVE|HTTP_[45]\d\d|FORMATO)$/.test(body.last_error)))) return body;
  if (action === "revocar" && exact(body, [])) return body;
  if (action === "vincular" && exact(body, ["code","public_key"]) &&
      typeof body.code === "string" && /^[a-f0-9]{32}$/.test(body.code) &&
      typeof body.public_key === "string" && /^[A-Za-z0-9+/]{120,130}={0,2}$/.test(body.public_key)) return body;
  return null;
}

export function codeMatches(hash: string | null, code: string) {
  return !!hash && /^[\da-f]{64}$/.test(hash) && timingSafeEqual(Buffer.from(sha(code), "hex"), Buffer.from(hash, "hex"));
}

export type Envelope = { device: string; time: string; nonce: string; signature: string };
export function validEnvelope(e: Envelope, now = Date.now()) {
  return UUID.test(e.device) && UUID.test(e.nonce) && /^\d{10}$/.test(e.time) &&
    Math.abs(now / 1000 - Number(e.time)) <= 300 && /^[a-z0-9+/]{80,104}={0,2}$/i.test(e.signature);
}
export function signedMessage(action: string, e: Omit<Envelope, "signature">, body: string) {
  return ["NEQUI-1", "POST", "/api/recargas/nequi/" + action, e.device, e.time, e.nonce, sha(body)].join("\n");
}
export function validSignature(key: string, action: string, envelope: Envelope, raw: string) {
  try {
    const publicKey = createPublicKey({ format: "der", type: "spki", key: Buffer.from(key, "base64") });
    return publicKey.asymmetricKeyType === "ec" && publicKey.asymmetricKeyDetails?.namedCurve === "prime256v1" &&
      verify("sha256", Buffer.from(signedMessage(action, envelope, raw)), publicKey, Buffer.from(envelope.signature, "base64"));
  } catch { return false; }
}
