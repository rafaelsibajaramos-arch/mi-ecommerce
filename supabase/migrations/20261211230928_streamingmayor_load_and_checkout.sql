-- Supabase ejecuta este archivo como una sola migración. Fallar pronto si hay contención.
set local lock_timeout = '3s';

create index if not exists orders_admin_page_idx on public.orders (created_at desc, id desc);
create index if not exists wallet_admin_page_idx on public.wallet_transactions (created_at desc, id desc)
  where topup_reference is null and type = 'credit';

-- Las búsquedas se envían por POST. No almacenar en otra tabla el texto de las licencias.
create or replace function public.sm_search_text(v text)
returns text language sql immutable strict parallel safe set search_path = '' as $$
  select trim(regexp_replace(lower(regexp_replace(normalize(v, NFD),
    U&'[\0300-\036f]', '', 'g')), '[^a-z0-9@._]+', ' ', 'g'))
$$;

create or replace function public.sm_orders_page(p_page integer, p_status text, p_search text)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with params as (
    select public.sm_search_text(coalesce(p_search,'')) as term
  ), documents as materialized (
    select x.id, public.sm_search_text(concat_ws(' ',x.order_number,c.email,c.full_name,i.names,l.keys)) as doc
    from public.orders x
    left join public.profiles c on c.id = x.user_id
    left join (
      select oi.order_id,string_agg(concat_ws(' ',coalesce(oi.product_name,p.name),
        coalesce(oi.variant_name,v.name)), ' ') as names
      from public.order_items oi
      left join public.products p on p.id=oi.product_id
      left join public.product_variants v on v.id=oi.variant_id
      group by oi.order_id
    ) i on i.order_id=x.id
    left join (
      select assigned_order_id,string_agg(license_text,' ') as keys
      from public.product_licenses where status in ('assigned','disabled') and assigned_order_id is not null
      group by assigned_order_id
    ) l on l.assigned_order_id=x.id
  ), matches as materialized (
    select o.id, o.total, o.created_at, coalesce(o.is_reverted,false) as reverted
    from public.orders o
    where (p_status = 'ALL' or coalesce(o.is_reverted,false) = (p_status = 'REVERTED'))
      -- Subconsulta independiente. Resolver el conjunto de IDs una sola vez para toda la página.
      and ((select term from params) = '' or o.id in (
        select s.id from documents s
        where not exists (
          select 1 from unnest(string_to_array((select term from params),' ')) word where strpos(s.doc, word)=0
        )
      ))
  ), stats as (
    select count(*) as n, coalesce(sum(total) filter (where not reverted or p_status='REVERTED'),0) as revenue,
      (select count(*) from public.product_licenses l join matches m on m.id=l.assigned_order_id
         where not m.reverted and l.status in ('assigned','disabled')) +
      (select coalesce(sum(cardinality(r.released_license_ids)),0) from public.order_reversals r
         join matches m on m.id=r.order_id where m.reverted) as licenses
    from matches
  ), page as (
    -- Para la vista habitual, leer los IDs en orden de índice sin ordenar todo el historial.
    (select id from public.orders
     where (select term from params)='' and
       (p_status='ALL' or coalesce(is_reverted,false)=(p_status='REVERTED'))
     order by created_at desc,id desc limit 10
     offset (select greatest(0,least(p_page-1,(n-1)/10))*10 from stats))
    union all
    (select id from matches where (select term from params)<>'' order by created_at desc,id desc limit 10
    offset (select greatest(0,least(p_page-1,(n-1)/10))*10 from stats))
  ), details as (
    select o.id,o.order_number,o.total,case when o.is_reverted then 'reverted' else coalesce(o.status,'completed') end as status,
      o.created_at,coalesce(o.is_reverted,false) as is_reverted,o.reverted_at,o.reverted_by,
      coalesce(cardinality(r.released_license_ids),0) as released_license_count,
      coalesce(c.email,'Sin correo') as customer_email,coalesce(c.full_name,'Sin nombre') as customer_full_name,
      coalesce((
        select jsonb_agg(jsonb_build_object(
          'id',i.id,'quantity',i.quantity,'price',i.unit_price,'product_id',i.product_id,
          'product_name',coalesce(i.product_name,p.name,'Producto'),'variant_name',coalesce(i.variant_name,v.name),
          'product_description',p.description,'product_category',p.category,
          'licenses',coalesce((
            select jsonb_agg(jsonb_build_object('id',l.id,'license_text',l.license_text) order by l.id)
            from public.product_licenses l
            where l.assigned_order_id=o.id and l.status in ('assigned','disabled')
              and (l.assigned_order_item_id=i.id or (l.assigned_order_item_id is null and l.product_id=i.product_id))
          ),'[]'::jsonb)
        ) order by i.id)
        from public.order_items i
        left join public.products p on p.id=i.product_id
        left join public.product_variants v on v.id=i.variant_id
        where i.order_id=o.id
      ),'[]'::jsonb) as items
    from page join public.orders o using(id)
    left join public.profiles c on c.id=o.user_id
    left join public.order_reversals r on r.order_id=o.id
  )
  select jsonb_build_object(
    'stats',jsonb_build_object('totalOrders',n,'totalRevenue',revenue,'totalLicenses',licenses),
    'orders',coalesce((select jsonb_agg(d order by d.created_at desc,d.id desc) from details d),'[]'::jsonb),
    'suggestions',case when q.term='' then '[]'::jsonb else coalesce((
      select jsonb_agg(s.label) from (
        select distinct concat_ws(' - ',p.name,v.name) as label
        from public.products p left join public.product_variants v on p.id=v.product_id
        where strpos(public.sm_search_text(concat_ws(' ',p.name,v.name)),q.term)>0
        order by 1 limit 8
      ) s
    ),'[]'::jsonb) end
  ) from stats,params q
