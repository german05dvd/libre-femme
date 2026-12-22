-- Keep SECURITY DEFINER trigger functions callable only by the database trigger mechanism.
-- is_admin remains executable by authenticated users because RLS policies depend on it.
begin;

revoke all on function public.apply_fifo_cost_layers() from public, anon, authenticated;
revoke all on function public.apply_inventory_movement() from public, anon, authenticated;
revoke all on function public.ensure_variant_stock_row() from public, anon, authenticated;
revoke all on function public.prepare_purchase_costs_before_receipt() from public, anon, authenticated;
revoke all on function public.receive_purchase_into_inventory() from public, anon, authenticated;

revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

commit;
