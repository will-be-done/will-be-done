---
title: Self-hosting
description: Run Will Be Done with Docker, manage persistent storage, and update the server.
sidebar:
  order: 3
---

The standard server runs in one Docker container. It serves the web app and API
on port 3000 and stores data in SQLite. It needs no external database service.
Install [Docker Engine](https://docs.docker.com/engine/install/) or
[Docker Desktop](https://docs.docker.com/desktop/) before continuing.

## Start the server

Choose either the Docker command or Docker Compose.

### Docker command

Run this command on your server:

```sh
docker run -d \
	--name will-be-done \
	-p 3000:3000 \
	-v will_be_done_storage:/var/lib/will-be-done \
	--restart unless-stopped \
	ghcr.io/will-be-done/will-be-done:latest
```

### Docker Compose

Save this configuration as `docker-compose.yml`:

```yaml title="docker-compose.yml"
services:
  will-be-done:
    image: ghcr.io/will-be-done/will-be-done:latest
    container_name: will-be-done
    ports:
      - "3000:3000"
    volumes:
      - will_be_done_storage:/var/lib/will-be-done
    restart: unless-stopped

volumes:
  will_be_done_storage:
    name: will_be_done_storage
```

From the directory containing `docker-compose.yml`, start the server:

```sh
docker compose up -d
```

The explicit volume name keeps storage at `will_be_done_storage`, regardless
of the directory containing the Compose file.

## Open the app

Open [http://localhost:3000](http://localhost:3000) on the same computer and
create an account. For another device, use your server's address.

For HTTPS access, put a reverse proxy in front of port 3000 and allow WebSocket
connections for sync. Use the resulting base URL in your browser or
[desktop app](/docs/install/).

To let AI assistants such as Claude work with your tasks, connect them to
`/api/mcp` on the same base URL. See
[Self-hosted servers](/docs/api/#self-hosted-servers) in the API docs.

Your server is separate from the cloud app. An account on it is a new account,
even with the same email and password, and it never syncs with the cloud. To
sync your devices through your server, sign in to it on each of them: open its
address in the browser, or set it as the desktop app's **Server URL**. To move
existing data, export a [space backup](/docs/features/#imports-and-space-backups)
from the cloud app and import it on your server.

## Google sign-in

Google sign-in is off until you give the server a Google OAuth client. Until
then the sign-in page shows only email and password. The examples below use
`https://todo.example.com` as your server's address; replace it with yours.

### Create the OAuth client

1. Open the [Google Cloud console](https://console.cloud.google.com/) and
   create a project, or pick an existing one.
2. Go to **Google Auth Platform → Branding** (called **OAuth consent screen**
   in older consoles) and fill in the app name and support email.
3. Under **Audience**, choose **External**, then **Publish app**. Will Be Done
   asks only for the account's email, so Google does not require a
   verification review.
4. Under **Clients**, choose **Create client** (or **Create credentials →
   OAuth client ID** on the **Credentials** page), and choose **Web
   application** as the type.
5. Under **Authorized redirect URIs**, add your server's address followed by
   `/api/auth/google/callback`:

   ```text
   https://todo.example.com/api/auth/google/callback
   ```

   You don't need any **Authorized JavaScript origins**.

6. Create the client and copy its client ID and client secret.

### Configure the server

Add the client ID, the client secret, and your server's address to the
command or Compose file you already use, then recreate the container. Keep
every variable you set before, such as the calendar key or attachment storage
settings: a container started without them loses those features. With the
Docker command, remove the old container with `docker rm -f will-be-done` and
run your command again with the new variables, for example:

```sh
docker run -d \
	--name will-be-done \
	-p 3000:3000 \
	-v will_be_done_storage:/var/lib/will-be-done \
	-e WBD_GOOGLE_CLIENT_ID=<client id> \
	-e WBD_GOOGLE_CLIENT_SECRET=<client secret> \
	-e WBD_GOOGLE_PUBLIC_APP_URL=https://todo.example.com \
	--restart unless-stopped \
	ghcr.io/will-be-done/will-be-done:latest
```

With Docker Compose, add them under `environment:` and run
`docker compose up -d`:

```yaml title="docker-compose.yml"
services:
  will-be-done:
    # ...
    environment:
      WBD_GOOGLE_CLIENT_ID: <client id>
      WBD_GOOGLE_CLIENT_SECRET: <client secret>
      WBD_GOOGLE_PUBLIC_APP_URL: https://todo.example.com
```

Your data stays in the storage volume, so recreating the container keeps it.

`WBD_GOOGLE_PUBLIC_APP_URL` is the address you open the app at, exactly as it
appears in the redirect URI. It must use HTTPS, except on `localhost`, and
have no path such as `/app` or trailing parts. Set all three variables
together: if only some are set, or the address is invalid, the server does not
start and its log (`docker logs will-be-done`) says why.

Once the server is back, the sign-in page shows **Continue with Google**. The
desktop app signs in with Google through the same server.

Anyone who can reach your server can create an account on it, with Google or
with a password. Don't rely on Google's **Testing** status or **Test users**
list to stop that: for an app that asks only for an email, Google can let
other accounts through. To keep a server private, limit who can reach it, for
example with a VPN or your reverse proxy.

### Existing accounts

Google sign-in creates a new account for an email the server doesn't know
yet. If an account with that email already exists, sign in with its password,
then connect Google under **Settings → Account**. After that, either method
signs in to the same account.

### Troubleshooting

- **`redirect_uri_mismatch` from Google**: the redirect URI in the Google
  console must match `WBD_GOOGLE_PUBLIC_APP_URL` plus
  `/api/auth/google/callback` exactly, including `https://` and any port.
- **`access_denied` or "app has not completed verification"**: the app is
  still in Testing. Publish it under **Audience**.
- **No Google button**: the variables did not reach the container. Check them
  with `docker inspect will-be-done` and recreate the container; restarting it
  keeps the old variables.

## Single sign-on (OIDC)

The sign-in page can also offer your own identity provider, such as Authentik,
Pocket ID, Authelia, or Keycloak. Pick a short name for each provider, such as
`authentik`, using lowercase letters, digits, and underscores.

1. In your identity provider, create a confidential OIDC client with the
   `openid email profile` scopes and this redirect URI:
   `https://todo.example.com/api/auth/oidc/authentik/callback`.
2. Pass the client to the container, with the name in upper case in each
   variable, and recreate it:

   ```sh
   -e WBD_OIDC_PROVIDERS=authentik \
   -e WBD_OIDC_PUBLIC_APP_URL=https://todo.example.com \
   -e WBD_OIDC_AUTHENTIK_ISSUER=https://auth.example.com/application/o/will-be-done/ \
   -e WBD_OIDC_AUTHENTIK_CLIENT_ID=<client id> \
   -e WBD_OIDC_AUTHENTIK_CLIENT_SECRET=<client secret> \
   -e WBD_OIDC_AUTHENTIK_NAME=Authentik
   ```

List several providers separated by commas, each with its own variables. The
issuer must match your provider's exactly, including a trailing slash.

New users can create an account through the provider; set
`WBD_OIDC_AUTHENTIK_SIGNUP=false` to only let existing users connect it in
Account settings. While password sign-in is on, a provider's email never takes
over an existing account unless you set `WBD_OIDC_AUTHENTIK_LINK_BY_EMAIL=true`
and the provider marks the email as verified. If your server sends email, the
account's own address must be confirmed too. If it doesn't, turn linking on only
when you trust everyone who could have registered on the server. Authentik marks
every email as unverified unless you give the client a custom `email` scope
mapping.

To sign in only through your providers, set `WBD_PASSWORD_LOGIN=false`. The
server then refuses password sign-in, sign-up, and password reset, and existing
users with a matching email are linked when they first sign in through the
provider, even without `LINK_BY_EMAIL`, if both emails meet the conditions
above. If your server sends email, ask everyone to confirm their address before
you make this change, or they may be locked out. Users can still set a password
in Account settings, which only confirms connecting or disconnecting providers.
The desktop and iPhone apps need their latest version to sign in with your own
provider.

## Calendar connections

The server fetches events from the calendars users connect, so it stores their
calendar passwords and subscription links. They are encrypted with a key you
provide. Calendar connections stay off until you set it. Generate a key once,
for example with `openssl rand -base64 48`, and pass it to the container:

```sh
-e WBD_CALENDAR_ENCRYPTION_KEY=<your key>
```

With Docker Compose, add it under `environment:`. Keep the key stable: changing it makes saved connections unreadable, and users
have to add them again.

By default the server refuses calendar addresses on private networks. To use a
CalDAV server on your own network, such as Radicale or Nextcloud, also set
`WBD_CALENDAR_ALLOW_PRIVATE_NETWORKS=true`. Only do this when you trust every
user of the server, since it lets them make the server request internal
addresses.

## Photo of the day

The timeline, Today, and the calendar can show a new background photo from Unsplash every
day. The server picks one photo a day for all users, and each device keeps its
last photo so it still shows offline. The option stays hidden until you give
the server an Unsplash access key:

1. Sign in at [unsplash.com/developers](https://unsplash.com/developers) and
   choose **New Application**.
2. Accept the API guidelines, name the app, and create it.
3. Copy the **Access Key** from the app's page. The Secret Key isn't needed.
4. Pass the access key to the container. A restart doesn't pick up a new
   variable, so recreate the container.

   With the Docker command, add this to the `docker run` command and recreate
   the container as in [Update the server](#update-the-server), with the same
   volume:

   ```sh
   -e WBD_UNSPLASH_ACCESS_KEY=<your access key>
   ```

   With Docker Compose, add it under `environment:`:

   ```yaml title="docker-compose.yml"
   services:
     will-be-done:
       environment:
         WBD_UNSPLASH_ACCESS_KEY: <your access key>
   ```

   Then recreate the service from the directory containing
   `docker-compose.yml`:

   ```sh
   docker compose up -d
   ```

The server fetches the first photo when it starts. Then open the background
button in the timeline header and choose **Photo of the day**. The server makes
about one Unsplash request a day, well within the limits of a new (demo)
Unsplash app, so you don't need to apply for production access.

## Keep persistent storage

The named Docker volume `will_be_done_storage` holds the server's storage at
`/var/lib/will-be-done`. The default database directory is
`/var/lib/will-be-done/db`.

SQLite storage includes a main database and separate user and space databases.
Keep the whole volume when you replace a container. Removing the container
does not remove this named volume.

For a bind mount, replace the volume argument with an absolute directory on
your host, for example `-v /srv/will-be-done:/var/lib/will-be-done`.

The commands below assume the container and volume names from **Start the
server**. If you already have an installation, use its actual names and mounts.
Do not switch an existing installation to a new empty volume during an update.

Attached files are stored in `/var/lib/will-be-done/attachments` by default;
set `WBD_ATTACHMENTS_PATH` to use another directory. Back them up together with
the databases. To store files in S3-compatible storage instead, which several
server instances can share, set:

```sh
WBD_ATTACHMENTS_STORAGE=s3
WBD_ATTACHMENTS_S3_ACCESS_KEY_ID=your-access-key
WBD_ATTACHMENTS_S3_SECRET_ACCESS_KEY=your-secret-key
WBD_ATTACHMENTS_S3_BUCKET_NAME=will-be-done-attachments
WBD_ATTACHMENTS_S3_ENDPOINT=https://s3.us-east-1.amazonaws.com
WBD_ATTACHMENTS_S3_REGION=us-east-1
```

Back up each SQLite database manually, including before updates. Use SQLite's
`.backup` command to create consistent backup files while the server is running.
It includes committed changes from the WAL, so no separate checkpoint is needed.
See [SQLite's online backup documentation](https://www.sqlite.org/backup.html).

## Update the server

Read the [release notes](/releases/) and create a server backup first. Some
releases migrate stored data when databases open.

### Docker command

Pull the new image:

```sh
docker pull ghcr.io/will-be-done/will-be-done:latest
```

Stop and remove the old container, keeping its named volume:

```sh
docker stop will-be-done
docker rm will-be-done
```

Run the command in [Start the server](#start-the-server) again with the same
volume and any custom settings from your installation.

### Docker Compose

From the directory containing `docker-compose.yml`, pull the new image and
recreate the service:

```sh
docker compose pull
docker compose up -d
```

The service keeps its named storage volume. After updating, open the app and
check that your data is present.

For either installation method, you can use a version tag instead of `latest`
to control when you upgrade.
