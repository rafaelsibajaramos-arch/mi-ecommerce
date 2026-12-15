-- Canal Nequi directo. Las observaciones nunca son pagos de Bre-B.
set local lock_timeout = '4s';

create table public.nequi_config (
  id boolean primary key default true check (id),
  vigencia_minutos integer not null default 120 check (vigencia_minutos between 1 and 1440),
  destino text check (destino ~ '^3[0-9]{9}$')
);
insert into public.nequi_config default values;

create table public.nequi_dispositivos (
  id uuid primary key default gen_random_uuid(),
  etiqueta text not null check (length(etiqueta) between 1 and 48),
  codigo_hash text unique,
  vence timestamptz not null default now()+interval '10 minutes',
  clave_publica text,
  creado_por uuid not null,
  creado timestamptz not null default now(),
  vinculado timestamptz,
  revocado timestamptz,
  ultima_comunicacion timestamptz,
  ultimo_estado timestamptz,
  pendientes integer not null default 0,
  errores integer not null default 0,
  ultimo_error text,
  ventana timestamptz not null default now(),
  peticiones int not null default 0
);

create table public.nequi_firmas (
  dispositivo uuid not null references public.nequi_dispositivos,
  nonce uuid not null,
  recibido timestamptz not null default now(),
  primary key(dispositivo,nonce)
);
create index nequi_firmas_tiempo on public.nequi_firmas(recibido);

-- Separar solicitudes de Nequi de los lectores de wallet_topups y del parser de correo.
create table public.nequi_solicitudes (
  id uuid primary key default gen_random_uuid(),
  intento uuid not null,
  user_id uuid not null references public.profiles(id),
  nombres text not null check (length(nombres) between 2 and 80),
  apellidos text not null check (length(apellidos) between 2 and 80),
  monto bigint not null check (monto between 1000 and 99999999),
  creado timestamptz not null default now(),
  estado text not null default 'PENDIENTE' check (estado in ('PENDIENTE','VERIFICADO','ACREDITADO','DESCARTADO')),
  unique(user_id,intento)
);
create index nequi_solicitudes_candidatas on public.nequi_solicitudes(monto,creado) where estado='PENDIENTE';
create index nequi_solicitudes_usuario on public.nequi_solicitudes(user_id,creado desc);

create table public.nequi_notificaciones (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null unique,
  device_id uuid not null references public.nequi_dispositivos(id),
  nombre_emisor text not null check (length(nombre_emisor) between 3 and 150),
  nombre_normalizado text not null,
  nombres text,
  apellidos text,
  monto bigint not null check (monto between 1 and 9999999999),
  moneda text not null default 'COP' check(moneda='COP'),
  origen text not null default 'nequi_directo' check(origen='nequi_directo'),
  fecha_deteccion timestamptz not null,
  fecha_recepcion timestamptz not null default now(),
  estado text not null default 'PENDIENTE' check (estado in
    ('PENDIENTE','COINCIDENCIA_ENCONTRADA','REVISION_MANUAL','POSIBLE_DUPLICADO','VERIFICADO','ACREDITADO','DESCARTADO')),
  recarga_id uuid references public.nequi_solicitudes(id),
  fecha_coincidencia timestamptz,
  fecha_verificacion timestamptz,
  updated_at timestamptz not null default now(),
  check ((nombres is null)=(apellidos is null)),
  check ((estado in ('COINCIDENCIA_ENCONTRADA','VERIFICADO','ACREDITADO'))=(recarga_id is not null))
);
create unique index nequi_una_asignacion on public.nequi_notificaciones(recarga_id) where recarga_id is not null;
create index nequi_eventos_ventana on public.nequi_notificaciones(monto,fecha_deteccion);
create index nequi_eventos_recientes on public.nequi_notificaciones(fecha_recepcion desc,id);

