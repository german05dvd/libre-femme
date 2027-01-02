revoke all on function public.link_shein_source_product(text, text, text, uuid, text, text, jsonb) from public;
revoke all on function public.link_shein_source_product(text, text, text, uuid, text, text, jsonb) from anon;
revoke all on function public.link_shein_source_product(text, text, text, uuid, text, text, jsonb) from authenticated;
revoke all on function public.link_shein_source_product(text, text, text, uuid, text, text, jsonb) from service_role;

revoke all on function public.link_shein_source_variant(text, text, uuid, text, text, text, text) from public;
revoke all on function public.link_shein_source_variant(text, text, uuid, text, text, text, text) from anon;
revoke all on function public.link_shein_source_variant(text, text, uuid, text, text, text, text) from authenticated;
revoke all on function public.link_shein_source_variant(text, text, uuid, text, text, text, text) from service_role;

revoke insert, update, delete on public.supplier_product_sources from authenticated, service_role;
revoke insert, update, delete on public.supplier_variant_sources from authenticated, service_role;
grant select on public.supplier_product_sources to authenticated, service_role;
grant select on public.supplier_variant_sources to authenticated, service_role;
