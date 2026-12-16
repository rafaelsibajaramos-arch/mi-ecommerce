// Base temporal local y datos ficticios. No lee variables de conexión de la aplicación.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { createHash, randomUUID as uuid } from "node:crypto";
const { Pool } = createRequire(import.meta.url)("pg");
const target = { host: "127.0.0.1", user: "postgres", port: 56915, database: "postgres", ssl: false };
const root = new Pool(target);
const name = "sm_nequi_test_" + uuid().replaceAll("-", "");
const pool = new Pool({ ...target, database: name });
const service = new Pool({ ...target, database: name, options: "-c role=service_role" });
const migration = readFileSync("supabase/migrations/20261215000015_nequi_directo.sql","utf8");
const rollback = readFileSync("supabase/rollback/20261215000015_nequi_directo.sql","utf8");
const scalar = async (query, params) => Object.values((await service.query(query,params)).rows[0])[0];
const [user, admin, device] = [uuid(),uuid(),uuid()];
const hash = (s) => createHash("sha256").update(s).digest("hex");
const stamp = () => Math.floor(Date.now()/1000);
const call = (action, body={}, nonce=uuid(), key="demo") =>
  scalar("select nq_ingreso($1,$2,$3,$4,$5,$6,$7)",[device,key,nonce,stamp(),action,body,hash("pair")]);
const manage = (action,id,data={},actor=admin) => scalar("select nq_admin($1,$2,$3,$4)",[actor,action,id,data]);
const send = (amount, id=uuid(),sender="Dana Gabriela Navarro",time=new Date()) => ({
  event_id:id, amount, currency:"COP", source:"nequi_directo", sender_name:sender, detected_at:time.toISOString(),
});
const request = (amount,given="Dana",family="Navarro",attempt=uuid()) =>
  scalar("select nq_solicitar($1,$2,$3,$4,$5)",[user,attempt,amount,given,family]);
const lookup = event => scalar("select to_jsonb(e) from nequi_notificaciones e where event_id=$1",[event.event_id]);
const state = async event => (await lookup(event)).estado;
const classify = async (event,given="Dana Gabriela",family="Navarro") =>
  manage("clasificar",(await lookup(event)).id,{ given, family });
