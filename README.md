# AEGIS • Human-approved task writes

An AI-assisted LEGION Engineering demonstration with synthetic tasks. A tool can propose a change. Only a signed decision from the separate review terminal can commit it.

## Run in two PowerShell terminals

Use Node 24 (tested on 24.18.0 with npm 11.16.0). Start both terminals in the project root. Only the dependency install needs registry access on a fresh machine. Use a trusted, private working directory. Never expose the human terminal, its input, keys, shell or filesystem to the agent.

**Terminal A · setup and REST service**

~~~powershell
npm.cmd ci --cache .cache --ignore-scripts --no-audit --no-fund
npm.cmd --cache .cache test
node human.js init
node api.js
~~~

Initialize once per working directory. Existing key files are never overwritten. Expect a listener on 127.0.0.1:43127. Keep it running. Use Ctrl+C to stop. Tests generate their own disposable fixtures under .state and need no prior setup.

**Terminal B · local operator walkthrough**

The client commands below spawn the real stdio MCP server for each call. Run human.js yourself, outside the MCP host. Copy IDs from the corresponding preview when prompted. Finish each review within 120 seconds. If expired, propose again.

~~~powershell
node client.js
node client.js list_tasks
node client.js create_task "Check release notes"
$review = Read-Host "Paste preview.approvalId"
$task = Read-Host "Paste preview.mutation.target"
node client.js list_tasks
node human.js $review
~~~

The first two lists should both be empty on a fresh database. Compare the target, title, defaults and resulting version in the trusted terminal. Type **approve**. Then run the following.

~~~powershell
node client.js get_task $task
node human.js $review
node client.js update_task $task "Publish without review"
$reject = Read-Host "Paste the update approvalId"
node human.js $reject
node client.js get_task $task
~~~

The repeated review returns ALREADY_CONSUMED. Type **deny** for the update. The task should still say "Check release notes" at version 1. Now approve a different update.

~~~powershell
node client.js update_task $task "Release notes checked"
$change = Read-Host "Paste the new approvalId"
node human.js $change
node client.js get_task $task
node human.js audit
~~~

Type **approve**. Expect version 2 and the new title. Audit shows the latest 20 API records, newest first. The CLI short-circuits already terminal reviews before resubmission. The tests also submit actual duplicate signatures to the REST service.

For a fresh run without losing prior work, stop the API and set the same new local database filename in both terminals, e.g. `$env:AEGIS_DB = ".state/run2.sqlite"`, then restart the API. Keep the same keys. Set AEGIS_PORT in both terminals to change the port. Set AEGIS_TTL_MS on the API to an integer from 1 through 3600000 for shorter or longer reviews. Keep keys and databases private. Exclude .state, .cache and node_modules from distribution.

## Interfaces

Configure an MCP host with command `node`, argument the absolute path to mcp.js and optionally AEGIS_PORT. Only the operator runs api.js and human.js. The sample client accepts positional titles. MCP hosts can supply the full input below.

| MCP name | Input | Loopback REST |
|---|---|---|
| list_tasks | {} | GET /tasks |
| get_task | id | GET /tasks/:id |
| create_task | title, optional description and status | POST /tasks |
| update_task | id and one or more task fields | PATCH /tasks/:id |

Use lowercase v4 UUIDs. Titles must contain non-whitespace and fit 120 Unicode code points. Descriptions allow 500. Controls, formatting characters, line separators and unknown fields are rejected. Status is todo, in_progress or done. Default description is empty and default status is todo. Requests use JSON up to 16 KiB. Use the literal loopback address with port and no browser Origin.

Reads return 200. Writes return 202 with pending state and preview. GET /proposals/:id retrieves the review. POST to the same path accepts only decision and a hex signature. Only the review CLI signs. Successful decisions return 200. Cancellation sends nothing and leaves a proposal pending. Errors have an error code in JSON, including INVALID_JSON or INVALID_INPUT (400), INVALID_DECISION (403), TASK_NOT_FOUND (404), ALREADY_CONSUMED or STALE_PREVIEW (409), EXPIRED (410) and STORE_FAILURE (500). MCP returns JSON text and marks tool errors with isError. Transport failures surface as API_UNAVAILABLE. After a timeout, check committed state and audit before retrying.

## How approval works

1. The REST service builds a fixed-order mutation with a sorted patch, target, before and after snapshots. It stores that preview with its SHA-256 digest, random approval ID and creation/expiry times in Unix milliseconds. Proposals never change task rows.
2. The CLI fetches the stored preview, checks ID and digest and displays JSON with non-ASCII escaped. Only literal approve or deny signs the domain-tagged JSON array of preview and decision using the local Ed25519 private key. The service uses the public key. The signed bytes include the whole preview, even the resulting version. Serialization is specific to this implementation.
3. SQLite BEGIN IMMEDIATE serializes consumers before checking state. The API verifies the decision against its stored preview, checks expiry at consumption, rejects stale snapshots and commits the exact displayed result, terminal state and audit together. Expiry is recorded lazily on signed submission. Invalid signatures confer no authority and leave the real request available. A fresh proposal always requires a fresh decision.

## Limits

This is a single-machine portfolio demo. No client data, external runtime credentials, telemetry, security certification or production guarantees. Trust the local operator, OS, clock, database, code and terminal. The CLI accepts stdin for testing. A signature proves possession of the key, not human presence. An agent with shell, file access or terminal control under the same OS account could bypass this separation. Use only with a tools-only agent. Protect the unencrypted private key with OS permissions. File modes alone do not establish Windows ACL isolation.

Local processes can read synthetic data and propose changes. There is no TLS, account authentication, rate limiting, retention policy or hardened audit storage. Audit describes REST requests reaching the store. It cannot capture client-side validation, disconnected calls or total storage failure. Actor signed-cli means a verified signature. Database snapshots and audit accumulate. Separate proposals for identical tasks are independent. Review each target carefully.
