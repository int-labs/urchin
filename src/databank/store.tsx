import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { call, getAccess, list, type Access, type CollectionSchema, type Doc } from "./api";

// Holds what every page shares: the schema, the role, and each collection's rows.
// Rows are fetched once per collection and refetched after a change.

interface Store {
  schemas: CollectionSchema[];
  access: Access | null;
  error: string | null;
  schemaOf: (name: string) => CollectionSchema | undefined;
  rows: (name: string) => Doc[] | undefined;
  load: (name: string) => void;
  refresh: (name: string) => Promise<void>;
}

const StoreContext = createContext<Store | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [schemas, setSchemas] = useState<CollectionSchema[]>([]);
  const [access, setAccess] = useState<Access | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cache, setCache] = useState<Record<string, Doc[]>>({});
  const requested = useRef(new Set<string>());

  useEffect(() => {
    Promise.all([call<CollectionSchema[]>("GET", "/schema"), getAccess()])
      .then(([s, a]) => {
        setSchemas(s);
        setAccess(a);
      })
      .catch((err: Error) => setError(err.message));
  }, []);

  const refresh = useCallback(async (name: string) => {
    requested.current.add(name);
    const docs = await list(name);
    setCache((prev) => ({ ...prev, [name]: docs }));
  }, []);

  // Loads a collection the first time a page needs it; later calls use the cache
  const load = useCallback(
    (name: string) => {
      if (requested.current.has(name)) return;
      refresh(name).catch((err: Error) => {
        requested.current.delete(name);
        setError(err.message);
      });
    },
    [refresh],
  );

  const value = useMemo<Store>(
    () => ({
      schemas,
      access,
      error,
      schemaOf: (name) => schemas.find((s) => s.name === name),
      rows: (name) => cache[name],
      load,
      refresh,
    }),
    [schemas, access, error, cache, load, refresh],
  );

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): Store {
  const store = useContext(StoreContext);
  if (!store) throw new Error("useStore must be used inside StoreProvider");
  return store;
}

// When a record was created: the first 8 hex digits of an ObjectId are its creation time in seconds
export const createdAt = (id: string) => new Date(Number.parseInt(id.slice(0, 8), 16) * 1000);

// A record's name in lists, menus and pickers: its title field, or for a version its parent's name.
// Pickers pass withStatus, so a draft and a published version can be told apart.
export function useLabeler() {
  const { schemaOf, rows } = useStore();
  return useCallback(
    (collection: string, doc: Doc | undefined, withStatus = false): string => {
      if (!doc) return "(missing)";
      const schema = schemaOf(collection);
      if (!schema) return doc._id;
      if (schema.versionOf) {
        const parentSchema = schemaOf(schema.versionOf);
        const parent = rows(schema.versionOf)?.find((p) => p._id === doc[`${schema.versionOf}_id`]);
        const parentName = parent && parentSchema ? String(parent[parentSchema.titleField] ?? "") : "";
        const own = schema.titleField !== `${schema.versionOf}_id` ? String(doc[schema.titleField] ?? "") : "";
        const when = createdAt(doc._id).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
        return [parentName, own, when, withStatus ? String(doc.status ?? "") : ""].filter(Boolean).join(" · ");
      }
      // An optional title left empty (a scenario's) gives way to the first text that is filled in
      const filled = (v: unknown) => v !== null && v !== undefined && v !== "";
      const title = doc[schema.titleField];
      if (filled(title)) return typeof title === "string" ? title : String(title);
      const fallback = schema.fields.find((f) => (f.type === "string" || f.type === "text") && filled(doc[f.name]));
      return fallback ? String(doc[fallback.name]) : `Untitled (${doc._id.slice(-6)})`;
    },
    [schemaOf, rows],
  );
}

// Every collection a page's labels depend on: the one shown, what its fields point at, and their parents
export function useLoadRelated(collection: string) {
  const { schemaOf, load, schemas } = useStore();
  useEffect(() => {
    const seen = new Set<string>();
    const visit = (name: string | null | undefined) => {
      if (!name || seen.has(name)) return;
      seen.add(name);
      const schema = schemaOf(name);
      if (!schema) return;
      load(name);
      if (schema.versionOf) visit(schema.versionOf);
      for (const f of schema.fields) if (f.ref && (f.type === "ref" || f.type === "refs")) visit(f.ref);
    };
    visit(collection);
  }, [collection, schemaOf, load, schemas]);
}
