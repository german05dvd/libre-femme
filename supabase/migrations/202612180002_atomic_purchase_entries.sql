-- LIBRE femme — Atomic purchase entry workflow (Phase 3)
begin;

alter table public.purchase_items
  add column if not exists unit_sale_price_usd numeric(14,2)
  check (unit_sale_price_usd is null or unit_sale_price_usd >= 0);

update public.purchase_items pi
set unit_sale_price_usd = pv.sale_price
from public.product_variants pv, public.purchases p
where pv.id = pi.variant_id
  and p.id = pi.purchase_id
  and p.status in ('draft', 'ordered')
  and pi.unit_sale_price_usd is null;

alter table public.purchases
  add column if not exists entry_request_id uuid,
  add column if not exists entry_request_fingerprint text;

create unique index if not exists purchases_entry_request_id_uidx
  on public.purchases(entry_request_id)
  where entry_request_id is not null;

create or replace function public.save_purchase_entry(
  p_purchase_id uuid,
  p_request_id uuid,
  p_supplier_id uuid,
  p_reference text,
  p_purchase_date date,
  p_notes text,
  p_items jsonb,
  p_expenses jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_purchase_id uuid;
  v_fingerprint text;
  item_record jsonb;
  expense_record jsonb;
  purchase_status text;
  existing_fingerprint text;
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;

  if p_items is null then
    raise exception 'Add at least one product variant to the entry';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'Purchase lines must be a JSON array';
  end if;
  if jsonb_array_length(p_items) = 0 then
    raise exception 'Add at least one product variant to the entry';
  end if;
  if jsonb_array_length(p_items) > 2000 then
    raise exception 'An entry cannot contain more than 2000 variant lines';
  end if;
  if p_expenses is null then
    raise exception 'Expenses must be a JSON array';
  end if;
  if jsonb_typeof(p_expenses) is distinct from 'array' then
    raise exception 'Expenses must be a JSON array';
  end if;
  if jsonb_array_length(p_expenses) > 200 then
    raise exception 'An entry cannot contain more than 200 expenses';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_items) as x(value)
    group by x.value->>'variant_id'
    having count(*) > 1
  ) then
    raise exception 'A variant can only appear once in an entry';
  end if;

  for item_record in select value from jsonb_array_elements(p_items)
  loop
    if coalesce(item_record->>'variant_id', '') !~* '^[0-9a-f-]{36}$'
       or coalesce(item_record->>'quantity', '') !~ '^[1-9][0-9]*$'
       or coalesce(item_record->>'unit_cost', '') !~ '^[0-9]+([.][0-9]{1,2})?$'
       or coalesce(item_record->>'unit_sale_price', '') !~ '^[0-9]+([.][0-9]{1,2})?$' then
      raise exception 'Each line requires a valid variant, positive whole quantity, unit cost and sale price in USD';
    end if;
    if not exists (
      select 1 from public.product_variants pv
      where pv.id = (item_record->>'variant_id')::uuid
        and pv.is_active = true
    ) then
      raise exception 'A selected variant does not exist or is inactive';
    end if;
  end loop;

  if p_supplier_id is not null and not exists (
    select 1 from public.suppliers s where s.id = p_supplier_id and s.is_active
  ) then
    raise exception 'Selected supplier does not exist or is inactive';
  end if;

  for expense_record in select value from jsonb_array_elements(p_expenses)
  loop
    if coalesce(expense_record->>'category', '') not in ('agency', 'freight', 'customs', 'other')
       or coalesce(expense_record->>'description', '') = ''
       or coalesce(expense_record->>'amount_usd', '') !~ '^[0-9]+([.][0-9]{1,2})?$'
       or coalesce(expense_record->>'allocation_method', '') not in ('purchase_value', 'weight', 'quantity') then
      raise exception 'Each expense requires a valid category, description, amount and allocation method';
    end if;
    if (expense_record->>'category' = 'agency' and expense_record->>'allocation_method' <> 'purchase_value')
       or (expense_record->>'category' = 'freight' and expense_record->>'allocation_method' <> 'weight') then
      raise exception 'Agency expenses must be allocated by purchase value and freight by weight';
    end if;
  end loop;

  if exists (
    select 1
    from jsonb_array_elements(p_expenses) as e(value)
    where e.value->>'allocation_method' = 'weight'
  ) and exists (
    select 1
    from jsonb_array_elements(p_items) as x(value)
    join public.product_variants pv on pv.id = (x.value->>'variant_id')::uuid
    where pv.weight_lb is null or pv.weight_lb <= 0
  ) then
    raise exception 'Weight allocation requires a positive weight for every selected variant';
  end if;

  if p_purchase_id is null then
    if p_request_id is null then
      raise exception 'A request id is required when creating a purchase entry';
    end if;

    v_fingerprint := md5(concat_ws(
      chr(31),
      coalesce(p_supplier_id::text, ''),
      coalesce(p_reference, ''),
      coalesce(p_purchase_date::text, ''),
      coalesce(p_notes, ''),
      p_items::text,
      p_expenses::text
    ));

    insert into public.purchases (
      supplier_id, reference, purchase_date, notes, currency,
      exchange_rate_to_usd, status, created_by,
      entry_request_id, entry_request_fingerprint
    ) values (
      p_supplier_id, nullif(trim(coalesce(p_reference, '')), ''),
      coalesce(p_purchase_date, current_date),
      nullif(trim(coalesce(p_notes, '')), ''),
      'USD', 1, 'draft', auth.uid(),
      p_request_id, v_fingerprint
    )
    on conflict (entry_request_id) where entry_request_id is not null
    do nothing
    returning id into v_purchase_id;

    if v_purchase_id is null then
      select p.id, p.entry_request_fingerprint
        into v_purchase_id, existing_fingerprint
      from public.purchases p
      where p.entry_request_id = p_request_id;
      if existing_fingerprint is distinct from v_fingerprint then
        raise exception 'This request id was already used with different entry data';
      end if;
      return v_purchase_id;
    end if;
  else
    select p.status into purchase_status
    from public.purchases p
    where p.id = p_purchase_id
    for update;
    if purchase_status is null then
      raise exception 'Purchase entry not found';
    end if;
    if purchase_status not in ('draft', 'ordered') then
      raise exception 'Only draft or ordered entries can be edited';
    end if;
    v_purchase_id := p_purchase_id;

    update public.purchases
    set supplier_id = p_supplier_id,
        reference = nullif(trim(coalesce(p_reference, '')), ''),
        purchase_date = coalesce(p_purchase_date, current_date),
        notes = nullif(trim(coalesce(p_notes, '')), ''),
        currency = 'USD',
        exchange_rate_to_usd = 1
    where id = v_purchase_id;

    delete from public.purchase_expenses where purchase_id = v_purchase_id;
    delete from public.purchase_items where purchase_id = v_purchase_id;
  end if;

  insert into public.purchase_items (
    purchase_id, variant_id, quantity, unit_cost, unit_sale_price_usd
  )
  select
    v_purchase_id,
    (x.value->>'variant_id')::uuid,
    (x.value->>'quantity')::integer,
    (x.value->>'unit_cost')::numeric(12,2),
    (x.value->>'unit_sale_price')::numeric(14,2)
  from jsonb_array_elements(p_items) as x(value);

  insert into public.purchase_expenses (
    purchase_id, category, description, amount_usd, allocation_method
  )
  select
    v_purchase_id,
    x.value->>'category',
    trim(x.value->>'description'),
    (x.value->>'amount_usd')::numeric(14,2),
    x.value->>'allocation_method'
  from jsonb_array_elements(p_expenses) as x(value);

  return v_purchase_id;
