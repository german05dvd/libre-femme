create table if not exists public.shein_cart_imports (
  id uuid primary key default gen_random_uuid(),
  source_file_name text not null,
  file_sha256 text not null unique
    check (file_sha256 ~ '^[0-9a-f]{64}$'),
  source_headers jsonb not null
    check (jsonb_typeof(source_headers) = 'array'),
  source_row_count integer not null
    check (source_row_count >= 0),
  imported_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table if not exists public.shein_cart_import_rows (
  id uuid primary key default gen_random_uuid(),
  import_id uuid not null references public.shein_cart_imports(id) on delete cascade,
  source_row_number integer not null check (source_row_number > 0),
  external_product_id text not null,
  raw_cells jsonb not null check (jsonb_typeof(raw_cells) = 'array'),
  raw_record jsonb not null check (jsonb_typeof(raw_record) = 'object'),
  created_at timestamptz not null default now(),
  unique (import_id, source_row_number)
);

create index if not exists shein_cart_import_rows_external_product_idx
  on public.shein_cart_import_rows (external_product_id);
create index if not exists shein_cart_import_rows_import_id_idx
  on public.shein_cart_import_rows (import_id);

alter table public.shein_cart_imports enable row level security;
alter table public.shein_cart_import_rows enable row level security;

drop policy if exists "Admins manage SHEIN raw import history" on public.shein_cart_imports;
create policy "Admins manage SHEIN raw import history"
  on public.shein_cart_imports
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "Admins manage SHEIN raw import rows" on public.shein_cart_import_rows;
create policy "Admins manage SHEIN raw import rows"
  on public.shein_cart_import_rows
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

grant select, insert, update, delete on public.shein_cart_imports to authenticated;
grant select, insert, update, delete on public.shein_cart_import_rows to authenticated;
