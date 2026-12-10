import { Button, IconButton, Text, TextArea, TextField } from "@stratagem/design-system";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "@stratagem/design-system/icons";

// A databank version's conversation flow: steps in order, each with a goal and a
// condition for moving on. Order is the meaning, so steps are numbered and movable.

export interface FlowStep {
  name?: string;
  goal?: string;
  exit_when?: string | null;
}

interface Props {
  label: string;
  value: unknown;
  onChange: (value: FlowStep[]) => void;
  error?: string;
}

const stepsOf = (value: unknown): FlowStep[] => (Array.isArray(value) ? (value as FlowStep[]) : []);

// Mirrors flowLines() in server/src/prompt.js. The prompt panel below the form
// shows the server's own text once saved, which is the one that counts
export function flowText(steps: FlowStep[]): string {
  const lines = ["# Conversation flow", "Go through these steps in order. Don't move on until the current step's condition is met."];
  steps.forEach((s, i) => {
    lines.push(`${i + 1}. ${s.name ?? ""}`, `   Goal: ${s.goal ?? ""}`);
    if (s.exit_when) lines.push(`   Move on when: ${s.exit_when}`);
  });
  return lines.join("\n");
}

export function FlowInput({ label, value, onChange, error }: Props) {
  const steps = stepsOf(value);
  const set = (index: number, patch: FlowStep) => onChange(steps.map((s, i) => (i === index ? { ...s, ...patch } : s)));

  // Swaps a step with its neighbour; the buttons at either end are disabled instead
  const move = (index: number, by: -1 | 1) => {
    const next = [...steps];
    const [step] = next.splice(index, 1);
    if (step) next.splice(index + by, 0, step);
    onChange(next);
  };

  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="pb-1 type-label font-semibold text-fg-primary">{label}</legend>
      <Text tone="subtle">In order. The model moves on only when a step's condition is met.</Text>

      {steps.map((step, index) => {
        const last = index === steps.length - 1;
        return (
          <div key={index} className="grid grid-cols-[2rem_minmax(0,1fr)_auto] gap-3 rounded-lg p-3 inset-ring inset-ring-line-field">
            <span className="flex size-7 items-center justify-center rounded-full bg-surface-panel type-label font-semibold text-fg-primary">{index + 1}</span>
            <div className="flex min-w-0 flex-col gap-3">
              <TextField label="Step" required value={step.name ?? ""} onChange={(e) => set(index, { name: e.target.value })} />
              <TextArea label="Goal" required minRows={2} value={step.goal ?? ""} onChange={(e) => set(index, { goal: e.target.value })} />
              {last ? (
                <Text tone="subtle">Last step: it ends the conversation, so it needs no "move on when".</Text>
              ) : (
                <TextArea
                  label="Move on when"
                  required
                  minRows={1}
                  value={step.exit_when ?? ""}
                  onChange={(e) => set(index, { exit_when: e.target.value === "" ? null : e.target.value })}
                />
              )}
            </div>
            <div className="flex flex-col gap-1">
              <IconButton icon={ArrowUp} label={`Move step ${index + 1} up`} size="sm" disabled={index === 0} onClick={() => move(index, -1)} />
              <IconButton icon={ArrowDown} label={`Move step ${index + 1} down`} size="sm" disabled={last} onClick={() => move(index, 1)} />
              <IconButton icon={Trash2} label={`Remove step ${index + 1}`} size="sm" onClick={() => onChange(steps.filter((_, i) => i !== index))} />
            </div>
          </div>
        );
      })}

      <div>
        <Button variant="outline" size="sm" iconStart={Plus} onClick={() => onChange([...steps, { name: "", goal: "" }])}>
          Add step
        </Button>
      </div>
      {error ? <Text tone="danger">{error}</Text> : null}

      {steps.length ? (
        <div className="flex flex-col gap-1">
          <Text tone="subtle">What the model reads</Text>
          <pre className="overflow-x-auto rounded-lg bg-surface-panel p-3 type-body whitespace-pre-wrap text-fg-body">{flowText(steps)}</pre>
        </div>
      ) : null}
    </fieldset>
  );
}

// Read-only form, for published versions and roles that can't edit
export function FlowRead({ value }: { value: unknown }) {
  const steps = stepsOf(value);
  if (!steps.length) return <span className="text-fg-subtle">None</span>;
  return (
    <ol className="flex list-decimal flex-col gap-2 ps-5">
      {steps.map((s, i) => (
        <li key={i}>
          <span className="font-semibold">{s.name}</span>
          <br />
          Goal: {s.goal}
          {s.exit_when ? (
            <>
              <br />
              Move on when: {s.exit_when}
            </>
          ) : null}
        </li>
      ))}
    </ol>
  );
}
