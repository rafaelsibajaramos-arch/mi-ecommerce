// Contrato local de las rutas compiladas con Next.js. Se sustituyen Auth y el
// transporte PostgREST, las funciones y restricciones SQL se ejecutan en la BD de prueba.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { resolve } from "node:path";
const require = createRequire(import.meta.url);

export async function checkRoutes({ service, admin, user }) {
  const originalFetch = globalThis.fetch;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:56789";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "only-for-offline-tests";
  const unexpected = [];
  const sql = async (q, params) => (await service.query(q,params)).rows;
  globalThis.fetch = async (url, init) => {
    const req = new Request(url, init);
    const path = new URL(req.url);
    const id = (key) => path.searchParams.get(key)?.replace(/^eq\./, "");
    if (path.pathname === "/auth/v1/user") {
      const token = req.headers.get("authorization");
      if (token === "Bearer admin" || token === "Bearer client")
        return Response.json({ id: token === "Bearer admin" ? admin : user, role: "authenticated" });
      return Response.json({message:"Unauthorized"},{ status:401 });
    }
    if (path.pathname === "/rest/v1/profiles" || path.pathname === "/rest/v1/nequi_dispositivos") {
      const rows = await sql(path.pathname.endsWith("profiles") ?
        "select role from profiles where id=$1 and deleted_at is null" :
        "select codigo_hash,clave_publica,revocado from nequi_dispositivos where id=$1",[id("id")]);
      return Response.json(req.headers.get("accept")?.includes("object+json") ? rows[0] : rows);
    }
    const rpc = path.pathname.match(/^\/rest\/v1\/rpc\/(nq_ingreso|nq_admin|nq_solicitar|nq_panel|nq_tablero|nq_anular|nq_aprobar|nq_cliente)$/)?.[1];
    if (rpc && req.method === "POST") {
      const b = await req.json();
      const fields = Object.keys(b);
      assert.ok(fields.every(k => /^p_[a-z_]+$/.test(k)));
      const args = fields.map((k,i) => k + " => $" + (i+1)).join(",");
      try {
        const rows = await sql("select public." + rpc + "(" + args + ") val",Object.values(b));
        return Response.json(rows[0].val);
      } catch (e) {
        return Response.json({code:e.code, message:e.message},{status:400});
      }
    }
    unexpected.push(path.pathname);
    throw new Error("Transporte no simulado");
  };

  try {
    const { NextRequest } = require("next/server");
    const post = (path) => require(resolve(".next/server/app/api/" + path + "/route.js")).routeModule.userland.POST;
    for (const legacy of ["wallet/topups/create","admin/wallet/topups/approve","admin/wallet/topups/void",
      "admin/wallet/topups/reject","admin/bank-payments/void","admin/topup-promotions"]) {
      const response = await post(legacy)(new NextRequest("https://tienda.invalid/api/"+legacy,{method:"POST"}));
      assert.equal(response.status,409);
      assert.equal((await response.json()).code,"BREB_PAUSED");
    }
    for (const legacy of ["cron/bank-parser","wallet/topups/active-promotion"]) {
      const route = require(resolve(".next/server/app/api/" + legacy + "/route.js")).routeModule.userland;
      const response = await route.GET(new NextRequest("https://tienda.invalid/api/"+legacy));
      assert.equal((await response.json()).paused,true);
    }
    console.log("OK rutas Bre-B · operaciones en pausa y lector de Gmail inactivo");
    const mobile = post("recargas/nequi/[accion]");
    const panel = post("admin/nequi");
    const client = post("recargas/nequi/solicitudes");
    async function send(route, path, raw, headers, protocol="https") {
      const req = new NextRequest(protocol + "://tienda.invalid/api/" + path, {
        method:"POST", body:raw, headers:{"content-type":"application/json",...headers},
      });
      const res = await route(req,{params:Promise.resolve({accion:path.split("/").at(-1)})});
      return { status:res.status, result:await res.json() };
    }
    const manager = (body, token="admin") => send(panel,"admin/nequi",JSON.stringify(body),{authorization:"Bearer "+token});
    const create = {action:"vincular",label:"Teléfono de prueba"};
    assert.equal((await manager(create, "client")).status,403);
    const pair = await manager(create);
    assert.equal(pair.status,200);
    const [device,code] = pair.result.pairCode.split(".");
    const { privateKey,publicKey } = generateKeyPairSync("ec",{namedCurve:"prime256v1"});
    const body = { code, public_key:publicKey.export({type:"spki",format:"der"}).toString("base64") };
    const { signedMessage } = await import("../lib/nequi/protocol.ts");
    function phone(action, data, nonce=randomUUID(), protocol="https", tamper=false) {
      const raw = JSON.stringify(data);
      const env = {device,time:String(Math.floor(Date.now()/1000)),nonce};
      const sig = sign("sha256",Buffer.from(signedMessage(action,env,raw)),privateKey).toString("base64");
      return send(mobile,"recargas/nequi/"+action,raw+(tamper ? " " : ""),{
        "x-device-id":device,"x-timestamp":env.time,"x-nonce":nonce,"x-signature":sig,
      },protocol);
    }
    assert.equal((await phone("vincular",body,randomUUID(),"http")).status,403);
    assert.equal((await phone("vincular",{...body,code:"f".repeat(32)})).status,401);
    assert.equal((await phone("vincular",body)).result.status,"LINKED");
    const event = {event_id:randomUUID(),amount:27000,currency:"COP",sender_name:"María León",
      source:"nequi_directo",detected_at:new Date().toISOString()};
    assert.equal((await phone("notificaciones",event,randomUUID(),"https",true)).status,401);
    const nonce = randomUUID();
    assert.deepEqual((await phone("notificaciones",event,nonce)).result,{ok:true,status:"STORED",event_id:event.event_id});
    assert.equal((await phone("notificaciones",event,nonce)).status,409);
    assert.equal((await phone("notificaciones",event)).result.status,"STORED");
    assert.equal((await phone("estado",{pending:0,errors:0,last_error:null})).result.status,"ONLINE");
    const available = await send(client,"recargas/nequi/solicitudes",JSON.stringify({action:"listar"}),{authorization:"Bearer client"});
    assert.equal(available.result.settings.disponible,true);
    const req = await send(client,"recargas/nequi/solicitudes",JSON.stringify({
      attempt:randomUUID(),given:"MARÍA,",family:"leon.",amount:27000,
    }),{authorization:"Bearer client"});
    assert.equal(req.status,200);
    const list = () => manager({action:"listar",name:"",amount:27000,state:"",date:"",page:1});
    const pending = (await list()).result.items;
    assert.equal(pending.length,1);
    const id = pending[0].id;
    assert.equal(pending[0].estado,"ACREDITADO");
    assert.equal(pending[0].automatico,true);
    const today=await manager({action:"listar",section:"recargas",date:"hoy",name:"",amount:27000,page:1});
    assert.equal(today.result.acreditado,27000);
    assert.equal(today.result.items[0].solicitud,req.result.id);
    assert.equal((await manager({action:"anular",kind:"banco",id,expected:"PENDIENTE"})).status,409);
    assert.equal((await list()).result.items[0].estado,"ACREDITADO");
    assert.equal((await manager({action:"clasificar",id,given:"María",family:"León"})).status,409);
    assert.equal((await manager({action:"acreditar",id})).result.repeated,true);
    const cancel={action:"anular",kind:"solicitud",id:req.result.id,expected:"ACREDITADO",reason:"Prueba de reversión"};
    assert.equal((await manager(cancel,"client")).status,403);
    assert.equal((await manager({...cancel,reason:" "})).status,400);
    assert.equal((await manager(cancel)).result.reversed,true);
    assert.equal((await manager(cancel)).status,409);
    assert.equal((await list()).result.items[0].estado,"DESCARTADO");
    const unused = { ...event, event_id:randomUUID(), amount:28500 };
    assert.equal((await phone("notificaciones",unused)).result.status,"STORED");
    const payments = async section => (await manager({action:"listar",section,date:"hoy",name:"",amount:28500,page:1})).result;
    const [notice] = (await payments("disponibles")).items;
    const quick = {action:"anular",kind:"banco",id:notice.evento,expected:"PENDIENTE"};
    assert.equal((await manager(quick,"client")).status,403);
    assert.equal((await manager({...quick,expected:"REVISION_MANUAL"})).status,409);
    assert.equal((await manager({...quick,id,expected:"PENDIENTE"})).status,409);
    assert.equal((await manager(quick)).result.reversed,false);
    assert.equal((await payments("disponibles")).total,0);
    const history = await payments("banco");
    assert.equal(history.total,1);
    assert.equal(history.items[0].estado,"DESCARTADO");
    assert.equal(history.items[0].revertida,false);
    assert.ok(history.items[0].motivo);
    assert.equal((await manager(quick)).status,409);
    console.log("OK anulación rápida · solo avisos disponibles, sin saldo, con historial y sin repetición");
    // Avisos ambiguos sin solicitud. Solo un admin puede asignarlos por correo.
    const beneficiary=randomUUID();
    await service.query("insert into profiles(id,email,role,balance) values($1,'prueba-panel@example.test','user',0)",[beneficiary]);
    for (const i of [1,2]) {
      const transfer={...event,event_id:randomUUID(),amount:36600,sender_name:"Titular de Ejemplo"};
      assert.equal((await phone("notificaciones",transfer)).status,200,"aviso "+i);
    }
    const inReview=await manager({action:"listar",section:"revision",date:"",name:"",amount:36600,page:1});
    const [one,two]=inReview.result.items;
    assert.equal(one.estado,"POSIBLE_DUPLICADO");
    const approval={action:"aprobar",id:one.evento,amount:36600,email:"PRUEBA-PANEL@example.test",
      confirmed:true,expected:one.estado,withoutRequest:true,reference:"TEST-123450"};
    assert.equal((await manager(approval,"client")).status,403);
    assert.equal((await manager({...approval,email:""})).status,400);
    assert.equal((await manager({...approval,reference:""})).status,400);
    assert.equal((await manager({...approval,email:"inexistente@example.test"})).status,409);
    assert.equal((await manager(approval)).status,200);
    assert.equal((await manager(approval)).status,409);
    assert.equal((await manager({...approval,id:two.evento})).status,409);
    assert.equal((await sql("select balance::int as saldo from profiles where id=$1",[beneficiary]))[0].saldo,36600);
    assert.equal((await manager({action:"anular",kind:"banco",id:two.evento,expected:"POSIBLE_DUPLICADO"})).status,200);
    const search=await send(client,"recargas/nequi/solicitudes",JSON.stringify({
      attempt:randomUUID(),given:"Maria",family:"Leon",amount:47111,
    }),{authorization:"Bearer client"});
    assert.equal((await manager({action:"anular",kind:"solicitud",id:search.result.id,expected:"PENDIENTE"})).status,200);
    console.log("OK rutas de aprobación · correo normalizado, permisos y referencia bancaria sin reutilización");
    assert.equal((await phone("revocar",{})).result.status,"REVOKED");
    assert.equal((await phone("notificaciones",event)).status,401);
    assert.deepEqual(unexpected,[]);
    console.log("OK rutas Next.js · HTTPS, rol, alta, firma, reintento, solicitud, conciliación, bloqueo y revocación");
  } finally { globalThis.fetch = originalFetch; }
}
