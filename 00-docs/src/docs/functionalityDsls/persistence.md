# Persistence

A _Persistence Worker_ is a [Custom Worker](worker.md#custom-worker) that keeps its own data: entities
stored as JSON, with optimistic locking and an audit log of every change.
The store is an interface of `orchescala-worker` (`EntityStore`); `orchescala-persistence-postgres` implements it on PostgreSQL.

Like every worker it runs as a step in a process and synchronously through the gateway (`/worker/{topic}`).
A call is one transaction - consistency across calls is the job of the process.

## Entities

`EntityDef` says how an entity is stored: its table, its id and the key fields that can be queried.

```scala
import orchescala.worker.persistence.*

case class Note(id: String, customerNr: String, text: String)
object Note:
  given InOutCodec[Note] = deriveInOutCodec
  lazy val entity = EntityDef[Note]("note", _.id, n => Map("customerNr" -> n.customerNr))
```

- The entity itself is stored as JSON (`payload`), the key fields additionally in `keys` (indexed) -
  so a query needs no SQL per entity.
- Table names: lower case letters, digits and `_`, starting with a letter, at most 54 characters,
  not ending with `_history` (that is the audit log of the table).

What you read is a `Stored[E]`: the entity with its `id`, `version` and `createdAt`/`createdBy`/`updatedAt`/`updatedBy`.

## PersistenceWorkerDsl

A worker extends `PersistenceWorkerDsl[In, Out]` (a `CustomWorkerDsl` with access to the store)
and uses these methods in `runWorkZIO`:

| Method | What it does |
|---|---|
| `get(entity, id)` | the entity, if there is one |
| `getExisting(entity, id)` | like `get`, a missing entity is an error |
| `query(entity, keys, limit = 100)` | all entities whose key fields contain `keys`, newest change first |
| `save(entity, value, expectedVersion = None)` | creates the entity (`None`) or updates the version the caller read |
| `delete(entity, id, expectedVersion = None)` | deletes it - only the given version, if there is one |
| `history(entity, id, limit)` | the audit log: the newest changes with user and time, oldest first |

The store comes from the base worker of your company or project - the project worker only says what to do:

```scala
import orchescala.persistence.postgres.{PostgresConfig, PostgresEntityStore}

object CompanyStore:
  lazy val store: EntityStore = PostgresEntityStore.app(PostgresConfig.fromEnv("MYAPP_DB"))

trait CompanyPersistenceWorkerDsl[In <: Product: InOutCodec, Out <: Product: InOutCodec]
    extends CompanyWorker[In, Out], PersistenceWorkerDsl[In, Out]:
  protected def entityStore: EntityStore = CompanyStore.store

class SaveNoteWorker extends CompanyPersistenceWorkerDsl[In, Out]:
  lazy val customTask = example

  override def runWorkZIO(in: In): RunWorkZIOOutput[Out] =
    save(Note.entity, in.note, in.version).map(stored => Out(stored.id, stored.version))
```

> [!NOTE]
> The helper does not generate these traits - add them to your company worker module (`03-worker`)
> and the dependency `orchescala-persistence-postgres` to its build.

### Errors

Errors of the store become a `CustomError` with one of these messages:

- `NotFound` - `note 'n1' not found` (`getExisting`)
- `VersionConflict` - the entity was changed or created by someone else in the meantime
- `Busy` - someone else changes the same entity right now; trying again later is fine
- `StoreError` - anything else (connection, an entity that no longer decodes …)

### Audit Log and User

Every change lands in the audit log of the entity (`{table}_history`), in the same transaction as the change.
The user is the `preferred_username` of the Bearer token of the request - without a token
(e.g. a step of a process) the change is recorded without user.

The token is only decoded there: it is trusted because the worker app verified it.
That holds with `TokenValidation.Jwt` / `AnyOf` in the `WorkerConfig` (see [Authentication](../gateway/02-authentication.md#token-validation)).
With `TokenValidation.PresenceOnly` the audit log records `unverified:{name}`.

## Postgres

`PostgresEntityStore` stores one table per entity (all with the same columns) plus its `_history` table:

```text
id text PK · version bigint · keys jsonb (GIN index) · payload jsonb
created_at · created_by · updated_at · updated_by
```

- `PostgresEntityStore.app(config)` - a store for the lifetime of the app (one HikariCP pool per configuration,
  closed when the JVM ends). Use it in a `lazy val` next to the base worker.
- `PostgresEntityStore.scoped(config)` - a store whose pool is closed with the scope, e.g. in tests or as a `ZLayer.scoped`.
- `checkConnection` - call it when the app starts, so a wrong URL or password shows up then and not with the first request.

### Configuration

`PostgresConfig.fromEnv("MYAPP_DB")` reads these environment variables (a set but invalid value is an error):

| Variable | Default | |
|---|---|---|
| `MYAPP_DB_URL` | - | JDBC URL, required |
| `MYAPP_DB_USER` / `MYAPP_DB_PASSWORD` | - | required |
| `MYAPP_DB_SCHEMA` | `public` | each worker app has its own schema |
| `MYAPP_DB_POOL_SIZE` | `5` | maximum HikariCP pool size |
| `MYAPP_DB_CREATE_TABLES` | `true` | create schema and tables on first use |
| `MYAPP_DB_LOCK_TIMEOUT_MILLIS` | `5000` | how long a change waits for another change of the same entity (then `Busy`) |
| `MYAPP_DB_CONNECTION_TIMEOUT_MILLIS` | `3000` | how long a request waits for a connection of the pool (at least 250) |

There are no migrations: tables and indexes are created with `CREATE … IF NOT EXISTS` on first use.
If the database user of the app has no DDL rights, set `CREATE_TABLES` to `false` and let the DBA
create them with the statements of `PostgresEntityStore.ddl(schema, table)`.
