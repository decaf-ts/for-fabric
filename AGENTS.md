# Agent Entry Point — `for-fabric`

This file tells agents working inside the `for-fabric` module how its source,
tests, infrastructure, and documentation fit together. `package.json` is the
source of truth for script definitions; **update this file whenever scripts or
infrastructure layout change**.

## Documentation

- Public documentation lives in `workdocs/` and is assembled by
  `workdocs/Readme.md` into the generated root `README.md` and `docs/`.
- Edit sources under `workdocs/` (for example `4-Description.md`,
  `5-HowToUse.md`, `tutorials/For Developers.md`). Never edit `README.md`
  directly.
- Regenerate with `npm run docs` (runs `build-scripts --docs`, which rebuilds
  `README.md` and the JSDoc site under `docs/`).
- `deployment/README.md` is the runbook for local network, contract update,
  E2E, and teardown workflows.
- When a technical-docs lock is required by company protocol, use
  `<repo-root>/workdocs/locks/technical-docs.lock` and bracket the final
  read-check-write; release it when done. Do not edit root project governance
  or root technical docs from a module-only ticket unless the ticket allows it.

## Source and tests

- `src/` contains client, shared, and contract layers; `src/bin`,
  `src/cli-module.ts`, and `src/cli-utils.ts` are CLI/build tooling;
  `src/contract(s)/**` runs inside chaincode containers.
- Unit tests: `tests/unit/*.test.ts` via `npm run test:unit` (`test:all` is
  unit-only too).
- E2E tests: `tests/e2e/*.e2e.ts` (10 suites) plus `tests/integration` and
  `tests/integration2` legacy suites. E2E requires the booted Docker network.
- Deployment-level tests: `deployment/tests/e2e` and
  `deployment/tests/infrastructure` (Jest setup files are invoked through
  deployment npm scripts, not as unit tests).
- Coverage: `npm run coverage` runs `test:unit` with
  `workdocs/reports/jest.coverage.config.cjs` (unit coverage). E2E coverage uses
  `jest.e2e.coverage.config.cjs` (thresholds: statements 80, branches 65,
  functions 80, lines 80; reports in `workdocs/reports/coverage-e2e/`; excludes
  `src/bin/**`, `src/cli-module.ts`, `src/cli-utils.ts`, `src/contract/**`,
  `src/contracts/**`, `/deployment/`). Bare `npm test` uses `jest.config.cjs`
  (`testRegex` can include integration/e2e files); prefer the explicit scripts.

## Core commands

| Command | Purpose |
| --- | --- |
| `npm run build` / `build:prod` | Compile the package (`decaf build`; emits `lib`/`dist`). |
| `npm run lint` / `lint-fix` | ESLint checks/fixes. |
| `npm run test:unit` | Unit tests only. |
| `npm run test:e2e` | E2E suites without coverage gate (network must already be up). |
| `npm run test:e2e:coverage` | E2E suites with coverage thresholds/reports. |
| `npm run test:smoke` | Infrastructure smoke suite only. |
| `npm run test:e2e:infra` | Build lib + contract image and boot the lightweight E2E network. |
| `npm run test:e2e:all` | `test:e2e:infra` then `test:e2e:coverage`. |
| `npm run test:infrastructure:transactions` | Deployment orga transaction suite. |
| `npm run test:client` | Deployment orgb client suite. |
| `npm run update:contract` | Build lib + image and update deployed `simple-chaincode` across live orgs without rebooting. |
| `npm run infrastructure:up` | Full shared network (base, second channel, simple + on-prem contracts, onboard orgb/orgc, crypto copies). |
| `npm run infrastructure:down` / `test:infrastructure:down` | Teardown network and clean local infra state. |
| `npm run infrastructure:clean` | Remove local generated docker-data, storage/tmp/sequence, contract bundles, tracker counts. |
| `npm run docs` | Regenerate `README.md` and `docs/` from `workdocs/` + JSDoc. |
| `npm run build:contract` / `deploy:contract` | Build/deploy simple + on-prem CCAAS contracts via `deployment/`. |
| `npm run extract:indexes` / `extract:collections` | Generate CouchDB index/collection artifacts from `lib/cjs/contract/models`. |
| `npm run do-install` | Install root and `deployment/` dependencies (reads `.npmtoken`). |

## Local infrastructure and E2E

- Prerequisites: Node `>= 20.9`, Docker + Compose v2, `npm install`,
  `cd deployment && npm run do-install`, and a fresh `npm run build` after
  source edits (`test:e2e:infra` and `update:contract` include the build).
