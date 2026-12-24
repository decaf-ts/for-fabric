# Deployment

Local Hyperledger Fabric network used to develop and validate `for-fabric`:
a 3-organization network (**orga**, **orgb**, **orgc**), CCAAS chaincode
deployment, contract updates without a full reboot, and the E2E suite with
coverage.

Most commands are run from the **repository root** (`for-fabric/`), which
delegates the Docker/network steps to `deployment/`. Lower-level `deployment/`
scripts are listed under [Deployment package scripts](#deployment-package-scripts).

## Prerequisites

- **Node.js** `>= 20.9.0`
- **Docker** with **Docker Compose** (v2 plugin) running and reachable from the shell
- **Repository dependencies**: `npm install` in `for-fabric/`
- **Deployment dependencies**: `npm run do-install` in `deployment/` (it reads `../.npmtoken`)
- **Built library**: `npm run build` in `for-fabric/` after source changes
  (`test:e2e:infra` and `update:contract` run this build for you; calling
  `infrastructure:up` directly does not)

The test suites compile TypeScript with `ts-jest` and import library code from
`lib/cjs`, so rebuild before running E2E after changing `src/`.

## Topology and ports

Channels: `simple-channel` (default), `simple-on-prem-channel` (second
channel / on-prem contract). Deployed CCAAS chaincodes: `simple-chaincode` and
`simple-on-prem-chaincode`. `orgb` and `orgc` are onboarded participants on
`simple-channel`.

| Org  | TLS CA | Identity CA | Peer0 | Peer chaincode listen | CouchDB | simple-chaincode | on-prem chaincode |
| ---- | ------ | ----------- | ----- | --------------------- | ------- | ---------------- | ----------------- |
| orga | 7000   | 7010        | 7050  | 7060 (peers 1/2: 7061/7062) | 7040 (peers 1/2: 7041/7042) | 7070 | 7080 |
| orgb | 7200   | 7210        | 7250  | 7260                  | 7240    | 7270             | 7280              |
| orgc | 7100   | 7110        | 7150  | 7160                  | 7140    | 7170             | 7180              |

orga also exposes orderers on 7020/7021/7022 with OSN admin ports
7030/7031/7032. These values come from
`deployment/tests/environment/.env.pla`, `.env.onboard.orgb`, and
`.env.onboard.orgc`; change them there if the defaults conflict. Ensure all of
these ports are free before booting.

## Scripts (repository root)

| Script | What it does |
| --- | --- |
| `infrastructure:up` | Full shared network: boots base orga infrastructure, second channel, builds and deploys both `simple-chaincode` and `simple-on-prem-chaincode`, copies orga crypto, onboards orgb and orgc (`setup:orgs`), and copies orga crypto to the root `docker/docker-data`. |
| `test:infrastructure:up` | Lightweight E2E network: boots base infrastructure, builds/deploys `simple-chaincode` only, onboards orgb/orgc (`setup:orgs`), and copies orga crypto to root. No second channel / on-prem contract. |
| `infrastructure:down` | Tears down the network (`orgc`/`orgb` onboard teardown if running, then base orga teardown) and runs `infrastructure:clean`. |
| `test:infrastructure:down` | Alias of `infrastructure:down`. |
| `infrastructure:clean` | Removes local generated state: `docker/docker-data`, `deployment/docker/docker-data`, `deployment/tests/infrastructure/{storage,tmp,sequence.txt}`, `docker/infrastructure/chaincode`, and `tests/integration/chaincodeTrackers/*.count`. |
| `build:contract` | `npm run build`, `docker:build-contracts` (builds the contract image from the current version), then `deployment` `build:contract` (simple + on-prem). |
| `deploy:contract` | Delegates to deployment's `deploy:contract` (simple + on-prem). Requires the network and built contract. |
| `update:contract` | Builds the library and contract image, then runs `deployment` `update:contract:all` against the live network. See [Update a deployed contract](#4-update-a-deployed-contract-without-rebooting). |
| `docker:build-contracts` | Builds `ghcr.io/decaf-ts/for-fabric:contract-<version>` / `contract-latest` with BuildKit. |
| `extract:indexes` / `extract:collections` | Generate CouchDB index and collection definitions from `lib/cjs/contract/models` into `docker/infrastructure/chaincode/<contract>`. |
| `copy:crypto` | Copies orga CA client material into `docker/docker-data` and builds `tls-ca-cert.pem`. |
| `test:e2e` | Runs `tests/e2e/*.e2e.ts` with Jest (`--runInBand --detectOpenHandles --passWithNoTests`). Requires a booted network and built contract. |
| `test:e2e:coverage` | Same suite with `jest.e2e.coverage.config.cjs` and coverage thresholds/reports under `workdocs/reports/coverage-e2e/`. |
| `test:smoke` | Runs only `tests/e2e/infrastructure.smoke.e2e.ts`. |
| `test:e2e:infra` | `npm run build && npm run docker:build-contracts && npm run test:infrastructure:up`. |
| `test:e2e:all` | `test:e2e:infra` followed by `test:e2e:coverage`. |
| `test:infrastructure:transactions` | Deployment `test:transactions` (`deployment/tests/e2e/transactions.test.ts`) against orga. |
| `test:client` | Deployment `test:client` (`deployment/tests/e2e/orgb-client.test.ts`) against orgb. |
| `test:unit` / `test:all` | Unit tests only (`tests/unit`). Both target `/tests/unit`; neither boots the network. |

`npm run coverage` runs `test:unit` with `workdocs/reports/jest.coverage.config.cjs`
for unit coverage. Booting/E2E coverage thresholds are defined separately in
`jest.e2e.coverage.config.cjs`; bare `npm test` uses `jest.config.cjs` and can
match non-ignored integration/e2e files too.

## 1. Boot the infrastructure

### Fast path for the E2E suite

From the repository root:

```bash
npm run test:e2e:infra
```

This builds the library and contract image and boots the network needed by
`tests/e2e`: orga base infrastructure, `simple-chaincode`, orgb and orgc
onboarding, and crypto copies. In the reference environment a full boot
(`infrastructure:up`) was observed at about 9–10 minutes; expect several
minutes even on the short path. Durations depend on Docker cache/CPU and are
not guaranteed.

When it completes, `orga-*`, `orgb-*`, and `orgc-*` containers for the peers,
orderers, CAs, CouchDBs, tools and CCAAS contract are running (`docker ps`).

### Full shared network

Use this when you also need the second channel or `simple-on-prem-chaincode`:

```bash
npm run infrastructure:up
```

Sequence of delegated steps:

1. `deployment` `infrastructure:up`: boot base tools, CAs, TLS CA, orderers,
   peers, CouchDBs for orga and create/join `simple-channel`.
2. `infrastructure:channel:up`: boot second channel infrastructure and join
   peers to `simple-on-prem-channel`.
3. `build:contract` and `deploy:contract`: build/deploy both CCAAS chaincodes.
4. `copy:crypto`; then `setup:orgs` (`deployment/tests/e2e/setup.test.ts`):
   boot/onboard orgb and orgc through `onboard-org.setup.ts`
   (`ONBOARD_ENV_FILE=.env.onboard.orgb` / `.env.onboard.orgc`), join
   `simple-channel`, copy orgb crypto to `deployment/docker/docker-data`.
5. root `copy:crypto` again for the root package data.

`test:infrastructure:up` is the subset used by `test:e2e:infra`: base boot,
only `simple-chaincode` build/deploy, `setup:orgs`, crypto copy. It does not
create the second channel or on-prem contract.

> The deployment/test setup files use Jest `-u` snapshots and are intended to
> be run through the npm scripts, not as plain unit tests.

## 2. Run E2E and other tests

With the network booted, from the repository root:

```bash
# whole E2E suite, no coverage gate
npm run test:e2e

# E2E suite with coverage gate + reports
npm run test:e2e:coverage

# smoke only (orgb -> deployed simple-chaincode)
npm run test:smoke

# one suite
npx jest tests/e2e/client.events.e2e.ts --runInBand --config=./jest.config.cjs
```

The network must already be up (and the contract built/updated) before these
commands; they do not boot Docker.

Legacy deployment-level suites:

```bash
npm run test:infrastructure:transactions  # orga CRUD via client SDK
npm run test:client                       # orgb CA/peer/OtherProduct flow
```

### E2E suites (`tests/e2e/*.e2e.ts`)

| File | Focus |
| --- | --- |
| `infrastructure.smoke.e2e.ts` | orgb connects to the deployed `simple-chaincode` and creates `OtherProduct`. |
| `client.events.e2e.ts` | Native contract-to-client events: public create/update/delete, unsubscribe/re-subscribe, private/shared segregation and hydration, shared mirror reader, bulk single-event delivery without duplicates. |
| `client.fabric.e2e.ts` | Real CA/identity flows (`FabricEnrollmentService`, `FabricIdentityService`, `RegistrationRequestBuilder`), credential impersonation (`repository.for(credentials)`), ERC20 flow against the booted network. |
| `client.inprocess.e2e.ts` | Client adapter/repository in-process CRUD/query flows with the Fabric client wiring. |
| `client.query.inprocess.e2e.ts` | Prepared-statement queries, filters, sorting, pagination on the client repository. |
| `repository.crud.e2e.ts` | Repository API coverage against orgb: CRUD, bulk, query, pagination, sequences, errors. |
| `contracts.models.e2e.ts` | Contract model shapes/validation/aggregation end-to-end, including direct CouchDB state checks. |
| `collections.indexes.e2e.ts` | Collection/index generation and deployed `META-INF` behavior (including CouchDB design docs). |
| `segregated.data.e2e.ts` | `@privateData`/`@sharedData` segregation across orga/orgb/orgc with direct CouchDB checks that private/shared fields are stored in the right collections. |
| `shared.inprocess.e2e.ts` | Shared-layer serializers, decorators, events, collection/error helpers, and shared models. |

Helpers live beside the suites (`tests/e2e/fabric.helpers.ts`,
`e2e.config.ts`); `tests/bootstrap.ts` loads the test environment;
`tests/docker-host.ts` transparently forwards `localhost` ports to the Docker
host gateway when the suite runs against a remote Docker daemon (no-op on a
normal local daemon).

### Deployment-level suites (`deployment/tests`)

- `deployment/tests/e2e/setup.test.ts` — network/org setup and validation
  (`deployment/tests/infrastructure/onboard-org.setup.ts` onboards orgb/orgc).
- `deployment/tests/e2e/transactions.test.ts` — multi-org transactions and
  contract flows against orga; run with `npm run test:infrastructure:transactions`.
- `deployment/tests/e2e/orgb-client.test.ts` — orgb client bootstrap and
  `OtherProduct` create/read; run with `npm run test:client`.

### Coverage

`jest.e2e.coverage.config.cjs`:

- thresholds (global): statements **80%**, branches **65%**, functions **80%**,
  lines **80%**
- reports: `text`, `lcov`, `json-summary` in `workdocs/reports/coverage-e2e/`
- excludes deployed contract/chaincode code (`src/contract/**`,
  `src/contracts/**`), CLI entrypoints (`src/bin/**`, `src/cli-module.ts`,
  `src/cli-utils.ts`), and `/deployment/`
- latest recorded run (`workdocs/reports/coverage-e2e/coverage-summary.json`,
  2026-12-24T12:38:58Z): lines **87.08%** (2529/2904), statements **85.94%**
  (2678/3116), functions **90.63%** (474/523), branches **71.94%**
  (1241/1725)

Record the actual numbers from your run; the values above are a snapshot, not
hardcoded expectations. Observed E2E coverage runtime was about 222 s for the
Phase 1 suites; later runs including `client.events.e2e.ts` are longer.

## 3. Native Fabric events in the E2E suite

`client.events.e2e.ts` and the segregated/shared suites exercise the native
event pipeline only. The `syntheticEvents` flag was removed; observers are
refreshed from events actually emitted by deployed contracts via Fabric
Gateway `getChaincodeEvents`.

- Contracts flush at most one deterministic event per transaction
  (`FabricEventScope`); bulk operations emit one bulk event.
- Client events carry `{ id, result? }`; `result` is projected to public fields
  only. `@privateData`/`@sharedData` create/update events are hydrated by an
  authorized client read with a per-event context (never for delete).
- If you add an event assertion, ensure the deployed contract was rebuilt and
  updated (`npm run update:contract` or reboot with `test:e2e:infra`).
- Security caveat (tracked by SAA-5452 F1): Fabric chaincode events are
  broadcast to every channel member. Projection strips private/shared values,
  but metadata (table/model, operation, owner MSP, id, timing) is
  channel-visible. `mspEventOnly` is a client-side filter, not an
  authorization boundary; do not rely on global chaincode events to keep fully
  segregated data confidential.

## 4. Update a deployed contract without rebooting

With the network already running (orga and, when live, orgb/orgc peers):

```bash
npm run update:contract
```

What it does:

1. `npm run build` in `for-fabric/` (compiles `lib/cjs`).
2. `docker:build-contracts` rebuilds the contract image
   (`contract-latest`/version tag).
3. `deployment/tests/infrastructure/update-contract-all.setup.ts`:
   - detects live orgs among `.env.pla`, `.env.onboard.orgb`,
     `.env.onboard.orgc` (requires orga peer running; fails if none are live)
   - reads the committed `simple-chaincode` sequence and increments it
   - regenerates `META-INF` from `lib/cjs/contract/models` via
     `lib/cjs/bin/cli.cjs` (`extract-indexes`, and `extract-collections` when
     the committed definition has collections, using the live orgs' MSP ids)
   - builds per-org CCAAS packages (`connection.json` + `META-INF`), recreates
     the contract container with the new image, installs/approves on all live
     orga peers, commits across live orgs, and waits until peers report the
     new sequence.

Scope/limits:

- Updates `simple-chaincode` only. `simple-on-prem-chaincode` is not updated
  by this script; reboot with `infrastructure:up` (or rebuild/deploy the
  on-prem contract) after changing it.
- The update must be endorsed by the live orgs; if `orgb`/`orgc` are down
  they are skipped, so bring the full network up before relying on a
  multi-org definition.
- Re-running increments the sequence again. To roll back, rebuild the
  previous version/image and run `update:contract` again.

## 5. Teardown and cleanup guarantees

From the repository root:

```bash
npm run test:infrastructure:down   # or: npm run infrastructure:down
```

`infrastructure:down` delegates to deployment `infrastructure:full:down`:

1. `onboard:down` for orgc (`ONBOARD_ENV_FILE=.env.onboard.orgc`), if present.
2. `onboard:down` for orgb (`ONBOARD_ENV_FILE=.env.onboard.orgb`), if present.
3. base infrastructure `Shutdown Infrastructure` (`boot-infrastructure.setup.ts`),
   which stops CCAAS contract containers, tools, peers, orderers, CouchDBs,
   CAs and TLS CAs.
4. deployment `clean` (`tests/infrastructure/storage`, `tmp`, `sequence.txt`,
   `docker/docker-data`).

Then root `infrastructure:clean` removes `docker/docker-data`,
`deployment/docker/docker-data`, `deployment/tests/infrastructure/storage`,
`deployment/tests/infrastructure/tmp`,
`deployment/tests/infrastructure/sequence.txt`, `docker/infrastructure/chaincode`,
and `tests/integration/chaincodeTrackers/*.count`.

How the Docker side is removed: every teardown step calls
`DockerOrchestrator.serviceDown`, which runs

```bash
docker compose -p <projectName> --profile <stage> -f <file> down --rmi local -v
```

(`remove` defaults to `true`). For each org/stage this removes the compose
containers (their logs disappear with them), compose networks, declared named
volumes (TLS/CA/MSP, peer world state, CouchDB data, contract data) and
locally built images. Published ports are released when containers stop.
Combined with `infrastructure:clean`, this removes generated crypto material,
infrastructure state/tmp files, contract bundles and tracker counts from the
workspace.

What is intentionally **not** covered:

- unrelated Docker containers/networks/volumes on the host;
- pulled base images cached by Docker (only compose-down image removal with
  `--rmi local` applies);
- build outputs (`lib/`, `dist/`, `docs/`) or npm caches.

Post-teardown checks:

```bash
docker ps -a --format '{{.Names}}' | grep -E '^org[abc]-'        # empty
docker network ls --format '{{.Name}}' | grep -E '^org[abc]_'    # empty
docker volume ls --format '{{.Name}}' | grep -E '^org[abc]_'     # empty
ls docker/docker-data deployment/docker/docker-data \
   deployment/tests/infrastructure/storage \
   deployment/tests/infrastructure/tmp \
   deployment/tests/infrastructure/sequence.txt \
   docker/infrastructure/chaincode 2>/dev/null                   # none exist
```

If an interrupted boot left stale compose projects behind, run
`npm run infrastructure:down` first; if compose cannot find an orphaned
project, remove that project's containers/networks/volumes explicitly, then
boot again.

## Deployment package scripts

Run these from `deployment/` when debugging the deployment layer itself:

| Script | Purpose |
| --- | --- |
| `npm run do-install` | Install deployment dependencies using `../.npmtoken`. |
| `npm run infrastructure:up` | Base infrastructure only (`Boot Infrastructure`). |
| `npm run infrastructure:channel:up` | Second channel setup (`Deploy Second Channel`). |
| `npm run infrastructure:orgs:up` | Base boot + `simple-chaincode` build/deploy + `setup:orgs`. |
| `npm run infrastructure:down` | Base infrastructure shutdown + `clean`. |
| `npm run onboard:up` / `onboard:down` | Boot/teardown an onboarded org selected by `ONBOARD_ENV_FILE` (the setup file defaults to `.env.onboard.orgc`; the full up/down scripts select orgc and orgb explicitly). |
| `npm run onboard:contract` | Deploy contract during onboarding for the selected org. |
| `npm run build:contract:simple` / `build:contract:on-prem` | Build CCAAS definitions per contract. |
| `npm run deploy:contract:simple` / `deploy:contract:on-prem` | Deploy per contract. |
| `npm run setup:orgs` | Run `tests/e2e/setup.test.ts` (onboards orgb/orgc). |
| `npm run test:transactions` / `test:client` | Deployment E2E suites. |
| `npm run update:contract:all` | Update deployed `simple-chaincode` across live orgs (used by root `update:contract`). Rebuild the library/contract image first. |
| `npm run clean` | Remove deployment test storage/tmp/sequence and deployment `docker-data`. |

## Events and testing notes

- `client.events.e2e.ts` expects the native event pipeline: `custom events`
  on the contract side are emitted verbatim, while the client dispatch only
  consumes event names matching `table_operation[_owner]` from
  `generateFabricEventName`; unknown event names are ignored without stopping
  the stream.
- Hydration reads run with a per-event `FabricClientContext` and the resolved
  model, so private/shared collections must exist and the enrolled identity
  must be authorized. Hydration falls back to the public projection on
  failure, and delete events never carry private/shared data.
- `test:e2e:coverage` enforces thresholds; a green run without coverage does
  not prove the coverage gate. Use `npm run test:e2e:coverage` (or
  `test:e2e:all`) for the final gate.

## Troubleshooting

- **Port conflicts** — free ports listed in [Topology and ports](#topology-and-ports)
  before booting.
- **Stale state after a failed boot** — run `npm run test:infrastructure:down`;
  if a compose project is orphaned, remove its containers/networks/volumes and
  re-run. Do not hand-delete only `docker-data`, or volumes may keep stale
  certificates/state.
- **CA enrollment failures** — ensure `copy:crypto` produced fresh
  `docker/docker-data` after the current boot; certificates from a previous
  network are rejected.
- **No events / stale contract behavior** — rebuild and update:
  `npm run update:contract` (or reboot with `npm run test:e2e:infra`). Check
  the contract container is running for the target org and chaincode.
- **E2E hangs at startup** — confirm all org containers are up (`docker ps`)
  and ports are reachable; `tests/docker-host.ts` handles remote-Docker port
  forwarding only when configured for that environment.
