-- LIBRE femme ERP workflow foundation.
-- Adds atomic receiving/sales actions, append-only duty batches, and safe SKU replacement.
begin;

-- Sale idempotency: one confirmed sale per request key, even after client/network retries.
alter table public.orders
  add column if not exists sale_request_id uuid,
  add column if not exists sale_request_fingerprint text;

create unique index if not exists orders_sale_request_id_uidx
  on public.orders (sale_request_id)
  where sale_request_id is not null;

-- Preserve the unit weight as of each receipt. Later edits to the live variant
-- must not rewrite the landed-cost basis of a historical purchase.
alter table public.purchase_items
  add column if not exists weight_lb_snapshot numeric(12,4);

-- Import duties may arrive in several batches after merchandise has been received.
-- Each batch is retained as an immutable financial event with a weight/date/amount.
create table if not exists public.purchase_duty_batches (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  purchase_id uuid not null references public.purchases(id) on delete restrict,
  received_on date not null,
  amount_usd numeric(14,2) not null check (amount_usd > 0),
  weight_lb numeric(14,4) not null check (weight_lb > 0),
  request_fingerprint text not null,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists purchase_duty_batches_purchase_date_idx
  on public.purchase_duty_batches (purchase_id, received_on desc, created_at desc);

create table if not exists public.purchase_duty_batch_allocations (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.purchase_duty_batches(id) on delete restrict,
  purchase_item_id uuid not null references public.purchase_items(id) on delete restrict,
  allocated_amount_usd numeric(14,2) not null check (allocated_amount_usd >= 0),
  created_at timestamptz not null default now(),
  unique (batch_id, purchase_item_id)
);

create index if not exists purchase_duty_allocations_purchase_item_idx
  on public.purchase_duty_batch_allocations (purchase_item_id);

alter table public.purchase_duty_batches enable row level security;
alter table public.purchase_duty_batch_allocations enable row level security;

drop policy if exists purchase_duty_batches_admin_select on public.purchase_duty_batches;
create policy purchase_duty_batches_admin_select
  on public.purchase_duty_batches
  for select to authenticated
  using ((select public.is_admin()));

drop policy if exists purchase_duty_allocations_admin_select on public.purchase_duty_batch_allocations;
create policy purchase_duty_allocations_admin_select
  on public.purchase_duty_batch_allocations
  for select to authenticated
  using ((select public.is_admin()));

revoke all on public.purchase_duty_batches from anon, authenticated;
revoke all on public.purchase_duty_batch_allocations from anon, authenticated;
grant select on public.purchase_duty_batches to authenticated;
grant select on public.purchase_duty_batch_allocations to authenticated;

-- Received purchase lines are otherwise immutable. This narrow exception is only
-- activated inside record_purchase_duty_batch() and only allows landed-cost totals.
create or replace function public.guard_purchase_item_write()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  parent_purchase_id uuid;
  parent_status text;
begin
  if tg_op = 'UPDATE' and new.purchase_id is distinct from old.purchase_id then
    raise exception 'A purchase item cannot be moved to another purchase';
  end if;

  if tg_op = 'DELETE' then
    parent_purchase_id := old.purchase_id;
  else
    parent_purchase_id := new.purchase_id;
  end if;

  select p.status into parent_status
  from public.purchases p
  where p.id = parent_purchase_id
  for update;

  if parent_status is null then
    raise exception 'Purchase not found for purchase item';
  end if;

  if parent_status = 'received' and tg_op = 'UPDATE' then
    raise notice 'ERP GUARD DIAGNOSTIC: setting=%, id=%, purchase=%, variant=%, quantity=%, unit_cost=%, line_total=%, created_at=%, sale_price=%, weight_snapshot=%, allocated_non_decreasing=%',
      current_setting('app.allow_received_purchase_cost_update', true),
      new.id = old.id,
      new.purchase_id = old.purchase_id,
      new.variant_id = old.variant_id,
      new.quantity = old.quantity,
      new.unit_cost = old.unit_cost,
      new.line_total = old.line_total,
      new.created_at = old.created_at,
      new.unit_sale_price_usd is not distinct from old.unit_sale_price_usd,
      new.weight_lb_snapshot is not distinct from old.weight_lb_snapshot,
      new.allocated_cost_usd >= old.allocated_cost_usd;
  end if;

  if parent_status = 'received'
     and tg_op = 'UPDATE'
     and current_setting('app.allow_received_purchase_cost_update', true) = 'on'
     and new.id = old.id
     and new.purchase_id = old.purchase_id
     and new.variant_id = old.variant_id
     and new.quantity = old.quantity
     and new.unit_cost = old.unit_cost
     and new.line_total = old.line_total
     and new.created_at = old.created_at
     and new.unit_sale_price_usd is not distinct from old.unit_sale_price_usd
     and new.weight_lb_snapshot is not distinct from old.weight_lb_snapshot
     and new.allocated_cost_usd >= old.allocated_cost_usd then
    return new;
  end if;

  if parent_status not in ('draft', 'ordered') then
    raise exception 'Items can only be changed while purchase is draft or ordered';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

-- Product creation stays in Receiving. The sequence/trigger remains the sole SKU owner.
create or replace function public.add_inventory_variant(
  p_product_id uuid,
  p_color text,
  p_color_hex text,
  p_size text,
  p_sale_price numeric,
  p_weight_lb numeric
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_variant_id uuid;
  normalized_color text := nullif(trim(coalesce(p_color, '')), '');
  normalized_size text := nullif(trim(coalesce(p_size, '')), '');
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if p_sale_price is null or p_sale_price < 0 then
    raise exception 'A non-negative sale price is required';
  end if;
  if p_weight_lb is null or p_weight_lb <= 0 then
    raise exception 'A positive unit weight in pounds is required';
  end if;
  if not exists (select 1 from public.products where id = p_product_id and status <> 'archived') then
    raise exception 'Product not found or archived';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_product_id::text, 0));
  if exists (
    select 1 from public.product_variants pv
    where pv.product_id = p_product_id
      and lower(coalesce(pv.color, '')) = lower(coalesce(normalized_color, ''))
      and lower(coalesce(pv.size, '')) = lower(coalesce(normalized_size, ''))
  ) then
    raise exception 'This color and size combination already exists';
  end if;

  insert into public.product_variants (
    product_id, sku, color, color_hex, size, sale_price, weight_lb, is_active
  ) values (
    p_product_id, '', normalized_color,
    case when normalized_color is null then null else nullif(trim(coalesce(p_color_hex, '')), '') end,
    normalized_size, p_sale_price, p_weight_lb, true
  ) returning id into new_variant_id;

  return new_variant_id;
