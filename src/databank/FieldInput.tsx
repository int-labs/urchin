import { Button, Checkbox, Combobox, IconButton, Select, Switch, Text, TextArea, TextField } from "@stratagem/design-system";
import { Plus, Trash2 } from "@stratagem/design-system/icons";
import type { Doc, Field } from "./api";
import { FlowInput, FlowRead } from "./FlowInput";
import { useLabeler, useStore } from "./store";

// One control per field type, chosen from the schema the server describes:
// enum → Select, string → TextField, prose → TextArea, id → Combobox, ids → checkboxes.

// Names the rule below would get wrong: "role_objective_ids" would read "Role objectives"
const LABELS: Record<string, string> = {
  role_objectives: "Role and objectives",
  role_objective_ids: "Role and objectives",
  role_objective_id: "Role and objective",
  role_objective: "Role and objective",
  exit_when: "Move on when",
  flow: "Conversation flow",
};

// "context_entry_ids" → "Context entries", "persona_id" → "Persona"
export const labelOf = (name: string) => {
  if (LABELS[name]) return LABELS[name];
  const plural = name.endsWith("_ids");
  let words = name.replace(/_ids?$/, "").replace(/_/g, " ");
  if (plural) words = words.endsWith("y") ? `${words.slice(0, -1)}ies` : `${words}s`;
  return words.charAt(0).toUpperCase() + words.slice(1);
};

interface Props {
  field: Field;
  value: unknown;
  onChange: (value: unknown) => void;
  error?: string;
  readOnly: boolean;
}

export function FieldInput({ field, value, onChange, error, readOnly }: Props) {
  const label = labelOf(field.name);
  if (readOnly) return <ReadValue field={field} value={value} />;

  switch (field.type) {
    case "string":
      return (
        <TextField
          label={label}
          required={field.required && !field.nullable}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(textValue(field, e.target.value))}
          error={error}
        />
      );
    case "text":
      return (
        <TextArea
          label={label}
          required={field.required && !field.nullable}
          minRows={3}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(textValue(field, e.target.value))}
          error={error}
        />
      );
    case "int":
    case "number":
      return (
        <TextField
          label={label}
          type="number"
          step={field.type === "int" ? 1 : "any"}
          value={typeof value === "number" ? String(value) : ""}
          onChange={(e) => onChange(numberValue(field, e.target.value))}
          error={error}
        />
      );
    case "enum":
      return (
        <Select
          label={label}
          required={field.required}
          placeholder="Choose…"
          options={(field.options ?? []).map((o) => ({ value: o, label: o }))}
          value={typeof value === "string" ? value : null}
          onValueChange={(v) => onChange(v ?? undefined)}
          error={error}
        />
      );
    case "boolean":
      return <Switch label={label} checked={value === true} onCheckedChange={(checked) => onChange(checked)} />;
    case "ref":
      return <RefInput field={field} label={label} value={value} onChange={onChange} error={error} />;
    case "refs":
      return <RefsInput field={field} label={label} value={value} onChange={onChange} error={error} />;
    case "list":
      // The flow's order carries meaning, so it gets its own editor
      if (field.name === "flow") return <FlowInput label={label} value={value} onChange={onChange} error={error} />;
      return <ListInput field={field} label={label} value={value} onChange={onChange} error={error} />;
    default:
      return <ReadValue field={field} value={value} />;
  }
}

// An emptied nullable field is stored as null (a draft entry's content); others as ""
function textValue(field: Field, raw: string) {
  return raw === "" && field.nullable ? null : raw;
}

function numberValue(field: Field, raw: string) {
  if (raw.trim() === "") return undefined;
  const n = field.type === "int" ? Number.parseInt(raw, 10) : Number.parseFloat(raw);
  return Number.isNaN(n) ? undefined : n;
}

interface InnerProps {
  field: Field;
  label: string;
  value: unknown;
  onChange: (value: unknown) => void;
  error?: string;
}

function RefInput({ field, label, value, onChange, error }: InnerProps) {
  const { rows } = useStore();
  const labeler = useLabeler();
  const options = (rows(field.ref ?? "") ?? []).map((doc) => ({ value: doc._id, label: labeler(field.ref ?? "", doc, true) }));
  return (
    <Combobox
      label={label}
      required={field.required}
      placeholder="Search…"
      options={options}
      value={typeof value === "string" ? value : null}
      onValueChange={(v) => onChange(v)}
      error={error}
    />
  );
}