$$;

create or replace function public.sm_wallet_page(
  p_page integer,p_credits boolean,p_email text,p_from date,p_to date
) returns jsonb language sql stable security invoker set search_path = '' as $$
  with matches as materialized (
    select t.id,t.created_at from public.wallet_transactions t
    where (not p_credits or t.type='credit')
      and (p_email<>'' or p_credits)
      and (p_email='' or t.user_id in (select id from public.profiles where strpos(lower(email),lower(p_email))>0))
      and (p_from is null or t.created_at>=p_from::timestamp at time zone 'UTC')
      and (p_to is null or t.created_at<(p_to+1)::timestamp at time zone 'UTC')
      and t.topup_reference is null
      and lower(concat_ws(' ',t.note,t.description)) !~ 'recarga autom[aá]tica|bre-b|breb-|llaves|wompi'
  ), stats as (select count(*) n from matches), page as (
    select id from matches order by created_at desc,id desc limit 10
    offset (select greatest(0,least(p_page-1,(n-1)/10))*10 from stats)
  ), details as (
    select t.id,t.user_id,t.type,t.amount,t.created_at,t.note,t.description,
      coalesce(p.email,'Sin correo') email,p.full_name,'manual' as source,
      t.type='credit' and t.note='Recarga manual desde admin' and not exists (
        select 1 from public.wallet_transactions r where r.user_id=t.user_id and r.type='debit'
          and r.description='Reversa manual de recarga ('||t.id||')'
      ) as reversible
    from page join public.wallet_transactions t using(id)
    left join public.profiles p on p.id=t.user_id
  )
  select jsonb_build_object('total',n,'rows',coalesce((
    select jsonb_agg(d order by d.created_at desc,d.id desc) from details d
  ),'[]'::jsonb)) from stats
$$;