-- Únicamente movimientos comprobados por un administrador en el banco.
create table public.nequi_verificaciones (
  evento uuid primary key references public.nequi_notificaciones(id),
  recarga_id uuid not null unique references public.nequi_solicitudes(id),
  referencia_hash text unique not null check (referencia_hash ~ '^[a-f0-9]{64}$'),
  verificado_por uuid not null,
  verificado_en timestamptz not null default now(),
  movimiento uuid unique references public.wallet_transactions(id),
  acreditado_por uuid,
  acreditado_en timestamptz
);
create table public.nequi_auditoria (
  id bigint generated always as identity primary key,
  entidad text not null, registro uuid, accion text not null,
  anterior text, nuevo text, admin_id uuid, fecha timestamptz not null default clock_timestamp()
);
create index nequi_historial on public.nequi_auditoria(entidad,registro,fecha desc);

do $$
declare t text;
begin
  foreach t in array array['nequi_config','nequi_dispositivos','nequi_firmas','nequi_solicitudes',
    'nequi_notificaciones','nequi_verificaciones','nequi_auditoria'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from public,anon,authenticated',t);
    execute format('grant select,insert,update on public.%I to service_role',t);
  end loop;
end
$$;
grant delete on public.nequi_firmas to service_role;
grant usage,select on sequence public.nequi_auditoria_id_seq to service_role;
revoke update,delete,truncate on public.nequi_auditoria from service_role;

create function public.nq_auditar() returns trigger language plpgsql set search_path='' as $$
begin
  if tg_op='INSERT' or old.estado is distinct from new.estado or old.recarga_id is distinct from new.recarga_id
      or old.nombres is distinct from new.nombres or old.apellidos is distinct from new.apellidos then
    insert into public.nequi_auditoria(entidad,registro,accion,anterior,nuevo,admin_id)
    values ('evento',new.id,case when tg_op='INSERT' then 'RECIBIDO'
      when old.nombres is distinct from new.nombres or old.apellidos is distinct from new.apellidos then 'IDENTIDAD_REVISADA'
      else 'ESTADO' end,old.estado,new.estado,nullif(current_setting('nq.admin_id',true),'')::uuid);
  end if;
  new.updated_at=clock_timestamp();
  return new;
end $$;
create trigger nq_evento before insert or update on public.nequi_notificaciones
  for each row execute function public.nq_auditar();

create function public.nq_normal(v text) returns text language sql immutable strict parallel safe set search_path='' as $$
  select trim(regexp_replace(lower(regexp_replace(normalize(v,NFD),U&'[\0300-\036f]','','g')),'[^a-z]+',' ','g'))
$$;
create function public.nq_palabras(v text) returns text[] language sql immutable strict parallel safe set search_path='' as $$
  select coalesce(array_agg(distinct t order by t),'{}'::text[])
  from unnest(string_to_array(public.nq_normal(v),' ')) t
  where length(t)>1 and t not in ('de','del','los','las','la','el','da','dos','van','von','san','santa')
$$;
-- Una palabra no puede contar a la vez como nombre y apellido.
create function public.nq_coincide(n text,a text,sn text,sa text) returns boolean language sql immutable strict set search_path='' as $$
  select exists(select 1 from unnest(public.nq_palabras(n)) x, unnest(public.nq_palabras(a)) y
    where x<>y and x=any(public.nq_palabras(sn)) and y=any(public.nq_palabras(sa))
      and not x=any(public.nq_palabras(a)) and not y=any(public.nq_palabras(n)))
$$;

-- Esta vista solo propone candidatos. La frase de Android carece de campos
-- separados. Hasta confirmar ambos campos se permite exclusivamente revisión.
create view public.nequi_candidatos with (security_invoker=true) as
  select e.id evento, r.id solicitud, e.monto, e.fecha_deteccion, e.nombres is not null as clasificado
  from public.nequi_notificaciones e
  join public.nequi_solicitudes r on r.monto=e.monto and r.estado='PENDIENTE'
  cross join public.nequi_config c
  where e.estado not in ('VERIFICADO','ACREDITADO','DESCARTADO')
    and r.creado between e.fecha_deteccion-make_interval(mins=>c.vigencia_minutos)
                     and e.fecha_deteccion+make_interval(mins=>c.vigencia_minutos)
    and case when e.nombres is null then
      public.nq_palabras(e.nombre_emisor) && public.nq_palabras(r.nombres)
      and public.nq_palabras(e.nombre_emisor) && public.nq_palabras(r.apellidos)
    else public.nq_coincide(e.nombres,e.apellidos,r.nombres,r.apellidos) end;
revoke all on public.nequi_candidatos from public,anon,authenticated;
grant select on public.nequi_candidatos to service_role;

-- El bloqueo de importe serializa ambos órdenes de llegada. Solo recalcular las
-- ventanas cercanas al cambio (las transferencias antiguas pueden llegar sin red).
create function public.nq_conciliar(p_monto bigint,p_fecha timestamptz) returns void
language plpgsql set search_path='' as $$
declare periodo interval;
begin
  perform pg_advisory_xact_lock(hashtextextended('nq:'||p_monto,0));
  select make_interval(mins=>vigencia_minutos) into periodo from public.nequi_config;
  with abiertos as materialized (
    select e.* from public.nequi_notificaciones e
    where e.monto=p_monto and e.estado not in ('VERIFICADO','ACREDITADO','DESCARTADO')
      and (p_fecha is null or e.fecha_deteccion between p_fecha-periodo*2 and p_fecha+periodo*2)
  ), pares as materialized (
    select c.*, count(*) over(partition by c.solicitud) veces
    from public.nequi_candidatos c where c.monto=p_monto
      -- Un segundo evento que disputa una solicitud puede distar dos vigencias
      -- del evento abierto. Evitar recorrer el histórico en cada nuevo envío.
      and (p_fecha is null or c.fecha_deteccion between p_fecha-periodo*4 and p_fecha+periodo*4)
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

-- Evitar mostrar un destino o aceptar nuevas operaciones antes de que un
-- equipo vinculado pruebe la conexión. La cola siempre puede enviar lo pendiente.
create function public.nq_disponible() returns boolean language sql stable set search_path='' as $$
  select exists(select 1 from public.nequi_config where destino is not null)
    and exists(select 1 from public.nequi_dispositivos where vinculado is not null and revocado is null
      and ultimo_estado >= now()-interval '24 hours')
$$;

create function public.nq_cliente(p_user uuid) returns jsonb language plpgsql stable set search_path='' as $$
declare listo boolean:=public.nq_disponible();
begin
  if not exists(select 1 from public.profiles where id=p_user and deleted_at is null) then raise exception 'FORBIDDEN'; end if;
  return jsonb_build_object(
    'settings',(select jsonb_build_object('destino',case when listo then destino end,
      'disponible',listo,'vigencia_minutos',vigencia_minutos) from public.nequi_config),
    'items',coalesce((select jsonb_agg(s order by creado desc) from (
      select id,monto,creado,estado from public.nequi_solicitudes where user_id=p_user order by creado desc limit 10
    ) s),'[]'::jsonb));
end $$;

create function public.nq_solicitar(p_user uuid,p_intento uuid,p_monto bigint,p_nombres text,p_apellidos text)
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
    or not public.nq_coincide(p_nombres,p_apellidos,p_nombres,p_apellidos) then raise exception 'INVALID'; end if;
  if (select count(*) from public.nequi_solicitudes where user_id=p_user and creado>now()-interval '10 minutes')>=10
    then raise exception 'RATE_LIMIT'; end if;
  perform pg_advisory_xact_lock(hashtextextended('nq:'||p_monto,0));
  insert into public.nequi_solicitudes(user_id,intento,monto,nombres,apellidos)
    values(p_user,p_intento,p_monto,p_nombres,p_apellidos) returning * into r;
  perform public.nq_conciliar(p_monto,r.creado);
  return r.id;
end $$;

-- La API comprueba ECDSA sobre ruta, dispositivo, fecha, nonce y cuerpo exacto.
-- Revalidar la clave y la revocación dentro del bloqueo evita carreras con el administrador.
create function public.nq_ingreso(p_device uuid,p_clave text,p_nonce uuid,p_ts bigint,p_accion text,
  p_datos jsonb,p_hash text default null) returns text language plpgsql set search_path='' as $$
declare d public.nequi_dispositivos; e public.nequi_notificaciones;
  monto_evento bigint; detectado timestamptz; emisor text; evento uuid;
begin
  select * into d from public.nequi_dispositivos where id=p_device for update;
  if not found or d.revocado is not null or p_clave is null or abs(extract(epoch from clock_timestamp())-p_ts)>300
    then return 'UNAUTHORIZED'; end if;
  if d.clave_publica is null then
    if p_accion<>'vincular' or d.vence<now() or d.codigo_hash is null or d.codigo_hash is distinct from p_hash
      then return 'UNAUTHORIZED'; end if;
    update public.nequi_dispositivos set clave_publica=p_clave,codigo_hash=null,vinculado=now() where id=p_device;
    insert into public.nequi_auditoria(entidad,registro,accion) values('dispositivo',p_device,'VINCULADO');
  elsif d.clave_publica<>p_clave then return 'UNAUTHORIZED';
  end if;
  if d.ventana<=now()-interval '1 minute' then
    update public.nequi_dispositivos set ventana=now(),peticiones=1 where id=p_device;
  elsif d.peticiones>=60 then return 'RATE_LIMIT';
  else update public.nequi_dispositivos set peticiones=peticiones+1 where id=p_device;
  end if;
  insert into public.nequi_firmas(dispositivo,nonce) values(p_device,p_nonce) on conflict do nothing;
  if not found then return 'REPLAY'; end if;
  delete from public.nequi_firmas where recibido<now()-interval '11 minutes';
  update public.nequi_dispositivos set ultima_comunicacion=now() where id=p_device;
  if p_accion='vincular' then return 'LINKED'; end if;
  if p_accion='revocar' then
    update public.nequi_dispositivos set revocado=now(),codigo_hash=null where id=p_device;
    insert into public.nequi_auditoria(entidad,registro,accion) values('dispositivo',p_device,'REVOCADO');
    return 'REVOKED';
  end if;
  if p_accion='estado' then
    update public.nequi_dispositivos set ultimo_estado=now(),pendientes=(p_datos->>'pending')::int,
      errores=(p_datos->>'errors')::int,ultimo_error=p_datos->>'last_error' where id=p_device;
    return 'ONLINE';
  end if;
  if p_accion<>'notificaciones' or p_datos->>'currency' is distinct from 'COP'
    or p_datos->>'source' is distinct from 'nequi_directo' then return 'INVALID'; end if;
  monto_evento:=(p_datos->>'amount')::bigint;
  detectado:=(p_datos->>'detected_at')::timestamptz;
  emisor:=p_datos->>'sender_name';
  evento:=(p_datos->>'event_id')::uuid;
  if detectado>now()+interval '5 minutes' or cardinality(public.nq_palabras(emisor))<2 then return 'INVALID'; end if;
  perform pg_advisory_xact_lock(hashtextextended('nq:'||monto_evento,0));
  -- Evitar disparar el trigger de auditoría al reintentar el mismo evento.
  perform pg_advisory_xact_lock(hashtextextended('nqe:'||evento,0));
  select * into e from public.nequi_notificaciones where event_id=evento;
  if found then
    if (e.device_id,e.monto,e.nombre_emisor,e.fecha_deteccion) is distinct from (p_device,monto_evento,emisor,detectado)
      then return 'CONFLICT'; end if;
    return 'STORED';
  end if;
  insert into public.nequi_notificaciones(event_id,device_id,nombre_emisor,nombre_normalizado,monto,fecha_deteccion)
    values(evento,p_device,emisor,public.nq_normal(emisor),monto_evento,detectado);
  perform public.nq_conciliar(monto_evento,detectado);
  return 'STORED';
end $$;

create function public.nq_admin(p_admin uuid,p_accion text,p_id uuid,p_datos jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare e public.nequi_notificaciones; r public.nequi_solicitudes; v public.nequi_verificaciones;
  perfil uuid; op uuid; valor bigint; nombre text; apellido text; marca text;
begin
  if not exists(select 1 from public.profiles where id=p_admin and role='admin' and deleted_at is null)
    then raise exception 'FORBIDDEN'; end if;
  perform set_config('nq.admin_id',p_admin::text,true);
  if p_accion='configurar' then
    update public.nequi_config set vigencia_minutos=(p_datos->>'minutes')::int,destino=nullif(p_datos->>'destination','') where id;
    for valor in select distinct monto from public.nequi_notificaciones
      where estado not in ('VERIFICADO','ACREDITADO','DESCARTADO') order by monto
    loop perform public.nq_conciliar(valor,null); end loop;
    insert into public.nequi_auditoria(entidad,accion,admin_id,nuevo) values('config','CONFIGURADO',p_admin,p_datos->>'minutes');
    return '{"ok":true}';
  elsif p_accion='vincular' then
    insert into public.nequi_dispositivos(id,etiqueta,codigo_hash,creado_por)
      values(p_id,p_datos->>'label',p_datos->>'hash',p_admin);
    insert into public.nequi_auditoria(entidad,registro,accion,admin_id) values('dispositivo',p_id,'ALTA',p_admin);
    return '{"ok":true}';
  elsif p_accion='revocar' then
    update public.nequi_dispositivos set revocado=now(),codigo_hash=null where id=p_id and revocado is null;
    if not found then raise exception 'CONFLICT'; end if;
    insert into public.nequi_auditoria(entidad,registro,accion,admin_id) values('dispositivo',p_id,'REVOCADO',p_admin);
    return '{"ok":true}';
  end if;

  select monto into valor from public.nequi_notificaciones where id=p_id;
  if not found then raise exception 'INVALID'; end if;
  perform pg_advisory_xact_lock(hashtextextended('nq:'||valor,0));
  select * into e from public.nequi_notificaciones where id=p_id for update;
  if p_accion='acreditar' then
    if e.estado='ACREDITADO' then return '{"ok":true,"repeated":true}'; end if;
    if e.estado<>'VERIFICADO' then raise exception 'UNVERIFIED'; end if;
    select * into v from public.nequi_verificaciones where evento=e.id and recarga_id=e.recarga_id for update;
    if not found or v.movimiento is not null then raise exception 'CONFLICT'; end if;
    select user_id into perfil from public.nequi_solicitudes where id=e.recarga_id and estado='VERIFICADO' and monto=e.monto for update;
    if not found then raise exception 'UNVERIFIED'; end if;
    -- Misma contabilidad de la billetera, sin ejecutar el flujo automático de correo.
    marca:='NEQUI-'||e.recarga_id;
    insert into public.wallet_transactions(user_id,created_by,type,amount,note,description,topup_reference)
      values(perfil,p_admin,'credit',e.monto,'Recarga Nequi verificada','Recarga Nequi verificada ('||marca||')',marca)
      returning id into op;
    update public.profiles set balance=coalesce(balance,0)+e.monto where id=perfil and deleted_at is null;
    if not found then raise exception 'INVALID'; end if;
    update public.nequi_verificaciones set movimiento=op,acreditado_por=p_admin,acreditado_en=now() where evento=e.id;
    update public.nequi_solicitudes set estado='ACREDITADO' where id=e.recarga_id;
    update public.nequi_notificaciones set estado='ACREDITADO' where id=e.id;
    return '{"ok":true}';
  end if;
  if e.estado in ('VERIFICADO','ACREDITADO','DESCARTADO') then raise exception 'CONFLICT'; end if;

  if p_accion='clasificar' then
    nombre:=p_datos->>'given'; apellido:=p_datos->>'family';
    -- La partición la confirma una persona. Debe conservar cada palabra del aviso.
    if nombre is null or apellido is null or not public.nq_coincide(nombre,apellido,nombre,apellido)
      or (select array_agg(x order by x) from unnest(string_to_array(public.nq_normal(nombre||' '||apellido),' ')) x)
        is distinct from (select array_agg(x order by x) from unnest(string_to_array(e.nombre_normalizado,' ')) x)
      then raise exception 'INVALID_PARTITION'; end if;
    update public.nequi_notificaciones set nombres=nombre,apellidos=apellido,estado='PENDIENTE',
      recarga_id=null,fecha_coincidencia=null where id=e.id;
  elsif p_accion='descartar' then
    update public.nequi_notificaciones set estado='DESCARTADO',recarga_id=null,fecha_coincidencia=null where id=e.id;
  elsif p_accion='verificar' then
    -- Nunca se sustituye la referencia del movimiento bancario por el UUID de Android.
    if (p_datos->>'confirmed') is distinct from 'true' or p_datos->>'hash' is null
      or (p_datos->>'amount')::bigint is distinct from e.monto or e.nombres is null then raise exception 'UNVERIFIED'; end if;
    select * into r from public.nequi_solicitudes where id=(p_datos->>'requestId')::uuid and estado='PENDIENTE' for update;
    if not found or not exists(select 1 from public.nequi_candidatos c where c.evento=e.id and c.solicitud=r.id and c.clasificado)
      then raise exception 'NO_MATCH'; end if;
    if exists(select 1 from public.nequi_notificaciones where recarga_id=r.id and id<>e.id) then raise exception 'CONFLICT'; end if;
    insert into public.nequi_verificaciones(evento,recarga_id,referencia_hash,verificado_por)
      values(e.id,r.id,p_datos->>'hash',p_admin);
    update public.nequi_solicitudes set estado='VERIFICADO' where id=r.id;
    update public.nequi_notificaciones set estado='VERIFICADO',recarga_id=r.id,
      fecha_coincidencia=coalesce(fecha_coincidencia,now()),fecha_verificacion=now() where id=e.id;
  else raise exception 'INVALID'; end if;
  perform public.nq_conciliar(valor,e.fecha_deteccion);
  return '{"ok":true}';
end $$;

create function public.nq_panel(p_nombre text,p_monto bigint,p_estado text,p_desde timestamptz,p_hasta timestamptz,p_page int)
returns jsonb language sql stable security invoker set search_path='' as $$
  with encontrados as materialized (
    select id,fecha_recepcion from public.nequi_notificaciones
    where (p_nombre is null or strpos(nombre_normalizado,public.nq_normal(p_nombre))>0)
      and (p_monto is null or monto=p_monto)
      and (p_estado is null or estado=p_estado)
      and (p_desde is null or fecha_deteccion>=p_desde)
      and (p_hasta is null or fecha_deteccion<p_hasta)
  ), pagina as (
    select id from encontrados order by fecha_recepcion desc,id limit 15 offset (p_page-1)*15
  ), filas as (
    select e.id,e.nombre_emisor,e.monto,e.fecha_deteccion,e.fecha_recepcion,e.estado,e.recarga_id,
      e.nombres,e.apellidos,d.etiqueta,e.fecha_verificacion,
      coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'nombres',s.nombres,'apellidos',s.apellidos,
        'fecha',s.creado,'cliente',p.email) order by s.creado desc) from public.nequi_solicitudes s
        join public.profiles p on p.id=s.user_id
        where s.id=e.recarga_id or s.id in (select solicitud from public.nequi_candidatos where evento=e.id)),'[]') candidatos
      from pagina join public.nequi_notificaciones e using(id) join public.nequi_dispositivos d on d.id=e.device_id
  )
  select jsonb_build_object('total',(select count(*) from encontrados),
    'items',coalesce((select jsonb_agg(f order by fecha_recepcion desc,id) from filas f),'[]'),
    'settings',(select to_jsonb(c) || jsonb_build_object('disponible',public.nq_disponible()) from public.nequi_config c),
    'devices',coalesce((select jsonb_agg(d) from (select id,etiqueta,vence,vinculado,revocado,ultima_comunicacion,ultimo_estado,
      pendientes,errores,ultimo_error from public.nequi_dispositivos order by revocado nulls first,creado desc limit 50)d),'[]'),
    'pending',coalesce((select jsonb_agg(s) from (select id,nombres,apellidos,monto,creado from public.nequi_solicitudes
      where estado='PENDIENTE' order by creado desc limit 15)s),'[]'))
$$;

-- Ninguna operación se invoca con una clave pública de Supabase.
do $$
declare fn regprocedure;
begin
  for fn in select oid::regprocedure from pg_proc where pronamespace='public'::regnamespace
    and proname in ('nq_auditar','nq_normal','nq_palabras','nq_coincide','nq_conciliar','nq_disponible','nq_cliente','nq_solicitar','nq_ingreso','nq_admin','nq_panel')
  loop
    execute format('revoke execute on function %s from public,anon,authenticated',fn);
    execute format('grant execute on function %s to service_role',fn);
  end loop;
end $$;
