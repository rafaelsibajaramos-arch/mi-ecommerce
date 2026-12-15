-- Duración por solicitud. Las vencidas conservan su plazo original y nunca
-- se vuelven a abrir al instalar esta versión. El margen de avisos previos
-- y la vigencia de las firmas del lector son independientes.
set local lock_timeout = '4s';

alter table public.nequi_solicitudes add column plazo_minutos smallint not null default 5
  check (plazo_minutos in (5,10));
alter table public.nequi_solicitudes alter column plazo_minutos set default 10;
update public.nequi_solicitudes r set plazo_minutos=10
where estado='PENDIENTE' and creado>clock_timestamp()-interval '5 minutes'
  and not exists(select 1 from public.nequi_notificaciones e where e.recarga_id=r.id);

-- La aprobación manual no reactiva una solicitud vencida ni inventa un
-- nombre y apellido a partir de una cadena única de Android.
alter table public.nequi_solicitudes
  add column emisor_manual text,
  alter column nombres drop not null,
  alter column apellidos drop not null,
  add constraint nequi_identidad_solicitud check (
    (emisor_manual is null and nombres is not null and apellidos is not null)
    or (emisor_manual is not null and length(emisor_manual) between 3 and 150
        and nombres is null and apellidos is null and estado in ('VERIFICADO','ACREDITADO','DESCARTADO'))
  );

-- Las verificaciones anteriores conservan su referencia bancaria obligatoria.
-- Cuando el admin asigna por correo, distinguirlo de una verificación por referencia.
alter table public.nequi_verificaciones
  add column por_correo boolean not null default false,
  alter column referencia_hash drop not null,
  add constraint nequi_origen_verificacion check (por_correo or referencia_hash is not null);

-- El tiempo de búsqueda lo manda el servidor. La antigüedad admitida para un
-- aviso anterior a la solicitud es independiente. Se conserva un enlace hecho
-- a tiempo que ya está en revisión, sin ofrecerlo a una nueva solicitud.
create or replace view public.nequi_candidatos with (security_invoker=true) as
  select e.id evento, r.id solicitud, e.monto, e.fecha_deteccion, e.nombres is not null as clasificado
  from public.nequi_notificaciones e
  join public.nequi_solicitudes r on r.monto=e.monto and r.estado='PENDIENTE'
  cross join public.nequi_config c
  where e.estado not in ('VERIFICADO','ACREDITADO','DESCARTADO')
    and (e.recarga_id=r.id or (
      r.creado > statement_timestamp()-make_interval(mins=>r.plazo_minutos)
      and e.fecha_recepcion < r.creado+make_interval(mins=>r.plazo_minutos)
      and e.fecha_deteccion < r.creado+make_interval(mins=>r.plazo_minutos)
      and e.fecha_deteccion >= r.creado-make_interval(mins=>c.vigencia_minutos)
      and not exists (select 1 from public.nequi_solicitudes reservada where reservada.id=e.recarga_id
        and reservada.creado<=statement_timestamp()-make_interval(mins=>reservada.plazo_minutos))
    ))
    and case when e.nombres is null then public.nq_dos_palabras(e.nombre_emisor,r.nombres,r.apellidos)
      else public.nq_coincide(e.nombres,e.apellidos,r.nombres,r.apellidos) end;

-- Proyección compartida. No hay cron, escrituras al consultar ni dependencia
-- del navegador para que desaparezca una solicitud de la cola.
create or replace view public.nequi_estado_solicitudes with (security_invoker=true) as
  select r.id,r.user_id,coalesce(r.emisor_manual,r.nombres) nombres,coalesce(r.apellidos,'') apellidos,r.monto,r.creado,
    r.creado+make_interval(mins=>r.plazo_minutos) as vence,e.id evento,
    case when r.estado<>'PENDIENTE' then r.estado
      when e.id is not null then e.estado
      when r.creado<=statement_timestamp()-make_interval(mins=>r.plazo_minutos) then 'VENCIDA'
      else 'PENDIENTE' end as estado
  from public.nequi_solicitudes r left join public.nequi_notificaciones e on e.recarga_id=r.id;
revoke all on public.nequi_estado_solicitudes from public,anon,authenticated;
grant select on public.nequi_estado_solicitudes to service_role;

