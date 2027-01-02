drop policy if exists "Admins manage SHEIN raw import history" on public.shein_cart_imports;
drop policy if exists "Admins manage SHEIN raw import rows" on public.shein_cart_import_rows;
drop policy if exists "Admins read SHEIN raw import history" on public.shein_cart_imports;
drop policy if exists "Admins insert SHEIN raw import history" on public.shein_cart_imports;
drop policy if exists "Admins read SHEIN raw import rows" on public.shein_cart_import_rows;
drop policy if exists "Admins insert SHEIN raw import rows" on public.shein_cart_import_rows;

create policy "Admins read SHEIN raw import history"
  on public.shein_cart_imports for select to authenticated
  using (public.is_admin());
create policy "Admins insert SHEIN raw import history"
  on public.shein_cart_imports for insert to authenticated
  with check (public.is_admin());

create policy "Admins read SHEIN raw import rows"
  on public.shein_cart_import_rows for select to authenticated
  using (public.is_admin());
create policy "Admins insert SHEIN raw import rows"
  on public.shein_cart_import_rows for insert to authenticated
  with check (public.is_admin());

revoke update, delete on public.shein_cart_imports from authenticated;
revoke update, delete on public.shein_cart_import_rows from authenticated;
grant select, insert on public.shein_cart_imports to authenticated;
grant select, insert on public.shein_cart_import_rows to authenticated;