-- Nunca sobrescribir un saldo leído antes de una compra o una recarga. Conservar ambas entradas.
create or replace function public.sm_manual_wallet(
  p_user uuid,p_admin uuid,p_type text,p_amount numeric,p_reverse uuid
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  amount_to_apply numeric(12,2) := p_amount;
  label text;
  detail text;
begin
  if not exists (select 1 from public.profiles where id=p_admin and role='admin' and deleted_at is null)
    then raise exception 'ADMIN_REQUIRED'; end if;
  if p_reverse is not null then
    select t.amount into amount_to_apply from public.wallet_transactions t
      where t.id=p_reverse and t.user_id=p_user and t.type='credit' and t.topup_reference is null
        and t.note='Recarga manual desde admin'
      for update;
    if not found or p_type is distinct from 'debit' then raise exception 'INVALID_REVERSAL'; end if;
    label := 'Reversa manual de recarga';
    detail := label||' ('||p_reverse||')';
    if exists (select 1 from public.wallet_transactions where user_id=p_user and type='debit' and description=detail)
      then raise exception 'INVALID_REVERSAL'; end if;
  else
    label := case when p_type='credit' then 'Recarga manual desde admin' else 'Débito manual desde admin' end;
    detail := label;
  end if;
  if p_type is null or p_type not in ('credit','debit') or coalesce(amount_to_apply,0)<=0
    then raise exception 'INVALID_AMOUNT'; end if;

  update public.profiles set balance=coalesce(balance,0)+case when p_type='credit' then amount_to_apply else -amount_to_apply end
    where id=p_user and deleted_at is null and (p_type='credit' or balance>=amount_to_apply);
  if not found then raise exception 'INSUFFICIENT_BALANCE'; end if;
  insert into public.wallet_transactions(user_id,created_by,type,amount,note,description)
    values(p_user,p_admin,p_type,amount_to_apply,label,detail);
  return jsonb_build_object('ok',true);
end
$$;

create or replace function public.sm_sort_products(p_changes jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  update public.products p set sort_order=c.position
    from jsonb_to_recordset(p_changes) as c(id uuid,position integer,previous integer)
    where p.id=c.id and p.sort_order is not distinct from c.previous
      and c.position>=0 and p.sort_order is distinct from c.position;
  if not found or (select count(*) from jsonb_to_recordset(p_changes) as c(id uuid,position integer)
    join public.products p on p.id=c.id and p.sort_order=c.position)<>jsonb_array_length(p_changes)
    then raise exception 'STALE_ORDER'; end if;
end
$$;

revoke execute on function public.sm_search_text(text),public.sm_orders_page(integer,text,text),
  public.sm_wallet_page(integer,boolean,text,date,date),public.sm_manual_wallet(uuid,uuid,text,numeric,uuid),
  public.sm_sort_products(jsonb) from public,anon,authenticated;
grant execute on function public.sm_search_text(text),public.sm_orders_page(integer,text,text),
  public.sm_wallet_page(integer,boolean,text,date,date),public.sm_manual_wallet(uuid,uuid,text,numeric,uuid),
  public.sm_sort_products(jsonb) to service_role;

-- Guardar únicamente la referencia del intento y los datos comerciales necesarios
-- para reintentos y devoluciones. Las credenciales permanecen en product_licenses.
alter table public.orders add column if not exists checkout_request_id uuid;
alter table public.orders add column if not exists checkout_cart jsonb;
create unique index if not exists orders_checkout_request_idx on public.orders(user_id,checkout_request_id)
  where checkout_request_id is not null;
create index if not exists license_accesses_order_idx on public.license_accesses(order_id);
create index if not exists license_alerts_order_idx on public.license_alerts(order_id);

create or replace function public.sm_license_key(v text)
returns text language sql immutable strict parallel safe set search_path = '' as $$
  select coalesce(string_agg(line, E'\n' order by n) filter (where line<>''),'')
  from (
    select trim(regexp_replace(part,E'[ \t]+',' ','g')) line,n
    from regexp_split_to_table(v,E'[\r\n]+') with ordinality a(part,n)
  ) lines
$$;

-- Aplicar las mismas dos reglas de rotación a los accesos de esta compra.
create or replace function public.sm_checkout_alerts(p_order uuid)
returns void language sql security invoker set search_path = '' as $$
  with changed as (
    select distinct l.product_id,public.sm_license_key(l.license_text) as key
    from public.license_accesses a join public.product_licenses l on l.id=a.license_id
    where a.order_id=p_order
  ), matching as (
    select a.id,a.expires_at,c.product_id,c.key,
      ceil(extract(epoch from a.expires_at-a.starts_at)/86400) as days
    from changed c join public.license_accesses a on a.product_id=c.product_id
    join public.product_licenses l on l.id=a.license_id and l.product_id=c.product_id
    where a.status='active' and a.expires_at>a.starts_at and public.sm_license_key(l.license_text)=c.key
  ), shared as (
    select product_id,key,max(expires_at) as last_expiry from matching
    group by product_id,key having min(days)<>max(days)
  ), reasons as (
    select id,'El cliente compro menos tiempo que la facturacion real de la licencia.' as reason
    from public.license_accesses where order_id=p_order and requires_rotation
    union all
    select m.id,'Misma licencia vendida con duraciones diferentes.'
    from matching m join shared s using(product_id,key) where m.expires_at<s.last_expiry
  )
  insert into public.license_alerts(license_id,access_id,order_id,order_item_id,user_id,product_id,variant_id,
    task_type,due_at,status,priority,message)
  select a.license_id,a.id,a.order_id,a.order_item_id,a.user_id,a.product_id,a.variant_id,
    'rotate_password',a.expires_at,'pending','normal',
    concat('Quitar/cambiar acceso de ',concat_ws(' - ',p.name,v.name),'. ',r.reason,
      case when coalesce(l.billing_duration_days,l.billing_duration_months*30)>0 then
        concat(' Licencia facturada por ',coalesce(l.billing_duration_days,l.billing_duration_months*30),
          ' dia(s). Dias restantes para ti: ',coalesce(ceil(extract(epoch from l.billing_ends_at-now())/86400)::text,'Sin fecha'),'.')
        else ' Sin facturacion configurada en la licencia.' end,
      ' Cliente: ',coalesce(c.email,'Sin correo'),'.')
  from reasons r join public.license_accesses a on a.id=r.id
  join public.product_licenses l on l.id=a.license_id
  left join public.products p on p.id=a.product_id
  left join public.product_variants v on v.id=a.variant_id
  left join public.profiles c on c.id=a.user_id
  where l.requires_rotation_alert is not false and not exists (
    select 1 from public.license_alerts e where e.access_id=a.id and strpos(lower(e.message),lower(r.reason))>0
  )
$$;

-- Se llama con el perfil y los productos bloqueados por sm_checkout. Una línea por
-- componente, incluso si el mismo producto se vende aparte en el mismo carrito.
create or replace function public.sm_deliver(
  p_order uuid, p_user uuid, p_product uuid, p_variant uuid, p_quantity integer, p_price numeric
) returns void language plpgsql security invoker set search_path = '' as $$
declare
  product public.products%rowtype;
  variant public.product_variants%rowtype;
  license public.product_licenses%rowtype;
  item_id uuid;
  months integer;
  general integer := 0;
  specific integer := 0;
  used_keys text[] := '{}';
  candidate text;
begin
  select * into product from public.products where id=p_product and is_active;
  if not found or product.product_type='composite' then raise exception 'PRODUCT_UNAVAILABLE'; end if;
  if p_variant is not null then
    select * into variant from public.product_variants where id=p_variant and product_id=p_product and is_active for update;
    if not found then raise exception 'PRODUCT_UNAVAILABLE'; end if;
  end if;
  months := coalesce(variant.access_duration_months,product.access_duration_months,0);
  insert into public.order_items(order_id,product_id,variant_id,quantity,unit_price,item_type,product_name,variant_name)
    values(p_order,p_product,p_variant,p_quantity,p_price,case when p_variant is null then 'simple' else 'variant' end,
      product.name,variant.name) returning id into item_id;

  if product.avoid_repeat_license then
    select coalesce(array_agg(public.sm_license_key(l.license_text)),'{}') into used_keys
      from public.product_licenses l left join public.orders o on o.id=l.assigned_order_id
      where l.assigned_user_id=p_user and l.product_id=p_product and l.status='assigned'
        and (l.assigned_order_id is null or o.created_at>now()-interval '30 days');
  end if;

  for license in
    select l.* from public.product_licenses l
    where l.product_id=p_product and l.status='available' and l.assigned_order_id is null
      and l.assigned_order_item_id is null and l.assigned_user_id is null
      and ((l.variant_id=p_variant and l.is_priority and variant.stock>0)
        or (l.variant_id is null and not l.is_priority and product.stock>0
          and (p_variant is null or product.fallback_to_general_licenses is not false)))
      and not exists (select 1 from public.license_accesses a where a.license_id=l.id)
    order by (l.is_priority=coalesce(product.use_priority_licenses,false)) desc,l.created_at,l.id
    for update of l
  loop
    if license.variant_id is null and general>=product.stock then continue; end if;
    if license.variant_id is not null and specific>=variant.stock then continue; end if;
    candidate := public.sm_license_key(license.license_text);
    if candidate='' or candidate=any(used_keys) then continue; end if;
    if product.avoid_repeat_license then used_keys:=array_append(used_keys,candidate); end if;
    update public.product_licenses set status='assigned',assigned_order_id=p_order,
      assigned_order_item_id=item_id,assigned_user_id=p_user where id=license.id and status='available';
    if not found then raise exception 'INSUFFICIENT_STOCK'; end if;
    if license.variant_id is null then general:=general+1; else specific:=specific+1; end if;
    if product.enable_license_alerts and months>0 and license.requires_rotation_alert is not false then
      insert into public.license_accesses(license_id,order_id,order_item_id,user_id,product_id,variant_id,
        starts_at,expires_at,status,requires_rotation)
      values(license.id,p_order,item_id,p_user,p_product,p_variant,now(),now()+make_interval(months=>months),
        'active',months*30<coalesce(license.billing_duration_days,license.billing_duration_months*30,0));
    end if;
    exit when general+specific=p_quantity;
  end loop;
  if general+specific<>p_quantity then raise exception 'INSUFFICIENT_STOCK'; end if;
  if general>0 then
    update public.products set stock=stock-general where id=p_product and stock>=general;
    if not found then raise exception 'INSUFFICIENT_STOCK'; end if;
  end if;
  if specific>0 then
    update public.product_variants set stock=stock-specific where id=p_variant and stock>=specific;
    if not found then raise exception 'INSUFFICIENT_STOCK'; end if;
  end if;
end
$$;

create or replace function public.sm_checkout(p_user uuid,p_request uuid,p_cart jsonb)
returns jsonb language plpgsql security invoker set search_path = '' set timezone = 'UTC' as $$
declare
  sale public.orders%rowtype;
  product public.products%rowtype;
  line record;
  part record;
  parent_ids uuid[];
  price numeric(12,2);
  cost numeric(12,2) := 0;
  units integer := 0;
  note text;
  parts integer;
  position_in_combo integer;
  receipt jsonb;
  repeated boolean;
begin
  if p_request is null or jsonb_typeof(p_cart) is distinct from 'array' or jsonb_array_length(p_cart)=0
    then raise exception 'INVALID_CART'; end if;
  -- Todas las escrituras de una compra ocurren en esta transacción. Tomar siempre
  -- perfil, combos, productos y variantes en ese orden para las compras concurrentes.
  perform id from public.profiles where id=p_user and deleted_at is null for update;
  if not found then raise exception 'PROFILE_MISSING'; end if;
  select * into sale from public.orders where user_id=p_user and checkout_request_id=p_request;
  repeated:=found;
  if repeated then
    if sale.checkout_cart is distinct from p_cart or sale.is_reverted then raise exception 'REQUEST_USED'; end if;
  else
    select array_agg(id) into parent_ids from jsonb_to_recordset(p_cart) as x(id uuid);
    perform id from public.products where id=any(parent_ids) and product_type='composite' order by id for update;
    perform id from public.product_components where product_id=any(parent_ids) order by id for share;
    perform id from public.products where id=any(parent_ids) or id in (
      select child_product_id from public.product_components where product_id=any(parent_ids)
    ) order by id for update;

    for line in select * from jsonb_to_recordset(p_cart) as x(id uuid,variant_id uuid,quantity integer,price numeric) loop
      if coalesce(line.quantity,0)<=0 then raise exception 'INVALID_CART'; end if;
      select * into product from public.products where id=line.id and is_active;
      if not found then raise exception 'PRODUCT_UNAVAILABLE'; end if;
      if line.variant_id is not null then
        if product.product_type<>'variable' then raise exception 'PRODUCT_UNAVAILABLE'; end if;
        select v.price into price from public.product_variants v
          where v.id=line.variant_id and v.product_id=line.id and v.is_active for update;
        if not found then raise exception 'PRODUCT_UNAVAILABLE'; end if;
      else
        if product.product_type='variable' and exists(
          select 1 from public.product_variants v where v.product_id=product.id and v.is_active
        ) then raise exception 'PRODUCT_UNAVAILABLE'; end if;
        price:=product.price;
      end if;
      if price is null or price<0 or price is distinct from line.price then raise exception 'PRICE_CHANGED'; end if;
      cost:=cost+price*line.quantity;
      units:=units+line.quantity;
    end loop;
    if cost<=0 then raise exception 'INVALID_CART'; end if;
    update public.profiles set balance=balance-cost where id=p_user and balance>=cost;
    if not found then raise exception 'INSUFFICIENT_BALANCE'; end if;

    -- Conservar el formato de cinco cifras sin consultar antes de cada inserción.
    for attempt in 1..25 loop
      insert into public.orders(user_id,total,payment_method,status,order_number,checkout_request_id,checkout_cart)
        values(p_user,cost,'wallet','paid',floor(random()*90000+10000)::bigint,p_request,p_cart)
        on conflict(order_number) do nothing returning * into sale;
      exit when found;
    end loop;
    if sale.id is null then raise exception 'ORDER_NUMBER_UNAVAILABLE'; end if;
    note:=case when units=1 then 'Compra del pedido #' else 'Compra de '||units||' producto(s) en el pedido #' end||sale.order_number;
    insert into public.wallet_transactions(user_id,created_by,type,amount,note,description)
      values(p_user,p_user,'debit',cost,note,note);

    for line in select * from jsonb_to_recordset(p_cart) as x(id uuid,variant_id uuid,quantity integer,price numeric) loop
      select * into product from public.products where id=line.id;
      if product.product_type='composite' then
        if product.combo_stock is not null then
          update public.products set combo_stock=combo_stock-line.quantity
            where id=line.id and combo_stock>=line.quantity;
          if not found then raise exception 'INSUFFICIENT_STOCK'; end if;
        end if;
        -- Una unidad por componente distinto, igual que en el catálogo.
        position_in_combo:=0;
        for part in
          select child_product_id,child_variant_id,count(*) over() as total
          from public.product_components where product_id=line.id
          group by child_product_id,child_variant_id order by min(sort_order),child_product_id,child_variant_id
        loop
          parts:=part.total;
          position_in_combo:=position_in_combo+1;
          -- Reparto en centavos para que el recibo sume el precio exacto.
          price:=trunc(line.price/parts,2)+case when position_in_combo<=mod(line.price*100,parts) then 0.01 else 0 end;
          perform public.sm_deliver(sale.id,p_user,part.child_product_id,part.child_variant_id,line.quantity,price);
        end loop;
        if position_in_combo<2 then raise exception 'PRODUCT_UNAVAILABLE'; end if;
      else
        perform public.sm_deliver(sale.id,p_user,line.id,line.variant_id,line.quantity,line.price);
      end if;
    end loop;
    if exists (select 1 from public.license_accesses where order_id=sale.id) then
      perform public.sm_checkout_alerts(sale.id);
    end if;
  end if;

  select jsonb_build_object('id',sale.id,'order_number',sale.order_number,'total',sale.total,
    'status',sale.status,'created_at',sale.created_at,'items',jsonb_agg(jsonb_build_object(
      'id',i.id,'quantity',i.quantity,'price',i.unit_price,'product_id',i.product_id,
      'product_name',i.product_name,'variant_name',i.variant_name,'product_description',p.description,
      'product_category',p.category,'licenses',coalesce((
        select jsonb_agg(jsonb_build_object('id',l.id,'license_text',l.license_text) order by l.id)
        from public.product_licenses l where l.assigned_order_id=sale.id and l.assigned_order_item_id=i.id
          and l.assigned_user_id=p_user and l.status='assigned'
      ),'[]'::jsonb)
    ) order by i.id)) into receipt
  from public.order_items i left join public.products p on p.id=i.product_id where i.order_id=sale.id;
  return jsonb_build_object('receipt',receipt,'repeated',repeated);
end
$$;

-- La reversión existente restaura las licencias de los componentes. Los pedidos
-- nuevos guardan además el combo vendido, que no figura como línea del recibo.
create or replace function public.sm_reverse_order(p_order_id uuid,p_admin_id uuid)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  result jsonb;
  cart jsonb;
begin
  result:=public.reverse_paid_order(p_order_id,p_admin_id);
  select checkout_cart into cart from public.orders where id=p_order_id;
  if cart is not null then
    update public.products p set combo_stock=p.combo_stock+c.qty
    from (select id,sum(quantity)::integer qty from jsonb_to_recordset(cart) as x(id uuid,quantity integer) group by id) c
    where p.id=c.id and p.product_type='composite' and p.combo_stock is not null
      and not exists (select 1 from public.order_items i where i.order_id=p_order_id and i.product_id=p.id);
  end if;
  return result || jsonb_build_object('productIds',(
    select jsonb_agg(id) from (
      select product_id id from public.order_items where order_id=p_order_id
      union select id from jsonb_to_recordset(cart) as x(id uuid)
    ) affected where id is not null
  ));
end
$$;

revoke execute on function public.sm_license_key(text),public.sm_checkout_alerts(uuid),
  public.sm_deliver(uuid,uuid,uuid,uuid,integer,numeric),public.sm_checkout(uuid,uuid,jsonb),
  public.sm_reverse_order(uuid,uuid) from public,anon,authenticated;
grant execute on function public.sm_license_key(text),public.sm_checkout_alerts(uuid),
  public.sm_deliver(uuid,uuid,uuid,uuid,integer,numeric),public.sm_checkout(uuid,uuid,jsonb),
  public.sm_reverse_order(uuid,uuid) to service_role;

-- Solo las tres tablas del catálogo, sin datos de pagos, clientes ni licencias.
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname='supabase_realtime' and not puballtables) then
    foreach t in array array['products','product_variants','product_components'] loop
      if not exists (select 1 from pg_publication_tables
        where pubname='supabase_realtime' and schemaname='public' and tablename=t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end
$$;