end;
$$;

revoke all on function public.add_inventory_variant(uuid,text,text,text,numeric,numeric) from public, anon;
grant execute on function public.add_inventory_variant(uuid,text,text,text,numeric,numeric) to authenticated;

-- When color/size changes, a new SKU is created. Historical rows and stock retain
-- their original variant; the old variant is retired only if it has no stock left.
create or replace function public.revise_inventory_variant(
  p_variant_id uuid,
  p_color text,
  p_color_hex text,
  p_size text,
  p_sale_price numeric,
  p_weight_lb numeric
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  old_variant public.product_variants%rowtype;
  normalized_color text := nullif(trim(coalesce(p_color, '')), '');
  normalized_size text := nullif(trim(coalesce(p_size, '')), '');
  next_variant_id uuid;
  available_units integer := 0;
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if p_sale_price is null or p_sale_price < 0 then
    raise exception 'A non-negative sale price is required';
  end if;
  if p_weight_lb is null or p_weight_lb <= 0 then
    raise exception 'A positive unit weight in pounds is required';
  end if;

  select * into old_variant
  from public.product_variants
  where id = p_variant_id
  for update;
  if not found then
    raise exception 'Variant not found';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(old_variant.product_id::text, 0));

  if lower(coalesce(old_variant.color, '')) = lower(coalesce(normalized_color, ''))
     and lower(coalesce(old_variant.size, '')) = lower(coalesce(normalized_size, '')) then
    update public.product_variants
    set color = normalized_color,
        color_hex = case when normalized_color is null then null else nullif(trim(coalesce(p_color_hex, '')), '') end,
        size = normalized_size,
        sale_price = p_sale_price,
        weight_lb = p_weight_lb,
        updated_at = now()
    where id = p_variant_id;
    return p_variant_id;
  end if;

  next_variant_id := public.add_inventory_variant(
    old_variant.product_id, normalized_color, p_color_hex, normalized_size, p_sale_price, p_weight_lb
  );

  select coalesce(quantity_on_hand, 0) into available_units
  from public.inventory_stock
  where variant_id = p_variant_id;

  if coalesce(available_units, 0) <= 0 then
    update public.product_variants
    set is_active = false, updated_at = now()
    where id = p_variant_id;
  end if;

  return next_variant_id;
