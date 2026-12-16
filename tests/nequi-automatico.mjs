import assert from "node:assert/strict";

export async function checkAuto({ service, scalar, call, send, lookup, state, admin, user, manage, uuid, balance }) {
  const client = async () => {
    const id = uuid();
    await service.query("insert into profiles(id,role,balance) values($1,'user',0)", [id]);
    return id;
  };
  const a = await client(),
    b = await client(),
    c = await client();
  const ask = (person, amount, given = "Dana", family = "Navarro", attempt = uuid()) =>
    scalar("select nq_solicitar($1,$2,$3,$4,$5)", [person, attempt, amount, given, family]);
  const cash = (person) => scalar("select balance::int from profiles where id=$1", [person]);
  const cancel = (type, id, status, actor = admin, reason = "Caso ficticio") =>
    scalar("select nq_anular($1,$2,$3,$4,$5)", [actor, type, id, status, reason]);
  const read = (person) => scalar("select nq_cliente($1)", [person]);
  const board = (tab, amount = null, filter = null, page = 1, date = null) =>
    scalar("select nq_tablero($1,null,$2,$3,$4::timestamptz,$4::timestamptz+interval '24 hours',$5)", [
      tab,
      amount,
      filter,
      date,
      page,
    ]);
  const expire = (id) =>
    service.query("update nequi_solicitudes set creado=now()-interval '5 minutes' where id=$1", [id]);
  const old = send(12001);
  await call("notificaciones", old);
  const before = await ask(c, 12002);
  await manage("configurar", null, { minutes: 5, destination: "3000000000" });
  await service.query("update nequi_config set automatico_desde=clock_timestamp()");
  await new Promise((ok) => setTimeout(ok, 30));
  await ask(c, 12001);
  await call("notificaciones", send(12002));
  assert.equal(await cash(c), 0);
  assert.ok(before);
  assert.equal(
    await scalar("select has_function_privilege('authenticated','nq_anular(uuid,text,uuid,text,text)','EXECUTE')"),
    false,
  );
  assert.equal(await scalar("select has_table_privilege('anon','nequi_estado_solicitudes','SELECT')"), false);
  assert.equal(await scalar("select nq_dos_palabras('DANA Gábriela Navarro','Gabriela','Navarro')"), true);
  assert.equal(await scalar("select nq_dos_palabras('DANA Gábriela Navarro','Dana','Navarro')"), true);
  for (const [n, s] of [
    ["Dana", "Pérez"],
    ["Dan", "Navarro"],
    ["Gabriela", "Gabriela"],
    ["De", "Navarro"],
  ])
    assert.equal(await scalar("select nq_dos_palabras('Dana Gabriela de Navarro',$1,$2)", [n, s]), false);

  const ev = send(5000);
  const once = uuid();
  await call("notificaciones", ev);
  assert.equal((await board("disponibles", 5000)).total, 1);
  const ids = await Promise.all([ask(a, 5000, "Dana", "Navarro", once), ask(a, 5000, "Dana", "Navarro", once)]);
  assert.equal(ids[0], ids[1]);
  assert.equal(await cash(a), 5000);
  assert.equal((await read(a)).items[0].estado, "ACREDITADO");
  assert.equal((await lookup(ev)).recarga_id, ids[0]);
  assert.equal((await board("matches", 5000)).items[0].automatico, true);
  assert.equal((await board("disponibles", 5000)).total, 0);
  assert.equal((await board("recargas", 5000)).acreditado, 5000);
  await Promise.all([call("notificaciones", ev), call("notificaciones", ev)]);
  assert.equal(await cash(a), 5000);
  const other = send(5000);
  await ask(b, 5000);
  await call("notificaciones", other);
  assert.equal(await state(other), "POSIBLE_DUPLICADO");
  assert.equal(await cash(b), 0);
  const r = await ask(a, 6100, "Gabriela");
  const two = send(6100);
  await Promise.all([call("notificaciones", two), call("notificaciones", two)]);
  assert.equal((await lookup(two)).recarga_id, r);
  assert.equal(await cash(a), 11100);
  console.log(
    "OK automático · dos nombres parciales válidos, ambos órdenes, reenvío concurrente, corte inicial y duplicados",
  );

  const ninth = await client();
  const almost = await ask(ninth, 7101);
  await service.query("update nequi_config set automatico_desde=now()-interval '11 minutes'");
  await service.query("update nequi_solicitudes set creado=now()-interval '4 minutes 50 seconds' where id=$1", [
    almost,
  ]);
  const nearEnd = await board("buscando", 7101);
  assert.equal(nearEnd.total, 1);
  assert.equal(Date.parse(nearEnd.items[0].vence) - Date.parse(nearEnd.items[0].creado), 300000);
  await call("notificaciones", send(7101));
  assert.equal(await cash(ninth), 7101);
  assert.equal((await board("buscando", 7101)).total, 0);
  const timed = await ask(b, 7100);
  await expire(timed);
  assert.equal((await read(b)).items.find((x) => x.id === timed).estado, "VENCIDA");
  assert.equal((await board("buscando", 7100)).total, 0);
  assert.equal((await board("recargas", 7100, "VENCIDA")).total, 1);
  const late = send(7100);
  await call("notificaciones", late);
  assert.equal(await state(late), "PENDIENTE");
  assert.equal(await cash(b), 0);
  const fresh = await ask(b, 7100, "Gabriela");
  assert.equal((await lookup(late)).recarga_id, fresh);
  assert.equal(await cash(b), 7100);
  const both = send(8300);
  await Promise.all([ask(a, 8300), ask(b, 8300, "Gabriela")]);
  await call("notificaciones", both);
  assert.equal(await state(both), "REVISION_MANUAL");
  assert.equal((await board("revision", 8300)).items[0].candidatos.length, 2);
  const mismatch = send(8330);
  await ask(c, 8330, "Dana", "Soto");
  await ask(c, 8331);
  await call("notificaciones", mismatch);
  assert.equal(await state(mismatch), "PENDIENTE");
  assert.equal(await cash(c), 0);
  console.log("OK 5 minutos · vencida fuera de búsqueda, reintento nuevo, homónimos y montos distintos");

  const high = await client(),
    large = send(15000);
  await service.query("update profiles set balance=99999998 where id=$1", [high]);
  await ask(high, 15000);
  assert.equal(await call("notificaciones", large), "STORED");
  assert.equal(await state(large), "REVISION_MANUAL");
  assert.equal(await cash(high), 99999998);
  const parallel = send(19400);
  await Promise.all([ask(a, 19400), call("notificaciones", parallel)]);
  assert.equal(await state(parallel), "ACREDITADO");
  assert.equal(await cash(a), 30500);
  const ambiguous = await client();
  const one = send(4600),
    another = send(4600, uuid(), "Dana Elena Navarro");
  await call("notificaciones", one);
  await call("notificaciones", another);
  await ask(ambiguous, 4600);
  assert.equal((await board("revision", 4600)).total, 2);
  assert.equal(await cash(ambiguous), 0);
  console.log("OK concurrencia de solicitud y aviso, dos pagos compatibles y límite contable sin perder el aviso");

  const alert = await lookup(mismatch);
  await assert.rejects(cancel("banco", alert.id, "PENDIENTE", user), /FORBIDDEN/);
  await assert.rejects(cancel("banco", alert.id, "PENDIENTE", admin, "  "), /INVALID/);
  await cancel("banco", alert.id, "PENDIENTE");
  await ask(c, 8330);
  assert.equal(await cash(c), 0);
  assert.equal((await board("banco", 8330)).items[0].motivo, "Caso ficticio");
  const pending = await ask(c, 8700);
  await cancel("solicitud", pending, "PENDIENTE");
  await call("notificaciones", send(8700));
  assert.equal((await board("recargas", 8700)).items[0].estado, "DESCARTADO");
  assert.equal(await cash(c), 0);
  await assert.rejects(cancel("solicitud", r, "PENDIENTE"), /CONFLICT/);
  await assert.rejects(cancel("banco", (await lookup(two)).id, "ACREDITADO"), /CONFLICT/);
  const cancelTwo = () => cancel("solicitud", r, "ACREDITADO");
  const outcomes = await Promise.allSettled([cancelTwo(), cancelTwo()]);
  assert.equal(outcomes.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(await cash(a), 24400);
  assert.equal((await board("recargas", 6100)).items[0].revertida, true);
  assert.equal((await board("banco", 6100)).items[0].solicitud, r);
  assert.equal((await board("matches", 6100)).total, 0);
  await service.query("update profiles set balance=100 where id=$1", [a]);
  await assert.rejects(cancel("solicitud", ids[0], "ACREDITADO"), /INSUFFICIENT_BALANCE/);
  assert.equal(await cash(a), 100);
  assert.equal(await state(ev), "ACREDITADO");
  assert.equal(await balance(), 50000);
  assert.equal((await board("banco", null, null, 1, "2000-01-01T00:00:00-05:00")).total, 0);
  const review = await client(),
    blocked = await client();
  await service.query("update profiles set email='prueba@example.test' where id=$1", [review]);
  await service.query("update profiles set email='bloqueada@example.test',deleted_at=now() where id=$1", [blocked]);
  await service.query("update profiles set email='otra@example.test' where id=$1", [b]);
  const approve = (notice, data = {}, actor = admin) =>
    scalar("select nq_aprobar($1,$2,$3)", [
      actor,
      notice.id,
      {
        expected: notice.estado,
        amount: notice.monto,
        email: "PRUEBA@example.test",
        confirmed: true,
        withoutRequest: true,
        ...data,
      },
    ]);
  assert.equal(
    await scalar("select has_function_privilege('authenticated','nq_aprobar(uuid,uuid,jsonb)','EXECUTE')"),
    false,
  );
  const tied = await lookup(both);
  await assert.rejects(approve(tied), /EMAIL_MISMATCH/);
  await approve(tied, { email: "otra@example.test", withoutRequest: false });
  assert.equal(await cash(b), 15400);
  const waiting = await ask(review, 9170);
  const secondUser = await ask(c, 9170);
  const manualEvent = send(9170);
  await call("notificaciones", manualEvent);
  const notice = await lookup(manualEvent);
  assert.equal(notice.estado, "REVISION_MANUAL");
  await expire(waiting);
  await expire(secondUser);
  await assert.rejects(approve(notice, { withoutRequest: false }), /CONFLICT/);
  await assert.rejects(approve(notice, {}, user), /FORBIDDEN/);
  await assert.rejects(approve(notice, { email: "nadie@example.test" }), /EMAIL_UNKNOWN/);
  await assert.rejects(approve(notice, { email: "bloqueada@example.test" }), /EMAIL_UNKNOWN/);
  await assert.rejects(approve(notice, { confirmed: false }), /UNVERIFIED/);
  await assert.rejects(approve(notice, { amount: 9120 }), /UNVERIFIED/);
  assert.equal(await cash(review), 0);
  const race = await Promise.allSettled([approve(notice), approve(notice)]);
  assert.equal(race.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(await cash(review), 9170);
  assert.equal((await board("recargas", 9170, "VENCIDA")).total, 2);
  const manual = (await board("recargas", 9170, "ACREDITADO")).items[0];
  assert.equal(manual.titular, manualEvent.sender_name);
  assert.equal(manual.cliente, "prueba@example.test");
  assert.equal(manual.automatico, false);
  assert.equal((await board("revision", 9170)).total, 0);
  assert.equal((await board("buscando", 9170)).total, 0);
  assert.equal((await cancel("solicitud", manual.id, "ACREDITADO")).reversed, true);
  assert.equal(await cash(review), 0);
  const repeated = await lookup(other);
  await assert.rejects(approve(repeated, { email: "otra@example.test" }), /UNVERIFIED/);
  assert.equal(await cash(b), 15400);
  console.log("OK aprobación por correo · rol, destinatario, abono único, historial, referencia y reversa");

  const saved = await client(), older = send(7321);
  await call("notificaciones", older);
  await service.query("update nequi_config set automatico_desde=now()-interval '3 days'");
  await service.query("update nequi_notificaciones set fecha_recepcion=now()-interval '2 days', fecha_deteccion=now()-interval '2 days' where event_id=$1",[older.event_id]);
  assert.equal((await board("disponibles",7321)).total,1);
  const savedRequest=await ask(saved,7321);
  assert.equal(await cash(saved),7321);
  await service.query("update nequi_solicitudes set creado=now()-interval '2 days' where id=$1",[savedRequest]);
  assert.equal((await read(saved)).items.length,0);
  assert.equal((await board("recargas",7321)).total,1);
  assert.equal(await cash(saved),7321);
  console.log("OK cierre diario, abono conservado y disponible histórico");
  const repeat = await client();
  const original = await ask(repeat, 7625, "DÁNA", "Navarro");
  const remaining = [await ask(repeat, 7625, "gabriela", "NAVARRO"), await ask(repeat, 7625)];
  const transfer = send(7625);
  await Promise.all([call("notificaciones",transfer),call("notificaciones",transfer)]);
  assert.equal((await lookup(transfer)).recarga_id,original);
  assert.equal(await cash(repeat),7625);
  assert.equal((await board("revision",7625)).total,0);
  assert.equal((await board("buscando",7625)).total,2);
  for (const id of remaining) await expire(id);
  assert.equal((await board("recargas",7625,"VENCIDA")).total,2);
  await call("notificaciones",transfer);
  assert.equal(await cash(repeat),7625);
  await ask(repeat,7626,"Danna Gabriela","Navarro");
  const different=send(7626);
  await call("notificaciones",different);
  // Danna no coincide con Dana, pero Gabriela y Navarro sí.
  assert.equal(await state(different),"ACREDITADO");
  assert.equal(await cash(repeat),15251);
  const flexible = await client();
  for (const [value,given,family,sender] of [
    [7411,"Mario Luis","Otro","LUIS MARIO LEON PEREZ"],
    [7412,"Otro","Pérez León","MARIO LUIS LEON PEREZ"],
    [7413,"Mario","Pérez","MARIO LUIS LEON PEREZ"],
    [7414,"Mario León","Rosado","MARIO LEON"],
    [7415,"Mario León","Mario","MARIO LEON"]
  ]) {
    const id = await ask(flexible,value,given,family);
    const notice = send(value,uuid(),sender);
    await call("notificaciones",notice);
    assert.equal((await lookup(notice)).recarga_id,id);
  }
  await assert.rejects(ask(flexible,7416,"Mario","Mario"),/INVALID/);
  await ask(flexible,7417,"Danna","Navarro");
  const oneWord = send(7417,uuid(),"DANA NAVARRO");
  await call("notificaciones",oneWord);
  assert.equal(await state(oneWord),"PENDIENTE");
  await ask(flexible,7418,"Laura Sofia","Otra");
  const wrongAmount = send(7419,uuid(),"LAURA SOFIA");
  await call("notificaciones",wrongAmount);
  assert.equal(await state(wrongAmount),"PENDIENTE");
  console.log("OK dos palabras distintas en cualquier posición e importe exacto");
  console.log("OK misma cuenta, 3 solicitudes, 1 abono, 2 vencimientos, DÁNA y Danna");
  const extra = await client();
  const firstExtra = await ask(extra, 7361, "Mario León", "Pérez");
  const short = send(7361,uuid(),"MARIO LEON");
  await call("notificaciones",short);
  await call("notificaciones",short);
  assert.equal((await lookup(short)).recarga_id,firstExtra);
  assert.equal(await cash(extra),7361);
  await call("notificaciones",send(7362,uuid(),"MARIO LEON"));
  await ask(extra,7362,"Mario Leonn","Pérez");
  assert.equal(await cash(extra),7361);
  await ask(extra,7362,"Mario León","Pérez");
  assert.equal(await cash(extra),14723);
  const rival = await client();
  await ask(extra,7363,"Mario León","Pérez");
  await ask(rival,7363,"Mario","León");
  await call("notificaciones",send(7363,uuid(),"MARIO LEON"));
  assert.equal(await cash(extra),14723);
  assert.equal(await cash(rival),0);
  console.log("OK apellido adicional, ambos órdenes, reenvío, letra distinta y dos cuentas");
  const first = await board("recargas"),
    next = await board("recargas", null, null, 2);
  assert.ok(first.total > 15 && next.items.length > 0);
  assert.equal(first.items.length, 15);
  assert.equal(first.total, next.total);
  assert.equal(
    next.items.some((x) => first.items.some((y) => x.id === y.id)),
    false,
  );
  console.log("OK panel · históricos, páginas, anulaciones con motivo, simultaneidad y límite del saldo");
}
