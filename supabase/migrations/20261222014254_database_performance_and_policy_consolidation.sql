-- Libre femme: database performance and least-privilege policy consolidation.
-- Adds the missing child-side FK indexes, removes a duplicate image index,
-- and avoids redundant permissive SELECT policies while preserving admin access.

begin;

-- Foreign-key indexes (none of these are covered by an existing full, leading-column index).
create index if not exists cash_movements_created_by_idx on public.cash_movements(created_by);
create index if not exists cash_reconciliations_account_idx on public.cash_reconciliations(account_id);
create index if not exists cash_reconciliations_created_by_idx on public.cash_reconciliations(created_by);
create index if not exists customer_payments_account_idx on public.customer_payments(account_id);
create index if not exists customer_payments_created_by_idx on public.customer_payments(created_by);
create index if not exists customer_refunds_created_by_idx on public.customer_refunds(created_by);
create index if not exists expense_payments_account_idx on public.expense_payments(account_id);
create index if not exists expense_payments_created_by_idx on public.expense_payments(created_by);
create index if not exists financial_accounts_created_by_idx on public.financial_accounts(created_by);
create index if not exists inventory_adjustments_created_by_idx on public.inventory_adjustments(created_by);
create index if not exists inventory_adjustments_variant_idx on public.inventory_adjustments(variant_id);
create index if not exists inventory_cost_allocations_cost_layer_idx on public.inventory_cost_allocations(cost_layer_id);
create index if not exists inventory_cost_layers_variant_fk_idx on public.inventory_cost_layers(variant_id);
create index if not exists inventory_movements_created_by_idx on public.inventory_movements(created_by);
create index if not exists inventory_return_items_return_idx on public.inventory_return_items(return_id);
create index if not exists inventory_return_items_variant_idx on public.inventory_return_items(variant_id);
create index if not exists inventory_returns_created_by_idx on public.inventory_returns(created_by);
create index if not exists manual_register_entries_confirmed_by_idx on public.manual_register_entries(confirmed_by);
create index if not exists manual_register_entries_created_by_idx on public.manual_register_entries(created_by);
create index if not exists manual_register_lines_variant_idx on public.manual_register_lines(variant_id);
create index if not exists operating_expenses_created_by_idx on public.operating_expenses(created_by);
create index if not exists orders_confirmed_by_idx on public.orders(confirmed_by);
create index if not exists orders_created_by_idx on public.orders(created_by);
create index if not exists product_images_variant_product_idx on public.product_images(variant_id, product_id);
create index if not exists purchases_created_by_idx on public.purchases(created_by);

-- Keep the equivalent product/color/position index; remove only the duplicate.
drop index if exists public.product_images_color_position_idx;
create index if not exists product_images_product_color_position_idx
  on public.product_images(product_id, color_hex, position);

-- Reduce authenticated SELECT policy checks to one policy per table.
-- Anonymous storefront access stays restricted to published catalog rows.
drop policy if exists products_admin_all on public.products;
drop policy if exists products_public_catalog_select on public.products;
create policy products_public_catalog_select on public.products
  for select to anon using (status = 'published');
create policy products_authenticated_read on public.products
  for select to authenticated
  using ((select public.is_admin()) or status = 'published');
create policy products_admin_insert on public.products
  for insert to authenticated with check ((select public.is_admin()));
create policy products_admin_update on public.products
  for update to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));
create policy products_admin_delete on public.products
  for delete to authenticated using ((select public.is_admin()));

drop policy if exists variants_admin_all on public.product_variants;
drop policy if exists product_variants_public_catalog_select on public.product_variants;
create policy product_variants_public_catalog_select on public.product_variants
  for select to anon
  using (
    is_active and exists (
      select 1 from public.products p
      where p.id = product_variants.product_id and p.status = 'published'
    )
  );
create policy variants_authenticated_read on public.product_variants
  for select to authenticated
  using (
    (select public.is_admin()) or (
      is_active and exists (
        select 1 from public.products p
        where p.id = product_variants.product_id and p.status = 'published'
      )
    )
  );
create policy variants_admin_insert on public.product_variants
  for insert to authenticated with check ((select public.is_admin()));
create policy variants_admin_update on public.product_variants
  for update to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));
create policy variants_admin_delete on public.product_variants
  for delete to authenticated using ((select public.is_admin()));

drop policy if exists images_admin_all on public.product_images;
drop policy if exists product_images_public_catalog_select on public.product_images;
create policy product_images_public_catalog_select on public.product_images
  for select to anon
  using (
    exists (
      select 1 from public.products p
      where p.id = product_images.product_id and p.status = 'published'
    )
  );
create policy images_authenticated_read on public.product_images
  for select to authenticated
  using (
    (select public.is_admin()) or exists (
      select 1 from public.products p
      where p.id = product_images.product_id and p.status = 'published'
    )
  );
create policy images_admin_insert on public.product_images
  for insert to authenticated with check ((select public.is_admin()));
create policy images_admin_update on public.product_images
  for update to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));
create policy images_admin_delete on public.product_images
  for delete to authenticated using ((select public.is_admin()));

drop policy if exists inventory_stock_admin_read on public.inventory_stock;
drop policy if exists inventory_stock_public_catalog_select on public.inventory_stock;
create policy inventory_stock_public_catalog_select on public.inventory_stock
  for select to anon
  using (
    exists (
      select 1
      from public.product_variants pv
      join public.products p on p.id = pv.product_id
      where pv.id = inventory_stock.variant_id
        and pv.is_active
        and p.status = 'published'
    )
  );
create policy inventory_stock_authenticated_read on public.inventory_stock
  for select to authenticated
  using (
    (select public.is_admin()) or exists (
      select 1
      from public.product_variants pv
      join public.products p on p.id = pv.product_id
      where pv.id = inventory_stock.variant_id
        and pv.is_active
        and p.status = 'published'
    )
  );

-- Public catalog views are read-only API projections, not writable base tables.
revoke all on public.public_catalog_products,
  public.public_catalog_variants,
  public.public_catalog_images,
  public.public_catalog_variant_colors,
  public.public_catalog_variant_images,
  public.public_catalog_variant_sku_images
from public, anon, authenticated;

grant select on public.public_catalog_products,
  public.public_catalog_variants,
  public.public_catalog_images,
  public.public_catalog_variant_colors,
  public.public_catalog_variant_images,
  public.public_catalog_variant_sku_images
to anon, authenticated;

commit;
