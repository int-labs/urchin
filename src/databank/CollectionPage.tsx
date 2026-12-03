import { Badge, Button, ConfirmDialog, DataTable, EmptyState, IconButton, Menu, MenuItem, MenuSeparator, PageHeader, useToast, type DataTableColumn } from "@stratagem/design-system";
import { ArrowDown, ArrowUp, Ellipsis, FilePlus2, Inbox, Plus, Send, Trash2, Archive } from "@stratagem/design-system/icons";
import { useState } from "react";
import { archive, can, isLibrary, newDraftFrom, publish, remove, reorder, ApiError, type CollectionSchema, type Doc } from "./api";
import { DisplayValue, labelOf } from "./FieldInput";
import { go, hrefOf } from "./router";
import { useLabeler, useLoadRelated, useStore } from "./store";

// Every collection's list page, built from its schema: the title column, a few more fields,
// and per-row actions the role allows. Library rows can move up and down (their position).

const HIDDEN_COLUMNS = new Set(["position", "content_hash", "prompt_hash", "weights_snapshot"]);
const MAX_EXTRA_COLUMNS = 3;

export const STATUS_TONE = { draft: "warning", published: "success", archived: "neutral" } as const;

export function StatusBadge({ status }: { status: unknown }) {
  if (typeof status !== "string") return null;
  return <Badge tone={STATUS_TONE[status as keyof typeof STATUS_TONE] ?? "neutral"}>{status}</Badge>;
}

export function describeError(err: unknown): string {
  if (err instanceof ApiError && Array.isArray(err.details)) {
    return `${err.message}: ${err.details.map((d) => (typeof d === "string" ? d : JSON.stringify(d))).join("; ")}`;
  }
  return err instanceof Error ? err.message : String(err);
}

export function CollectionPage({ schema }: { schema: CollectionSchema }) {
  const { access, rows, refresh } = useStore();
  const labeler = useLabeler();
  const toast = useToast();
  const [deleting, setDeleting] = useState<Doc | null>(null);
  useLoadRelated(schema.name);

  const docs = rows(schema.name);
  const canCreate = !schema.readOnly && can(access, "create", schema.name);
  const canUpdate = !schema.readOnly && can(access, "update", schema.name);
  const canDelete = isLibrary(schema.name) && can(access, "delete", schema.name);

  const titleField = schema.fields.find((f) => f.name === schema.titleField);
  const extras = schema.fields
    .filter((f) => f.name !== schema.titleField && f.name !== "status" && !HIDDEN_COLUMNS.has(f.name) && f.type !== "text")
    .slice(0, MAX_EXTRA_COLUMNS);

  const columns: DataTableColumn<Doc>[] = [
    {
      id: "title",
      header: schema.versionOf ? "Version" : labelOf(schema.titleField),
      primary: true,
      className: "max-w-96 truncate",
      // Dates (a snapshot's start) need formatting; everything else is the record's name
      cell: (doc) => (titleField?.type === "date" ? <DisplayValue field={titleField} value={doc[titleField.name]} /> : labeler(schema.name, doc)),
    },
    ...extras.map<DataTableColumn<Doc>>((f) => ({
      id: f.name,
      header: labelOf(f.name),
      className: "max-w-60 truncate",
      cell: (doc) => <DisplayValue field={f} value={doc[f.name]} />,
    })),
  ];
  if (schema.fields.some((f) => f.name === "status")) {
    columns.push({ id: "status", header: "Status", width: 140, cell: (doc) => <StatusBadge status={doc.status} /> });
  }

  async function run(work: () => Promise<unknown>, done: string) {
    try {
      await work();
      await refresh(schema.name);
      toast.success(done);
    } catch (err) {
      toast.error(describeError(err));
    }
  }

  // Swaps the row with its neighbour, then sends the whole order (the server wants every id)
  function move(doc: Doc, by: -1 | 1) {
    if (!docs) return;
    const ids = docs.map((d) => d._id);
    const from = ids.indexOf(doc._id);
    const to = from + by;
    if (to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to] as string, ids[from] as string];
    void run(() => reorder(schema.name, ids), "Order saved");
  }

  const rowActions = (doc: Doc) => {
    const index = docs?.indexOf(doc) ?? -1;
    const items = [];
    if (isLibrary(schema.name) && canUpdate) {
      items.push(
        <MenuItem key="up" icon={ArrowUp} disabled={index <= 0} onClick={() => move(doc, -1)}>
          Move up
        </MenuItem>,
        <MenuItem key="down" icon={ArrowDown} disabled={index === (docs?.length ?? 0) - 1} onClick={() => move(doc, 1)}>
          Move down
        </MenuItem>,
      );
    }
    if (schema.versionOf && canUpdate) {
      if (doc.status === "draft") {
        items.push(
          <MenuItem key="publish" icon={Send} onClick={() => void run(() => publish(schema.name, doc._id), "Published")}>
            Publish
          </MenuItem>,
        );
      }
      if (doc.status !== "archived") {
        items.push(
          <MenuItem key="archive" icon={Archive} onClick={() => void run(() => archive(schema.name, doc._id), "Archived")}>
            Archive
          </MenuItem>,
        );
      }
    }
    if (schema.versionOf && canCreate) {
      items.push(
        <MenuItem key="draft" icon={FilePlus2} onClick={() => void run(async () => go(schema.name, (await newDraftFrom(schema, doc))._id), "New draft started")}>
          New draft from this
        </MenuItem>,
      );
    }
    if (canDelete) {
      if (items.length) items.push(<MenuSeparator key="sep" />);
      items.push(
        <MenuItem key="delete" icon={Trash2} tone="danger" onClick={() => setDeleting(doc)}>
          Delete
        </MenuItem>,
      );
    }
    if (!items.length) return null;
    return (
      <Menu align="end" trigger={<IconButton icon={Ellipsis} label={`Actions for ${labeler(schema.name, doc)}`} />}>
        {items}
      </Menu>
    );
  };

  return (
    <>
      <PageHeader
        title={schema.label}
        description={describeGroup(schema)}
        actions={
          canCreate ? (
            <Button iconStart={Plus} onClick={() => go(schema.name, "new")}>
              New
            </Button>
          ) : null
        }
      />
      <DataTable<Doc>
          label={schema.label}
          columns={columns}
          rows={docs ?? []}
          loading={docs === undefined}
          rowKey={(doc) => doc._id}
          rowLabel={(doc) => labeler(schema.name, doc)}
          rowHref={(doc) => hrefOf(schema.name, doc._id)}
          rowActions={rowActions}
          empty={<EmptyState icon={Inbox} size="md" title={`No ${schema.label.toLowerCase()} yet`} />}
        />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        tone="danger"
        title={`Delete this ${labelOf(schema.name).toLowerCase()}?`}
        description={`"${deleting ? labeler(schema.name, deleting) : ""}" is removed for good. Anything still using it blocks the delete.`}
        confirmLabel="Delete"
        onConfirm={async () => {
          if (!deleting) return;
          await run(() => remove(schema.name, deleting._id), "Deleted");
          setDeleting(null);
        }}
      />
    </>
  );
}

function describeGroup(schema: CollectionSchema): string {
  if (schema.readOnly) return "A read-only record.";
  if (schema.versionOf) return "Only drafts can be edited. Publishing replaces the live version.";
  if (isLibrary(schema.name)) return "Shared library: changes apply everywhere this item is used.";
  return `Each ${labelOf(schema.name).toLowerCase()} owns versions.`;
}
