-- Reactivación expresa de Bre-B. Conserva todas las solicitudes y sus referencias.
begin;
set local lock_timeout = '4s';
drop trigger if exists sm_breb_en_pausa on public.wallet_topups;
drop trigger if exists sm_breb_en_pausa on public.bank_payment_notifications;
drop function if exists public.sm_breb_en_pausa();
commit;