function RefsInput({ field, label, value, onChange, error }: InnerProps) {
  const { rows } = useStore();
  const labeler = useLabeler();
  const selected = new Set(Array.isArray(value) ? (value as string[]) : []);
  const docs = rows(field.ref ?? "") ?? [];

  // Keeps the library's own order, so the selection reads in position order
  const toggle = (id: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(id);
    else next.delete(id);
    onChange(docs.map((d) => d._id).filter((d) => next.has(d)));
  };

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="pb-1 type-label font-semibold text-fg-primary">
        {label} <span className="text-fg-subtle">({selected.size} selected)</span>
      </legend>
      <div className="flex max-h-60 flex-col gap-1 overflow-y-auto rounded-lg p-3 inset-ring inset-ring-line-field">
        {docs.length === 0 ? <Text tone="subtle">Nothing in {labelOf(field.ref ?? "")} yet.</Text> : null}
        {docs.map((doc) => (
          <label key={doc._id} className="flex cursor-pointer items-start gap-3 py-1">
            <Checkbox checked={selected.has(doc._id)} onCheckedChange={(checked) => toggle(doc._id, checked)} />
            <Text as="span">{labeler(field.ref ?? "", doc)}</Text>
          </label>
        ))}
      </div>
      {error ? <Text tone="danger">{error}</Text> : null}
    </fieldset>
  );
}

// A list of small objects, such as a framework's weights: [{ criterion, weight }]
function ListInput({ field, label, value, onChange, error }: InnerProps) {
  const items = Array.isArray(value) ? (value as Record<string, unknown>[]) : [];
  const subFields = field.fields ?? [];
  const setItem = (index: number, name: string, v: unknown) =>
    onChange(items.map((item, i) => (i === index ? { ...item, [name]: v } : item)));

  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="pb-1 type-label font-semibold text-fg-primary">{label}</legend>
      {items.map((item, index) => (
        <div key={index} className="flex items-end gap-3">
          {subFields.map((sub) => (
            <div key={sub.name} className="min-w-0 flex-1">
              <FieldInput field={sub} value={item[sub.name]} onChange={(v) => setItem(index, sub.name, v)} readOnly={false} />
            </div>
          ))}
          <IconButton icon={Trash2} label={`Remove row ${index + 1}`} onClick={() => onChange(items.filter((_, i) => i !== index))} />
        </div>
      ))}
      <div>
        <Button variant="outline" size="sm" iconStart={Plus} onClick={() => onChange([...items, {}])}>
          Add row
        </Button>
      </div>
      {error ? <Text tone="danger">{error}</Text> : null}
    </fieldset>
  );
}

// Shown where the role can't edit, or the field is server-owned (status, hashes, dates)
export function ReadValue({ field, value }: { field: Field; value: unknown }) {
  return (
    <div className="flex flex-col gap-1">
      <Text variant="label" weight="semibold" tone="primary">
        {labelOf(field.name)}
      </Text>
      <Text tone="body" className="wrap-break-word whitespace-pre-wrap">
        <DisplayValue field={field} value={value} />
      </Text>
    </div>
  );
}

export function DisplayValue({ field, value }: { field: Field; value: unknown }) {
  const { rows } = useStore();
  const labeler = useLabeler();
  if (value === null || value === undefined || value === "") return <span className="text-fg-subtle">None</span>;

  const find = (id: unknown): Doc | undefined => rows(field.ref ?? "")?.find((d) => d._id === id);
  if (field.type === "ref" && field.ref) return <>{labeler(field.ref, find(value), true)}</>;
  if (field.type === "refs" && Array.isArray(value)) {
    return <>{value.length ? value.map((id) => labeler(field.ref ?? "", find(id))).join(", ") : "None"}</>;
  }
  if (field.type === "date" && typeof value === "string") return <>{new Date(value).toLocaleString()}</>;
  if (field.type === "list" && field.name === "flow") return <FlowRead value={value} />;
  if (field.type === "list" && Array.isArray(value)) {
    return <>{value.map((item: Record<string, unknown>) => Object.values(item).join(": ")).join(", ")}</>;
  }
  if (typeof value === "object") return <>{JSON.stringify(value)}</>;
  return <>{String(value)}</>;
}
