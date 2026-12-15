import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { parseFlatMessage, parseDeviceBody, validSignature, signedMessage, validEnvelope, codeMatches, sha } from "../lib/nequi/protocol.ts";

const action = "notificaciones";
const data = { event_id: randomUUID(), sender_name: "Dana Gabriela Navarro", currency: "COP",
  amount: 10000, source: "nequi_directo", detected_at: "2026-12-14T17:30:00-05:00" };
const now = Date.parse(data.detected_at);
const parse = (value) => parseDeviceBody(action, value, now);

test("Rechaza montos redondeados, exponentes, claves duplicadas y objetos anidados", () => {
  for (const raw of ['{"amount":10000.00000000000001}', '{"amount":1e4}', '{"amount":1,"amount":2}',
    '{"amount":1,"am\\u006funt":2}', '{"meta":{}}', '[]', '{', '{"extra":[]}']) {
    assert.equal(parseFlatMessage(raw),null);
  }
  const body = { ...data, sender_name: "María O'Connor" };
  assert.deepEqual(parseFlatMessage(JSON.stringify(body)), body);
  assert.deepEqual(parseFlatMessage('{}'),{});
  assert.deepEqual(parseFlatMessage('{"confirmed":true, "filter": null, "value": "a, b"}'),
    {confirmed:true,filter:null,value:"a, b"});
});

test("El servidor acepta únicamente eventos completos de pesos enteros", () => {
  assert.deepEqual(parse(data), data);
  for (const change of [{ amount: 10000.01 }, { amount: "10000" }, { amount: -1 }, { amount: 0 },
    {currency:"USD"}, {source:"BREB_LLAVES"}, {test:true}, {sender_name:"ANA"}, {sender_name:"Clave De Seguridad"},
    {raw_body:"ignorado"}, {event_id:"ref"}, {detected_at:"2026-02-30T10:00:00Z"}, {detected_at:"2030-01-01T00:00:00Z"}]) {
    assert.equal(parse({ ...data, ...change }), null);
  }
  assert.equal(parse({}),null);
  assert.equal(parseDeviceBody("acreditar",data),null);
});

test("La firma cubre ruta, cuerpo exacto, reloj, dispositivo y nonce", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec",{ namedCurve:"prime256v1" });
  const spki = publicKey.export({type:"spki",format:"der"}).toString("base64");
  const e = { device:randomUUID(), nonce:randomUUID(), time:String(now/1000) };
  const raw = JSON.stringify(data);
  const signature = sign("sha256",Buffer.from(signedMessage(action,e,raw)),privateKey).toString("base64");
  const envelope = { ...e, signature };
  assert.ok(validEnvelope(envelope,now));
  assert.equal(validEnvelope(envelope,now+301000),false);
  assert.ok(validSignature(spki,action,envelope,raw));
  assert.equal(validSignature(spki,"revocar",envelope,raw),false);
  assert.equal(validSignature(spki,action,envelope,raw+" "),false);
  for (const edit of [{nonce:randomUUID()},{device:randomUUID()},{time:"0"}]) {
    assert.equal(validSignature(spki,action,{...envelope,...edit},raw),false);
  }
  assert.equal(codeMatches(sha("clave ficticia"),"otra"),false);
  assert.ok(codeMatches(sha("clave ficticia"),"clave ficticia"));
});
