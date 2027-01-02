revoke update, delete on public.shein_cart_imports from service_role;
revoke update, delete on public.shein_cart_import_rows from service_role;
grant select, insert on public.shein_cart_imports to service_role;
grant select, insert on public.shein_cart_import_rows to service_role;