-- El bloqueo de importe serializa ambos órdenes de llegada. Solo recalcular las
-- ventanas cercanas al cambio (las transferencias antiguas pueden llegar sin red).
create or replace function public.nq_conciliar(p_monto bigint,p_fecha timestamptz) returns void
language plpgsql set search_path='' as $$
declare periodo interval;
begin
  perform pg_advisory_xact_lock(hashtextextended('nq:'||p_monto,0));
  select make_interval(mins=>vigencia_minutos) into periodo from public.nequi_config;
  with abiertos as materialized (
    select e.* from public.nequi_notificaciones e
    where e.monto=p_monto and e.estado not in ('VERIFICADO','ACREDITADO','DESCARTADO')
      and (p_fecha is null or e.fecha_deteccion between p_fecha-greatest(periodo,interval '10 minutes')*2 and p_fecha+greatest(periodo,interval '10 minutes')*2)
  ), pares as materialized (
    select c.*, count(*) over(partition by c.solicitud) veces
    from public.nequi_candidatos c where c.monto=p_monto
      -- Un segundo evento que disputa una solicitud puede distar dos vigencias
      -- del evento abierto. Evitar recorrer el histórico en cada nuevo envío.
      and (p_fecha is null or c.fecha_deteccion between p_fecha-greatest(periodo,interval '10 minutes')*4 and p_fecha+greatest(periodo,interval '10 minutes')*4)
  ), propuesta as (
    select e.id,
      case when exists(select 1 from public.nequi_notificaciones other
          where other.monto=e.monto and other.nombre_normalizado=e.nombre_normalizado and other.id<>e.id
            and other.estado<>'DESCARTADO' and other.fecha_deteccion between e.fecha_deteccion-periodo and e.fecha_deteccion+periodo)
          then 'POSIBLE_DUPLICADO'
        when x.cantidad=0 then 'PENDIENTE'
        when e.nombres is null or x.cantidad>1 or x.veces>1 then 'REVISION_MANUAL'
        else 'COINCIDENCIA_ENCONTRADA' end as estado,x.destino
    from abiertos e left join lateral (
      select count(*) cantidad, max(veces) veces, (array_agg(solicitud))[1] destino from pares p where p.evento=e.id
    ) x on true
  )
  update public.nequi_notificaciones e
    set estado=p.estado,
        recarga_id=case when p.estado='COINCIDENCIA_ENCONTRADA' then p.destino end,
        fecha_coincidencia=case when p.estado='COINCIDENCIA_ENCONTRADA' then now() end
    from propuesta p where e.id=p.id and (e.estado<>p.estado
      or (p.estado='COINCIDENCIA_ENCONTRADA' and e.recarga_id is distinct from p.destino));
end $$;

-- nq_ingreso y nq_solicitar ya toman el mismo bloqueo por importe antes de
-- insertar. El trigger solo se ejecuta para una fila nueva, en esa transacción.
create or replace function public.nq_autoabonar() returns trigger language plpgsql set search_path='' as $$
declare
  desde timestamptz; margen interval; nuevo_aviso boolean:=tg_table_name='nequi_notificaciones';
  e public.nequi_notificaciones; r public.nequi_solicitudes; par record; op uuid; marca text;
