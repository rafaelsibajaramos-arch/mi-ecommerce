-- Pausa inmediata sin borrar solicitudes, anulaciones, movimientos ni historial.
-- Los pagos nuevos quedan sujetos a revisión. No revierte abonos anteriores.
begin;
update public.nequi_config set automatico_desde=null where id;
commit;
