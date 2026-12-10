import { Alert, AppShell, EmptyState, PageHeader, Sidebar, SidebarAccount, SidebarHeader, SidebarItem, SidebarNav, SidebarSection, Wordmark } from "@stratagem/design-system";
import {
  BookOpen,
  Camera,
  ClipboardList,
  Database,
  FileClock,
  FileStack,
  Layers,
  ListChecks,
  MessageSquareText,
  MessagesSquare,
  Scale,
  Target,
  UserRound,
  UsersRound,
  type LucideIcon,
} from "@stratagem/design-system/icons";
import { can, openInterview, type CollectionSchema } from "./api";
import { CollectionPage } from "./CollectionPage";
import { InterviewsPage } from "./InterviewsPage";
import { RecordPage } from "./RecordPage";
import { hrefOf, useRoute } from "./router";
import { useStore } from "./store";

const ICONS: Record<string, LucideIcon> = {
  rules: ListChecks,
  role_objectives: Target,
  context_entry: MessageSquareText,
  scenario: BookOpen,
  scoring_framework: Scale,
  persona: UserRound,
  persona_version: UsersRound,
  databank: Database,
  databank_version: FileStack,
  audit_log: FileClock,
  interview_snapshot: ClipboardList,
};

// The sidebar lists every collection the role can read, grouped as the server groups them.
// Below 1280 px the design system's AppShell turns it into a drawer behind the menu button.
export function App() {
  const { schemas, access, error, schemaOf } = useStore();
  const route = useRoute();

  const visible = schemas.filter((s) => can(access, "read", s.name));
  const groups = [...new Set(visible.map((s) => s.group))];
  const current = route.collection ? schemaOf(route.collection) : undefined;

  const sidebar = (
    <Sidebar>
      <SidebarHeader brand={<Wordmark>urchin.</Wordmark>}>
        {access ? <SidebarAccount label={access.role === "admin" ? "Administrator" : "Member"} description={access.role === "admin" ? "Create, read, update, delete" : "Create and read"} /> : null}
      </SidebarHeader>
      <SidebarNav>
        <SidebarSection title="Interview">
          {/* The databank is chosen in the interview window, just before the call starts */}
          <SidebarItem icon={Camera} label="Start interview" onClick={() => void openInterview()} />
          <SidebarItem icon={MessagesSquare} label="Interviews" href={hrefOf("interviews")} active={route.collection === "interviews"} />
        </SidebarSection>
        {groups.map((group) => (
          <SidebarSection key={group} title={group}>
            {visible
              .filter((s) => s.group === group)
              .map((s) => (
                <SidebarItem key={s.name} icon={ICONS[s.name] ?? Layers} label={s.label} href={hrefOf(s.name)} active={route.collection === s.name} />
              ))}
          </SidebarSection>
        ))}
      </SidebarNav>
    </Sidebar>
  );

  return (
    <AppShell sidebar={sidebar} mobileBrand={<Wordmark>urchin.</Wordmark>}>
      {error ? (
        <Alert tone="danger" title="Can't reach the databank">
          {error}
        </Alert>
      ) : null}
      {/* Interviews has its own page; every other route is a collection */}
      {route.collection === "interviews" ? <InterviewsPage id={route.id} /> : <Page schema={current} id={route.id} ready={schemas.length > 0} />}
    </AppShell>
  );
}

function Page({ schema, id, ready }: { schema: CollectionSchema | undefined; id: string | null; ready: boolean }) {
  const { access } = useStore();
  if (!ready) return null;
  if (!schema) {
    return (
      <>
        <PageHeader title="Databank" description="Choose a collection from the menu." />
        <EmptyState icon={Database} size="md" title="Nothing open" description="Personas, databanks and the shared library are in the menu." />
      </>
    );
  }
  if (!can(access, "read", schema.name)) {
    return <Alert tone="danger">Your role can't open {schema.label}.</Alert>;
  }
  // The key gives each record its own form state, so moving from "new" to the saved record starts fresh
  return id ? <RecordPage key={`${schema.name}/${id}`} schema={schema} id={id} /> : <CollectionPage key={schema.name} schema={schema} />;
}