begin
  if new.estado<>'PENDIENTE' then return new; end if;
  select automatico_desde,make_interval(mins=>greatest(5,vigencia_minutos))
    into desde,margen from public.nequi_config where destino is not null;
  if desde is null or not public.nq_disponible() then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended('nq:'||new.monto,0));
  if nuevo_aviso then
    select c.evento,c.solicitud into par from public.nequi_candidatos c where c.evento=new.id limit 1;
  else
    select c.evento,c.solicitud into par from public.nequi_candidatos c where c.solicitud=new.id limit 1;
  end if;
  if not found then return new; end if;
  -- Un aviso para dos clientes o dos avisos para un cliente nunca deciden por orden.
  if exists(select 1 from public.nequi_candidatos c where c.monto=new.monto and
    ((c.evento=par.evento and c.solicitud<>par.solicitud) or
     (c.solicitud=par.solicitud and c.evento<>par.evento))) then return new; end if;

  select * into e from public.nequi_notificaciones where id=par.evento for update;
  select * into r from public.nequi_solicitudes where id=par.solicitud for update;
  if e.estado<>'PENDIENTE' or e.recarga_id is not null or e.nombres is not null
    or r.estado<>'PENDIENTE' or e.monto<>r.monto
    or e.fecha_recepcion<desde or e.fecha_deteccion<desde or r.creado<desde
    or not exists(select 1 from public.nequi_dispositivos d where d.id=e.device_id
      and d.vinculado is not null and d.revocado is null)
    or exists(select 1 from public.nequi_notificaciones x where x.recarga_id=r.id)
    or exists(select 1 from public.nequi_notificaciones x where x.monto=e.monto and x.id<>e.id
      and x.nombre_normalizado=e.nombre_normalizado
      and x.fecha_deteccion between e.fecha_deteccion-margen and e.fecha_deteccion+margen)
    then return new; end if;

  -- Si el abono desbordaría profiles.balance (numeric(10,2)), guardar el
  -- aviso para revisión en vez de perderlo con un error de la transacción.
  perform 1 from public.profiles where id=r.user_id and deleted_at is null
    and coalesce(balance,0)+e.monto<=99999999.99 for update;
  if not found or clock_timestamp()>=r.creado+make_interval(mins=>r.plazo_minutos) then return new; end if;
  marca:='NEQUI-'||r.id;
  insert into public.wallet_transactions(user_id,type,amount,note,description,topup_reference)
    values(r.user_id,'credit',e.monto,'Recarga Nequi automática','Recarga Nequi automática ('||marca||')',marca)
    returning id into op;
  update public.profiles set balance=coalesce(balance,0)+e.monto where id=r.user_id;
  update public.nequi_solicitudes set estado='ACREDITADO' where id=r.id;
  update public.nequi_notificaciones set estado='ACREDITADO',recarga_id=r.id,
    fecha_coincidencia=clock_timestamp(),movimiento_automatico=op where id=e.id;
  insert into public.nequi_auditoria(entidad,registro,accion,anterior,nuevo)
    values('solicitud',r.id,'MATCH_AUTOMATICO','PENDIENTE','ACREDITADO');
  return new;
end $$;

-- Las dos acciones tienen destinos distintos. Se valida de nuevo el estado
-- visto por el administrador bajo bloqueo, antes de cualquier posible débito.
create or replace function public.nq_anular(p_admin uuid,p_tipo text,p_id uuid,p_estado text,p_motivo text)
returns jsonb language plpgsql set search_path='' as $$
declare
  e public.nequi_notificaciones; r public.nequi_solicitudes;
  valor bigint; actual text; op uuid; original uuid;