end;
$$;

revoke all on function public.revise_inventory_variant(uuid,text,text,text,numeric,numeric) from public, anon;
grant execute on function public.revise_inventory_variant(uuid,text,text,text,numeric,numeric) to authenticated;

-- Create, receive and post a purchase in one transaction. This removes the
-- confusing "draft then confirm" split from the operator's workflow.
create or replace function public.register_purchase_receipt(
  p_request_id uuid,
  p_purchase_date date,
  p_notes text,
  p_items jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  item_record jsonb;
  v_purchase_id uuid;
  purchase_status text;
  existing_fingerprint text;
  request_fingerprint text;
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if p_request_id is null then
    raise exception 'A request id is required';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array'
     or jsonb_array_length(p_items) = 0 then
    raise exception 'Add at least one product variant to the entry';
  end if;

  request_fingerprint := md5(concat_ws(
    chr(31), '', '', coalesce(p_purchase_date, current_date)::text,
    coalesce(p_notes, ''), p_items::text, '[]'
  ));
  select p.id, p.status, p.entry_request_fingerprint
  into v_purchase_id, purchase_status, existing_fingerprint
  from public.purchases p
  where p.entry_request_id = p_request_id
  for update;
  if v_purchase_id is not null then
    if existing_fingerprint is distinct from request_fingerprint then
      raise exception 'This request id was already used with different entry data';
    end if;
    if purchase_status = 'received' then
      return v_purchase_id;
    end if;
    if purchase_status = 'cancelled' then
      raise exception 'Cancelled entries cannot be received';
    end if;
  end if;

  for item_record in select value from jsonb_array_elements(p_items)
  loop
    if coalesce(item_record->>'weight_lb', '') !~ '^[0-9]+([.][0-9]{1,4})?$'
       or (item_record->>'weight_lb')::numeric <= 0 then
      raise exception 'Every incoming variant requires a positive unit weight in pounds';
    end if;
    update public.product_variants
    set weight_lb = (item_record->>'weight_lb')::numeric,
        updated_at = now()
    where id = (item_record->>'variant_id')::uuid
      and is_active = true;
    if not found then
      raise exception 'A selected variant does not exist or is inactive';
    end if;
  end loop;

  v_purchase_id := public.save_purchase_entry(
    null, p_request_id, null, null, coalesce(p_purchase_date, current_date),
    p_notes, p_items, '[]'::jsonb
  );
  update public.purchase_items pi
  set weight_lb_snapshot = (x.value->>'weight_lb')::numeric
  from jsonb_array_elements(p_items) as x(value)
  where pi.purchase_id = v_purchase_id
    and pi.variant_id = (x.value->>'variant_id')::uuid;

  perform public.confirm_purchase_receipt(v_purchase_id);
  return v_purchase_id;
end;
$$;

revoke all on function public.register_purchase_receipt(uuid,date,text,jsonb) from public, anon;
grant execute on function public.register_purchase_receipt(uuid,date,text,jsonb) to authenticated;

-- Add a dated duty/tax batch after receipt. The declared shipment weight is stored
-- for audit; cost is apportioned by the actual weighted units in the purchase.
create or replace function public.record_purchase_duty_batch(
  p_request_id uuid,
  p_purchase_id uuid,
  p_received_on date,
  p_amount_usd numeric,
  p_weight_lb numeric
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  purchase_status text;
  batch_id uuid;
  request_fingerprint text;
  existing_fingerprint text;
  total_weight numeric;
  allocated_so_far numeric(14,2) := 0;
  allocation_amount numeric(14,2);
  item_row record;
  last_item_id uuid;
  layer_row record;
  unit_delta numeric;
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if p_request_id is null or p_purchase_id is null or p_received_on is null
     or p_amount_usd is null or p_amount_usd <= 0
     or p_weight_lb is null or p_weight_lb <= 0 then
    raise exception 'A purchase, date, positive tax amount and positive weight in pounds are required';
  end if;

  request_fingerprint := md5(concat_ws(chr(31), p_purchase_id::text, p_received_on::text, p_amount_usd::text, p_weight_lb::text));
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));

  select b.id, b.request_fingerprint
  into batch_id, existing_fingerprint
  from public.purchase_duty_batches b
  where b.request_id = p_request_id;

  if batch_id is not null then
    if existing_fingerprint is distinct from request_fingerprint then
      raise exception 'This duty request id was already used with different data';
    end if;
    return batch_id;
  end if;

  select p.status into purchase_status
  from public.purchases p
  where p.id = p_purchase_id
  for update;
  if purchase_status is distinct from 'received' then
    raise exception 'Import duties can only be added to a received purchase';
  end if;

  if not exists (select 1 from public.purchase_items pi where pi.purchase_id = p_purchase_id) then
    raise exception 'The purchase has no received items';
  end if;

  if exists (
    select 1
    from public.purchase_items pi
    where pi.purchase_id = p_purchase_id
      and (pi.weight_lb_snapshot is null or pi.weight_lb_snapshot <= 0)
  ) then
    raise exception 'Complete the unit weight in pounds for every variant before allocating import duties';
  end if;

  select sum(pi.quantity * pi.weight_lb_snapshot)
  into total_weight
  from public.purchase_items pi
  where pi.purchase_id = p_purchase_id;

  if total_weight is null or total_weight <= 0 then
    raise exception 'The received purchase has no valid total item weight';
  end if;

  insert into public.purchase_duty_batches (
    request_id, purchase_id, received_on, amount_usd, weight_lb, request_fingerprint, created_by
  ) values (
    p_request_id, p_purchase_id, p_received_on, round(p_amount_usd, 2), p_weight_lb, request_fingerprint, auth.uid()
  ) returning id into batch_id;

  select pi.id into last_item_id
  from public.purchase_items pi
  where pi.purchase_id = p_purchase_id
  order by pi.id desc
  limit 1;

  perform set_config('app.allow_received_purchase_cost_update', 'on', true);

  for item_row in
    select pi.id, pi.variant_id, pi.quantity,
           (pi.quantity * pi.weight_lb_snapshot)::numeric as allocation_weight
    from public.purchase_items pi
    where pi.purchase_id = p_purchase_id
    order by pi.id
  loop
    if item_row.id = last_item_id then
      allocation_amount := round(p_amount_usd, 2) - allocated_so_far;
    else
      allocation_amount := round(round(p_amount_usd, 2) * item_row.allocation_weight / total_weight, 2);
      allocated_so_far := allocated_so_far + allocation_amount;
    end if;

    insert into public.purchase_duty_batch_allocations(batch_id, purchase_item_id, allocated_amount_usd)
    values (batch_id, item_row.id, allocation_amount);

    update public.purchase_items
    set allocated_cost_usd = allocated_cost_usd + allocation_amount
    where id = item_row.id;

    unit_delta := allocation_amount / item_row.quantity;
    for layer_row in
      select l.id
      from public.inventory_cost_layers l
      join public.inventory_movements im on im.id = l.source_movement_id
      where im.source_purchase_item_id = item_row.id
      for update of l
    loop
      update public.inventory_cost_layers
      set unit_cost_usd = unit_cost_usd + unit_delta
      where id = layer_row.id;

      update public.inventory_cost_allocations
      set unit_cost_usd = unit_cost_usd + unit_delta
      where cost_layer_id = layer_row.id;
    end loop;

    if not exists (
      select 1
      from public.inventory_cost_layers l
      join public.inventory_movements im on im.id = l.source_movement_id
      where im.source_purchase_item_id = item_row.id
    ) then
      raise exception 'FIFO layer missing for purchase item %', item_row.id;
    end if;
  end loop;

  perform set_config('app.allow_received_purchase_cost_update', 'off', true);

  update public.inventory_stock s
  set average_cost_usd = coalesce((
        select round(
          sum(l.quantity_remaining * l.unit_cost_usd) / nullif(sum(l.quantity_remaining), 0),
          4
        )
        from public.inventory_cost_layers l
        where l.variant_id = s.variant_id and l.quantity_remaining > 0
      ), 0),
      updated_at = now()
  where s.variant_id in (
    select distinct pi.variant_id
    from public.purchase_items pi
    where pi.purchase_id = p_purchase_id
  );

  return batch_id;
