-- LIBRE femme — New catalog foundation
-- Additive only. Do not apply to production until schema drift and tests are reviewed.

begin;

-- 1) Server-owned, sequential, permanent SKU allocation.
create sequence if not exists public.product_sku_seq;

select setval(
  'public.product_sku_seq',
  greatest(
    coalesce(
      (select max(substring(sku from '^LF-([0-9]+)$')::bigint)
       from public.product_variants
       where sku ~ '^LF-[0-9]+$'),
      0
    ) + 1,
    (select case when is_called then last_value + 1 else last_value end
     from public.product_sku_seq),
    1
  ),
  false
);

create or replace function public.assign_and_protect_variant_sku()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  next_sku_number bigint;
begin
  if tg_op = 'INSERT' then
    next_sku_number := nextval('public.product_sku_seq'::regclass);
    new.sku := 'LF-' || lpad(
      next_sku_number::text,
      greatest(6, length(next_sku_number::text)),
      '0'
    );
    return new;
  end if;

  if new.sku is distinct from old.sku then
    raise exception 'SKU values are permanent and cannot be changed';
  end if;

  return new;
end;
$$;

drop trigger if exists product_variants_assign_protect_sku on public.product_variants;
create trigger product_variants_assign_protect_sku
before insert or update of sku on public.product_variants
for each row execute function public.assign_and_protect_variant_sku();

revoke all on function public.assign_and_protect_variant_sku() from public, anon, authenticated;

-- 2) Variant-level images. NULL variant_id + NULL color_hex = general image.
-- NULL variant_id + color_hex = shared color image.
-- Non-NULL variant_id = image belonging to one sellable SKU/variant.
alter table public.product_images
  add column if not exists variant_id uuid null;

create unique index if not exists product_variants_id_product_id_uidx
  on public.product_variants (id, product_id);

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'product_images_variant_product_fkey'
      and conrelid = 'public.product_images'::regclass
  ) then
    alter table public.product_images
      add constraint product_images_variant_product_fkey
      foreign key (variant_id, product_id)
      references public.product_variants (id, product_id)
      on delete cascade;
  end if;
end;
$$;

create index if not exists product_images_variant_position_idx
  on public.product_images (variant_id, position)
  where variant_id is not null;

create or replace view public.public_catalog_variant_sku_images as
select
  pi.id,
  pi.product_id,
  pi.variant_id,
  pi.storage_path,
  pi.alt_text,
  pi.position
from public.product_images pi
join public.products p on p.id = pi.product_id
join public.product_variants pv
  on pv.id = pi.variant_id
 and pv.product_id = pi.product_id
where p.status = 'published'
  and pv.is_active = true
  and pi.variant_id is not null;

grant usage on schema public to anon, authenticated;
grant select on public.public_catalog_variant_sku_images to anon, authenticated;

