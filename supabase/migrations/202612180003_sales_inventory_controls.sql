-- LIBRE femme — sales corrections and controlled inventory operations (Phase 4)
-- Review/CI only. Do not apply to remote Supabase without explicit approval.
begin;

create table public.inventory_returns (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete restrict,
  request_id uuid unique,
  request_payload jsonb,
  notes text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create table public.inventory_return_items (
  id uuid primary key default gen_random_uuid(),
  return_id uuid not null references public.inventory_returns(id) on delete restrict,
  order_item_id uuid not null references public.order_items(id) on delete restrict,
  variant_id uuid not null references public.product_variants(id) on delete restrict,
  quantity integer not null check (quantity > 0),
  unit_cost_usd numeric(14,4) not null check (unit_cost_usd >= 0),
  movement_id uuid not null unique references public.inventory_movements(id) on delete restrict,
  created_at timestamptz not null default now()
);

create index inventory_returns_order_idx on public.inventory_returns(order_id, created_at desc);
create index inventory_return_items_order_item_idx on public.inventory_return_items(order_item_id);

create table public.inventory_adjustments (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  variant_id uuid not null references public.product_variants(id) on delete restrict,
  direction text not null check (direction in ('in', 'out')),
  quantity integer not null check (quantity > 0),
  unit_cost_usd numeric(14,4) not null check (unit_cost_usd >= 0),
  note text not null,
  movement_id uuid unique references public.inventory_movements(id) on delete restrict,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create or replace function public.create_inventory_return(
  p_request_id uuid,
  p_order_id uuid,
  p_items jsonb,
  p_notes text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_return_id uuid;
  v_order_status text;
  v_item jsonb;
  v_order_item public.order_items%rowtype;
  v_returned integer;
  v_quantity integer;
  v_cost numeric(14,4);
  v_movement_id uuid;
  v_existing_payload jsonb;
  v_request_payload jsonb;
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if p_request_id is null then
    raise exception 'A return request id is required';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'At least one returned order line is required';
  end if;
  if jsonb_array_length(p_items) > 500 then
    raise exception 'A return cannot contain more than 500 lines';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_items) x
    group by x.value->>'order_item_id' having count(*) > 1
  ) then
    raise exception 'An order line can only appear once per return';
  end if;

  v_request_payload := jsonb_build_object(
    'order_id', p_order_id,
    'items', p_items,
    'notes', nullif(trim(coalesce(p_notes, '')), '')
  );
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  select r.id, r.request_payload into v_return_id, v_existing_payload
  from public.inventory_returns r where r.request_id = p_request_id;
  if found then
    if v_existing_payload is distinct from v_request_payload then
      raise exception 'This return request id was already used with different data';
    end if;
    return v_return_id;
  end if;

  select o.status into v_order_status
  from public.orders o where o.id = p_order_id for update;
  if v_order_status is distinct from 'confirmed' then
    raise exception 'Only confirmed orders can be returned';
  end if;

  insert into public.inventory_returns(order_id, request_id, request_payload, notes, created_by)
  values (p_order_id, p_request_id, v_request_payload, nullif(trim(coalesce(p_notes, '')), ''), (select auth.uid()))
  returning id into v_return_id;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    if coalesce(v_item->>'order_item_id', '') !~* '^[0-9a-f-]{36}$'
       or coalesce(v_item->>'quantity', '') !~ '^[1-9][0-9]*$' then
      raise exception 'Each return line requires a valid order item and positive whole quantity';
    end if;

    select oi.* into v_order_item
    from public.order_items oi
    where oi.id = (v_item->>'order_item_id')::uuid
      and oi.order_id = p_order_id
    for update;
    if not found then
      raise exception 'A return line does not belong to this confirmed order';
    end if;

    v_quantity := (v_item->>'quantity')::integer;
    select coalesce(sum(ri.quantity), 0)::integer into v_returned
    from public.inventory_return_items ri
    where ri.order_item_id = v_order_item.id;
    if v_returned + v_quantity > v_order_item.quantity then
      raise exception 'Return quantity exceeds the unreturned quantity for SKU %', v_order_item.sku_snapshot;
    end if;

    select case
      when count(a.id) > 0 then sum(a.quantity * a.unit_cost_usd) / nullif(sum(a.quantity), 0)
      else v_order_item.unit_cost_usd
    end::numeric(14,4)
    into v_cost
    from public.inventory_movements im
    left join public.inventory_cost_allocations a on a.sale_movement_id = im.id
    where im.source_order_item_id = v_order_item.id
      and im.movement_type = 'sale';

    if v_cost is null then
      raise exception 'Historical FIFO cost is missing for SKU %; return was not recorded', v_order_item.sku_snapshot;
    end if;

    insert into public.inventory_movements(
      variant_id, movement_type, quantity_delta, unit_cost_usd,
      created_by, note
    ) values (
      v_order_item.variant_id, 'adjustment_in', v_quantity, greatest(v_cost, 0),
      (select auth.uid()), 'Return for order ' || p_order_id::text || ', SKU ' || v_order_item.sku_snapshot
    ) returning id into v_movement_id;

    insert into public.inventory_return_items(
      return_id, order_item_id, variant_id, quantity, unit_cost_usd, movement_id
    ) values (
      v_return_id, v_order_item.id, v_order_item.variant_id, v_quantity,
      greatest(coalesce(v_cost, 0), 0), v_movement_id
    );
  end loop;

  return v_return_id;
end;
$$;

create or replace function public.record_inventory_adjustment(
  p_request_id uuid,
  p_variant_id uuid,
  p_direction text,
  p_quantity integer,
  p_unit_cost_usd numeric,
  p_note text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_existing public.inventory_adjustments%rowtype;
  v_adjustment_id uuid;
  v_movement_id uuid;
  v_cost numeric(14,4);
  v_delta integer;
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if p_request_id is null or p_variant_id is null
     or p_direction is null or p_direction not in ('in', 'out')
     or p_quantity is null or p_quantity <= 0
     or p_unit_cost_usd is null or p_unit_cost_usd < 0
     or nullif(trim(coalesce(p_note, '')), '') is null then
    raise exception 'A valid request id, variant, direction, quantity, cost and note are required';
  end if;

  select * into v_existing from public.inventory_adjustments
  where request_id = p_request_id;
  if found then
    if v_existing.variant_id <> p_variant_id
       or v_existing.direction <> p_direction
       or v_existing.quantity <> p_quantity
       or v_existing.unit_cost_usd <> p_unit_cost_usd
       or v_existing.note <> trim(p_note) then
      raise exception 'This adjustment request id was already used with different data';
    end if;
    return v_existing.id;
  end if;

  if not exists (select 1 from public.product_variants v where v.id = p_variant_id and v.is_active) then
    raise exception 'Variant not found or inactive';
  end if;

  select s.average_cost_usd into v_cost
  from public.inventory_stock s where s.variant_id = p_variant_id for update;
  if v_cost is null then
    raise exception 'Inventory balance not found for variant';
  end if;
  if p_direction = 'out' and p_unit_cost_usd <> v_cost then
    raise exception 'Outbound adjustment cost must match the current average inventory cost';
  end if;

  v_delta := case when p_direction = 'in' then p_quantity else -p_quantity end;
  insert into public.inventory_adjustments(
    request_id, variant_id, direction, quantity, unit_cost_usd, note, created_by
  ) values (
    p_request_id, p_variant_id, p_direction, p_quantity,
    case when p_direction = 'in' then p_unit_cost_usd else v_cost end,
    trim(p_note), (select auth.uid())
  ) returning id into v_adjustment_id;

  insert into public.inventory_movements(
    variant_id, movement_type, quantity_delta, unit_cost_usd, created_by, note
  ) values (
    p_variant_id,
    case when p_direction = 'in' then 'adjustment_in' else 'adjustment_out' end,
    v_delta,
    case when p_direction = 'in' then p_unit_cost_usd else v_cost end,
    (select auth.uid()), 'Inventory adjustment: ' || trim(p_note)
  ) returning id into v_movement_id;

  update public.inventory_adjustments set movement_id = v_movement_id
  where id = v_adjustment_id;
  return v_adjustment_id;
end;
$$;

revoke all on function public.create_inventory_return(uuid, uuid, jsonb, text) from public, anon;
grant execute on function public.create_inventory_return(uuid, uuid, jsonb, text) to authenticated;
revoke all on function public.record_inventory_adjustment(uuid, uuid, text, integer, numeric, text) from public, anon;
grant execute on function public.record_inventory_adjustment(uuid, uuid, text, integer, numeric, text) to authenticated;

alter table public.inventory_returns enable row level security;
alter table public.inventory_return_items enable row level security;
alter table public.inventory_adjustments enable row level security;

create policy inventory_returns_admin_read on public.inventory_returns
  for select to authenticated using ((select public.is_admin()));
create policy inventory_return_items_admin_read on public.inventory_return_items
  for select to authenticated using ((select public.is_admin()));
create policy inventory_adjustments_admin_read on public.inventory_adjustments
  for select to authenticated using ((select public.is_admin()));

revoke all on public.inventory_returns, public.inventory_return_items, public.inventory_adjustments
  from public, anon, authenticated;
grant select on public.inventory_returns, public.inventory_return_items, public.inventory_adjustments
  to authenticated;

commit;
