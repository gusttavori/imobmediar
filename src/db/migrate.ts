
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as dotenv from 'dotenv';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import * as schema from './schema.ts';
import { syncRbacPermissions } from '../server/services/provision.ts';

dotenv.config();

interface MigrationOptions {
  migrationsFolder?: string;
}

/**
 * Executa as migrations do Drizzle e sincroniza as permissões RBAC.
 *
 * Para um banco novo, aplica todo o histórico de migrations,
 * começando pela 0000_baseline_schema.
 *
 * Não tenta registrar automaticamente uma baseline em bancos
 * preexistentes sem histórico de migrations.
 */
export async function runMigrations(
  options: MigrationOptions = {}
) {
  const migrationsFolder = path.resolve(
    process.cwd(),
    options.migrationsFolder ?? './drizzle'
  );

  const connectionString =
    process.env.DATABASE_URL_UNPOOLED ??
    process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error(
      'DATABASE_URL_UNPOOLED ou DATABASE_URL deve estar configurada.'
    );
  }

  const journalPath = path.join(
    migrationsFolder,
    'meta',
    '_journal.json'
  );

  const journalRaw = await fs.readFile(journalPath, 'utf8');

  const journal = JSON.parse(journalRaw) as {
    entries: Array<{ idx: number; tag: string; when: number }>;
  };

  if (!journal.entries.length) {
    throw new Error(
      '[db:migrate] Nenhuma migration encontrada no journal.'
    );
  }

  const expectedBaseline = journal.entries.find(
    (entry) => entry.idx === 0
  );

  if (!expectedBaseline) {
    throw new Error(
      '[db:migrate] Migration baseline não encontrada.'
    );
  }

  const baselinePath = path.join(
    migrationsFolder,
    `${expectedBaseline.tag}.sql`
  );

  await fs.access(baselinePath);

  const adminPool = new Pool({
    connectionString,
    max: 3,
    connectionTimeoutMillis: 15000,
    ...(process.env.DATABASE_URL_UNPOOLED
      ? { ssl: { rejectUnauthorized: true } }
      : {}),
  });

  try {
    const client = await adminPool.connect();

    try {
      const databaseCheck = await client.query<{
        current_database: string;
        current_user: string;
      }>(
        `SELECT current_database(), current_user`
      );

      console.info(
        `[db:migrate] Banco: ${databaseCheck.rows[0].current_database}; ` +
        `usuário: ${databaseCheck.rows[0].current_user}.`
      );

      const migrationTable = await client.query<{ exists: string | null }>(
        `SELECT to_regclass('drizzle.__drizzle_migrations') AS exists`
      );

      const businessTables = await client.query<{ count: number }>(`
        SELECT count(*)::int AS count
        FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_type = 'BASE TABLE'
      `);

      if (
        !migrationTable.rows[0]?.exists &&
        businessTables.rows[0].count > 0
      ) {
        throw new Error(
          '[db:migrate] O banco já possui tabelas, mas não possui ' +
          'histórico do Drizzle. Interrompendo para evitar inconsistências.'
        );
      }

      if (migrationTable.rows[0]?.exists) {
        const history = await client.query<{ count: number }>(
          `SELECT count(*)::int AS count
           FROM "drizzle"."__drizzle_migrations"`
        );

        if (
          history.rows[0].count === 0 &&
          businessTables.rows[0].count > 0
        ) {
          throw new Error(
            '[db:migrate] Existem tabelas de negócio sem histórico ' +
            'de migrations. Verifique o banco antes de continuar.'
          );
        }
      }
    } finally {
      client.release();
    }

    const adminDb = drizzle(adminPool, { schema });

    console.info(
      `[db:migrate] Aplicando migrations em ${migrationsFolder}.`
    );

    await migrate(adminDb, { migrationsFolder });

    const syncResult = await adminDb.transaction(
      async (tx) => syncRbacPermissions({}, tx)
    );

    const applied = await adminPool.query<{
      id: number;
      hash: string;
      created_at: string;
    }>(
      `SELECT id, hash, created_at
       FROM "drizzle"."__drizzle_migrations"
       ORDER BY id ASC`
    );

    console.info(
      `[db:migrate] Concluído com ${applied.rows.length} migration(s). ` +
      `Permissões sincronizadas: ${syncResult.permissionCount}; ` +
      `papéis verificados: ${syncResult.syncedRoleCount}.`
    );

    return {
      appliedMigrations: applied.rows,
      syncResult,
    };
  } finally {
    await adminPool.end();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  runMigrations()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(
        '[db:migrate] Falha ao aplicar migrations:',
        err
      );
      process.exit(1);
    });
}
