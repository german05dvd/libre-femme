create or replace function public.register_purchase_receipt_with_drafts(
  p_request_id uuid,
  p_purchase_date date,
  p_notes text,
  p_items jsonb
)
returns uuid
language plpgsql
security invoker
set search_path to ''
as $function$
declare
  item_record jsonb;
  resolved_items jsonb := '[]'::jsonb;
  product_map jsonb := '{}'::jsonb;
  draft_key text;
  v_product_id uuid;
  v_variant_id uuid;
  product_name text;
  product_category text;
  product_slug text;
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
     or jsonb_array_length(p_items) = 0
     or jsonb_array_length(p_items) > 2000 then
    raise exception 'The entry must contain between 1 and 2000 lines';
  end if;

  request_fingerprint := md5(concat_ws(chr(31), coalesce(p_purchase_date, current_date)::text, coalesce(p_notes, ''), p_items::text));

  select p.id, p.status, p.entry_request_fingerprint
    into v_purchase_id, purchase_status, existing_fingerprint
  from public.purchases p
  where p.entry_request_id = p_request_id
  for update;

  if v_purchase_id is not null then
    if existing_fingerprint is distinct from request_fingerprint then
      raise exception 'This request id was already used with different entry data';
    end if;
    if purchase_status = 'received' then return v_purchase_id; end if;
    if purchase_status = 'cancelled' then raise exception 'Cancelled entries cannot be received'; end if;
    raise exception 'This entry request already exists and is not completed';
  end if;

  if exists (
    select 1 from jsonb_array_elements(p_items) as x(value)
    where nullif(trim(coalesce(x.value->>'draft_product_key', '')), '') is not null
    group by x.value->>'draft_product_key',
      lower(coalesce(nullif(trim(x.value->>'draft_color'), ''), '')),
      lower(coalesce(nullif(trim(x.value->>'draft_size'), ''), ''))
    having count(*) > 1
  ) then
    raise exception 'The Excel contains duplicate color and size combinations for the same product. Combine duplicate lines before registering';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_items) as x(value)
    where nullif(trim(coalesce(x.value->>'draft_product_key', '')), '') is not null
    group by x.value->>'draft_product_key'
    having count(distinct coalesce(nullif(trim(x.value->>'draft_product_name'), ''), '')) > 1
       or count(distinct coalesce(nullif(trim(x.value->>'draft_product_category'), ''), '')) > 1
       or count(distinct coalesce(nullif(trim(x.value->>'draft_existing_product_id'), ''), '')) > 1
  ) then
    raise exception 'All variants of the same new product must share one product name and category';
  end if;

  for item_record in select value from jsonb_array_elements(p_items)
  loop
    if coalesce(item_record->>'quantity', '') !~ '^[1-9][0-9]*$'
       or coalesce(item_record->>'unit_cost', '') !~ '^[0-9]+([.][0-9]{1,2})?$'
       or coalesce(item_record->>'unit_sale_price', '') !~ '^[0-9]+([.][0-9]{1,2})?$'
       or coalesce(item_record->>'weight_lb', '') !~ '^[0-9]+([.][0-9]{1,4})?$'
       or (item_record->>'unit_sale_price')::numeric <= 0
       or (item_record->>'weight_lb')::numeric <= 0 then
      raise exception 'Every line requires a positive quantity, sale price and weight, plus a valid purchase cost';
    end if;

    draft_key := nullif(trim(coalesce(item_record->>'draft_product_key', '')), '');
    if draft_key is not null and (item_record->>'unit_cost')::numeric <= 0 then
      raise exception 'New products require a positive landed unit cost. Review the source currency and cost before registering';
    end if;
    if draft_key is not null then
      product_name := nullif(trim(coalesce(item_record->>'draft_product_name', '')), '');
      product_category := nullif(trim(coalesce(item_record->>'draft_product_category', '')), '');
      if product_name is null then raise exception 'Every new product requires a name'; end if;

      if product_map ? draft_key then
        v_product_id := (product_map->>draft_key)::uuid;
      elsif nullif(trim(coalesce(item_record->>'draft_existing_product_id', '')), '') is not null then
        v_product_id := (item_record->>'draft_existing_product_id')::uuid;
        if not exists (
          select 1 from public.products p
          where p.id = v_product_id and p.status <> 'archived'
        ) then
          raise exception 'The matched LIBRE product does not exist or is archived';
        end if;
        product_map := jsonb_set(product_map, array[draft_key], to_jsonb(v_product_id::text), true);
      else
        product_slug := trim(both '-' from regexp_replace(lower(product_name), '[^a-z0-9]+', '-', 'g'));
        if product_slug = '' then product_slug := 'shein-product'; end if;
        product_slug := product_slug || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
        insert into public.products (name, slug, category, description, status)
        values (product_name, product_slug, product_category, null, 'draft')
        returning id into v_product_id;
        product_map := jsonb_set(product_map, array[draft_key], to_jsonb(v_product_id::text), true);
      end if;

      if exists (
        select 1 from public.product_variants pv
        where pv.product_id = v_product_id
          and lower(coalesce(pv.color, '')) = lower(coalesce(nullif(trim(item_record->>'draft_color'), ''), ''))
          and lower(coalesce(pv.size, '')) = lower(coalesce(nullif(trim(item_record->>'draft_size'), ''), ''))
      ) then
        raise exception 'This color and size already exist in the matched LIBRE product. Use its existing SKU instead';
      end if;

      insert into public.product_variants (
        product_id, sku, size, color, color_hex, sale_price, weight_lb, is_active
      ) values (
        v_product_id, '',
        nullif(trim(coalesce(item_record->>'draft_size', '')), ''),
        nullif(trim(coalesce(item_record->>'draft_color', '')), ''),
        case
          when nullif(trim(coalesce(item_record->>'draft_color', '')), '') is null then null
          when coalesce(item_record->>'draft_color_hex', '') ~ '^#[0-9A-Fa-f]{6}$' then item_record->>'draft_color_hex'
          else null
        end,
        (item_record->>'unit_sale_price')::numeric(14,2),
        (item_record->>'weight_lb')::numeric(10,4),
        true
      ) returning id into v_variant_id;
    else
      if coalesce(item_record->>'variant_id', '') !~* '^[0-9a-f-]{36}$' then
        raise exception 'A catalog variant or a new product definition is required for every line';
      end if;
      v_variant_id := (item_record->>'variant_id')::uuid;
      update public.product_variants
      set sale_price = (item_record->>'unit_sale_price')::numeric(14,2),
          weight_lb = (item_record->>'weight_lb')::numeric(10,4),
          updated_at = now()
      where id = v_variant_id and is_active = true;
      if not found then raise exception 'A selected catalog variant does not exist or is inactive'; end if;
    end if;

    resolved_items := resolved_items || jsonb_build_array(jsonb_build_object(
      'variant_id', v_variant_id,
      'quantity', (item_record->>'quantity')::integer,
      'unit_cost', (item_record->>'unit_cost')::numeric(12,2),
      'unit_sale_price', (item_record->>'unit_sale_price')::numeric(14,2),
      'weight_lb', (item_record->>'weight_lb')::numeric(10,4)
    ));
  end loop;

  v_purchase_id := public.save_purchase_entry(null, p_request_id, null, null,
    coalesce(p_purchase_date, current_date), p_notes, resolved_items, '[]'::jsonb);

  update public.purchases
  set entry_request_id = p_request_id, entry_request_fingerprint = request_fingerprint
  where id = v_purchase_id;

  update public.purchase_items pi
  set weight_lb_snapshot = (x.value->>'weight_lb')::numeric
  from jsonb_array_elements(resolved_items) as x(value)
  where pi.purchase_id = v_purchase_id
    and pi.variant_id = (x.value->>'variant_id')::uuid;

  perform public.confirm_purchase_receipt(v_purchase_id);
  return v_purchase_id;
end;
$function$;

revoke all on function public.register_purchase_receipt_with_drafts(uuid, date, text, jsonb) from public;
revoke all on function public.register_purchase_receipt_with_drafts(uuid, date, text, jsonb) from anon;
grant execute on function public.register_purchase_receipt_with_drafts(uuid, date, text, jsonb) to authenticated;
