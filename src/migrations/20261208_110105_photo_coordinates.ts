import { sql, type MigrateDownArgs, type MigrateUpArgs } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE public.media ADD COLUMN photo_coordinates jsonb;
    DO $photo_coordinates$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM pg_catalog.pg_roles
        WHERE rolname IN ('anon', 'authenticated') AND (
          has_column_privilege(oid, 'public.media', 'photo_coordinates', 'SELECT') OR
          has_column_privilege(oid, 'public.media', 'photo_coordinates', 'INSERT') OR
          has_column_privilege(oid, 'public.media', 'photo_coordinates', 'UPDATE')
        )
      ) OR EXISTS (
        SELECT 1 FROM pg_catalog.pg_class
        CROSS JOIN LATERAL aclexplode(relacl) acl
        WHERE oid = 'public.media'::regclass AND acl.grantee = 0
          AND acl.privilege_type IN ('SELECT', 'INSERT', 'UPDATE')
      ) THEN
        RAISE EXCEPTION 'Public Data API access to private Media coordinates';
      END IF;
    END
    $photo_coordinates$;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DO $photo_coordinates$
    BEGIN
      IF EXISTS (SELECT 1 FROM public.media WHERE photo_coordinates IS NOT NULL) THEN
        RAISE EXCEPTION 'Media coordinates must be preserved before dropping the column';
      END IF;
    END
    $photo_coordinates$;
    ALTER TABLE public.media DROP COLUMN photo_coordinates;
  `)
}