-- 3) Atomic product + variant creation. SKU is always assigned by the trigger.
-- The same RPC supports duplication: pass copied attributes and receive fresh IDs/SKUs.
create or replace function public.create_catalog_product(
  p_name text,
  p_slug text,
  p_category text,
  p_description text,
  p_variants jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_product_id uuid;
  base_slug text;
  final_slug text;
  slug_suffix text;
  variant_record jsonb;
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;

  if p_name is null or length(trim(p_name)) = 0 then
    raise exception 'Product name is required';
  end if;

  if jsonb_typeof(p_variants) is distinct from 'array'
     or jsonb_array_length(p_variants) = 0 then
    raise exception 'At least one variant is required';
  end if;
  if jsonb_array_length(p_variants) > 500 then
    raise exception 'A product cannot be created with more than 500 variants at once';
  end if;
  if exists (
    select 1
      from jsonb_array_elements(p_variants) as v(value)
     group by lower(coalesce(nullif(trim(v.value->>'color'), ''), '')),
              lower(coalesce(nullif(trim(v.value->>'size'), ''), ''))
    having count(*) > 1
  ) then
    raise exception 'Duplicate color and size combinations are not allowed';
  end if;

  base_slug := trim(both '-' from regexp_replace(
    lower(coalesce(nullif(trim(p_slug), ''), p_name)),
    '[^a-z0-9]+',
    '-',
    'g'
  ));

  if base_slug = '' then
    base_slug := 'product';
  end if;

  final_slug := base_slug;
  if exists (select 1 from public.products where slug = final_slug) then
    slug_suffix := lower(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
    final_slug := base_slug || '-' || slug_suffix;
  end if;

  insert into public.products (name, slug, category, description, status)
  values (
    trim(p_name),
    final_slug,
    nullif(trim(coalesce(p_category, '')), ''),
    nullif(trim(coalesce(p_description, '')), ''),
    'draft'
  )
  returning id into new_product_id;

  for variant_record in
    select value from jsonb_array_elements(p_variants)
  loop
    if nullif(variant_record->>'sale_price', '') is null
       or (variant_record->>'sale_price')::numeric < 0 then
      raise exception 'Each variant requires a non-negative sale_price';
    end if;

    insert into public.product_variants (
      product_id,
      sku,
      size,
      color,
      color_hex,
      sale_price,
      weight_lb,
      is_active
    )
    values (
      new_product_id,
      '',
      nullif(trim(coalesce(variant_record->>'size', '')), ''),
      nullif(trim(coalesce(variant_record->>'color', '')), ''),
      nullif(trim(coalesce(variant_record->>'color_hex', '')), ''),
      (variant_record->>'sale_price')::numeric,
      nullif(variant_record->>'weight_lb', '')::numeric,
      coalesce(nullif(variant_record->>'is_active', '')::boolean, true)
    );
  end loop;

  return new_product_id;
end;
$$;

revoke all on function public.create_catalog_product(text, text, text, text, jsonb)
  from public, anon;
grant execute on function public.create_catalog_product(text, text, text, text, jsonb)
  to authenticated;


-- 4) Safe variant maintenance. Variants are never physically deleted here:
-- historical inventory movements may reference them, so retire them instead.
create or replace function public.update_catalog_variant(
  p_variant_id uuid,
  p_color text,
  p_color_hex text,
  p_size text,
  p_sale_price numeric,
  p_is_active boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  variant_product_id uuid;
  normalized_color text := nullif(trim(coalesce(p_color, '')), '');
  normalized_size text := nullif(trim(coalesce(p_size, '')), '');
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if p_sale_price is null or p_sale_price < 0 then
    raise exception 'A non-negative sale price is required';
  end if;
  select product_id into variant_product_id
    from public.product_variants
   where id = p_variant_id;
  if not found then
    raise exception 'Variant not found';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(variant_product_id::text, 0));
  if exists (
    select 1 from public.product_variants pv
     where pv.product_id = variant_product_id
       and pv.id <> p_variant_id
       and lower(coalesce(pv.color, '')) = lower(coalesce(normalized_color, ''))
       and lower(coalesce(pv.size, '')) = lower(coalesce(normalized_size, ''))
  ) then
    raise exception 'This color and size combination already exists';
  end if;

  update public.product_variants
     set color = normalized_color,
         color_hex = case when normalized_color is null then null else nullif(trim(coalesce(p_color_hex, '')), '') end,
         size = normalized_size,
         sale_price = p_sale_price,
         is_active = coalesce(p_is_active, is_active),
         updated_at = now()
   where id = p_variant_id;
end;
$$;
revoke all on function public.update_catalog_variant(uuid, text, text, text, numeric, boolean)
  from public, anon;
grant execute on function public.update_catalog_variant(uuid, text, text, text, numeric, boolean)
  to authenticated;

create or replace function public.add_catalog_variant(
  p_product_id uuid,
  p_color text,
  p_color_hex text,
  p_size text,
  p_sale_price numeric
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
  if not exists (select 1 from public.products where id = p_product_id) then
    raise exception 'Product not found';
  end if;
  -- Serialize combination checks for the same product to avoid concurrent duplicates.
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
    product_id, sku, color, color_hex, size, sale_price, is_active
  ) values (
    p_product_id, '', normalized_color,
    nullif(trim(coalesce(p_color_hex, '')), ''),
    normalized_size, p_sale_price, true
  ) returning id into new_variant_id;

  return new_variant_id;
end;
$$;

revoke all on function public.add_catalog_variant(uuid, text, text, text, numeric)
  from public, anon;
grant execute on function public.add_catalog_variant(uuid, text, text, text, numeric)
  to authenticated;

commit;
)::bigint) from public.product_variants), 0) + 1,
    (select case when is_called then last_value + 1 else last_value end from public.product_sku_seq),
    1
  ),
  false
);

