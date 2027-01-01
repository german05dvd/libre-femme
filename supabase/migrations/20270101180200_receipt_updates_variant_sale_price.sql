begin;

-- A receipt's reviewed sale price and weight become the current variant values
-- in the same transaction as the stock receipt. This is essential for newly
-- imported draft variants whose sale price starts at zero and weight is unknown.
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
    if coalesce(item_record->>'unit_sale_price', '') !~ '^[0-9]+([.][0-9]{1,2})?$'
       or (item_record->>'unit_sale_price')::numeric <= 0 then
      raise exception 'Every incoming variant requires a positive sale price in USD';
    end if;
    update public.product_variants
    set weight_lb = (item_record->>'weight_lb')::numeric,
        sale_price = (item_record->>'unit_sale_price')::numeric,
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

commit;
