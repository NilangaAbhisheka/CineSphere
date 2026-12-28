// Frozen reviewed Q01-Q15 inventory. No runtime SQL or caller-supplied identifiers.
export const INSPECTION_QUERIES: Readonly<Record<string, string>> = Object.freeze({
  Q01: 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;',
  Q02: "SELECT current_database() AS database_name, current_user AS role, session_user,\n (SELECT oid::int FROM pg_catalog.pg_database WHERE datname=current_database()) AS database_oid,\n (SELECT system_identifier::text FROM pg_catalog.pg_control_system()) AS system_identifier,\n inet_server_addr()::text AS server_address, inet_server_port() AS server_port,\n current_setting('server_version_num') AS pg_version,\n current_setting('default_transaction_read_only') AS default_read_only,\n current_setting('transaction_read_only') AS transaction_read_only,\n current_setting('transaction_isolation') AS isolation,\n current_setting('search_path') AS search_path,\n current_setting('lock_timeout') AS lock_timeout,\n current_setting('statement_timeout') AS statement_timeout,\n current_setting('idle_in_transaction_session_timeout') AS idle_timeout,\n pg_backend_pid() AS inspector_pid, transaction_timestamp() AS snapshot_time,\n clock_timestamp() AS observed_at, pg_is_in_recovery() AS in_recovery;",
  Q03: "SELECT rolname, rolsuper,\n pg_has_role(current_user, 'pg_read_all_stats', 'USAGE') AS read_all_stats_usage\nFROM pg_catalog.pg_roles WHERE rolname=current_user;",
  Q04: 'SELECT migration_name, checksum, started_at, finished_at, rolled_back_at, applied_steps_count,\n logs IS NOT NULL AND length(logs)>0 AS has_logs\nFROM public._prisma_migrations ORDER BY migration_name;',
  Q05: 'SELECT pid, usename, application_name, client_addr::text, backend_type, state,\n xact_start, query_start, wait_event_type, wait_event\nFROM pg_catalog.pg_stat_activity\nWHERE datid=(SELECT oid FROM pg_catalog.pg_database WHERE datname=current_database())\n AND pid<>pg_backend_pid()\nORDER BY pid;',
  Q06: 'SELECT locktype, database, relation, page, tuple, virtualxid, transactionid::text,\n classid, objid, objsubid, virtualtransaction, pid, mode, granted, fastpath, waitstart\nFROM pg_catalog.pg_locks\nWHERE database=(SELECT oid FROM pg_catalog.pg_database WHERE datname=current_database())\n OR pid IN (SELECT pid FROM pg_catalog.pg_stat_activity\n            WHERE datid=(SELECT oid FROM pg_catalog.pg_database WHERE datname=current_database()))\nORDER BY pid NULLS FIRST, locktype, relation, mode;',
  Q07: 'SELECT transaction::text, prepared, owner, database\nFROM pg_catalog.pg_prepared_xacts WHERE database=current_database() ORDER BY prepared;',
  Q08: 'SELECT lease_name, status, fencing_token::text, owner_job_id, heartbeat_at, expires_at, updated_at\nFROM public.job_leases ORDER BY lease_name;',
  Q09: 'SELECT id, active_model_name, active_model_version, active_dimensions,\n pending_model_name, pending_model_version, pending_dimensions,\n cutover_in_progress, cutover_started_at, updated_at\nFROM public.embedding_coordination ORDER BY id;',
  Q10a: 'SELECT status, count(*)::text AS count FROM public.pipeline_runs GROUP BY status ORDER BY status;',
  Q10b: "SELECT id, pipeline_name, status, started_at, heartbeat_at, completed_at\nFROM public.pipeline_runs WHERE status='RUNNING' ORDER BY started_at,id;",
  Q11: "SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname='public' ORDER BY tablename;",
  Q13a: "SELECT table_name,column_name,ordinal_position,data_type,udt_name,is_nullable,column_default\nFROM information_schema.columns WHERE table_schema='public' ORDER BY table_name,ordinal_position;",
  Q13b: "SELECT c.relname,p.conname,pg_get_constraintdef(p.oid) AS definition\nFROM pg_catalog.pg_constraint p JOIN pg_catalog.pg_class c ON c.oid=p.conrelid\nJOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace\nWHERE n.nspname='public' ORDER BY c.relname,p.conname;",
  Q13c: "SELECT tablename,indexname,indexdef FROM pg_catalog.pg_indexes\nWHERE schemaname='public' ORDER BY tablename,indexname;",
  Q13d: "SELECT c.relname,t.tgname,t.tgenabled,pg_get_triggerdef(t.oid) AS definition\nFROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid\nJOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace\nWHERE n.nspname='public' AND NOT t.tgisinternal ORDER BY c.relname,t.tgname;",
  Q13e: "SELECT p.proname,pg_get_function_identity_arguments(p.oid) AS arguments,\n pg_get_functiondef(p.oid) AS definition\nFROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace\nWHERE n.nspname='public' AND p.prokind='f'\nORDER BY p.proname,pg_get_function_identity_arguments(p.oid);",
  Q13f: 'SELECT extname,extversion FROM pg_catalog.pg_extension ORDER BY extname;',
  Q14a: 'SELECT count(*)::text AS vector_rows FROM public.media_embeddings;',
  Q14b: "SELECT 'MOVIE' AS media,provenance,count(*)::text AS count\nFROM public.movies GROUP BY provenance\nUNION ALL\nSELECT 'TV',provenance,count(*)::text FROM public.tv_shows GROUP BY provenance\nORDER BY media,provenance;",
  Q15: 'ROLLBACK;',
  'Q12:_GenreToMovie':
    "SELECT count(*)::text AS count, encode(sha256(convert_to(coalesce(string_agg(row_hash,'' ORDER BY row_hash COLLATE \"C\"),''),'UTF8')),'hex') AS hash FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash FROM public.\"_GenreToMovie\" t) rows;",
  'Q12:_GenreToTvShow':
    "SELECT count(*)::text AS count, encode(sha256(convert_to(coalesce(string_agg(row_hash,'' ORDER BY row_hash COLLATE \"C\"),''),'UTF8')),'hex') AS hash FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash FROM public.\"_GenreToTvShow\" t) rows;",
  'Q12:_KeywordToMovie':
    "SELECT count(*)::text AS count, encode(sha256(convert_to(coalesce(string_agg(row_hash,'' ORDER BY row_hash COLLATE \"C\"),''),'UTF8')),'hex') AS hash FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash FROM public.\"_KeywordToMovie\" t) rows;",
  'Q12:_KeywordToTvShow':
    "SELECT count(*)::text AS count, encode(sha256(convert_to(coalesce(string_agg(row_hash,'' ORDER BY row_hash COLLATE \"C\"),''),'UTF8')),'hex') AS hash FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash FROM public.\"_KeywordToTvShow\" t) rows;",
  'Q12:_prisma_migrations':
    "SELECT count(*)::text AS count, encode(sha256(convert_to(coalesce(string_agg(row_hash,'' ORDER BY row_hash COLLATE \"C\"),''),'UTF8')),'hex') AS hash FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash FROM public.\"_prisma_migrations\" t) rows;",
  'Q12:embedding_coordination':
    "SELECT count(*)::text AS count, encode(sha256(convert_to(coalesce(string_agg(row_hash,'' ORDER BY row_hash COLLATE \"C\"),''),'UTF8')),'hex') AS hash FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash FROM public.\"embedding_coordination\" t) rows;",
  'Q12:episode_progress':
    "SELECT count(*)::text AS count, encode(sha256(convert_to(coalesce(string_agg(row_hash,'' ORDER BY row_hash COLLATE \"C\"),''),'UTF8')),'hex') AS hash FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash FROM public.\"episode_progress\" t) rows;",
  'Q12:episodes':
    "SELECT count(*)::text AS count, encode(sha256(convert_to(coalesce(string_agg(row_hash,'' ORDER BY row_hash COLLATE \"C\"),''),'UTF8')),'hex') AS hash FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash FROM public.\"episodes\" t) rows;",
  'Q12:genres':
    "SELECT count(*)::text AS count, encode(sha256(convert_to(coalesce(string_agg(row_hash,'' ORDER BY row_hash COLLATE \"C\"),''),'UTF8')),'hex') AS hash FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash FROM public.\"genres\" t) rows;",
  'Q12:job_leases':
    "SELECT count(*)::text AS count, encode(sha256(convert_to(coalesce(string_agg(row_hash,'' ORDER BY row_hash COLLATE \"C\"),''),'UTF8')),'hex') AS hash FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash FROM public.\"job_leases\" t) rows;",
  'Q12:keywords':
    "SELECT count(*)::text AS count, encode(sha256(convert_to(coalesce(string_agg(row_hash,'' ORDER BY row_hash COLLATE \"C\"),''),'UTF8')),'hex') AS hash FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash FROM public.\"keywords\" t) rows;",
  'Q12:media_embeddings':
    "SELECT count(*)::text AS count, encode(sha256(convert_to(coalesce(string_agg(row_hash,'' ORDER BY row_hash COLLATE \"C\"),''),'UTF8')),'hex') AS hash FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash FROM public.\"media_embeddings\" t) rows;",
  'Q12:movies':
    "SELECT count(*)::text AS count, encode(sha256(convert_to(coalesce(string_agg(row_hash,'' ORDER BY row_hash COLLATE \"C\"),''),'UTF8')),'hex') AS hash FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash FROM public.\"movies\" t) rows;",
  'Q12:person_credits':
    "SELECT count(*)::text AS count, encode(sha256(convert_to(coalesce(string_agg(row_hash,'' ORDER BY row_hash COLLATE \"C\"),''),'UTF8')),'hex') AS hash FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash FROM public.\"person_credits\" t) rows;",
  'Q12:persons':
    "SELECT count(*)::text AS count, encode(sha256(convert_to(coalesce(string_agg(row_hash,'' ORDER BY row_hash COLLATE \"C\"),''),'UTF8')),'hex') AS hash FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash FROM public.\"persons\" t) rows;",
  'Q12:pipeline_runs':
    "SELECT count(*)::text AS count, encode(sha256(convert_to(coalesce(string_agg(row_hash,'' ORDER BY row_hash COLLATE \"C\"),''),'UTF8')),'hex') AS hash FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash FROM public.\"pipeline_runs\" t) rows;",
  'Q12:provenance_backfill_chunks':
    "SELECT count(*)::text AS count, encode(sha256(convert_to(coalesce(string_agg(row_hash,'' ORDER BY row_hash COLLATE \"C\"),''),'UTF8')),'hex') AS hash FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash FROM public.\"provenance_backfill_chunks\" t) rows;",
  'Q12:season_ratings':
    "SELECT count(*)::text AS count, encode(sha256(convert_to(coalesce(string_agg(row_hash,'' ORDER BY row_hash COLLATE \"C\"),''),'UTF8')),'hex') AS hash FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash FROM public.\"season_ratings\" t) rows;",
  'Q12:seasons':
    "SELECT count(*)::text AS count, encode(sha256(convert_to(coalesce(string_agg(row_hash,'' ORDER BY row_hash COLLATE \"C\"),''),'UTF8')),'hex') AS hash FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash FROM public.\"seasons\" t) rows;",
  'Q12:system_configs':
    "SELECT count(*)::text AS count, encode(sha256(convert_to(coalesce(string_agg(row_hash,'' ORDER BY row_hash COLLATE \"C\"),''),'UTF8')),'hex') AS hash FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash FROM public.\"system_configs\" t) rows;",
  'Q12:tv_shows':
    "SELECT count(*)::text AS count, encode(sha256(convert_to(coalesce(string_agg(row_hash,'' ORDER BY row_hash COLLATE \"C\"),''),'UTF8')),'hex') AS hash FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash FROM public.\"tv_shows\" t) rows;",
  'Q12:user_library_entries':
    "SELECT count(*)::text AS count, encode(sha256(convert_to(coalesce(string_agg(row_hash,'' ORDER BY row_hash COLLATE \"C\"),''),'UTF8')),'hex') AS hash FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash FROM public.\"user_library_entries\" t) rows;",
  'Q12:users':
    "SELECT count(*)::text AS count, encode(sha256(convert_to(coalesce(string_agg(row_hash,'' ORDER BY row_hash COLLATE \"C\"),''),'UTF8')),'hex') AS hash FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash FROM public.\"users\" t) rows;",
  'Q12:viewing_events':
    "SELECT count(*)::text AS count, encode(sha256(convert_to(coalesce(string_agg(row_hash,'' ORDER BY row_hash COLLATE \"C\"),''),'UTF8')),'hex') AS hash FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash FROM public.\"viewing_events\" t) rows;",
});
export const INSPECTION_TABLES: readonly string[] = Object.freeze([
  '_GenreToMovie',
  '_GenreToTvShow',
  '_KeywordToMovie',
  '_KeywordToTvShow',
  '_prisma_migrations',
  'embedding_coordination',
  'episode_progress',
  'episodes',
  'genres',
  'job_leases',
  'keywords',
  'media_embeddings',
  'movies',
  'person_credits',
  'persons',
  'pipeline_runs',
  'provenance_backfill_chunks',
  'season_ratings',
  'seasons',
  'system_configs',
  'tv_shows',
  'user_library_entries',
  'users',
  'viewing_events',
]);
export const INSPECTION_MIGRATIONS: readonly Readonly<{ name: string; checksum: string }>[] =
  Object.freeze(
    [
      {
        name: '20261105000000_init_pgvector',
        checksum: '9c09264cee1abff0b0eb52d2c3f7f66aa6cab4b85a3bbd779e876186ec343238',
      },
      {
        name: '20261106000000_catalogue_foundation',
        checksum: 'a1c24791ccfcf876cc4dfac823d0dc628bc2c4e9b70dd29dd4a911e6fbd26f95',
      },
      {
        name: '20261106232000_catalogue_constraints_alignment',
        checksum: '60c7758ec97e1b7dc383190a26831e66172890dd969a0d993dba203f1c6b4cbc',
      },
      {
        name: '20261107154129_phase3_models',
        checksum: '9e52968d2cc15e511fbc90fa60235706bc624f19a4f7c01605aef15008eaa220',
      },
      {
        name: '20261107154249_phase3_integrity',
        checksum: 'a335c301972b86f523654aaf85ef2827ea74c24c0fc02abcef1f889901e8a5d5',
      },
      {
        name: '20261117223000_episode_progress_watched_at_nullable',
        checksum: '98d5e5709bbaa35b40e6a602bbb41ea3f229b16213070bf7d739780a5e49b03d',
      },
      {
        name: '20261127055711_observability_pipeline_runs',
        checksum: 'c1c123375cb92e8ad791058cafa46f372fc1d6e1c07ee60c853f232fbcfbb422',
      },
      {
        name: '20261127055800_observability_pipeline_runs_integrity',
        checksum: 'bec485b1c2f5e5f5b526097ec41313ddf8420a25e58ebb4e2f6af5046bba1fe3',
      },
      {
        name: '20261127183000_stage5_1_m1a_schema',
        checksum: 'd6e5ad1b8399a0a5510cd0949e8c1d6fcb7c34565b9cd2969065e1b1d0f58ecf',
      },
      {
        name: '20261127183100_stage5_1_m1a_triggers_and_cutover',
        checksum: '81a05982c050d8e4a7a42c276523659d108ef796d4e7703a7d4ac82055c1245c',
      },
      {
        name: '20261130140000_m1c_provenance_backfill_chunks',
        checksum: '9a8d65ffdda2a26f3fa230ab7d1727ab190f20335696d76d185be45f450309d3',
      },
      {
        name: '20261130160000_m1c_atomic_recovery',
        checksum: '024fc367f18383a85d08c0032f3a9b16388fa363c6b2ac0e0c4603efc51c8c6a',
      },
    ].map((row) => Object.freeze(row)),
  );
