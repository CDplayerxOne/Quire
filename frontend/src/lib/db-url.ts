const DRIVER_SUFFIX = /^(postgres(?:ql)?)\+(?:psycopg2?|asyncpg):\/\//;
const POSTGRES_SCHEME = /^postgres(?:ql)?:\/\//;

/**
 * Turns the backend's SQLAlchemy-style DATABASE_URL (`postgresql+psycopg://…`)
 * into the plain form node-postgres expects, so both apps share one variable.
 */
export function toPgConnectionString(url: string | undefined): string {
  const trimmed = url?.trim();
  if (!trimmed) {
    throw new Error("Set DATABASE_URL to a Postgres connection string.");
  }
  const plain = trimmed.replace(DRIVER_SUFFIX, "$1://");
  if (!POSTGRES_SCHEME.test(plain)) {
    throw new Error("DATABASE_URL must be a postgres:// or postgresql:// URL.");
  }
  return plain;
}
