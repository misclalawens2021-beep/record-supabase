-- ============================================================
-- Vocaux — mise en place Supabase
-- À coller et exécuter dans Supabase : SQL Editor > New query
-- ============================================================

-- 1) Table des métadonnées des enregistrements
create table if not exists recordings (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  storage_path text not null,       -- chemin du fichier dans le bucket Storage
  mime text,
  size bigint,
  duration double precision default 0,
  peaks jsonb default '[]'::jsonb,  -- forme d'onde, calculée côté navigateur à l'upload
  position double precision default 0,
  created_at timestamptz not null default now()
);

-- 2) Activation de la sécurité au niveau des lignes (RLS)
alter table recordings enable row level security;

-- Tout le monde peut lire la liste des enregistrements (page d'écoute publique)
create policy "Lecture publique" on recordings
  for select using (true);

-- Seul un compte connecté (toi, l'admin) peut ajouter un enregistrement
create policy "Ajout reserve admin" on recordings
  for insert with check (auth.role() = 'authenticated');

-- Seul un compte connecté peut renommer / modifier
create policy "Modification reservee admin" on recordings
  for update using (auth.role() = 'authenticated');

-- Seul un compte connecté peut supprimer
create policy "Suppression reservee admin" on recordings
  for delete using (auth.role() = 'authenticated');

-- 3) Fonction dédiée pour sauvegarder la position de lecture, ouverte à tous
--    (SECURITY DEFINER : contourne les policies ci-dessus, mais ne touche
--    QUE la colonne position, rien d'autre n'est modifiable par ce biais)
create or replace function update_recording_position(p_id uuid, p_position double precision)
returns void
language sql
security definer
set search_path = public
as $$
  update recordings set position = p_position where id = p_id;
$$;

-- Autorise n'importe qui (y compris non connecté) à appeler cette fonction
grant execute on function update_recording_position(uuid, double precision) to anon, authenticated;

-- ============================================================
-- 4) Bucket de stockage pour les fichiers audio eux-mêmes
--    (à créer aussi manuellement si besoin : Storage > New bucket > "recordings", Public)
-- ============================================================
insert into storage.buckets (id, name, public)
values ('recordings', 'recordings', true)
on conflict (id) do nothing;

-- Lecture publique des fichiers audio (nécessaire pour que la page d'écoute les joue)
create policy "Lecture publique des fichiers audio"
  on storage.objects for select
  using (bucket_id = 'recordings');

-- Ajout de fichiers réservé à un compte connecté
create policy "Ajout de fichiers reserve admin"
  on storage.objects for insert
  with check (bucket_id = 'recordings' and auth.role() = 'authenticated');

-- Suppression de fichiers réservée à un compte connecté
create policy "Suppression de fichiers reservee admin"
  on storage.objects for delete
  using (bucket_id = 'recordings' and auth.role() = 'authenticated');

-- ============================================================
-- 5) Ton compte admin
--    Ne se crée pas en SQL : Authentication > Users > Add user,
--    dans le dashboard Supabase. Renseigne un email + mot de passe,
--    c'est ce compte que tu utiliseras pour te connecter sur
--    tonsite.com/?admin=true
-- ============================================================