end;
$$;

revoke all on function public.save_purchase_entry(uuid, uuid, uuid, text, date, text, jsonb, jsonb)
  from public, anon;
grant execute on function public.save_purchase_entry(uuid, uuid, uuid, text, date, text, jsonb, jsonb)
  to authenticated;

create or replace function public.prepare_purchase_costs_before_receipt()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.status <> 'received' and new.status = 'received' then
    -- Legacy purchase screens do not collect a per-line sale price. Snapshot the
    -- current catalog price for those rows so the old workflow remains usable.
    update public.purchase_items pi
    set unit_sale_price_usd = pv.sale_price
    from public.product_variants pv
    where pi.purchase_id = new.id
      and pi.variant_id = pv.id
      and pi.unit_sale_price_usd is null;

    if exists (
      select 1 from public.purchase_items pi
      where pi.purchase_id = new.id and pi.unit_sale_price_usd is null
    ) then
      raise exception 'Every incoming variant must have a sale price snapshot';
    end if;

    update public.product_variants pv
    set sale_price = pi.unit_sale_price_usd,
        updated_at = now()
    from public.purchase_items pi
    where pi.purchase_id = new.id
      and pi.variant_id = pv.id
      and pi.unit_sale_price_usd is not null;

    perform public.allocate_purchase_expenses(new.id);
  end if;
  return new;
end;
$$;

create or replace function public.confirm_purchase_receipt(p_purchase_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_status text;
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;

  select p.status into current_status
  from public.purchases p
  where p.id = p_purchase_id
  for update;

  if current_status is null then
    raise exception 'Purchase entry not found';
  end if;
  if current_status = 'received' then
    return;
  end if;
  if current_status = 'cancelled' then
    raise exception 'Cancelled entries cannot be received';
  end if;
  if current_status not in ('draft', 'ordered') then
    raise exception 'Invalid purchase status';
  end if;
  if not exists (
    select 1 from public.purchase_items pi where pi.purchase_id = p_purchase_id
  ) then
    raise exception 'Add at least one variant before confirming receipt';
  end if;
  if exists (
    select 1 from public.purchase_items pi
    where pi.purchase_id = p_purchase_id and pi.unit_sale_price_usd is null
  ) then
    raise exception 'Every incoming variant must have a sale price snapshot';
  end if;

  if current_status = 'draft' then
    update public.purchases set status = 'ordered' where id = p_purchase_id;
  end if;
  update public.purchases set status = 'received' where id = p_purchase_id;
end;
$$;

revoke all on function public.confirm_purchase_receipt(uuid) from public, anon;
grant execute on function public.confirm_purchase_receipt(uuid) to authenticated;

commit;
