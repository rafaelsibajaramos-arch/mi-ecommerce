-- Retirar primero la versión web que utiliza Nequi. Este script conserva datos y contabilidad.
begin;
create schema nequi_archivado;
revoke all on schema nequi_archivado from public,anon,authenticated,service_role;
alter view public.nequi_candidatos set schema nequi_archivado;
do $$
declare fn regprocedure; t text;
begin
  for fn in select oid::regprocedure from pg_proc where pronamespace='public'::regnamespace
    and proname in ('nq_auditar','nq_normal','nq_palabras','nq_coincide','nq_conciliar','nq_disponible','nq_cliente','nq_solicitar','nq_ingreso','nq_admin','nq_panel')
  loop
    execute format('alter function %s set schema nequi_archivado',fn);
  end loop;
  foreach t in array array['nequi_config','nequi_dispositivos','nequi_firmas','nequi_solicitudes',
    'nequi_notificaciones','nequi_verificaciones','nequi_auditoria'] loop
    execute format('alter table public.%I set schema nequi_archivado',t);
  end loop;
end $$;
commit;