create or replace function public.assign_and_protect_variant_sku()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  next_sku_number bigint;
begin
  if tg_op = 'INSERT' then
    next_sku_number := nextval('public.product_sku_seq'::regclass);
    new.sku := 'LF-' || lpad(
      next_sku_number::text,
      greatest(6, length(next_sku_number::text)),
      '0'
    );
    return new;
  end if;

  if new.sku is distinct from old.sku then
    raise exception 'SKU values are permanent and cannot be changed';
  end if;

  return new;
end;
$$;

drop trigger if exists product_variants_assign_protect_sku on public.product_variants;
create trigger product_variants_assign_protect_sku
before insert or update of sku on public.product_variants
for each row execute function public.assign_and_protect_variant_sku();

revoke all on function public.assign_and_protect_variant_sku() from public, anon, authenticated;

-- 2) Variant-level images. NULL variant_id + NULL color_hex = general image.
-- NULL variant_id + color_hex = shared color image.
-- Non-NULL variant_id = image belonging to one sellable SKU/variant.
alter table public.product_images
  add column if not exists variant_id uuid null;

create unique index if not exists product_variants_id_product_id_uidx
  on public.product_variants (id, product_id);

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'product_images_variant_product_fkey'
      and conrelid = 'public.product_images'::regclass
  ) then
    alter table public.product_images
      add constraint product_images_variant_product_fkey
      foreign key (variant_id, product_id)
      references public.product_variants (id, product_id)
      on delete cascade;
  end if;
end;
$$;

create index if not exists product_images_variant_position_idx
  on public.product_images (variant_id, position)
  where variant_id is not null;

create or replace view public.public_catalog_variant_sku_images as
select
  pi.id,
  pi.product_id,
  pi.variant_id,
  pi.storage_path,
  pi.alt_text,
  pi.position
from public.product_images pi
join public.products p on p.id = pi.product_id
join public.product_variants pv
  on pv.id = pi.variant_id
 and pv.product_id = pi.product_id
where p.status = 'published'
  and pv.is_active = true
  and pi.variant_id is not null;

grant usage on schema public to anon, authenticated;
grant select on public.public_catalog_variant_sku_images to anon, authenticated;

