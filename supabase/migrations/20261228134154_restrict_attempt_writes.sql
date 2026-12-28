-- Deploy after the RPC-backed frontend. Prevent outdated clients from cascading deletes.
revoke insert, update, delete on public.exam_attempts from public, anon, authenticated;
revoke delete on public.attempt_items, public.exam_sets, public.question_bank from public, anon, authenticated;
notify pgrst, 'reload schema';
