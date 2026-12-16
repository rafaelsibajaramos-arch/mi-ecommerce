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
    and (
      ((e.recarga_id=r.id or
          public.nq_palabras(r.nombres||' '||r.apellidos) <@ public.nq_palabras(e.nombre_emisor))
        and case when e.nombres is null then public.nq_dos_palabras(e.nombre_emisor,r.nombres,r.apellidos)
          else public.nq_coincide(e.nombres,e.apellidos,r.nombres,r.apellidos) end)
      -- Aviso abreviado: el formulario interpreta el primer apellido como segundo nombre.
      -- Exigir todo el emisor en orden, dos palabras significativas y un solo apellido extra.
      or (e.nombres is null and e.recarga_id is null
        and cardinality(public.nq_palabras(e.nombre_emisor)) = 2
        and cardinality(public.nq_palabras(r.apellidos)) = 1
        and public.nq_normal(r.nombres) = public.nq_normal(e.nombre_emisor)
        and public.nq_normal(r.apellidos) ~ '^[a-z]+$')
    );
