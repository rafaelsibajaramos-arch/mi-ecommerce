-- La duración de las solicitudes y la conservación de avisos son independientes.
set local lock_timeout = '4s';
alter table public.nequi_solicitudes alter column plazo_minutos set default 5;
update public.nequi_solicitudes s set plazo_minutos=5
where s.estado='PENDIENTE' and plazo_minutos=10 and creado>statement_timestamp()-interval '10 minutes'
  and not exists(select 1 from public.nequi_notificaciones n where n.recarga_id=s.id);

-- Un aviso disponible que ya estaba en el banco puede usarse aunque sea de otro día.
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

create or replace function public.nq_cliente(p_user uuid) returns jsonb language plpgsql stable set search_path='' as $$
declare listo boolean:=public.nq_disponible();
begin
  if not exists(select 1 from public.profiles where id=p_user and deleted_at is null) then raise exception 'FORBIDDEN'; end if;
  return jsonb_build_object(
    'ahora',statement_timestamp(),
    'cierre',date_trunc('day',statement_timestamp(),'America/Bogota')+interval '23 hours 59 minutes',
    'settings',(select jsonb_build_object('destino',case when listo then destino end,
      'disponible',listo,'automatico',automatico_desde is not null,'vigencia_minutos',vigencia_minutos) from public.nequi_config),
    'items',coalesce((select jsonb_agg(s order by creado desc) from (
      select id,monto,creado,vence,estado,nombres,apellidos from public.nequi_estado_solicitudes
      where user_id=p_user
        and creado>=date_trunc('day',statement_timestamp(),'America/Bogota')
        and statement_timestamp()<date_trunc('day',statement_timestamp(),'America/Bogota')+interval '23 hours 59 minutes'
      order by creado desc,id limit 10
    ) s),'[]'::jsonb));
end $$;
