import os
from logging.config import fileConfig

from alembic import context
from dotenv import load_dotenv
from sqlalchemy import create_engine, pool
from sqlmodel import SQLModel

from app.db.migration_filters import include_object

# Imported for their side effect: registering the tables on SQLModel.metadata
# so autogenerate can see them.
from app.db.models import File, User, Workspace  # noqa: F401

load_dotenv(os.path.join(os.path.dirname(__file__), "..", ".env"))

config = context.config

if config.config_file_name is not None:
    try:
        fileConfig(config.config_file_name)
    except KeyError:
        pass

config.set_main_option(
    "sqlalchemy.url",
    os.getenv("DATABASE_URL", "postgresql+psycopg://postgres:postgres@localhost:5432/rezero"),
)

target_metadata = SQLModel.metadata


def run_migrations_offline() -> None:
    url = config.get_main_option("sqlalchemy.url")
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        include_object=include_object,
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    database_url = str(config.get_main_option("sqlalchemy.url"))
    connectable = create_engine(database_url, poolclass=pool.NullPool)

    with connectable.connect() as connection:
        # include_object keeps autogenerate away from Better Auth's auth_*
        # tables: migrations create them, but they have no SQLModel models.
        context.configure(
            connection=connection,
            target_metadata=target_metadata,
            include_object=include_object,
        )
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
