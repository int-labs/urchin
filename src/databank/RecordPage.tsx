import { Alert, Breadcrumb, Button, Card, CardHeader, ConfirmDialog, PageHeader, Skeleton, Text, useToast } from "@stratagem/design-system";
import { Archive, FilePlus2, Save, Send, Trash2 } from "@stratagem/design-system/icons";
import { useEffect, useState } from "react";
import { archive, can, create, getOne, isLibrary, newDraftFrom, promptPreview, publish, remove, update, type CollectionSchema, type Doc, type Field, type PromptPreview } from "./api";
import { describeError, StatusBadge } from "./CollectionPage";
import { FieldInput, labelOf } from "./FieldInput";
import { go, hrefOf } from "./router";
import { useLabeler, useLoadRelated, useStore } from "./store";

// One record: a form built from the schema. New records show writable fields only;
// existing ones show everything, with what the role or status can't change read-only.

type Values = Record<string, unknown>;

export function RecordPage({ schema, id }: { schema: CollectionSchema; id: string }) {
  const isNew = id === "new";
  const { access, rows, refresh } = useStore();
  const labeler = useLabeler();
  const toast = useToast();
  useLoadRelated(schema.name);

  const cached = rows(schema.name)?.find((d) => d._id === id);
  const [doc, setDoc] = useState<Doc | null>(isNew ? null : cached ?? null);
  const [values, setValues] = useState<Values>(() => (cached ? { ...cached } : {}));
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [preview, setPreview] = useState<PromptPreview | null>(null);

  // A record opened from a link may not be in the list cache yet
  useEffect(() => {
    if (isNew || cached) return;
    getOne(schema.name, id)
      .then((d) => {
        setDoc(d);
        setValues({ ...d });
      })
      .catch((err) => setLoadError(describeError(err)));
  }, [schema.name, id, isNew, cached]);

  // Keeps the form in step after a publish or archive refreshes the cache
  useEffect(() => {
    if (cached) {
      setDoc(cached);
      setValues({ ...cached });
    }
  }, [cached]);

  const isDraftable = Boolean(schema.versionOf);
  const locked = isDraftable && !isNew && doc?.status !== "draft";
  const canEdit = isNew ? can(access, "create", schema.name) : can(access, "update", schema.name) && !locked && !schema.readOnly;
  const parentField = schema.versionOf ? `${schema.versionOf}_id` : null;

  const fields = schema.fields.filter((f) => f.name !== "position" && (!isNew || f.writable));
  const editable = (f: Field) => canEdit && f.writable && !(f.name === parentField && !isNew);

  // What Save sends: on create every filled field, on edit only what differs from the record
  const changes: Values = {};
  for (const f of fields) {
    if (!editable(f)) continue;
    const v = values[f.name];
    if (isNew ? v !== undefined : JSON.stringify(v) !== JSON.stringify(doc?.[f.name])) changes[f.name] = v;
  }

  const dirty = Object.keys(changes).length > 0;
  const missing = isNew ? fields.filter((f) => f.required && editable(f) && !f.nullable && (values[f.name] === undefined || values[f.name] === "")) : [];

  async function save() {
    setSaving(true);
    setSaveError(null);
    try {
      const saved = isNew ? await create(schema, changes) : await update(schema.name, id, changes);
      await refresh(schema.name);
      toast.success(isNew ? "Created" : "Saved");
      if (isNew) go(schema.name, saved._id);
    } catch (err) {
      setSaveError(describeError(err));
    } finally {
      setSaving(false);
    }
  }

  async function act(work: () => Promise<Doc | null>, done: string) {
    setSaveError(null);
    try {
      const result = await work();
      await refresh(schema.name);
      toast.success(done);
      return result;
    } catch (err) {
      setSaveError(describeError(err));
      return null;
    }
  }

  const loadPreview = () => {
    promptPreview(id).then(setPreview).catch((err) => setSaveError(describeError(err)));
  };
  useEffect(() => {
    if (schema.name === "databank_version" && !isNew) loadPreview();
  }, [schema.name, id, isNew, doc]);

  if (loadError) return <Alert tone="danger" title="Couldn't open this record">{loadError}</Alert>;
  if (!isNew && !doc) return <Skeleton className="h-64" />;

  const title = isNew ? `New ${labelOf(schema.name).toLowerCase()}` : labeler(schema.name, doc ?? undefined);
  const admin = can(access, "update", schema.name) && !schema.readOnly;

  return (
    <>
      <PageHeader
        breadcrumb={<Breadcrumb items={[{ label: schema.label, href: hrefOf(schema.name) }, { label: isNew ? "New" : "Details" }]} />}
        title={title}
        addon={doc ? <StatusBadge status={doc.status} /> : null}
        actions={
          <div className="flex flex-wrap gap-2">
            {isDraftable && !isNew && admin && doc?.status === "draft" ? (
              <Button variant="outline" iconStart={Send} onClick={() => void act(() => publish(schema.name, id), "Published")}>
                Publish
              </Button>
            ) : null}
            {isDraftable && !isNew && admin && doc?.status !== "archived" ? (
              <Button variant="outline" iconStart={Archive} onClick={() => void act(() => archive(schema.name, id), "Archived")}>
                Archive
              </Button>
            ) : null}
            {isDraftable && !isNew && doc && can(access, "create", schema.name) ? (
              <Button
                variant="outline"
                iconStart={FilePlus2}
                onClick={() =>
                  void act(() => newDraftFrom(schema, doc), "New draft started").then((d) => {
                    if (d) go(schema.name, d._id);
                  })
                }
              >
                New draft from this
              </Button>
            ) : null}
            {isLibrary(schema.name) && !isNew && can(access, "delete", schema.name) ? (
              <Button variant="outline" iconStart={Trash2} onClick={() => setConfirmDelete(true)}>
                Delete
              </Button>
            ) : null}
          </div>
        }
      />

      {locked ? (
        <Alert tone="info" title={`This version is ${String(doc?.status)}`}>
          Published and archived versions never change. Start a new draft from it to make changes.
        </Alert>
      ) : null}
      {!canEdit && !locked && !isNew ? <Alert tone="info">Your role can view this but not change it.</Alert> : null}
      {saveError ? (
        <Alert tone="danger" title="Not saved" onDismiss={() => setSaveError(null)}>
          {saveError}
        </Alert>
      ) : null}

      <Card>
        <form
          className="flex flex-col gap-6"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {fields.map((f) => (
            <FieldInput
              key={f.name}
              field={f}
              value={values[f.name]}
              readOnly={!editable(f)}
              onChange={(v) => setValues((prev) => ({ ...prev, [f.name]: v }))}
            />
          ))}
          {canEdit ? (
            <div className="flex items-center gap-3">
              <Button type="submit" iconStart={Save} disabled={!dirty || missing.length > 0} status={saving ? "loading" : "idle"}>
                {isNew ? "Create" : "Save changes"}
              </Button>
              {missing.length ? <Text tone="subtle">Required: {missing.map((f) => labelOf(f.name)).join(", ")}</Text> : null}
            </div>
          ) : null}
        </form>
      </Card>

      {preview ? <PromptPanel preview={preview} onRefresh={loadPreview} /> : null}

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        tone="danger"
        title={`Delete this ${labelOf(schema.name).toLowerCase()}?`}
        description="It is removed for good. Anything still using it blocks the delete."
        confirmLabel="Delete"
        onConfirm={async () => {
          try {
            await remove(schema.name, id);
            await refresh(schema.name);
            toast.success("Deleted");
            go(schema.name);
          } catch (err) {
            // Shown on the page, where the "still in use" list has room
            setSaveError(describeError(err));
            setConfirmDelete(false);
          }
        }}
      />
    </>
  );
}

// The exact instructions this databank version would send, and what blocks publishing
function PromptPanel({ preview, onRefresh }: { preview: PromptPreview; onRefresh: () => void }) {
  return (
    <Card>
      <CardHeader
        title="Interviewer prompt"
        description={`SHA-256 ${preview.hash.slice(0, 16)}…`}
        actions={
          <Button variant="text" onClick={onRefresh}>
            Refresh
          </Button>
        }
      />
      {preview.problems.length ? (
        <Alert tone="warning" title="Not ready to publish">
          <ul className="list-disc ps-5">
            {preview.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </Alert>
      ) : (
        <Alert tone="success">Ready to publish.</Alert>
      )}
      <pre className="overflow-x-auto rounded-lg bg-surface-panel p-4 type-body whitespace-pre-wrap text-fg-body">{preview.text}</pre>
    </Card>
  );
}
