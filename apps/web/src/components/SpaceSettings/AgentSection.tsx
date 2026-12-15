import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { Bot, Check, Copy, LoaderCircle, Plus, Trash2 } from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useTRPC } from "@/lib/trpc";
import { SettingsGroup, SettingsRow, settingsButtonClass } from "./SettingsUI";

const inputClass =
  "w-full min-w-0 rounded-lg bg-white/[0.05] px-3 py-2 text-[13px] text-content placeholder:text-content-tinted/40 ring-1 ring-white/10 outline-none focus:ring-white/20 transition-all md:w-56";

// The web app is served by the API, so the page's origin is the server.
function mcpUrl() {
  return `${window.location.origin}/api/mcp`;
}

function claudeCodeCommand(token: string) {
  return `claude mcp add --transport http will-be-done ${mcpUrl()} --header "Authorization: Bearer ${token}"`;
}

function claudeDesktopConfig(token: string) {
  const { protocol, hostname } = window.location;
  // mcp-remote refuses plain http except on this machine.
  const allowHttp =
    protocol === "http:" &&
    hostname !== "localhost" &&
    hostname !== "127.0.0.1";
  return JSON.stringify(
    {
      mcpServers: {
        "will-be-done": {
          command: "npx",
          args: [
            "-y",
            "mcp-remote",
            mcpUrl(),
            ...(allowHttp ? ["--allow-http"] : []),
            "--header",
            "Authorization:${WBD_AUTH_HEADER}",
          ],
          env: { WBD_AUTH_HEADER: `Bearer ${token}` },
        },
      },
    },
    null,
    2,
  );
}

function CopyBlock({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setFailed(false);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1_500);
    } catch {
      setFailed(true);
    }
  };
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] font-medium text-content-tinted/80">
          {label}
        </span>
        <button
          type="button"
          aria-label={`Copy ${label}`}
          title="Copy"
          onClick={() => void copy()}
          className="cursor-pointer rounded-lg p-1.5 text-content-tinted/60 transition-colors hover:bg-white/8 hover:text-content"
        >
          {copied ? (
            <Check className="h-3.5 w-3.5 text-green-400" />
          ) : (
            <Copy className="h-3.5 w-3.5" />
          )}
        </button>
      </div>
      <ScrollArea rootClassName="rounded-lg bg-black/30" className="px-3 py-2">
        <pre className="w-max font-mono text-[11px] leading-relaxed text-content select-all">
          {value}
        </pre>
      </ScrollArea>
      {failed && (
        <p className="text-[12px] text-red-400">
          Could not copy. Select the text and copy it manually.
        </p>
      )}
    </div>
  );
}

export function AgentSection() {
  const trpc = useTRPC();
  const [name, setName] = useState("");
  const [created, setCreated] = useState<{
    id: string;
    name: string;
    token: string;
  } | null>(null);

  const agentsQuery = useQuery(trpc.listAgents.queryOptions());

  const createMutation = useMutation(
    trpc.createAgent.mutationOptions({
      onSuccess: async (agent) => {
        setCreated({ id: agent.id, name: agent.name, token: agent.token });
        setName("");
        await agentsQuery.refetch();
      },
    }),
  );

  const deleteMutation = useMutation(
    trpc.deleteAgent.mutationOptions({
      onSuccess: async (_, { agentId }) => {
        setCreated((current) => (current?.id === agentId ? null : current));
        await agentsQuery.refetch();
      },
    }),
  );

  const deleteAgent = (agentId: string, agentName: string) => {
    const confirmed = window.confirm(
      `Disconnect ${agentName}? It loses access immediately. What it created stays.`,
    );
    if (confirmed) deleteMutation.mutate({ agentId });
  };

  const error =
    createMutation.error?.message ??
    deleteMutation.error?.message ??
    agentsQuery.error?.message;

  return (
    <SettingsGroup title="AI assistants">
      <SettingsRow
        title="Connect an assistant"
        description={
          <>
            Let Claude or another MCP client read and plan your tasks. What it
            creates is marked with its name.
            {error && <p className="mt-2 text-[12px] text-red-400">{error}</p>}
          </>
        }
      >
        <form
          className="flex flex-col gap-2 md:flex-row"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim()) createMutation.mutate({ name: name.trim() });
          }}
        >
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Name, e.g. Claude Desktop"
            maxLength={100}
            aria-label="Assistant name"
            className={inputClass}
          />
          <button
            type="submit"
            disabled={!name.trim() || createMutation.isPending}
            className={settingsButtonClass}
          >
            {createMutation.isPending ? (
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Plus className="h-3.5 w-3.5" />
            )}
            Connect
          </button>
        </form>
      </SettingsRow>

      {created && (
        <div className="flex flex-col gap-3 px-5 py-4">
          <p className="text-[13px] text-content">
            {created.name} is connected. Copy its setup now: the token is shown
            only once.
          </p>
          <CopyBlock label="Token" value={created.token} />
          <CopyBlock
            label="Claude Code"
            value={claudeCodeCommand(created.token)}
          />
          <CopyBlock
            label="Claude Desktop (claude_desktop_config.json, needs Node.js)"
            value={claudeDesktopConfig(created.token)}
          />
          <button
            type="button"
            onClick={() => setCreated(null)}
            className={`${settingsButtonClass} self-start`}
          >
            Done
          </button>
        </div>
      )}

      {agentsQuery.isPending ? (
        <div className="flex items-center justify-center gap-2 px-5 py-6 text-[13px] text-content-tinted/60">
          <LoaderCircle className="h-4 w-4 animate-spin" />
          Loading assistants…
        </div>
      ) : (
        agentsQuery.data?.map((agent) => {
          const isDeleting =
            deleteMutation.isPending &&
            deleteMutation.variables?.agentId === agent.id;
          return (
            <div
              key={agent.id}
              className="flex items-center justify-between gap-3 px-5 py-3"
            >
              <div className="flex min-w-0 items-center gap-3">
                <Bot className="h-4 w-4 flex-shrink-0 text-content-tinted/60" />
                <div className="min-w-0">
                  <p className="truncate text-[13px] text-content">
                    {agent.name}
                  </p>
                  <p className="text-[11px] text-content-tinted/70">
                    Connected {format(new Date(agent.createdAt), "MMM d, yyyy")}{" "}
                    · Last used{" "}
                    {agent.lastUsedAt
                      ? format(
                          new Date(agent.lastUsedAt),
                          "MMM d, yyyy, h:mm a",
                        )
                      : "never"}
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label={`Disconnect ${agent.name}`}
                title="Disconnect"
                onClick={() => deleteAgent(agent.id, agent.name)}
                disabled={isDeleting}
                className="cursor-pointer rounded-lg p-2 text-content-tinted/60 transition-colors hover:bg-red-500/10 hover:text-red-400 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isDeleting ? (
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          );
        })
      )}
    </SettingsGroup>
  );
}
