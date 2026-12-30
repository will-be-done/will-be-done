---
title: API
description: Create an API token, send requests, find the endpoint reference, and generate an SDK for your language.
sidebar:
  order: 6
---

Use the HTTP API to connect scripts and integrations to your server. It covers
spaces, projects, sections, tasks, recurring templates, checklists, schedules,
and Stash. Requests use the server's data and require a network connection.

## Open the API reference

The generated reference lists endpoints, request fields, responses, and
pagination options:

- Cloud: [interactive API reference](https://app.will-be-done.app/api/docs).
- Self-hosted: open `/api/docs` on your server, such as [http://localhost:3000/api/docs](http://localhost:3000/api/docs).
- OpenAPI schema: open `/api/openapi.json` on the same server, or download the [cloud schema](https://app.will-be-done.app/api/openapi.json).

Open the interactive reference in the same browser and on the same server
where you signed in to reuse the app's saved session token. Otherwise, enter
your API token in the reference's **Authentication** controls.

## Generate an SDK for your language

The API uses OpenAPI, so you can generate a client SDK for your preferred
language. OpenAPI Generator supports TypeScript, Python, Go, Java, and other
languages through its [client generators](https://openapi-generator.tech/docs/generators/).

1. Choose a client generator for your language.
2. Use your server's `/api/openapi.json` as the input schema, such as `https://app.will-be-done.app/api/openapi.json` for the cloud.
3. Follow the [generation instructions](https://openapi-generator.tech/docs/usage/#generate) and the generated project's README to build and install the SDK.
4. Configure the client with your server's base URL and API token for Bearer authentication.

Use the schema from the server your integration calls so the generated SDK
matches that server's API version. Regenerate it when you need to use API
changes from a newer release.

## Create a token

1. Sign in and open a space.
2. Open **Space Settings**.
3. Select **API tokens and MCP**.
4. Select **Create token**.
5. Copy the token and store it securely.

Tokens authenticate your account, including access to its spaces. Opening the
token settings from a space does not limit the token to that space. Treat a
token as a password. Tokens stay active until you delete them.

## List your spaces

Set your server address and token in a terminal:

```sh
WBD_SERVER_URL="https://app.will-be-done.app"
WBD_API_TOKEN="YOUR_TOKEN"
```

For self-hosting, replace the address with your server's base URL, such as
`http://localhost:3000` or `https://tasks.example.com`.

Send the token in the `Authorization` header:

```sh
curl --fail-with-body \
	-H "Authorization: Bearer $WBD_API_TOKEN" \
	"$WBD_SERVER_URL/api/v1/spaces"
```

The response has a `spaces` array. Copy the `id` of the space you want to use
for the next request. Each token belongs to the server where you created it.
A cloud token does not authenticate with a separate self-hosted server.

## Create a task in Stash

Set the space ID from the previous response:

```sh
WBD_SPACE_ID="YOUR_SPACE_ID"
```

Create a task with a JSON request:

```sh
curl --fail-with-body \
	-X POST \
	-H "Authorization: Bearer $WBD_API_TOKEN" \
	-H "Content-Type: application/json" \
	-d '{"title":"Review the weekly plan"}' \
	"$WBD_SERVER_URL/api/v1/spaces/$WBD_SPACE_ID/stash/tasks"
```

The server creates the task in the inbox and adds it to Stash. Connected
clients receive the change through sync.

Task and template titles, descriptions, and checklist item content are
Markdown strings, so `**bold**` in a title shows as bold in the app. When you
update one of them, the server applies your text as an edit to the shared
document, changing only the characters that differ. An edit someone makes in
the app at the same time is merged with yours, even in the same line. If you
add, remove, or restructure paragraphs, such as turning one into a list,
everything from the first to the last changed paragraph takes your version,
and edits made there at the same time can be lost. Paragraphs before and after
that range are kept, along with edits made to them at the same time.

## Connect an AI assistant (MCP)

The server also speaks the Model Context Protocol at `/api/mcp`, so assistants
such as Claude can read your projects, schedule, calendar events, and Stash,
create, complete, schedule, reorder, move, or delete tasks and notes, set up
recurring tasks, edit checklists, read and build mindmaps, read and write
comments, and organize projects, sections, and folders for you. Assistants
that support prompts also offer ready-made requests such as "Plan my day" or
"Weekly review".
Ask for several changes at once, such as "plan my week", and the assistant
applies them in one step. If one change is invalid, none of them are applied.

To connect one:

1. Open **Space Settings → API tokens and MCP**.
2. Under **AI assistants**, enter a name such as "Claude Desktop" and choose
   **Connect**.
3. Copy the setup shown for your assistant. The token is shown only once.

What the assistant creates shows its name, such as "You · via Claude Desktop",
in the item's details, also for other members of a shared space. An
assistant works with your access: in a space where you can only view, it can
only read. Deleting a project or section through an assistant moves its tasks
and notes to the trash, and the assistant can restore what it deleted.
Disconnect an assistant with its delete button; it loses access
at once, and what it created keeps its name. Ordinary API tokens don't work
with MCP.

The setup for Claude Code is a command like this one:

```sh
claude mcp add --transport http will-be-done \
	"$WBD_SERVER_URL/api/mcp" \
	--header "Authorization: Bearer $WBD_API_TOKEN"
```

For Claude Desktop, open **Settings → Developer → Edit Config**, add the
server to `claude_desktop_config.json`, then restart Claude Desktop. It needs
[Node.js](https://nodejs.org) to run the `mcp-remote` bridge:

```json
{
  "mcpServers": {
    "will-be-done": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://app.will-be-done.app/api/mcp",
        "--header",
        "Authorization:${WBD_AUTH_HEADER}"
      ],
      "env": { "WBD_AUTH_HEADER": "Bearer YOUR_TOKEN" }
    }
  }
}
```

Other assistants that support remote MCP servers with custom headers connect
the same way.

### Self-hosted servers

Every self-hosted server serves MCP at `/api/mcp`, with no extra setup.

1. Find your server's base URL, such as `http://localhost:3000`,
   `http://192.168.1.20:3000`, or `https://tasks.example.com`. The MCP address
   is that URL followed by `/api/mcp`.
2. Sign in to your server and connect an assistant there, as above. A cloud
   token does not work with your server, and the setup shown already uses
   your server's address.
3. Check that the server answers with the assistant's token:

   ```sh
   WBD_SERVER_URL="http://localhost:3000"
   WBD_API_TOKEN="THE_ASSISTANT_TOKEN"
   curl --fail-with-body \
   	-X POST \
   	-H "Authorization: Bearer $WBD_API_TOKEN" \
   	-H "Content-Type: application/json" \
   	-H "Accept: application/json, text/event-stream" \
   	-d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' \
   	"$WBD_SERVER_URL/api/mcp"
   ```

   The response lists the tools, such as `get_agenda` and `create_tasks`.

4. Paste the setup into your assistant.

When Claude Desktop reaches your server over plain `http://` on another
computer, such as `http://192.168.1.20:3000/api/mcp`, it needs `"--allow-http"`
after the address in `args`; the setup shown in settings adds it for you. Only
do this on a network you trust: the token is sent unencrypted.

```json
"args": [
  "-y",
  "mcp-remote",
  "http://192.168.1.20:3000/api/mcp",
  "--allow-http",
  "--header",
  "Authorization:${WBD_AUTH_HEADER}"
]
```

If your HTTPS certificate is issued by your own certificate authority, add
`"NODE_EXTRA_CA_CERTS": "/path/to/your-ca.pem"` to `env` so `mcp-remote`
trusts it.

Behind a reverse proxy, MCP needs no extra rules: `/api/mcp` is an ordinary
POST request with a JSON response, like the rest of the API. Make sure the
proxy passes the `Authorization` header through.

## Revoke a token

1. Open **Space Settings → API tokens and MCP**.
2. Delete the token used by the integration.
3. Confirm deletion.

Requests with that token stop working. Deleting the token marked as your
current session also signs you out. To replace an integration's token, create
a new token and update the integration before deleting the old one.
