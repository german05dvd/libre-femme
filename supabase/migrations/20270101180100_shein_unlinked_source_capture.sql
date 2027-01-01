begin;

create or replace function public.link_shein_source_product(
  p_external_product_id text,
  p_original_title text,
  p_source_url text,
  p_product_id uuid default null,
  p_normalized_title text default null,
  p_suggested_category text default null,
  p_ai_metadata jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  source_id uuid;
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if nullif(trim(coalesce(p_external_product_id,'')), '') is null
     or nullif(trim(coalesce(p_original_title,'')), '') is null then
    raise exception 'SHEIN product id and original title are required';
  end if;
  if p_product_id is not null and not exists (
    select 1 from public.products where id = p_product_id and status <> 'archived'
  ) then
    raise exception 'Target LIBRE product does not exist or is archived';
  end if;
  insert into public.supplier_product_sources (
    supplier, external_product_id, original_title, source_url, product_id,
    normalized_title, suggested_category, ai_metadata, last_seen_at, created_by, updated_at
  ) values (
    'shein', trim(p_external_product_id), trim(p_original_title), nullif(trim(coalesce(p_source_url,'')), ''),
    p_product_id, nullif(trim(coalesce(p_normalized_title,'')), ''),
    nullif(trim(coalesce(p_suggested_category,'')), ''), coalesce(p_ai_metadata,'{}'::jsonb),
    now(), auth.uid(), now()
  )
  on conflict (supplier, external_product_id) do update set
    original_title = excluded.original_title,
    source_url = coalesce(excluded.source_url, supplier_product_sources.source_url),
    product_id = coalesce(excluded.product_id, supplier_product_sources.product_id),
    normalized_title = coalesce(excluded.normalized_title, supplier_product_sources.normalized_title),
    suggested_category = coalesce(excluded.suggested_category, supplier_product_sources.suggested_category),
    ai_metadata = supplier_product_sources.ai_metadata || excluded.ai_metadata,
    last_seen_at = now(), updated_at = now()
  returning id into source_id;
  return source_id;
end;
$$;

create or replace function public.link_shein_source_variant(
  p_external_product_id text,
  p_attribute_fingerprint text,
  p_variant_id uuid default null,
  p_external_sku text default null,
  p_raw_sku_data text default null,
  p_raw_size text default null,
  p_normalized_size text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  source_id uuid;
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if nullif(trim(coalesce(p_external_product_id,'')), '') is null
     or nullif(trim(coalesce(p_attribute_fingerprint,'')), '') is null then
    raise exception 'SHEIN product id and variant fingerprint are required';
  end if;
  if p_variant_id is not null and not exists (
    select 1 from public.product_variants where id = p_variant_id
  ) then
    raise exception 'Target LIBRE variant does not exist';
  end if;
  insert into public.supplier_variant_sources (
    supplier, external_product_id, external_sku, attribute_fingerprint, raw_sku_data,
    raw_size, normalized_size, variant_id, last_seen_at, created_by
  ) values (
    'shein', trim(p_external_product_id), nullif(trim(coalesce(p_external_sku,'')), ''),
    trim(p_attribute_fingerprint), p_raw_sku_data, p_raw_size, p_normalized_size,
    p_variant_id, now(), auth.uid()
  )
  on conflict (supplier, external_product_id, attribute_fingerprint) do update set
    external_sku = coalesce(excluded.external_sku, supplier_variant_sources.external_sku),
    raw_sku_data = coalesce(excluded.raw_sku_data, supplier_variant_sources.raw_sku_data),
    raw_size = coalesce(excluded.raw_size, supplier_variant_sources.raw_size),
    normalized_size = coalesce(excluded.normalized_size, supplier_variant_sources.normalized_size),
    variant_id = coalesce(excluded.variant_id, supplier_variant_sources.variant_id),
    last_seen_at = now()
  returning id into source_id;
  return source_id;
end;
$$;

revoke all on function public.link_shein_source_product(text,text,text,uuid,text,text,jsonb) from public, anon;
revoke all on function public.link_shein_source_variant(text,text,uuid,text,text,text,text) from public, anon;
grant execute on function public.link_shein_source_product(text,text,text,uuid,text,text,jsonb) to authenticated;
grant execute on function public.link_shein_source_variant(text,text,uuid,text,text,text,text) to authenticated;

commit;
