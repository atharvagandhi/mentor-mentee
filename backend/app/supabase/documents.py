"""Document access backed by the Lumina tables in Supabase Postgres."""
from contextlib import contextmanager
from contextvars import ContextVar
from functools import wraps
from uuid import uuid4

import psycopg
from psycopg.types.json import Jsonb

from app.config import settings

_connection = ContextVar("lumina_connection", default=None)


@contextmanager
def connection():
    existing = _connection.get()
    if existing is not None:
        yield existing
        return
    url = settings.SUPABASE_DB_URL or settings.SUPABASE_MIGRATION_DB_URL
    if not url:
        raise RuntimeError("Supabase database connection is not configured")
    with psycopg.connect(url, connect_timeout=15) as conn:
        yield conn


def merge_maps(old, new):
    result = dict(old or {})
    for key, value in new.items():
        result[key] = merge_maps(result.get(key), value) if isinstance(value, dict) and isinstance(result.get(key), dict) else value
    return result


class Snapshot:
    def __init__(self, ref, data):
        self.reference = ref
        self.id = ref.id
        self._data = data
        self.exists = data is not None

    def to_dict(self):
        return self._data

    def get(self, field):
        value = self._data
        for part in field.split("."):
            value = value.get(part) if isinstance(value, dict) else None
        return value


class Collection:
    def __init__(self, path):
        self.path = path
        self.id = path.split("/")[-1]

    def document(self, doc_id=None):
        return Document(self, str(doc_id or uuid4().hex))

    def add(self, data):
        ref = self.document()
        ref.create(data)
        return None, ref

    def where(self, field_path=None, op_string=None, value=None, *, filter=None):
        return Query(self).where(field_path, op_string, value, filter=filter)

    def order_by(self, field, direction=None):
        return Query(self).order_by(field, direction)

    def limit(self, n):
        return Query(self).limit(n)

    def stream(self):
        return Query(self).stream()

    def get(self):
        return list(self.stream())


class Document:
    def __init__(self, parent, doc_id):
        self.parent, self.id = parent, doc_id
        self.path = parent.path + "/" + doc_id

    def collection(self, name):
        return Collection(self.path + "/" + name)

    def get(self, transaction=None):
        with connection() as conn:
            row = conn.execute(
                "select data from public.lumina_documents where collection_path=%s and document_id=%s"
                + (" for update" if transaction else ""), (self.parent.path, self.id)
            ).fetchone()
        return Snapshot(self, row[0] if row else None)

    def set(self, data, merge=False):
        with connection() as conn:
            if merge:
                # Lock even absent rows so concurrent merges cannot overwrite each other.
                conn.execute("select pg_advisory_xact_lock(hashtextextended(%s, 0))", (self.path,))
                current = self.get().to_dict() if _connection.get() else None
                if current is None:
                    row = conn.execute("select data from public.lumina_documents where collection_path=%s and document_id=%s", (self.parent.path, self.id)).fetchone()
                    current = row[0] if row else {}
                data = merge_maps(current, data)
            conn.execute("""insert into public.lumina_documents(collection_path,document_id,data)
                values (%s,%s,%s) on conflict(collection_path,document_id)
                do update set data=excluded.data, updated_at=now()""",
                (self.parent.path, self.id, Jsonb(data)))

    def create(self, data):
        with connection() as conn:
            conn.execute("insert into public.lumina_documents(collection_path,document_id,data) values (%s,%s,%s)",
                         (self.parent.path, self.id, Jsonb(data)))

    def update(self, data):
        with connection() as conn:
            result = conn.execute("""update public.lumina_documents set data=data || %s, updated_at=now()
                where collection_path=%s and document_id=%s""", (Jsonb(data), self.parent.path, self.id))
            if not result.rowcount:
                raise KeyError(self.path)

    def delete(self):
        with connection() as conn:
            conn.execute("delete from public.lumina_documents where collection_path=%s and document_id=%s",
                         (self.parent.path, self.id))


class Query:
    def __init__(self, collection, filters=(), ordering=None, maximum=None):
        self.collection, self.filters, self.ordering, self.maximum = collection, filters, ordering, maximum

    def where(self, field_path=None, op_string=None, value=None, *, filter=None):
        if filter is not None:
            field_path, op_string, value = filter.field_path, filter.op_string, filter.value
        return Query(self.collection, self.filters + ((field_path, op_string, value),), self.ordering, self.maximum)

    def order_by(self, field, direction=None):
        return Query(self.collection, self.filters, (field, direction), self.maximum)

    def limit(self, n):
        return Query(self.collection, self.filters, self.ordering, n)

    def stream(self):
        statement = "select document_id,data from public.lumina_documents where collection_path=%s"
        args = [self.collection.path]
        operators = {"==": "=", "!=": "<>", "<": "<", "<=": "<=", ">": ">", ">=": ">="}
        for field, op, value in self.filters:
            if op in operators:
                statement += " and (data #> %s::text[]) " + operators[op] + " %s::jsonb"
                args.extend([field.split("."), Jsonb(value)])
            elif op == "array-contains":
                statement += " and (data #> %s::text[]) @> %s::jsonb"
                args.extend([field.split("."), Jsonb([value])])
            elif op in ("in", "array-contains-any"):
                parts = []
                for item in value:
                    parts.append("(data #> %s::text[]) = %s::jsonb" if op == "in" else "(data #> %s::text[]) @> %s::jsonb")
                    args.extend([field.split("."), Jsonb(item if op == "in" else [item])])
                statement += " and (" + (" or ".join(parts) or "false") + ")"
            else:
                raise ValueError("Unsupported query operator: " + str(op))
        if self.ordering:
            field, direction = self.ordering
            statement += " order by (data #> %s::text[]) " + ("desc" if "DESC" in str(direction).upper() else "asc") + " nulls last"
            args.append(field.split("."))
        else:
            statement += " order by document_id"
        if self.maximum is not None:
            statement += " limit %s"
            args.append(int(self.maximum))
        with connection() as conn:
            rows = conn.execute(statement, args).fetchall()
        return iter(Snapshot(self.collection.document(id), data) for id, data in rows)

    def get(self):
        return list(self.stream())


class Batch:
    def __init__(self):
        self.operations = []

    def set(self, ref, data, merge=False):
        self.operations.append(lambda: ref.set(data, merge=merge))

    def update(self, ref, data):
        self.operations.append(lambda: ref.update(data))

    def delete(self, ref):
        self.operations.append(ref.delete)

    def commit(self):
        if _connection.get():
            for op in self.operations:
                op()
            return
        url = settings.SUPABASE_DB_URL or settings.SUPABASE_MIGRATION_DB_URL
        with psycopg.connect(url, connect_timeout=15) as conn:
            token = _connection.set(conn)
            try:
                for op in self.operations:
                    op()
            finally:
                _connection.reset(token)


class Transaction:
    def set(self, ref, data, merge=False):
        ref.set(data, merge=merge)

    def update(self, ref, data):
        ref.update(data)


def transactional(fn):
    @wraps(fn)
    def wrapped(transaction, *args, **kwargs):
        url = settings.SUPABASE_DB_URL or settings.SUPABASE_MIGRATION_DB_URL
        with psycopg.connect(url, connect_timeout=15) as conn:
            token = _connection.set(conn)
            try:
                return fn(transaction, *args, **kwargs)
            finally:
                _connection.reset(token)
    return wrapped


class Database:
    def collection(self, name):
        return Collection(name)

    def batch(self):
        return Batch()

    def transaction(self):
        return Transaction()
