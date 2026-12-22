-- Marokko-reisapp: gedeelde opslag voor reisgenoten.
-- Plak dit in Supabase → SQL Editor → New query → Run.
-- Alle inhoud wordt in de app versleuteld; deze tabel bevat alleen onleesbare tekst.

create table if not exists public.reis_items (
  id        text primary key,
  data      text,                                   -- versleuteld; null = verwijderd
  door      text,                                   -- willekeurig toestel-id
  gewijzigd timestamptz not null default clock_timestamp()
);
create index if not exists reis_items_gewijzigd on public.reis_items (gewijzigd);

-- De server zet het tijdstip, zodat de klok van een telefoon niet uitmaakt.
create or replace function public.reis_items_tijd() returns trigger
language plpgsql as $$
begin
  new.gewijzigd := clock_timestamp();
  return new;
end $$;
drop trigger if exists reis_items_tijd on public.reis_items;
create trigger reis_items_tijd before insert or update on public.reis_items
  for each row execute function public.reis_items_tijd();

-- Alleen ingelogd (het gedeelde reisaccount) mag lezen en schrijven.
alter table public.reis_items enable row level security;
drop policy if exists "reis lezen" on public.reis_items;
drop policy if exists "reis toevoegen" on public.reis_items;
drop policy if exists "reis wijzigen" on public.reis_items;
create policy "reis lezen"     on public.reis_items for select to authenticated using (true);
create policy "reis toevoegen" on public.reis_items for insert to authenticated with check (true);
create policy "reis wijzigen"  on public.reis_items for update to authenticated using (true) with check (true);
grant select, insert, update on public.reis_items to authenticated;
revoke all on public.reis_items from anon;

-- Opslag voor bijlagen (pdf's, foto's), ook versleuteld.
insert into storage.buckets (id, name, public) values ('bijlagen', 'bijlagen', false)
  on conflict (id) do nothing;
drop policy if exists "bijlagen lezen" on storage.objects;
drop policy if exists "bijlagen toevoegen" on storage.objects;
drop policy if exists "bijlagen wijzigen" on storage.objects;
drop policy if exists "bijlagen wissen" on storage.objects;
create policy "bijlagen lezen"     on storage.objects for select to authenticated using (bucket_id = 'bijlagen');
create policy "bijlagen toevoegen" on storage.objects for insert to authenticated with check (bucket_id = 'bijlagen');
create policy "bijlagen wijzigen"  on storage.objects for update to authenticated using (bucket_id = 'bijlagen');
create policy "bijlagen wissen"    on storage.objects for delete to authenticated using (bucket_id = 'bijlagen');