begin
  if not exists(select 1 from public.profiles where id=p_admin and role='admin' and deleted_at is null)
    then raise exception 'FORBIDDEN'; end if;
  if coalesce(length(trim(p_motivo)),0) not between 3 and 200 then raise exception 'INVALID'; end if;
  perform set_config('nq.admin_id',p_admin::text,true);
  if p_tipo='banco' then
    select monto into valor from public.nequi_notificaciones where id=p_id;
  elsif p_tipo='solicitud' then
    select monto into valor from public.nequi_solicitudes where id=p_id;
  else raise exception 'INVALID'; end if;
  if valor is null then raise exception 'INVALID'; end if;
  perform pg_advisory_xact_lock(hashtextextended('nq:'||valor,0));

  if p_tipo='banco' then
    select * into e from public.nequi_notificaciones where id=p_id for update;
    if e.estado is distinct from p_estado or e.recarga_id is not null or
      e.estado not in ('PENDIENTE','REVISION_MANUAL','POSIBLE_DUPLICADO') then raise exception 'CONFLICT'; end if;
  else
    select * into e from public.nequi_notificaciones where recarga_id=p_id for update;
    select * into r from public.nequi_solicitudes where id=p_id for update;
    select estado into actual from public.nequi_estado_solicitudes where id=r.id;
    if actual is distinct from p_estado or actual not in ('PENDIENTE','COINCIDENCIA_ENCONTRADA','VERIFICADO','ACREDITADO')
      or (actual='PENDIENTE' and clock_timestamp()>=r.creado+make_interval(mins=>r.plazo_minutos)) then raise exception 'CONFLICT'; end if;
    if actual='ACREDITADO' then
      select coalesce(e.movimiento_automatico,(select movimiento from public.nequi_verificaciones
        where evento=e.id and recarga_id=r.id)) into original;
      if e.estado is distinct from 'ACREDITADO' or not exists(
        select 1 from public.wallet_transactions where id=original and user_id=r.user_id and type='credit'
          and amount=valor and topup_reference='NEQUI-'||r.id
      ) then raise exception 'CONFLICT'; end if;
      update public.profiles set balance=balance-valor where id=r.user_id and deleted_at is null and balance>=valor;
      if not found then raise exception 'INSUFFICIENT_BALANCE'; end if;
      insert into public.wallet_transactions(user_id,created_by,type,amount,note,description,topup_reference)
        values(r.user_id,p_admin,'debit',valor,'Anulación de recarga Nequi',
          'Anulación de recarga Nequi (NEQUI-'||r.id||')','ANULA-NEQUI-'||r.id) returning id into op;
    end if;
    update public.nequi_solicitudes set estado='DESCARTADO' where id=r.id;
    insert into public.nequi_auditoria(entidad,registro,accion,anterior,nuevo,admin_id)
      values('solicitud',r.id,'ANULADA',actual,'DESCARTADO',p_admin);
  end if;
  insert into public.nequi_anulaciones(solicitud,evento,reverso,motivo,admin_id)
    values(r.id,e.id,op,trim(p_motivo),p_admin);
  if e.id is not null then
    update public.nequi_notificaciones set estado='DESCARTADO',recarga_id=null where id=e.id;
  end if;
  perform public.nq_conciliar(valor,coalesce(e.fecha_deteccion,r.creado));
  return jsonb_build_object('ok',true,'reversed',op is not null);
end $$;

-- Los listados diarios usan el día civil de Bogotá. Se pagina antes de consultar
-- perfiles, equipos, candidatos y motivos. Los contadores cubren todo el conjunto.
create or replace function public.nq_tablero(p_seccion text,p_nombre text,p_monto bigint,p_estado text,
  p_desde timestamptz,p_hasta timestamptz,p_page int)
