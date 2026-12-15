import { Alert, Badge, Breadcrumb, Button, Card, CardHeader, DataTable, EmptyState, PageHeader, Text, useToast, type DataTableColumn } from "@stratagem/design-system";
import { Inbox, RotateCw } from "@stratagem/design-system/icons";
import { useCallback, useEffect, useState } from "react";
import { can, evaluateAgain, getInterview, listInterviews, type CriterionScore, type Evaluation, type InterviewDetail, type InterviewRow } from "./api";
import { describeError } from "./CollectionPage";
import { hrefOf } from "./router";
import { useStore } from "./store";

// Every interview with its transcript and the observer's scores.
// Not built from the schema: it joins snapshots, turns and evaluations.

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

// From the call connecting, so reading time isn't counted. Older interviews have only started_at
function duration(row: InterviewRow): string {
  const start = row.conversation_started_at ?? row.started_at;
  const end = row.ended_at;
  if (!end) return "Not ended";
  const minutes = Math.round((new Date(end).getTime() - new Date(start).getTime()) / 60000);
  return minutes < 1 ? "Under a minute" : `${minutes} min`;
}

// The total is a weighted mean on the 1-to-5 scale
export function ScoreBadge({ evaluation }: { evaluation?: Evaluation | null }) {
  if (!evaluation) return <Badge tone="neutral">Not scored</Badge>;
  if (evaluation.status === "pending") return <Badge tone="info">Scoring…</Badge>;
  if (evaluation.status === "failed") return <Badge tone="danger">Failed</Badge>;
  return <Badge tone="success">{evaluation.total?.toFixed(2) ?? "–"} / 5</Badge>;
}

export function InterviewsPage({ id }: { id: string | null }) {
  return id ? <InterviewDetailPage key={id} id={id} /> : <InterviewList />;
}

function InterviewList() {
  const [rows, setRows] = useState<InterviewRow[] | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listInterviews().then(setRows).catch((err: unknown) => setError(describeError(err)));
  }, []);

  const columns: DataTableColumn<InterviewRow>[] = [
    { id: "started", header: "Started", primary: true, cell: (r) => when(r.started_at) },
    { id: "databank", header: "Databank", className: "max-w-72 truncate", cell: (r) => r.databank_name ?? "(deleted)" },
    { id: "length", header: "Length", width: 130, cell: (r) => duration(r) },
    { id: "turns", header: "Turns", width: 90, align: "end", cell: (r) => r.turn_count },
    { id: "stage", header: "Stage reached", className: "max-w-60 truncate", cell: (r) => r.evaluation?.stage_reached ?? "–" },
    { id: "score", header: "Score", width: 130, cell: (r) => <ScoreBadge evaluation={r.evaluation} /> },
  ];

  return (
    <>
      <PageHeader title="Interviews" description="Every interview's transcript and the observer's scores, newest first." />
      {error ? <Alert tone="danger">{error}</Alert> : null}
      <DataTable<InterviewRow>
        label="Interviews"
        columns={columns}
        rows={rows ?? []}
        loading={rows === undefined && !error}
        rowKey={(r) => r._id}
        rowLabel={(r) => `${r.databank_name ?? "Interview"}, ${when(r.started_at)}`}
        rowHref={(r) => hrefOf("interviews", r._id)}
        empty={<EmptyState icon={Inbox} size="md" title="No interviews yet" description="They appear here once one has started." />}
      />
    </>
  );
}

function InterviewDetailPage({ id }: { id: string }) {
  const { access } = useStore();
  const toast = useToast();
  const [interview, setInterview] = useState<InterviewDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    getInterview(id).then(setInterview).catch((err: unknown) => setError(describeError(err)));
  }, [id]);
  useEffect(load, [load]);

  // The observer runs after the call; check back until it has finished
  const pending = interview?.evaluation?.status === "pending";
  useEffect(() => {
    if (!pending) return;
    const timer = window.setInterval(load, 3000);
    return () => window.clearInterval(timer);
  }, [pending, load]);

  async function rerun() {
    try {
      await evaluateAgain(id);
      toast.success("Scoring again");
      window.setTimeout(load, 500);
    } catch (err) {
      toast.error(describeError(err));
    }
  }

  const breadcrumb = <Breadcrumb items={[{ label: "Interviews", href: hrefOf("interviews") }, { label: interview ? when(interview.started_at) : "Interview" }]} />;
  if (error) return <Alert tone="danger">{error}</Alert>;
  if (!interview) return <PageHeader title="Interview" breadcrumb={breadcrumb} />;

  const canRerun = can(access, "update", "evaluation") && interview.turns.some((t) => t.speaker === "subject") && !pending;

  return (
    <>
      <PageHeader
        title={interview.databank_name ?? "Interview"}
        description={`${when(interview.started_at)} · ${duration(interview)} · ${interview.turns.length} turns`}
        breadcrumb={breadcrumb}
        actions={
          canRerun ? (
            <Button variant="outline" iconStart={RotateCw} onClick={() => void rerun()}>
              Score again
            </Button>
          ) : null
        }
      />
      <div className="flex flex-col gap-6">
        <EvaluationCard interview={interview} />
        {interview.subject_brief ? <BriefCard interview={interview} /> : null}
        <TranscriptCard interview={interview} />
      </div>
    </>
  );
}