-- 3) Atomic product + variant creation. SKU is always assigned by the trigger.
-- The same RPC supports duplication: pass copied attributes and receive fresh IDs/SKUs.
create or replace function public.create_catalog_product(
  p_name text,
  p_slug text,
  p_category text,
  p_description text,
  p_variants jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_product_id uuid;
  base_slug text;
  final_slug text;
  slug_suffix text;
  variant_record jsonb;
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;

  if p_name is null or length(trim(p_name)) = 0 then
    raise exception 'Product name is required';
  end if;

  if jsonb_typeof(p_variants) is distinct from 'array'
     or jsonb_array_length(p_variants) = 0 then
    raise exception 'At least one variant is required';
  end if;
  if jsonb_array_length(p_variants) > 500 then
    raise exception 'A product cannot be created with more than 500 variants at once';
  end if;
  if exists (
    select 1
      from jsonb_array_elements(p_variants) as v(value)
     group by lower(coalesce(nullif(trim(v.value->>'color'), ''), '')),
              lower(coalesce(nullif(trim(v.value->>'size'), ''), ''))
    having count(*) > 1
  ) then
    raise exception 'Duplicate color and size combinations are not allowed';
  end if;

  base_slug := trim(both '-' from regexp_replace(
    lower(coalesce(nullif(trim(p_slug), ''), p_name)),
    '[^a-z0-9]+',
    '-',
    'g'
  ));

  if base_slug = '' then
    base_slug := 'product';
  end if;

  final_slug := base_slug;
  if exists (select 1 from public.products where slug = final_slug) then
    slug_suffix := lower(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
    final_slug := base_slug || '-' || slug_suffix;
  end if;

  insert into public.products (name, slug, category, description, status)
  values (
    trim(p_name),
    final_slug,
    nullif(trim(coalesce(p_category, '')), ''),
    nullif(trim(coalesce(p_description, '')), ''),
    'draft'
  )
  returning id into new_product_id;

  for variant_record in
    select value from jsonb_array_elements(p_variants)
  loop
    if nullif(variant_record->>'sale_price', '') is null
       or (variant_record->>'sale_price')::numeric < 0 then
      raise exception 'Each variant requires a non-negative sale_price';
    end if;

    insert into public.product_variants (
      product_id,
      sku,
      size,
      color,
      color_hex,
      sale_price,
      weight_lb,
      is_active
    )
    values (
      new_product_id,
      '',
      nullif(trim(coalesce(variant_record->>'size', '')), ''),
      nullif(trim(coalesce(variant_record->>'color', '')), ''),
      nullif(trim(coalesce(variant_record->>'color_hex', '')), ''),
      (variant_record->>'sale_price')::numeric,
      nullif(variant_record->>'weight_lb', '')::numeric,
      coalesce(nullif(variant_record->>'is_active', '')::boolean, true)
    );
  end loop;

  return new_product_id;
end;
$$;

revoke all on function public.create_catalog_product(text, text, text, text, jsonb)
  from public, anon;
grant execute on function public.create_catalog_product(text, text, text, text, jsonb)
  to authenticated;


-- 4) Safe variant maintenance. Variants are never physically deleted here:
-- historical inventory movements may reference them, so retire them instead.
create or replace function public.update_catalog_variant(
  p_variant_id uuid,
  p_color text,
  p_color_hex text,
  p_size text,
  p_sale_price numeric,
  p_is_active boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  variant_product_id uuid;
  normalized_color text := nullif(trim(coalesce(p_color, '')), '');
  normalized_size text := nullif(trim(coalesce(p_size, '')), '');
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if p_sale_price is null or p_sale_price < 0 then
    raise exception 'A non-negative sale price is required';
  end if;
  select product_id into variant_product_id
    from public.product_variants
   where id = p_variant_id;
  if not found then
    raise exception 'Variant not found';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(variant_product_id::text, 0));
  if exists (
    select 1 from public.product_variants pv
     where pv.product_id = variant_product_id
       and pv.id <> p_variant_id
       and lower(coalesce(pv.color, '')) = lower(coalesce(normalized_color, ''))
       and lower(coalesce(pv.size, '')) = lower(coalesce(normalized_size, ''))
  ) then
    raise exception 'This color and size combination already exists';
  end if;

  update public.product_variants
     set color = normalized_color,
         color_hex = case when normalized_color is null then null else nullif(trim(coalesce(p_color_hex, '')), '') end,
         size = normalized_size,
         sale_price = p_sale_price,
         is_active = coalesce(p_is_active, is_active),
         updated_at = now()
   where id = p_variant_id;
end;
$$;
revoke all on function public.update_catalog_variant(uuid, text, text, text, numeric, boolean)
  from public, anon;
grant execute on function public.update_catalog_variant(uuid, text, text, text, numeric, boolean)
  to authenticated;

create or replace function public.add_catalog_variant(
  p_product_id uuid,
  p_color text,
  p_color_hex text,
  p_size text,
  p_sale_price numeric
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
  if not exists (select 1 from public.products where id = p_product_id) then
    raise exception 'Product not found';
  end if;
  -- Serialize combination checks for the same product to avoid concurrent duplicates.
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
    product_id, sku, color, color_hex, size, sale_price, is_active
  ) values (
    p_product_id, '', normalized_color,
    nullif(trim(coalesce(p_color_hex, '')), ''),
    normalized_size, p_sale_price, true
  ) returning id into new_variant_id;

  return new_variant_id;
end;
$$;

revoke all on function public.add_catalog_variant(uuid, text, text, text, numeric)
  from public, anon;
grant execute on function public.add_catalog_variant(uuid, text, text, text, numeric)
  to authenticated;

commit;