returns jsonb language sql stable security invoker set search_path='' as $$
  with reloj as (
    select date_trunc('day',statement_timestamp(),'America/Bogota') inicio
  ), registros as (
    select s.id,s.id solicitud,s.evento,s.estado,s.monto,s.creado fecha
    from public.nequi_estado_solicitudes s
    where p_seccion in ('recargas','buscando')
      and (p_seccion<>'buscando' or (s.estado='PENDIENTE' and s.creado>statement_timestamp()-interval '10 minutes'))
      and (p_nombre is null or strpos(public.nq_normal(s.nombres||' '||s.apellidos),public.nq_normal(p_nombre))>0)
    union all
    select e.id,coalesce(e.recarga_id,a.solicitud),e.id,e.estado,e.monto,
      case when p_seccion='matches' then e.fecha_coincidencia else e.fecha_recepcion end
    from public.nequi_notificaciones e left join public.nequi_anulaciones a on a.evento=e.id
    where (p_seccion='banco'
      or (p_seccion='matches' and e.recarga_id is not null)
      or (p_seccion='disponibles' and e.estado='PENDIENTE')
      or (p_seccion='revision' and e.estado in ('REVISION_MANUAL','POSIBLE_DUPLICADO','COINCIDENCIA_ENCONTRADA','VERIFICADO')))
      and (p_nombre is null or strpos(e.nombre_normalizado,public.nq_normal(p_nombre))>0)
  ), encontrados as materialized (
    select * from registros
    where (p_monto is null or monto=p_monto) and (p_estado is null or estado=p_estado)
      and (p_desde is null or fecha>=p_desde) and (p_hasta is null or fecha<p_hasta)
  ), pagina as (
    select * from encontrados order by fecha desc,id limit 15 offset (p_page-1)*15
  ), filas as (
    select f.*,coalesce(e.nombre_emisor,s.emisor_manual,s.nombres||' '||s.apellidos) nombre_emisor,
      coalesce(s.emisor_manual,s.nombres||' '||s.apellidos) titular,p.email cliente,s.creado,s.creado+make_interval(mins=>s.plazo_minutos) vence,
      e.nombre_emisor emisor,e.fecha_recepcion,e.fecha_deteccion,e.fecha_coincidencia,e.fecha_verificacion,
      e.recarga_id,e.nombres,e.apellidos,d.etiqueta,e.movimiento_automatico is not null automatico,
      a.motivo,a.fecha fecha_anulacion,a.reverso is not null revertida,
      coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'nombres',coalesce(r.emisor_manual,r.nombres),'apellidos',coalesce(r.apellidos,''),
        'fecha',r.creado,'cliente',u.email) order by r.creado desc)
        from (select f.solicitud as id where f.solicitud is not null
          union all select c.solicitud from public.nequi_candidatos c
            where f.solicitud is null and c.evento=f.evento) ids
        join public.nequi_solicitudes r on r.id=ids.id join public.profiles u on u.id=r.user_id),'[]') candidatos
    from pagina f
    left join public.nequi_solicitudes s on s.id=f.solicitud
    left join public.profiles p on p.id=s.user_id
    left join public.nequi_anulaciones a on
      (a.solicitud=f.solicitud or (f.solicitud is null and a.evento=f.evento))
    left join public.nequi_notificaciones e on e.id=coalesce(f.evento,a.evento)
    left join public.nequi_dispositivos d on d.id=e.device_id
  )
  select jsonb_build_object(
    'ahora',statement_timestamp(),
    'total',(select count(*) from encontrados),
    'acreditado',coalesce((select sum(monto) from encontrados where estado='ACREDITADO'),0),
    'importe',coalesce((select sum(monto) from encontrados where estado not in ('VENCIDA','DESCARTADO')),0),
    'resumen',jsonb_build_object(
      'matches',(select count(*) from public.nequi_notificaciones where recarga_id is not null),
      'disponibles',(select count(*) from public.nequi_notificaciones where estado='PENDIENTE'),
      'revision',(select count(*) from public.nequi_notificaciones where estado in ('REVISION_MANUAL','POSIBLE_DUPLICADO','COINCIDENCIA_ENCONTRADA','VERIFICADO')),
      'buscando',(select count(*) from public.nequi_estado_solicitudes
        where creado>statement_timestamp()-interval '10 minutes' and estado='PENDIENTE'),
      'recargas',(select count(*) from public.nequi_solicitudes),
      'banco',(select count(*) from public.nequi_notificaciones,reloj where fecha_recepcion>=inicio)),
    'items',coalesce((select jsonb_agg(f order by fecha desc,id) from filas f),'[]'),
    'settings',(select to_jsonb(c) || jsonb_build_object('disponible',public.nq_disponible()) from public.nequi_config c),
    'devices',coalesce((select jsonb_agg(d) from (select id,etiqueta,vence,vinculado,revocado,ultima_comunicacion,ultimo_estado,
      pendientes,errores,ultimo_error from public.nequi_dispositivos order by revocado nulls first,creado desc limit 50)d),'[]'))
$$;

create or replace function public.nq_panel(p_nombre text,p_monto bigint,p_estado text,p_desde timestamptz,p_hasta timestamptz,p_page int)
returns jsonb language sql stable security invoker set search_path='' as $$
  select public.nq_tablero('banco',p_nombre,p_monto,p_estado,p_desde,p_hasta,p_page)
    || jsonb_build_object('pending',coalesce((select jsonb_agg(s) from (
      select id,nombres,apellidos,monto,creado from public.nequi_estado_solicitudes
      where creado>statement_timestamp()-interval '10 minutes' and estado='PENDIENTE'
      order by creado desc limit 15)s),'[]'))
$$;