// What the subject read before the call, as it stood when the interview began
function BriefCard({ interview }: { interview: InterviewDetail }) {
  const timing = [
    interview.reading_minutes ? `${interview.reading_minutes} min to read` : "No reading limit",
    interview.conversation_minutes ? `up to ${interview.conversation_minutes} min of conversation` : "no conversation limit"
  ].join(" · ");
  return (
    <Card>
      <CardHeader title="Brief shown to the subject" description={timing} />
      <details>
        <summary className="cursor-pointer text-fg-link">Show the brief</summary>
        <Text className="mt-3 whitespace-pre-wrap">{interview.subject_brief}</Text>
      </details>
    </Card>
  );
}

function EvaluationCard({ interview }: { interview: InterviewDetail }) {
  const evaluation = interview.evaluation;
  if (!evaluation) {
    const why = interview.ended_at ? "Nothing the subject said was transcribed, so there was nothing to score." : "The interview hasn't ended yet.";
    return <Alert tone="neutral" title="Not scored">{why}</Alert>;
  }
  if (evaluation.status === "pending") return <Alert tone="info" title="Scoring…">The observer is reading the transcript. This page updates by itself.</Alert>;
  if (evaluation.status === "failed") return <Alert tone="danger" title="Scoring failed">{evaluation.error}</Alert>;

  return (
    <Card>
      <CardHeader
        title="Scores"
        description={`Scored by ${evaluation.model}${evaluation.finished_at ? ` on ${when(evaluation.finished_at)}` : ""}. Weighted mean on a 1 to 5 scale.`}
        actions={<ScoreBadge evaluation={evaluation} />}
      />
      {interview.stages.length ? (
        <Text>
          <span className="font-semibold">Stage reached:</span> {evaluation.stage_reached ?? "None of the steps clearly"}
          <span className="text-fg-subtle">
            {" "}
            (of {interview.stages.length}: {interview.stages.join(" → ")})
          </span>
        </Text>
      ) : null}
      {evaluation.summary ? <Text className="whitespace-pre-wrap">{evaluation.summary}</Text> : null}
      <div className="flex flex-col gap-4">
        {(evaluation.scores ?? []).map((s) => (
          <CriterionCard key={s.criterion} score={s} />
        ))}
      </div>
    </Card>
  );
}

function CriterionCard({ score }: { score: CriterionScore }) {
  return (
    <Card variant="nested">
      <CardHeader
        level={3}
        title={score.criterion}
        description={`Weight ${score.weight}`}
        actions={
          <>
            {score.enough_evidence ? null : <Badge tone="warning">Little evidence</Badge>}
            <Badge tone="neutral" size="md">
              {score.score} / 5
            </Badge>
          </>
        }
      />
      <Text className="whitespace-pre-wrap">{score.reasoning}</Text>
      {score.evidence.length ? (
        <ul className="flex flex-col gap-2">
          {score.evidence.map((e, i) => (
            <li key={i} className="flex flex-wrap items-start gap-2">
              <Text as="span" tone="muted" className="italic">
                “{e.quote}”
              </Text>
              {/* A quote the observer gave that isn't in the subject's words */}
              {e.found ? null : <Badge tone="warning">Not found in the transcript</Badge>}
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}

function TranscriptCard({ interview }: { interview: InterviewDetail }) {
  return (
    <Card>
      <CardHeader title="Transcript" description="Both sides, in conversation order. The subject's side is a machine transcription." />
      {interview.turns.length === 0 ? <Text tone="subtle">Nothing was transcribed.</Text> : null}
      <ol className="flex flex-col gap-3">
        {interview.turns.map((t) => (
          <li key={t._id} className={t.speaker === "subject" ? "flex flex-col items-end" : "flex flex-col items-start"}>
            <Text as="span" variant="label" tone="subtle">
              {t.speaker === "subject" ? "Subject" : "AI"}
            </Text>
            <div className={`max-w-[75%] rounded-lg p-3 whitespace-pre-wrap ${t.speaker === "subject" ? "bg-info-soft text-info-soft-fg" : "bg-surface-panel text-fg-body"}`}>
              {t.text}
            </div>
          </li>
        ))}
      </ol>
    </Card>
  );
}
