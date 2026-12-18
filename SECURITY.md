# Security

## Reporting a vulnerability

Report it privately: open the repository's **Security** tab and choose **Report a vulnerability** (GitHub private
advisory), and do not open a public issue. If private reporting is not enabled on the repository, contact the maintainer
through the address on their GitHub profile and say it is a security report. Please do not test against a portal or an
account you do not own.

Include what you did, what happened, what you expected, and the version (`node dist/local.mjs --version`, or the release
tag). If the report involves a credential, describe it; do not send the credential itself.

| | |
| --- | --- |
| Contact | the repository's Security tab (private advisory), or the maintainer's address on GitHub |
| Acknowledgement | within 3 working days |
| First assessment | within 10 working days |
| Disclosure | coordinated; we will agree a date with you, and credit you unless you prefer otherwise |

There is no bug bounty. This is a small project: the commitment above is time, not money.

The security model itself - where the token lives, why it is not sent anywhere else, what the audit log records, what is
masked and what is not - is written out in [`docs/site/security.html`](docs/site/security.html), and published with the
rest of the docs at <https://mahmoudamgad.github.io/arcgis-portal-hub/security.html>. Each claim there names the file it
was read from.

## Supported versions

Fixes go to the latest release on `main`. Older releases are not patched: upgrade to the current tag.

| Version | Supported |
| --- | --- |
| latest release | yes |
| anything older | no |

## What is in scope

The code in this repository, as shipped:

- the tools and their request handling (`src/tools/`), including the confirmation rail for irreversible, bulk, public and
  credit-spending operations;
- the deployment switches (`MCP_READ_ONLY`, `MCP_TOOLS`) and the audit sink, including any path that reaches a write
  without being a write tool (`portal_rest` POST, `portal_batch`, an admin GET);
- the local server and its HTTP mode (`src/local/`): the bearer-token check, the stateless per-request handling, the
  `/health` answer, the token cache file and its permissions;
- the Worker and its OAuth handling (`src/index.ts`, `src/auth/`): token storage and encryption, redirect and state
  handling, scope checks;
- the host allowlist that decides where the ArcGIS token may be sent (`src/tools/shared/hosts.ts`);
- the scrubbing that keeps tokens out of results, errors and previews.

A useful report shows a way to make the server act outside what the deployment allows: a write in read-only mode, a
token sent to a host it should not reach, a credential in a log line or a tool result, an unauthenticated call reaching a
tool, or a portal action the user did not approve.

## What is out of scope

- The ArcGIS platform itself, and any portal you do not own. Report those to Esri or to the portal's operator.
- The MCP client and the AI model behind it. What reaches the model is described in the docs' Data handling page.
- A deployment that ignores the documented requirements: no `MCP_HTTP_TOKEN`, a token shorter than 16 characters, plain
  HTTP on a public interface, a `.env` committed to a repository, a world-readable audit file. Those are configuration
  mistakes; tell the operator, not us.
- Denial of service through sheer volume, and findings that need an already-compromised machine or an already-stolen
  credential.
- Missing hardening headers on a static docs page, and reports produced only by a scanner with no demonstrated impact.

## How the server is meant to be run

- Locally over stdio, or over HTTP behind a TLS-terminating reverse proxy with `MCP_HTTP_TOKEN` set.
- With `MCP_READ_ONLY=1` where the deployment does not need writes, and `MCP_TOOLS` where it needs fewer tools.
- With `MCP_AUDIT_FILE` pointing at a directory only the service account can write.
- Never with credentials in the image or the repository: the container reads them from an env file.