const verify = (id,requestId,amount,ref) => manage("verificar",id,{requestId,amount,confirmed:true,hash:hash(ref)});
const balance = () => scalar("select balance::int from profiles where id=$1",[user]);
const matches = (name,family,given="Dana Gabriela",last="Navarro") => scalar("select nq_coincide($1,$2,$3,$4)",[given,last,name,family]);
let created=false;
try {
  await root.query("create database "+name);
  created=true;
  for(const role of ["anon","authenticated","service_role"]) {
    if (!(await root.query("select 1 from pg_roles where rolname=$1",[role])).rowCount) {
      await root.query("create role "+role+(role==="service_role"?" bypassrls":""));
    }
  }
  await pool.query(`create table public.profiles(id uuid primary key,role text,deleted_at timestamptz,email text,balance numeric(10,2));
    create table public.wallet_transactions(id uuid primary key default gen_random_uuid(),user_id uuid not null,
      created_by uuid,type text not null, amount numeric(12,2),note text,description text,topup_reference text unique);
    grant all on public.profiles,public.wallet_transactions to service_role;`);
  await pool.query(`create table public.wallet_topups (id uuid primary key default gen_random_uuid(),provider text, status text);
    create table public.bank_payment_notifications (id uuid primary key default gen_random_uuid(),provider text, is_used boolean default false);
    grant select,insert,update on public.wallet_topups,public.bank_payment_notifications to service_role;
    insert into public.wallet_topups(provider,status) values('BREB_LLAVES','PENDING');
    insert into public.bank_payment_notifications(provider) values('BREB_LLAVES');`);
  await pool.query("begin;"+migration+"commit;");
  const pauseSql=readFileSync("supabase/migrations/20261215000128_pausar_breb.sql","utf8");
  await pool.query("begin;"+pauseSql+"commit;");
  const autoSql=readFileSync("supabase/migrations/20261215024033_nequi_match_automatico.sql","utf8");
  await pool.query("begin;"+autoSql+"commit;");
  const existing=uuid();
  await pool.query("insert into profiles(id,role,balance) values($1,'user',0)",[existing]);
  await pool.query(`insert into nequi_solicitudes(intento,user_id,nombres,apellidos,monto,creado)
    values(gen_random_uuid(),$1,'Caso','Anterior',2017,now()-interval '6 minutes'),
      (gen_random_uuid(),$1,'Caso','Activo',2018,now()-interval '3 minutes')`,[existing]);
  const panelSql=readFileSync("supabase/migrations/20261215032901_nequi_panel_diez_minutos.sql","utf8");
  await pool.query("begin;"+panelSql+"commit;");
  const previous=(await service.query("select estado, extract(epoch from vence-creado)::int plazo from nequi_estado_solicitudes where user_id=$1 order by monto",[existing])).rows;
  assert.deepEqual(previous,[{estado:"VENCIDA",plazo:300},{estado:"PENDIENTE",plazo:600}]);
  console.log("OK migración · amplía las activas y conserva las vencidas");
  await pool.query("begin;"+readFileSync("supabase/migrations/20261215040300_nequi_cierre_diario.sql","utf8")+"commit;");
  assert.equal(await scalar("select plazo_minutos from nequi_solicitudes where monto=2018"),5);
  await pool.query("begin;"+readFileSync("supabase/migrations/20261215155914_nequi_solicitudes_misma_cuenta.sql","utf8")+"commit;");
  await pool.query("begin;"+readFileSync("supabase/migrations/20261216114345_nequi_apellido_adicional.sql","utf8")+"commit;");
  await pool.query("begin;"+readFileSync("supabase/migrations/20261216115102_nequi_dos_coincidencias.sql","utf8")+"commit;");
  // Con la automatización en pausa se mantiene la revisión de casos excepcionales.
  await service.query("update nequi_config set automatico_desde=null");
  await assert.rejects(service.query("insert into wallet_topups(provider,status) values ('BREB_LLAVES','PENDING')"),/BREB_PAUSED/);
  await assert.rejects(service.query("insert into bank_payment_notifications(provider) values('BREB_LLAVES')"),/BREB_PAUSED/);
  await assert.rejects(service.query("update wallet_topups set status='APPROVED'"),/BREB_PAUSED/);
  await assert.rejects(service.query("update bank_payment_notifications set is_used=true"),/BREB_PAUSED/);
  assert.equal(await scalar("select status from wallet_topups"),"PENDING");
  assert.equal(await scalar("select is_used from bank_payment_notifications"),false);
  await service.query("insert into wallet_topups(provider,status) values('OTRO','PENDING')");
  console.log("OK pausa de Bre-B · históricos intactos, bloqueo de correos y acreditaciones antiguas");
  await pool.query("insert into profiles(id,role,balance) values($1,'user',0),($2,'admin',0)",[user,admin]);
  for (const pair of [["Dana","Navarro"],["Gabriela","Navarro"],[" Dana  Gábriela ","NAVARRO"]]) {
    assert.ok(await matches(...pair));
  }
  for (const pair of [["Dana","Gabriela"],["Navarro",""],["Dana","Pérez"],["Dana",""],["DAN","Navarro"]]) {
    assert.equal(await matches(...pair),false);
  }
  assert.equal(await matches("Navarro","Rojas","Dana Gabriela","Navarro Rojas"),false);
  assert.ok(await matches("maria","De León","María Elena","de León Rojas"));
  console.log("OK 1–5 · palabras completas, nombres, apellidos, tildes y compuestos");
  await assert.rejects(manage("vincular",device,{},user),/FORBIDDEN/);
  await manage("vincular",device,{ label:"Prueba",hash:hash("pair") });
  assert.equal(await call("vincular"),"LINKED");
  assert.equal(await call("estado",{},uuid(),"other"),"UNAUTHORIZED");
  const customer = () => scalar("select nq_cliente($1)",[user]);
  assert.equal((await customer()).settings.disponible,false);
  await manage("configurar",null,{minutes:120,destination:"3000000000"});
  assert.equal((await customer()).settings.destino,null);
  await assert.rejects(request(10000),/CHANNEL_OFFLINE/);
  assert.equal(await call("estado",{pending:0,errors:0,last_error:null}),"ONLINE");
  assert.equal((await customer()).settings.disponible,true);
  assert.equal((await customer()).settings.destino,"3000000000");
  const first=send(10000);
  const nonce=uuid();
  assert.equal(await call("notificaciones",first,nonce),"STORED");
  assert.equal(await call("notificaciones",first,nonce),"REPLAY");
  assert.deepEqual(await Promise.all([call("notificaciones",first),call("notificaciones",first)]),["STORED","STORED"]);
  assert.equal(await call("notificaciones",{...first,amount:10100}),"CONFLICT");
  assert.equal(await scalar("select count(*)::int from nequi_notificaciones"),1);
  assert.equal(await state(first),"PENDIENTE");
  console.log("OK 6 · reenvíos, conflictos e idempotencia concurrente");
  const r1=await request(10000,"Gabriela","Navarro");
  assert.equal(await state(first),"REVISION_MANUAL");
  await classify(first);
  assert.equal((await lookup(first)).recarga_id,r1);
  await request(9000);
  const wrong=send(11000);
  await call("notificaciones",wrong);
  await classify(wrong);
  assert.equal(await state(wrong),"PENDIENTE");
  const r2=await request(20000);
  const second=send(20000);
  await call("notificaciones",second);
  await classify(second);
  assert.equal((await lookup(second)).recarga_id,r2);
  const r3=await request(20000);
  assert.equal(await state(second),"REVISION_MANUAL");
  assert.equal((await lookup(second)).recarga_id,null);
  assert.notEqual(r2,r3);
  console.log("OK 4, 10–12 · valor exacto, ambos órdenes y varios candidatos");
  const extra=send(20000);
  await call("notificaciones",extra);
  await classify(extra);
  assert.equal(await state(extra),"POSIBLE_DUPLICADO");
  assert.equal(await state(second),"POSIBLE_DUPLICADO");
  const id1=(await lookup(first)).id, id2=(await lookup(second)).id, id3=(await lookup(extra)).id;
  await assert.rejects(manage("acreditar",id1),/UNVERIFIED/);
  await assert.rejects(verify(id1,r1,9000,"ref1"),/UNVERIFIED/);
  await assert.rejects(verify(id1,r2,10000,"ref1"),/NO_MATCH/);
  assert.equal(await balance(),0);
  await verify(id1,r1,10000,"ref1");
  assert.equal(await balance(),0);
  await assert.rejects(verify(id2,r2,20000,"ref1"),/duplicate key/);
  const competing=await Promise.allSettled([verify(id2,r2,20000,"ref2"),verify(id3,r2,20000,"ref3")]);
  assert.equal(competing.filter(r=>r.status==="fulfilled").length,1);
  const other=competing[0].status==="fulfilled" ? id3 : id2;
  await verify(other,r3,20000,"ref4");
  await Promise.all([manage("acreditar",id1),manage("acreditar",id1),manage("acreditar",id2),manage("acreditar",id3)]);
  assert.equal(await balance(),50000);
  assert.equal(await scalar("select count(*)::int from wallet_transactions"),3);
  console.log("OK 13 · dos pagos reales simulados del mismo valor, sin reutilizar solicitud, movimiento ni referencia");
  const late=send(40000,uuid(),"Dana Gabriela Navarro",new Date(Date.now()-3*3600000));
  await request(40000);
  await call("notificaciones",late);
  await classify(late);
  assert.equal(await state(late),"PENDIENTE");
  await manage("configurar",null,{minutes:240,destination:"3000000000"});
  assert.equal(await state(late),"COINCIDENCIA_ENCONTRADA");
  const report=await scalar("select nq_panel('dána',20000,'ACREDITADO',null,null,1)");
  assert.equal(report.total,2);
  assert.equal(report.items[0].candidatos.length,1);
  assert.ok(await scalar("select count(*)::int from nequi_auditoria where registro=$1",[id1])>=4);
  assert.equal(await scalar("select has_function_privilege('authenticated','nq_admin(uuid,text,uuid,jsonb)','EXECUTE')"),false);
  assert.equal(await scalar("select has_table_privilege('anon','nequi_notificaciones','SELECT')"),false);
  const { checkAuto } = await import("./nequi-automatico.mjs");
  await checkAuto({service,scalar,call,send,lookup,state,admin,user,device,manage,uuid,balance});
  await manage("revocar",device);
  assert.equal((await customer()).settings.disponible,false);
  assert.equal((await customer()).settings.destino,null);
  assert.ok((await customer()).items.length > 0);
  await assert.rejects(request(10000),/CHANNEL_OFFLINE/);
  assert.equal(await call("notificaciones",send(10000)),"UNAUTHORIZED");
  if (process.argv.includes("--routes")) {
    const { checkRoutes } = await import("./nequi-routes.mjs");
    await checkRoutes({service,admin,user});
    assert.equal(await balance(),50000);
  }
  await pool.query(readFileSync("supabase/rollback/20261215024033_nequi_match_automatico.sql","utf8"));
  assert.equal((await customer()).settings.automatico,false);
  assert.equal(await balance(),50000);
  await pool.query(readFileSync("supabase/rollback/20261215000128_pausar_breb.sql","utf8"));
  await service.query("update wallet_topups set status='APPROVED' where provider='BREB_LLAVES'");
  assert.equal(await scalar("select status from wallet_topups where provider='BREB_LLAVES'"),"APPROVED");
  await pool.query(rollback);
  assert.equal(await scalar("select to_regclass('public.nequi_notificaciones')"),null);
  assert.equal(await balance(),50000);
  console.log("OK vigencia, panel, auditoría, privilegios, revocación y reversión sin modificar saldos");
} finally {
  await service.end();
  await pool.end();
  if (created && /^sm_nequi_test_[a-f0-9]{32}$/.test(name)) await root.query("drop database "+name);
  await root.end();
}
