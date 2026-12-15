set local lock_timeout = '4s';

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
      and (e.fecha_recepcion<=r.creado or e.fecha_deteccion >= r.creado-make_interval(mins=>c.vigencia_minutos))
      and not exists (select 1 from public.nequi_solicitudes reservada where reservada.id=e.recarga_id
        and reservada.creado<=statement_timestamp()-make_interval(mins=>reservada.plazo_minutos))
    ))
    -- Se admiten nombres omitidos, pero ninguna palabra escrita diferente.
    and (e.recarga_id=r.id or
      public.nq_palabras(r.nombres||' '||r.apellidos) <@ public.nq_palabras(e.nombre_emisor))
    and case when e.nombres is null then public.nq_dos_palabras(e.nombre_emisor,r.nombres,r.apellidos)
      else public.nq_coincide(e.nombres,e.apellidos,r.nombres,r.apellidos) end;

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
  -- La inserción solo puede procesar un aviso relacionado con la fila nueva.
  if nuevo_aviso then
    select new.id as evento into par;
  else
    select c.evento into par from public.nequi_candidatos c
      where c.solicitud=new.id order by c.evento limit 1;
    if not found then return new; end if;
  end if;

  -- Con el bloqueo por monto, escoger una sola solicitud por orden de llegada.
  -- Si hay clientes distintos o una solicitud disputa otro aviso, conservar revisión.
  select s.* into r from public.nequi_candidatos c
    join public.nequi_solicitudes s on s.id=c.solicitud
    where c.evento=par.evento
    order by s.creado,s.id limit 1 for update of s;
  if not found then return new; end if;
  if exists(
    select 1 from public.nequi_candidatos c
    join public.nequi_solicitudes s on s.id=c.solicitud
    where c.evento=par.evento and (s.user_id<>r.user_id or exists(
      select 1 from public.nequi_candidatos otro
      where otro.solicitud=c.solicitud and otro.evento<>par.evento
    ))
  ) then return new; end if;

  select * into e from public.nequi_notificaciones where id=par.evento for update;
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
