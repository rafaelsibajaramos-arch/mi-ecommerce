set local lock_timeout = '4s';

-- nq_palabras devuelve palabras significativas distintas, normalizadas y sin conectores.
create or replace function public.nq_dos_palabras(emisor text, nombres text, apellidos text)
returns boolean language sql immutable strict parallel safe set search_path='' as $$
  select count(*) >= 2
  from unnest(public.nq_palabras(nombres||' '||apellidos)) palabra
  where palabra = any(public.nq_palabras(emisor))
$$;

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
    and case when e.nombres is null then public.nq_dos_palabras(e.nombre_emisor,r.nombres,r.apellidos)
      else public.nq_coincide(e.nombres,e.apellidos,r.nombres,r.apellidos) end;

create or replace function public.nq_solicitar(p_user uuid,p_intento uuid,p_monto bigint,p_nombres text,p_apellidos text)
returns uuid language plpgsql set search_path='' as $$
declare r public.nequi_solicitudes;
begin
  perform pg_advisory_xact_lock(hashtextextended('nqu:'||p_user,0));
  select * into r from public.nequi_solicitudes where user_id=p_user and intento=p_intento;
  if found then
    if (r.monto,r.nombres,r.apellidos) is distinct from (p_monto,p_nombres,p_apellidos) then raise exception 'CONFLICT'; end if;
    return r.id;
  end if;
  if not public.nq_disponible() then raise exception 'CHANNEL_OFFLINE'; end if;
  if not exists(select 1 from public.profiles where id=p_user and deleted_at is null)
    or cardinality(public.nq_palabras(p_nombres||' '||p_apellidos)) < 2 then raise exception 'INVALID'; end if;
  if (select count(*) from public.nequi_solicitudes where user_id=p_user and creado>now()-interval '10 minutes')>=10
    then raise exception 'RATE_LIMIT'; end if;
  perform pg_advisory_xact_lock(hashtextextended('nq:'||p_monto,0));
  insert into public.nequi_solicitudes(user_id,intento,monto,nombres,apellidos)
    values(p_user,p_intento,p_monto,p_nombres,p_apellidos) returning * into r;
  perform public.nq_conciliar(p_monto,r.creado);
  return r.id;
end $$;
