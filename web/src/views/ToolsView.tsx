// Everything REO can do from chat, in groups: its tools (with the risk of each) and the actions it can run for you.
// Three switches decide what stays off until you turn it on. Words are short and plain.
import * as React from "react";
import { ChevronDown } from "lucide-react";
import { toast } from "sonner";
import { Page, PageHeader } from "@/components/app/page";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { apiGet, apiPut } from "@/lib/api";

interface ToolSettings { network: boolean; shell: boolean; autoReadOnlyCommands: boolean }
interface ToolInfo {
  id: string;
  title: string;
  description: string;
  more: string;
  risk: "read" | "changes-data";
  group: string;
  gate?: "network" | "shell";
  confirm: boolean;
  state: "on" | "off";
  stateNote?: string;
  inputs: { name: string; type: string; required: boolean; about: string }[];
}
interface GroupInfo { id: string; title: string; about: string; tools: ToolInfo[] }
interface ChatAction { id: string; title: string; does: string; group: string; risk: "read" | "runs-app" | "changes-state"; confirm: boolean }
interface Catalog { settings: ToolSettings; groups: GroupInfo[]; chatActions: ChatAction[] }

const RISK_WORDS: Record<ChatAction["risk"], string> = { read: "Read", "runs-app": "Runs an app", "changes-state": "Can change data" };

const SWITCHES: { key: keyof ToolSettings; label: string; about: string }[] = [
  { key: "network", label: "Network", about: "Lets REO search the web and read pages from chat. Anything it sends out is checked for secrets first." },
  { key: "shell", label: "Terminal", about: "Lets REO write and run commands from chat. Each one shows the exact command and folder and waits for your yes." },
  { key: "autoReadOnlyCommands", label: "Run read-only commands without asking", about: "Look-only commands such as git status run straight away. Needs Terminal." },
];

function RiskChip({ risk }: { risk: ToolInfo["risk"] }) {
  return (
    <Badge variant={risk === "read" ? "secondary" : "outline"} className="shrink-0 text-[10px]">
      {risk === "read" ? "Read" : "Can change data"}
    </Badge>
  );
}