- Ports (from `deployment/tests/environment/.env.pla`,
  `.env.onboard.orgb`, `.env.onboard.orgc`): orga TLS CA 7000, CA 7010,
  orderers 7020-7022/OSN 7030-7032, peer0 7050 (peer1/2 7051/7052), CouchDB
  7040-7042, contract 7070/on-prem 7080; orgb 7200/7210/7250/7240/7270/7280;
  orgc 7100/7110/7150/7140/7170/7180. Chains: `simple-channel`,
  `simple-on-prem-channel`; contracts: `simple-chaincode`,
  `simple-on-prem-chaincode`.
- Use `npm run test:e2e:infra` for the E2E path (base + `simple-chaincode` +
  onboard orgb/orgc) and `npm run infrastructure:up` when the second channel or
  on-prem contract is needed. Observed full boot duration was ~9–10 minutes;
  treat timings as environment-dependent.
- `npm run update:contract` updates only `simple-chaincode` (not on-prem),
  regenerates `META-INF` with `lib/cjs/bin/cli.cjs`, installs/approves/commits
  across live orgs (requires orga peer running) and waits for sequence sync.
- Teardown uses `DockerOrchestrator.serviceDown` →
  `docker compose -p <org> --profile <stage> -f <file> down --rmi local -v`
  per org/stage, then `infrastructure:clean`. It removes that compose stack's
  containers/logs, networks, declared volumes, and locally built images. It
  does not touch unrelated Docker resources, cached pulled base images, or
  build outputs.
- E2E suites: `infrastructure.smoke`, `client.events`, `client.fabric`,
  `client.inprocess`, `client.query.inprocess`, `repository.crud`,
  `contracts.models`, `collections.indexes`, `segregated.data`,
  `shared.inprocess`. `tests/docker-host.ts` handles remote-Docker localhost
  port forwarding.
- Never commit generated `docker/docker-data`, `deployment/docker/docker-data`,
  `deployment/tests/infrastructure/{storage,tmp,sequence.txt}`, or
  `docker/infrastructure/chaincode`. Reset with `infrastructure:down`/
  `infrastructure:clean`, not ad-hoc partial deletions.

## Native Fabric events (do not regress)

- The `syntheticEvents` flag and client-side synthetic CRUD event proxies were
  removed. Consumer configs must not pass `syntheticEvents`; client observers
  only receive native Fabric Gateway chaincode events after registering via
  `repo.observe(observer)` (adapter dispatch starts the listener). Removing the
  last observer or shutting down the adapter closes the listener/gateway;
  re-observing re-subscribes and does not replay missed events.
- Event names are `table_event[_owner]` joined with `_`
  (`generateFabricEventName`/`parseEventName`; supports table names with
  underscores). Unknown/custom event names are ignored by client dispatch
  without stopping the stream.
- Contract side: `FabricContractRepositoryObservableHandler` buffers candidates
  via `FabricEventScope` and flushes exactly one deterministic event per
  transaction (custom events win; bulk ops emit one bulk event; no emission if
  the transaction throws). Supported CRUD payloads are `{ id, result? }`;
  `result` is projected to public fields + pk only.
- Client side: create/update events for `@privateData`/`@sharedData` models
  hydrate via authorized `adapter.read`/`readAll` with a per-event context,
  falling back to the public projection; deletes are never hydrated; bulk
  hydrates via `readAll`. Malformed/unknown-model events are logged and skipped.
- Security: contract events are channel-wide visible; projection strips
  private/shared values but metadata (table, operation, owner MSP, id, timing)
  is visible to every channel member. `mspEventOnly` is a client-side filter,
  not an authorization boundary (SAA-5452 F1 open). Do not claim or implement
  confidentiality based on global chaincode events.
- Keep tests aligned: `tests/e2e/client.events.e2e.ts`,
  `segregated.data.e2e.ts`, `shared.inprocess.e2e.ts`, and the event unit tests
  cover this behavior; avoid reintroducing local synthetic event paths.

## Change discipline

- Follow the decaf-ts error hierarchy (do not throw raw `Error` in library
  code), preserve deterministic serialization on-chain, and keep client/contract
  entry points separate (`@decaf-ts/for-fabric` client+shared;
  `@decaf-ts/for-fabric/contracts` chaincode).
- Rebuild (`npm run build`) before running E2E after source changes, and run
  `npm run docs` after editing `workdocs/` sources.
- If you add, remove, or change an npm script or infrastructure workflow,
  update this file and `deployment/README.md` in the same change.
