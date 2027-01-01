-- Support the creator foreign key on incremental import-duty batches.
begin;

create index if not exists purchase_duty_batches_created_by_idx
  on public.purchase_duty_batches (created_by);

commit;
