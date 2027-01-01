begin;

create table if not exists public.supplier_product_sources (
  id uuid primary key default gen_random_uuid(),
  supplier text not null default 'shein',
  external_product_id text not null,
  original_title text not null,
  source_url text,
  product_id uuid references public.products(id) on delete set null,
  normalized_title text,
  suggested_category text,
  ai_metadata jsonb not null default '{}'::jsonb,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  constraint supplier_product_sources_supplier_check check (supplier = lower(supplier)),
  constraint supplier_product_sources_external_id_check check (length(trim(external_product_id)) between 1 and 80),
  constraint supplier_product_sources_title_check check (length(trim(original_title)) between 1 and 2000),
  constraint supplier_product_sources_unique unique (supplier, external_product_id)
);

create table if not exists public.supplier_variant_sources (
  id uuid primary key default gen_random_uuid(),
  supplier text not null default 'shein',
  external_product_id text not null,
  external_sku text,
  attribute_fingerprint text not null,
  raw_sku_data text,
  raw_size text,
  normalized_size text,
  variant_id uuid references public.product_variants(id) on delete set null,
  last_seen_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  constraint supplier_variant_sources_supplier_check check (supplier = lower(supplier)),
  constraint supplier_variant_sources_unique unique (supplier, external_product_id, attribute_fingerprint)
);

create index if not exists supplier_product_sources_product_idx
  on public.supplier_product_sources(product_id) where product_id is not null;
create index if not exists supplier_variant_sources_variant_idx
  on public.supplier_variant_sources(variant_id) where variant_id is not null;
create index if not exists supplier_variant_sources_external_idx
  on public.supplier_variant_sources(supplier, external_product_id);
create index if not exists supplier_product_sources_created_by_idx
  on public.supplier_product_sources(created_by) where created_by is not null;
create index if not exists supplier_variant_sources_created_by_idx
  on public.supplier_variant_sources(created_by) where created_by is not null;

alter table public.supplier_product_sources enable row level security;
alter table public.supplier_variant_sources enable row level security;

drop policy if exists "Admins manage supplier product sources" on public.supplier_product_sources;
create policy "Admins manage supplier product sources"
on public.supplier_product_sources for all to authenticated
using (public.is_admin()) with check (public.is_admin());

drop policy if exists "Admins manage supplier variant sources" on public.supplier_variant_sources;
create policy "Admins manage supplier variant sources"
on public.supplier_variant_sources for all to authenticated
using (public.is_admin()) with check (public.is_admin());

revoke all on public.supplier_product_sources from anon, authenticated;
revoke all on public.supplier_variant_sources from anon, authenticated;
grant select, insert, update on public.supplier_product_sources to authenticated;
grant select, insert, update on public.supplier_variant_sources to authenticated;

create or replace function public.link_shein_source_product(
  p_external_product_id text,
  p_original_title text,
  p_source_url text,
  p_product_id uuid,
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
  if not exists (select 1 from public.products where id = p_product_id and status <> 'archived') then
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
    product_id = excluded.product_id,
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
  p_variant_id uuid,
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
  if not exists (select 1 from public.product_variants where id = p_variant_id) then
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
    variant_id = excluded.variant_id, last_seen_at = now()
  returning id into source_id;
  return source_id;
end;
$$;

revoke all on function public.link_shein_source_product(text,text,text,uuid,text,text,jsonb) from public, anon;
revoke all on function public.link_shein_source_variant(text,text,uuid,text,text,text,text) from public, anon;
grant execute on function public.link_shein_source_product(text,text,text,uuid,text,text,jsonb) to authenticated;
grant execute on function public.link_shein_source_variant(text,text,uuid,text,text,text,text) to authenticated;

commit;
