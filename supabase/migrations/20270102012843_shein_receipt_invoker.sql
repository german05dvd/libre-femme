alter function public.register_purchase_receipt_with_drafts(uuid, date, text, jsonb) security invoker;
revoke all on function public.register_purchase_receipt_with_drafts(uuid, date, text, jsonb) from public;
revoke all on function public.register_purchase_receipt_with_drafts(uuid, date, text, jsonb) from anon;
grant execute on function public.register_purchase_receipt_with_drafts(uuid, date, text, jsonb) to authenticated;