-- Operación única desde Por revisar. Verifica rol, destinatario y estado
-- después de bloquear el importe. Nunca modifica el dueño de un match previo.
create function public.nq_aprobar(p_admin uuid,p_id uuid,p_datos jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  e public.nequi_notificaciones; r public.nequi_solicitudes;
  valor bigint; resultado jsonb; usuarios uuid[]; cliente uuid;
  correo text:=lower(trim(p_datos->>'email')); ref text:=p_datos->>'hash';
begin
  if not exists(select 1 from public.profiles where id=p_admin and role='admin' and deleted_at is null)
    then raise exception 'FORBIDDEN'; end if;
  perform set_config('nq.admin_id',p_admin::text,true);
  select monto into valor from public.nequi_notificaciones where id=p_id;
  if valor is null then raise exception 'INVALID'; end if;
  perform pg_advisory_xact_lock(hashtextextended('nq:'||valor,0));
  select * into e from public.nequi_notificaciones where id=p_id for update;
  if e.estado is distinct from (p_datos->>'expected') or
    e.estado not in ('REVISION_MANUAL','POSIBLE_DUPLICADO','COINCIDENCIA_ENCONTRADA','VERIFICADO')
    then raise exception 'CONFLICT'; end if;
  if (p_datos->>'confirmed') is distinct from 'true' or
     (p_datos->>'amount')::bigint is distinct from valor or valor not between 1000 and 99999999
    then raise exception 'UNVERIFIED'; end if;
  if e.estado='POSIBLE_DUPLICADO' and coalesce(ref,'') !~ '^[0-9a-f]{64}$'
    then raise exception 'UNVERIFIED'; end if;

  select array_agg(id) into usuarios from (
    select id from public.profiles where deleted_at is null and lower(trim(email))=correo limit 2
  ) encontrados;
  if coalesce(cardinality(usuarios),0)<>1 then raise exception 'EMAIL_UNKNOWN'; end if;
  cliente:=usuarios[1];
  perform 1 from public.profiles where id=cliente and deleted_at is null and lower(trim(email))=correo
    and coalesce(balance,0)+valor<=99999999.99 for update;
  if not found then raise exception 'CONFLICT'; end if;

  if e.recarga_id is not null then
    select * into r from public.nequi_solicitudes where id=e.recarga_id for update;
    if not found or r.user_id<>cliente or r.monto<>valor then raise exception 'EMAIL_MISMATCH'; end if;
  else
    -- Dos solicitudes del mismo titular solo pueden consumir un aviso una vez.
    select s.* into r from public.nequi_solicitudes s
      join public.nequi_candidatos c on c.solicitud=s.id and c.evento=p_id
      where s.user_id=cliente and s.estado='PENDIENTE' and s.monto=valor
        and not exists(select 1 from public.nequi_notificaciones t where t.recarga_id=s.id)
      order by s.creado,s.id limit 1 for update of s;
    if not found then
      if exists(select 1 from public.nequi_candidatos where evento=p_id) then raise exception 'EMAIL_MISMATCH'; end if;
      -- Si el modal se abrió con candidatos y todos caducaron, pedir que se actualice.
      if (p_datos->>'withoutRequest') is distinct from 'true' then raise exception 'CONFLICT'; end if;
      insert into public.nequi_solicitudes(user_id,intento,monto,emisor_manual,estado)
        values(cliente,gen_random_uuid(),valor,e.nombre_emisor,'VERIFICADO') returning * into r;
    elsif clock_timestamp()>=r.creado+make_interval(mins=>r.plazo_minutos) then
      raise exception 'CONFLICT';
    end if;
  end if;

  if e.estado='VERIFICADO' then
    if r.estado<>'VERIFICADO' then raise exception 'CONFLICT'; end if;
  else
    if r.estado='PENDIENTE' then
      update public.nequi_solicitudes set estado='VERIFICADO' where id=r.id;
    elsif r.emisor_manual is null then raise exception 'CONFLICT'; end if;
    insert into public.nequi_verificaciones(evento,recarga_id,referencia_hash,verificado_por,por_correo)
      values(e.id,r.id,ref,p_admin,true);
    update public.nequi_notificaciones set estado='VERIFICADO',recarga_id=r.id,
      fecha_coincidencia=coalesce(fecha_coincidencia,clock_timestamp()),fecha_verificacion=clock_timestamp() where id=e.id;
  end if;
  resultado:=public.nq_admin(p_admin,'acreditar',e.id,'{}'::jsonb);
  insert into public.nequi_auditoria(entidad,registro,accion,nuevo,admin_id)
    values('solicitud',r.id,'APROBADA_POR_CORREO','ACREDITADO',p_admin);
  perform public.nq_conciliar(valor,e.fecha_deteccion);
  return resultado;
end $$;
revoke execute on function public.nq_aprobar(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.nq_aprobar(uuid,uuid,jsonb) to service_role;
