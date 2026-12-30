import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Check, ChevronDown, Copy, LoaderCircle } from "lucide-react";
import { canManage, type SpaceRole } from "@will-be-done/slices/user";
import { authUtils } from "@/lib/auth";
import { hideSpace, roleDescriptions, roleLabels } from "@/lib/spaceSharing";
import { useTRPC } from "@/lib/trpc";
import { Route } from "@/routes/spaces.$spaceId";
import { publicLinkUrl } from "@/lib/guestAccess";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  SettingsGroup,
  SettingsRow,
  SettingsSwitch,
  settingsButtonClass,
} from "./SettingsUI";
import { serverOrigin } from "@/lib/shell";
import { SensitiveEmail } from "@/components/Sensitive/Sensitive";

type InviteRole = Exclude<SpaceRole, "owner">;
const inviteRoles: InviteRole[] = ["admin", "editor", "viewer"];

const selectClass =
  "flex cursor-pointer items-center gap-2 rounded-lg bg-white/[0.06] py-2 pl-2.5 pr-2 text-[13px] text-content ring-1 ring-white/10 outline-none hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-accent/50 disabled:cursor-not-allowed disabled:opacity-50 data-[state=open]:bg-white/10";

function RoleSelect({
  value,
  onChange,
  disabled,
  label,
}: {
  value: InviteRole;
  onChange: (role: InviteRole) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button type="button" aria-label={label} className={selectClass}>
          {roleLabels[value]}
          <ChevronDown
            aria-hidden
            className="h-3.5 w-3.5 text-content-tinted/60"
          />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        sideOffset={4}
        className="min-w-56 bg-task-dropdown shadow-2xl ring-0 backdrop-blur-none"
      >
        {inviteRoles.map((role) => (
          <DropdownMenuItem
            key={role}
            onSelect={() => onChange(role)}
            className="items-start"
          >
            <Check
              className={cn("mt-0.5", role === value ? undefined : "invisible")}
            />
            <span className="flex flex-col">
              {roleLabels[role]}
              <span className="text-[12px] text-content-tinted/60">
                {roleDescriptions[role]}
              </span>
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const inviteLink = (token: string) => `${serverOrigin()}/invite#token=${token}`;

function CopyLink({ link }: { link: string }) {
  const [copied, setCopied] = useState<string | null>(null);

  return (
    <div className="flex items-stretch gap-2">
      <code className="flex min-w-0 flex-1 items-center rounded-lg bg-black/20 px-3 text-[12px] text-content-tinted/80 ring-1 ring-white/[0.06]">
        <span className="translate-y-px truncate">{link}</span>
      </code>
      <button
        type="button"
        className={`${settingsButtonClass} w-24`}
        onClick={() =>
          void navigator.clipboard.writeText(link).then(() => setCopied(link))
        }
      >
        {copied === link ? (
          <Check className="h-3.5 w-3.5" />
        ) : (
          <Copy className="h-3.5 w-3.5" />
        )}
        {copied === link ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

function PublicLink({
  spaceId,
  token,
  onChange,
}: {
  spaceId: string;
  token: string | null;
  onChange: () => void;
}) {
  const trpc = useTRPC();
  const enable = useMutation(
    trpc.sharing.enablePublicLink.mutationOptions({ onSuccess: onChange }),
  );
  const disable = useMutation(
    trpc.sharing.disablePublicLink.mutationOptions({ onSuccess: onChange }),
  );
  const pending = enable.isPending || disable.isPending;
  const error = enable.error ?? disable.error;

  return (
    <SettingsGroup title="Public link">
      <SettingsRow
        title="Anyone with the link can view"
        description="No account needed. Guests don't see members' emails or connected calendars."
      >
        <SettingsSwitch
          label="Anyone with the link can view"
          checked={token !== null}
          onChange={() => {
            if (pending) return;
            if (token) disable.mutate({ spaceId });
            else enable.mutate({ spaceId });
          }}
        />
      </SettingsRow>
      {token && (
        <div className="flex flex-col gap-2 px-5 py-4">
          <CopyLink link={publicLinkUrl(token)} />
          <button
            type="button"
            className="self-start cursor-pointer text-[12px] text-content-tinted/60 hover:text-accent"
            disabled={pending}
            onClick={() => {
              if (
                window.confirm(
                  "Make a new link? The current one stops working for everyone who has it.",
                )
              )
                enable.mutate({ spaceId });
            }}
          >
            Make a new link
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="px-5 py-3 text-[13px] text-red-400">
          {error.message}
        </p>
      )}
    </SettingsGroup>
  );
}

function InviteForm({
  spaceId,
  onInvited,
}: {
  spaceId: string;
  onInvited: () => void;
}) {
  const trpc = useTRPC();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<InviteRole>("editor");
  const invite = useMutation(
    trpc.sharing.invite.mutationOptions({
      onSuccess: () => {
        setEmail("");
        onInvited();
      },
    }),
  );

  return (
    <div className="flex flex-col gap-3 px-5 py-4">
      <form
        className="flex flex-col gap-2 sm:flex-row"
        onSubmit={(e) => {
          e.preventDefault();
          if (email.trim()) invite.mutate({ spaceId, email, role });
        }}
      >
        <input
          type="email"
          required
          placeholder="name@example.com"
          aria-label="Email to invite"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="min-w-0 flex-1 rounded-lg bg-white/[0.04] px-3 py-2 text-[13px] text-content ring-1 ring-white/10 outline-none placeholder:text-content-tinted/40 focus-visible:ring-2 focus-visible:ring-accent/50"
        />
        <RoleSelect label="Role" value={role} onChange={setRole} />
        <button
          type="submit"
          className={settingsButtonClass}
          disabled={invite.isPending}
        >
          {invite.isPending && (
            <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
          )}
          Invite
        </button>
      </form>
      <p className="text-[12px] text-content-tinted/50">
        {roleLabels[role]}: {roleDescriptions[role].toLowerCase()}.
      </p>
      {invite.error && (
        <p role="alert" className="text-[13px] text-red-400">
          {invite.error.message}
        </p>
      )}
      {invite.data && (
        <div className="flex flex-col gap-2 rounded-lg bg-white/[0.03] p-3 ring-1 ring-white/[0.06]">
          <p className="text-[13px] text-content-tinted/70">
            {invite.data.emailSent
              ? "Invite sent. You can also share this link:"
              : "Send this link to them. It works once and expires in 7 days:"}
          </p>
          <CopyLink link={inviteLink(invite.data.token)} />
        </div>
      )}
    </div>
  );
}

export function MembersSection() {
  const { spaceId } = Route.useParams();
  const trpc = useTRPC();
  const navigate = useNavigate();
  const userId = authUtils.getUserId();
  const members = useQuery(trpc.sharing.members.queryOptions({ spaceId }));
  const refetch = () => void members.refetch();

  const changeRole = useMutation(
    trpc.sharing.changeRole.mutationOptions({ onSuccess: refetch }),
  );
  const remove = useMutation(
    trpc.sharing.removeMember.mutationOptions({ onSuccess: refetch }),
  );
  const transfer = useMutation(
    trpc.sharing.transferOwnership.mutationOptions({ onSuccess: refetch }),
  );
  const revoke = useMutation(
    trpc.sharing.revokeInvite.mutationOptions({ onSuccess: refetch }),
  );
  const leave = useMutation(
    trpc.sharing.removeMember.mutationOptions({
      onSuccess: async () => {
        await hideSpace(spaceId);
        await navigate({ to: "/spaces" });
      },
    }),
  );

  const error =
    members.error ??
    changeRole.error ??
    remove.error ??
    transfer.error ??
    revoke.error ??
    leave.error;

  if (!members.data) {
    return (
      <p className="px-1 text-[13px] text-content-tinted/60">
        {members.error ? members.error.message : "Loading members…"}
      </p>
    );
  }

  const { role: myRole, invites, publicLinkToken } = members.data;
  const manager = canManage(myRole);

  return (
    <div className="flex flex-col gap-8">
      {manager && (
        <SettingsGroup title="Invite people">
          <InviteForm spaceId={spaceId} onInvited={refetch} />
        </SettingsGroup>
      )}

      {manager && (
        <PublicLink
          spaceId={spaceId}
          token={publicLinkToken}
          onChange={refetch}
        />
      )}

      <SettingsGroup title="Members">
        {members.data.members.map((member) => {
          const self = member.userId === userId;
          const editable = manager && !self && member.role !== "owner";
          return (
            <SettingsRow
              key={member.userId}
              title={
                <>
                  <SensitiveEmail email={member.email} />
                  {self && " (you)"}
                </>
              }
              description={
                member.role === "owner"
                  ? "Owner: manages members and can delete the space"
                  : `${roleLabels[member.role]}: ${roleDescriptions[member.role].toLowerCase()}`
              }
            >
              <div className="flex flex-wrap items-center gap-2">
                {editable && member.role !== "owner" ? (
                  <RoleSelect
                    label={`Role of ${member.email}`}
                    value={member.role}
                    disabled={changeRole.isPending}
                    onChange={(role) =>
                      changeRole.mutate({
                        spaceId,
                        userId: member.userId,
                        role,
                      })
                    }
                  />
                ) : (
                  <span className="px-1 text-[13px] text-content-tinted/60">
                    {roleLabels[member.role]}
                  </span>
                )}
                {myRole === "owner" && !self && (
                  <button
                    className={settingsButtonClass}
                    disabled={transfer.isPending}
                    onClick={() => {
                      if (
                        window.confirm(
                          `Make ${member.email} the owner? You become an admin.`,
                        )
                      )
                        transfer.mutate({ spaceId, userId: member.userId });
                    }}
                  >
                    Make owner
                  </button>
                )}
                {editable && (
                  <button
                    className={settingsButtonClass}
                    disabled={remove.isPending}
                    onClick={() => {
                      if (
                        window.confirm(
                          `Remove ${member.email}? They lose access, but keep what is already on their devices.`,
                        )
                      )
                        remove.mutate({ spaceId, userId: member.userId });
                    }}
                  >
                    Remove
                  </button>
                )}
                {self && member.role !== "owner" && (
                  <button
                    className={settingsButtonClass}
                    disabled={leave.isPending}
                    onClick={() => {
                      if (
                        window.confirm(
                          "Leave this space? You'll need a new invite to join again.",
                        )
                      )
                        leave.mutate({ spaceId, userId: member.userId });
                    }}
                  >
                    Leave space
                  </button>
                )}
              </div>
            </SettingsRow>
          );
        })}
      </SettingsGroup>

      {manager && invites.length > 0 && (
        <SettingsGroup title="Pending invites">
          {invites.map((invite) => (
            <div key={invite.id} className="flex flex-col gap-3 px-5 py-4">
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <h3 className="truncate text-[14px] font-medium text-content">
                    <SensitiveEmail email={invite.email} />
                  </h3>
                  <p className="mt-1 text-[13px] text-content-tinted/60">
                    {roleLabels[invite.role]} · expires{" "}
                    {new Date(invite.expiresAt).toLocaleDateString()}
                  </p>
                </div>
                <button
                  className={settingsButtonClass}
                  disabled={revoke.isPending}
                  onClick={() =>
                    revoke.mutate({ spaceId, inviteId: invite.id })
                  }
                >
                  Revoke
                </button>
              </div>
              {invite.token && <CopyLink link={inviteLink(invite.token)} />}
            </div>
          ))}
        </SettingsGroup>
      )}

      {error && members.data && (
        <p role="alert" className="px-1 text-[13px] text-red-400">
          {error.message}
        </p>
      )}
    </div>
  );
}