function ToolRow({ tool }: { tool: ToolInfo }) {
  const [open, setOpen] = React.useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="border-t pt-2 first:border-t-0 first:pt-0">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="font-mono text-sm font-medium break-all">{tool.id}</span>
            <RiskChip risk={tool.risk} />
            {tool.state === "off" && (
              <Badge variant="outline" className="shrink-0 text-[10px]">
                Needs setup: {tool.stateNote || "turned off"}
              </Badge>
            )}
          </div>
          <p className="text-muted-foreground mt-0.5 text-xs break-words">{tool.description}</p>
        </div>
        <CollapsibleTrigger className="text-muted-foreground hover:text-foreground flex shrink-0 items-center gap-1 text-xs">
          More
          <ChevronDown aria-hidden className={`size-3.5 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`} />
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent className="mt-2 flex flex-col gap-2 text-xs">
        <p className="break-words">{tool.more}</p>
        {tool.confirm && <p className="text-muted-foreground">It asks first: you see exactly what it will do and say yes or no.</p>}
        {tool.inputs.length > 0 && (
          <ul className="flex flex-col gap-1">
            {tool.inputs.map((i) => (
              <li key={i.name} className="min-w-0 break-words">
                <span className="font-mono">{i.name}</span>
                <span className="text-muted-foreground">
                  {" "}({i.type}{i.required ? ", needed" : ""}): {i.about}
                </span>
              </li>
            ))}
          </ul>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

export function ToolsView() {
  const [cat, setCat] = React.useState<Catalog | null>(null);
  const [error, setError] = React.useState("");
  const [saving, setSaving] = React.useState(false);

  const load = React.useCallback(async () => {
    const r = await apiGet<Catalog>("/api/tools/catalog");
    if (r.ok) {
      setCat(r.data);
      setError("");
    } else setError(r.error || "Could not load the tools.");
  }, []);
  React.useEffect(() => {
    void load();
  }, [load]);

  async function change(key: keyof ToolSettings, value: boolean) {
    if (!cat) return;
    setSaving(true);
    const r = await apiPut<ToolSettings>("/api/tools/settings", { [key]: value });
    setSaving(false);
    if (!r.ok) return void toast.error(r.error || "Could not save that.");
    toast.success(value ? "Turned on." : "Turned off.");
    await load();
  }

  const actionGroups = React.useMemo(() => {
    const m = new Map<string, ChatAction[]>();
    for (const a of cat?.chatActions ?? []) m.set(a.group, [...(m.get(a.group) ?? []), a]);
    return [...m.entries()];
  }, [cat]);

  return (
    <Page>
      <PageHeader title="Tools" description="What REO can do from the chat. Anything that changes data, runs an app or runs a command asks you first." />
      {error && <p className="border-destructive text-destructive rounded-xl border p-3 text-sm">{error}</p>}
      {!cat && !error && <Skeleton className="h-40 w-full" />}
      {cat && (
        <>
          <Card className="gap-3 py-4">
            <CardHeader className="px-4">
              <CardTitle className="text-base">Switches</CardTitle>
              <CardDescription>All three are off until you turn them on.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 px-4">
              {SWITCHES.map((s) => {
                const disabled = saving || (s.key === "autoReadOnlyCommands" && !cat.settings.shell);
                return (
                  <div key={s.key} className="flex min-w-0 items-start justify-between gap-3">
                    <div className="min-w-0">
                      <Label htmlFor={`sw-${s.key}`} className="text-sm font-medium">{s.label}</Label>
                      <p className="text-muted-foreground text-xs break-words">{s.about}</p>
                    </div>
                    <Switch id={`sw-${s.key}`} checked={cat.settings[s.key]} disabled={disabled} onCheckedChange={(v) => void change(s.key, v)} />
                  </div>
                );
              })}
            </CardContent>
          </Card>

          <div className="grid gap-4 md:grid-cols-2">
            {cat.groups.map((g) => (
              <Card key={g.id} className="min-w-0 gap-3 py-4">
                <CardHeader className="px-4">
                  <div className="flex items-center justify-between gap-2">
                    <CardTitle className="text-base">{g.title}</CardTitle>
                    <Badge variant="outline" className="text-[10px]">
                      {g.tools.length} tool{g.tools.length === 1 ? "" : "s"}
                    </Badge>
                  </div>
                  <CardDescription>{g.about}</CardDescription>
                </CardHeader>
                <CardContent className="flex min-w-0 flex-col gap-2 px-4">
                  {g.tools.map((t) => (
                    <ToolRow key={t.id} tool={t} />
                  ))}
                </CardContent>
              </Card>
            ))}
          </div>

          {actionGroups.length > 0 && (
            <Card className="gap-3 py-4">
              <CardHeader className="px-4">
                <CardTitle className="text-base">What I can do from chat</CardTitle>
                <CardDescription>Just ask in plain words. I ask before I run an app, run a command or change something.</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-4 px-4 md:grid-cols-2">
                {actionGroups.map(([group, list]) => (
                  <div key={group} className="min-w-0">
                    <h3 className="mb-1 text-sm font-medium">{group}</h3>
                    <ul className="flex flex-col gap-1.5">
                      {list.map((a) => (
                        <li key={a.id} className="min-w-0 text-xs">
                          <span className="font-medium">{a.title}</span>
                          <Badge variant="secondary" className="ml-1.5 align-middle text-[10px]">{RISK_WORDS[a.risk]}</Badge>
                          {a.confirm && <Badge variant="outline" className="ml-1 align-middle text-[10px]">Asks first</Badge>}
                          <span className="text-muted-foreground block break-words">{a.does}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}
        </>
      )}
    </Page>
  );
}
