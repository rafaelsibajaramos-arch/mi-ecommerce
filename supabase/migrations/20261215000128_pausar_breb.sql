-- Pausa reversible de Bre-B, incluso si un cron o una pestaña conserva la versión anterior.
-- La excepción aborta toda la transacción, incluida cualquier escritura en la billetera.
set local lock_timeout = '4s';
create function public.sm_breb_en_pausa() returns trigger
language plpgsql set search_path='' as $$
begin
  if upper(coalesce(new.provider,'')) = 'BREB_LLAVES'
     or (tg_op='UPDATE' and upper(coalesce(old.provider,'')) = 'BREB_LLAVES') then
    raise exception 'BREB_PAUSED';
  end if;
  return new;
end $$;
revoke all on function public.sm_breb_en_pausa() from public,anon,authenticated;
create trigger sm_breb_en_pausa before insert or update on public.wallet_topups
  for each row execute function public.sm_breb_en_pausa();
create trigger sm_breb_en_pausa before insert or update on public.bank_payment_notifications
  for each row execute function public.sm_breb_en_pausa();