end;
$$;

revoke all on function public.record_purchase_duty_batch(uuid,uuid,date,numeric,numeric) from public, anon;
grant execute on function public.record_purchase_duty_batch(uuid,uuid,date,numeric,numeric) to authenticated;

-- Atomic shop-like sale: snapshot the current catalog, confirm it, and deduct stock
-- in the same transaction. A retry with the same request key cannot double-sell.
create or replace function public.register_sale(
  p_request_id uuid,
  p_sold_at timestamptz,
  p_notes text,
  p_items jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order_id uuid;
  v_fingerprint text;
  existing_fingerprint text;
  order_status text;
  item_record jsonb;
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if p_request_id is null then
    raise exception 'A request id is required';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array'
     or jsonb_array_length(p_items) = 0 then
    raise exception 'Add at least one product variant to the sale';
  end if;
  if jsonb_array_length(p_items) > 1000 then
    raise exception 'A sale cannot contain more than 1000 variant lines';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_items) as x(value)
    group by x.value->>'variant_id'
    having count(*) > 1
  ) then
    raise exception 'A variant can only appear once in a sale';
  end if;

  v_fingerprint := md5(concat_ws(chr(31), coalesce(p_sold_at::text,''), coalesce(p_notes,''), p_items::text));

  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));

  select o.id, o.sale_request_fingerprint, o.status
  into v_order_id, existing_fingerprint, order_status
  from public.orders o
  where o.sale_request_id = p_request_id
  for update;

  if v_order_id is not null then
    if existing_fingerprint is distinct from v_fingerprint then
      raise exception 'This sale request id was already used with different data';
    end if;
    if order_status = 'pending' then
      perform public.confirm_order(v_order_id);
    elsif order_status <> 'confirmed' then
      raise exception 'The previous sale request is not in a confirmable state';
    end if;
    return v_order_id;
  end if;

  for item_record in select value from jsonb_array_elements(p_items)
  loop
    if coalesce(item_record->>'variant_id','') !~* '^[0-9a-f-]{36}$'
       or coalesce(item_record->>'quantity','') !~ '^[1-9][0-9]*$' then
      raise exception 'Each sale line requires a valid variant and positive whole quantity';
    end if;
    if not exists (
      select 1
      from public.product_variants pv
      join public.products p on p.id = pv.product_id
      left join public.inventory_stock s on s.variant_id = pv.id
      where pv.id = (item_record->>'variant_id')::uuid
        and pv.is_active = true
        and p.status = 'published'
        and coalesce(s.quantity_on_hand,0) >= (item_record->>'quantity')::integer
    ) then
      raise exception 'A selected variant is hidden, inactive or has insufficient stock';
    end if;
  end loop;

  insert into public.orders (
    status, source, notes, created_by, created_at, sale_request_id, sale_request_fingerprint
  ) values (
    'draft', 'manual', nullif(trim(coalesce(p_notes,'')), ''), auth.uid(),
    coalesce(p_sold_at, now()), p_request_id, v_fingerprint
  ) returning id into v_order_id;

  insert into public.order_items (
    order_id, variant_id, sku_snapshot, product_name_snapshot, size_snapshot, color_snapshot,
    quantity, unit_sale_price_usd
  )
  select
    v_order_id, pv.id, pv.sku, p.name, pv.size, pv.color,
    (x.value->>'quantity')::integer, pv.sale_price
  from jsonb_array_elements(p_items) as x(value)
  join public.product_variants pv on pv.id = (x.value->>'variant_id')::uuid
  join public.products p on p.id = pv.product_id
  order by pv.id;

  update public.orders set status='pending', updated_at=now() where id=v_order_id;
  perform public.confirm_order(v_order_id);

  return v_order_id;
end;
$$;

revoke all on function public.register_sale(uuid,timestamptz,text,jsonb) from public, anon;
grant execute on function public.register_sale(uuid,timestamptz,text,jsonb) to authenticated;

commit;
