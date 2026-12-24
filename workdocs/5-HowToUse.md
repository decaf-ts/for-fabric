### How to Use

The Fabric integration is split by runtime side. Remember the import map:

- client app: `@decaf-ts/for-fabric/client` (or root `@decaf-ts/for-fabric`)
- chaincode: `@decaf-ts/for-fabric/contracts` and `@decaf-ts/for-fabric/contracts/bootstrap`
- shared models/decorators: `@decaf-ts/for-fabric/shared`

## Installation

```bash
npm install @decaf-ts/for-fabric
```

Peer/runtime packages (`@hyperledger/fabric-gateway`, `fabric-contract-api`, `fabric-network`, `fabric-ca-client`, `fabric-common`, `fabric-shim`, `@grpc/grpc-js`) are peer dependencies installed by the application or chaincode package.

## Client-side usage

### Connecting to a Fabric network

`PeerConfig` requires connection paths, Fabric identity material, channel/chaincode names, MSP ID, and timing options. The constructor merges defaults from `DefaultFabricClientFlags`, but supply the timing fields explicitly for type-safe configuration.

```ts
import { FabricClientAdapter, type PeerConfig } from "@decaf-ts/for-fabric/client";

const config: PeerConfig = {
  cryptoPath: "./crypto-config",
  keyCertOrDirectoryPath: "./identity/msp/keystore",
  certCertOrDirectoryPath: "./identity/msp/signcerts",
  tlsCert: "./tls/ca.crt",
  peerEndpoint: "localhost:7051",
  peerHostAlias: "peer0.org1.example.com",
  chaincodeName: "assets",
  contractName: "AssetContract",
  channel: "mychannel",
  mspId: "Org1MSP",
  evaluateTimeout: 5,
  endorseTimeout: 15,
  submitTimeout: 5,
  commitTimeout: 60,
};

const adapter = new FabricClientAdapter(config, "org1-adapter");
```

`FabricClientAdapter.getClient(config)` returns a gateway gRPC `Client` synchronously. Static helpers `getNetwork`, `getGateway`, and `getContract` support lower-level work.

### Defining a client-side model

Use `FabricFlavour` (`"hlf-fabric"`) and model decorators from Decaf. Class-level `@contract`/`@chaincode`/`@channel` decorators override the config values per model.

```ts
import { model, ModelArg, required } from "@decaf-ts/decorator-validation";
import { pk } from "@decaf-ts/core";
import { uses } from "@decaf-ts/decoration";
import {
  FabricBaseModel,
  FabricFlavour,
  chaincode,
  channel,
  contract,
  ownedBy,
  transactionId,
} from "@decaf-ts/for-fabric/shared";

@uses(FabricFlavour)
@contract("AssetContract")
@chaincode("assets")
@channel("mychannel")
@model()
class Asset extends FabricBaseModel {
  @pk({ type: "String", generated: false })
  id!: string;

  @required()
  name!: string;

  @ownedBy()
  owner!: string;

  @transactionId()
  txId!: string;

  constructor(arg?: ModelArg<Asset>) {
    super(arg);
  }
}
```

### Repositories and prepared queries

```ts
import { Repository } from "@decaf-ts/core";
import { FabricClientAdapter, FabricClientRepository } from "@decaf-ts/for-fabric/client";

const repo = Repository.forModel(Asset) as FabricClientRepository<Asset>;
const adapter = new FabricClientAdapter(config, "org1-adapter");

const created = await repo.create(new Asset({ id: "asset1", name: "Asset 1" }));
const read = await repo.read("asset1");
read.name = "Updated";
const updated = await repo.update(read);

const byOwner = await repo.findBy("owner", "Org1MSP");
const page = await repo.page("name", "asc", { offset: 1, limit: 10 });
```

`FabricClientRepository` disables raw statements (`allowRawStatements: false`) and forces prepared query generation. Use `findBy`, `findOneBy`, `listBy`, `paginateBy`, `page`, and `statement` instead of raw calls. The adapter resolves channel/chaincode/contract per model via `channelFor`, `chaincodeFor`, and `contractFor`.

### Identity loading

```ts
import { getIdentity, getSigner, getCAUser, readFile } from "@decaf-ts/for-fabric/client";

const tlsCert = await readFile("./tls/ca.crt");
const identity = await getIdentity("Org1MSP", "./identity/msp/signcerts");
const signer = await getSigner("./identity/msp/keystore");
const user = await getCAUser("user1", privateKeyPem, certificatePem, "Org1MSP");
```

For CA/programmatic enrollment use `FabricEnrollmentService`, `FabricIdentityService`, and `RegistrationRequestBuilder` from the same entrypoint.

### Events

`FabricClientDispatch` observes a `FabricClientAdapter` and refreshes repository observers from real Fabric Gateway chaincode events. The former `syntheticEvents` flag is gone: there is no local CRUD proxy path, and `syntheticEvents` must be removed from consumer configs. Registering an observer starts a Gateway `getChaincodeEvents` subscription on the configured channel/chaincode; removing the last observer (or shutting down the adapter) closes the listener and gateway, and re-observing re-subscribes without replaying events emitted while unsubscribed.

```ts
import { Observer } from "@decaf-ts/core";
import { OperationKeys } from "@decaf-ts/db-decorators";
import { generateFabricEventName, parseEventName } from "@decaf-ts/for-fabric/shared";

const observer = {
  async refresh(model, operation, id, ...args) {
    // args[0] is the hydrated record/result when available;
    // the last argument is the per-event FabricClientContext
    if (operation === OperationKeys.CREATE) {
      console.log("created", model, id);
    }
  },
} satisfies Observer;
const unobserve = repo.observe(observer); // adapter wires FabricClientDispatch and starts listening
// unobserve(); // closes the listener once no observers remain

const eventName = generateFabricEventName("assets", OperationKeys.CREATE, "Org1MSP");
// "assets_create_Org1MSP"
const parsed = parseEventName(eventName);
// { table: "assets", event: "create", owner: "Org1MSP" }
```

Native event pipeline behavior:

- **Naming.** `generateFabricEventName(table, event, owner?)` joins the parts with `_` (`table_event[_owner]`). `parseEventName` scans for a known operation token from the right, so table names containing underscores (for example `public_audit`) round-trip; unknown/custom event names parse with `table: undefined` and dispatch ignores them without stopping the stream.
- **One event per transaction.** Fabric's chaincode stub allows a single `setEvent` per transaction. `FabricEventScope` buffers candidates during the transaction and flushes exactly one winning event at transaction end (nothing is emitted when the transaction throws). Custom events win; otherwise the candidate matching the contract model table and operation is preferred, with a deterministic `(name, payload)` tie-break. Bulk operations emit one bulk event; nested side-effect events (audit/cascade writes, internal `@mirror` writes) are not emitted separately.
- **Payload and privacy.** Supported CRUD events carry `{ id, result? }`; when `observeFullResult` is enabled on the context, `result` is projected to the model's public fields plus its primary key (private/shared fields removed). For fully segregated (`@privateData`/`@sharedData`) create/update events, the client dispatch hydrates the record through an authorized `adapter.read`/`readAll` using a per-event context (model + operation), falling back to the public projection on failure. Bulk events hydrate via `readAll`; delete events are never hydrated.
- **Delivery.** Events are processed sequentially in stream order. Malformed payloads, unknown models, and per-event handler failures are logged and skipped without killing the subscription. `mspEventOnly` filters events whose owner matches the configured MSP, but it is a client-side convenience filter, not an authorization boundary. Chaincode events are broadcast to every channel member able to consume them: table/model, operation, owner MSP, record id and timing are channel-visible even when private/shared values are stripped. Do not treat global chaincode events as confidential for fully segregated records.
- **Migration from synthetic events.** Remove `syntheticEvents` from configs/flags (the property no longer exists) and ensure the Gateway connection and chaincode event access are available. Observers now fire only from events emitted by the deployed contract; tests that relied on local CRUD-triggered callbacks must run against a booted network (see [Local infrastructure, E2E, and coverage](#local-infrastructure-e2e-and-coverage)).

## Chaincode development

### Import the contracts entrypoint first

Import `@decaf-ts/for-fabric/contracts/bootstrap` (or `@decaf-ts/for-fabric/contracts`, which runs it) before defining contract classes so Fabric overrides and the shared layer are registered.

```ts
import "@decaf-ts/for-fabric/contracts/bootstrap";
```

### Defining a chaincode model

```ts
import { model, ModelArg, required } from "@decaf-ts/decorator-validation";
import { pk, table } from "@decaf-ts/core";
import { uses } from "@decaf-ts/decoration";
import { FabricBaseModel, FabricFlavour, ownedBy } from "@decaf-ts/for-fabric/shared";

@uses(FabricFlavour)
@table("assets")
@model()
class Asset extends FabricBaseModel {
  @pk({ type: "String", generated: false })
  id!: string;

  @required()
  value!: string;

  @ownedBy()
  owner!: string;

  constructor(arg?: ModelArg<Asset>) {
    super(arg);
  }
}
```

### CRUD contracts

`FabricCrudContract<M>` is abstract and takes `(name, Model)`; it exposes object-based CRUD/query methods. `SerializedCrudContract<M>` takes and returns JSON strings.

```ts
import { Context, Info, Transaction } from "fabric-contract-api";
import { FabricCrudContract } from "@decaf-ts/for-fabric/contracts";

@Info({ title: "AssetContract", description: "Smart contract for assets" })
export class AssetContract extends FabricCrudContract<Asset> {
  constructor() {
    super("AssetContract", Asset);
  }

  @Transaction()
  async createAsset(ctx: Context, asset: Asset): Promise<Asset> {
    return (await this.create(ctx as any, asset)) as Asset;
  }

  @Transaction()
  async transferAsset(ctx: Context, id: string, newOwner: string): Promise<Asset> {
    const asset = (await this.read(ctx as any, id)) as Asset;
    asset.owner = newOwner;
    return (await this.update(ctx as any, asset)) as Asset;
  }

  @Transaction(false)
  async listAssets(ctx: Context, order: string = "asc"): Promise<Asset[]> {
    return (await this.listBy(ctx as any, "owner", order)) as Asset[];
  }

  @Transaction(false)
  async assetsByOwner(ctx: Context, owner: string): Promise<Asset[]> {
    return (await this.statement(ctx as any, "findBy", "owner", owner)) as Asset[];
  }
}
```

`SerializedCrudContract` overrides the same endpoints using JSON strings (`create(ctx, payload: string)`, `read(ctx, key: string)`, etc.). Payloads are created with `model.serialize()` and parsed with `Model.deserialize(json)` or `new Model(JSON.parse(json))`.

### Direct contract adapter and repository

```ts
import { FabricContractAdapter, FabricContractRepository } from "@decaf-ts/for-fabric/contracts";
import { FabricContractContext } from "@decaf-ts/for-fabric/contracts";

const adapter = new FabricContractAdapter(undefined as any, "assets");
const repo = new FabricContractRepository<Asset>(adapter, Asset);

// Contexts inside chaincode need a stub + identity + logger; a contract method receives
// fabric-contract-api Context, and FabricCrudContract converts it for you. When using the
// adapter/repository directly, build a FabricContractContext:
const ctx = new FabricContractContext();
ctx.accumulate({
  stub: chaincodeStub,
  identity: clientIdentity,
  logger: contractLogger,
} as any);

await repo.create(new Asset({ id: "asset1", value: "v1" }), ctx);
const loaded = await repo.read("asset1", ctx);
const query = await adapter.raw({ selector: { owner: "Org1MSP" } }, true, ctx);
```

`FabricContractRepository` exposes prepared/query pipeline methods (`find`, `listBy`, `paginateBy`, `page`, `statement`); use `adapter.raw(...)` for raw Mango queries or `FabricCrudContract.raw(ctx, query, docsOnly)` inside a CRUD contract.

### Sequences

`FabricContractSequence` is internal to the contracts layer; consumers create sequences through the adapter:

```ts
import { FabricContractAdapter } from "@decaf-ts/for-fabric/contracts";

const adapter = new FabricContractAdapter(undefined as any, "orders");
const orderSeq = await adapter.Sequence({
  name: "orderSeq",
  type: Number,
  startWith: 1,
  incrementBy: 1,
});

const next = await orderSeq.next(ctx);
const batch = await orderSeq.range(5, ctx);
```

Sequence values are stored in world state through `SequenceModel` (with private/shared collection support when configured by the context).

### Statements and pagination

```ts
import { FabricStatement } from "@decaf-ts/for-fabric/contracts";
import { FabricContractPaginator } from "@decaf-ts/for-fabric/contracts";

const stmt = new FabricStatement<Asset, Asset[]>(adapter);
const assets = await stmt.raw<Asset[]>({ selector: { owner: "Org1MSP" } }, ctx);

const paginator = new FabricContractPaginator(
  adapter,
  { selector: { owner: "Org1MSP" } },
  10,
  Asset
);
const page = await paginator.page(1, undefined, ctx);
```

### Mirroring and private/shared data

```ts
import { model, ModelArg, required } from "@decaf-ts/decorator-validation";
import { BaseModel, pk } from "@decaf-ts/core";
import { mirror, privateData, sharedData } from "@decaf-ts/for-fabric/shared";

@model()
class Account extends BaseModel {
  @pk({ type: "String", generated: false })
  id!: string;

  @required()
  owner!: string;

  @privateData("org-private-collection")
  secret?: string;

  @sharedData("shared-collection")
  balance!: number;

  constructor(arg?: ModelArg<Account>) {
    super(arg);
  }
}

// Optional allow(context) as the 4th argument; pass undefined for the condition when
// you only want the allow gate.
@mirror("accounts_mirror", "Org1MSP", undefined, (ctx) => ctx.get("isMirroringEnabled") === true)
class MirroredAccount extends Account {}
```

When `allow(context)` returns `false`, the mirror decorator does nothing for that invocation: no mirrored reads/writes and no mirror flags on the context. `@privateData` and `@sharedData` mark fields as transient so the adapter stores them in the named collections; `@mirror` routes reads/writes for matching MSPs into the mirror collection.

### Events, logging, and context

```ts
import { FabricContractContext, ContractLogger } from "@decaf-ts/for-fabric/contracts";
import { FabricContractRepositoryObservableHandler } from "@decaf-ts/for-fabric/contracts";
import { OperationKeys } from "@decaf-ts/db-decorators";
import { LogLevel } from "@decaf-ts/logging";

function readContext(ctx: FabricContractContext) {
  const ts = ctx.timestamp; // Date from stub.getDateTimestamp()
  const id = ctx.identity.getID(); // ClientIdentity
  const logger = new ContractLogger("MyContract", { level: LogLevel.info }, chaincodeCtx);
  logger.info(`Tx by ${id} at ${ts.toISOString()}`);
}

const handler = new FabricContractRepositoryObservableHandler([OperationKeys.CREATE]);
await handler.updateObservers("assets", OperationKeys.CREATE, "asset1", ctx);
```

`FabricContractRepositoryObservableHandler` buffers event candidates in the active `FabricEventScope` and emits one deterministic `stub.setEvent` per transaction at commit (or calls `stub.setEvent` immediately when used outside a scope). Supported CRUD and bulk operations (default `supportedEvents`: create/update/delete and their bulk variants; pass a custom list to restrict) emit `generateFabricEventName(table, event, owner)` with `{ id, result? }`; `result` is included only when `observeFullResult` is set on the context and a payload is passed, and is projected to public fields plus primary key. Unsupported/custom event names are emitted verbatim with their payload, and a custom event wins when several candidates were recorded in the same transaction. Contract repositories register this handler internally (via `FabricCrudContract`'s internal observer) and can emit custom events through `repo.refresh(tableOrClass, event, id, owner?, payload?, ctx)`; contract-side `refresh` callbacks receive `(table, event, id, owner?, payload?, ctx)`.

### ERC20 sample (internal source)

An ERC20 implementation and models (`FabricERC20Contract`, `ERC20Token`, `ERC20Wallet`, `Allowance`) live under `src/contracts/erc20/`, but `@decaf-ts/for-fabric/contracts` does not re-export those classes today (it exports only `contracts` and `FabricStatement`). To use the sample, import it from the package's source paths (`for-fabric/src/contracts/erc20/erc20contract` and `for-fabric/src/contracts/erc20/models`) or copy it into your chaincode package. The contract's `Initialize(ctx, token)` accepts an `ERC20Token` and returns `true` when initialization succeeds.

## Contract bootstrap

Use `@decaf-ts/for-fabric/contracts/bootstrap` at contract entrypoints/tests; importing `@decaf-ts/for-fabric/contracts` already triggers its side effects. It imports Decaf core, decorator-validation, db-decorators, injectable-decorators, transactional-decorators, ui-decorators, for-couchdb, Fabric overrides, shared overrides, and contract overrides.

## Local infrastructure, E2E, and coverage

The repository ships a local Fabric network and E2E suite for validating client, shared, and contract layers against real peers, orderers, CAs, CouchDB, and CCAAS chaincode. The full runbook (ports, step details, troubleshooting) lives in `deployment/README.md` in the repository; the main entry points are:

| Command | Purpose |
| --- | --- |
| `npm run test:e2e:infra` | Build the package and contract image, boot orga base infrastructure, deploy `simple-chaincode`, onboard orgb/orgc, copy crypto. |
| `npm run test:e2e` | Run `tests/e2e/*.e2e.ts` against the booted network (no coverage gate). |
| `npm run test:e2e:coverage` | Same E2E suites with `jest.e2e.coverage.config.cjs` thresholds and reports. |
| `npm run test:smoke` | Smoke suite only (`tests/e2e/infrastructure.smoke.e2e.ts`). |
| `npm run test:e2e:all` | `test:e2e:infra` followed by `test:e2e:coverage`. |
| `npm run update:contract` | Rebuild lib + contract image and update the deployed `simple-chaincode` across live orgs without rebooting. |
| `npm run infrastructure:up` | Full network, including second channel and `simple-on-prem-chaincode`. |
| `npm run infrastructure:down` | Tear down orgb/orgc/orga stacks and remove local generated infrastructure state. |

Prerequisites: Node `>= 20.9`, Docker with Compose v2, `npm install` in the package root, `npm run do-install` in `deployment/` (needs `.npmtoken`), and a fresh `npm run build` after source changes (`test:e2e:infra` and `update:contract` include the build).

Ports (from `deployment/tests/environment/.env.pla`, `.env.onboard.orgb`, `.env.onboard.orgc`):

| Org | TLS CA | Identity CA | Peer0 | CouchDB | simple-chaincode | on-prem chaincode |
| --- | --- | --- | --- | --- | --- | --- |
| orga | 7000 | 7010 | 7050 (peer1/2 7051/7052; chaincode listen 7060–7062; orderers 7020–7022 / OSN 7030–7032) | 7040–7042 | 7070 | 7080 |
| orgb | 7200 | 7210 | 7250 (chaincode listen 7260) | 7240 | 7270 | 7280 |
| orgc | 7100 | 7110 | 7150 (chaincode listen 7160) | 7140 | 7170 | 7180 |

Channels are `simple-channel` and `simple-on-prem-channel`; CCAAS chaincodes are `simple-chaincode` and `simple-on-prem-chaincode`.

### E2E suites

`tests/e2e/` contains ten suites: `infrastructure.smoke` (orgb creates `OtherProduct` on the deployed contract), `client.events` (native contract→client events, subscribe/unsubscribe/re-subscribe, private/shared hydration, shared mirror reader, bulk single-event delivery), `client.fabric` (CA enrollment/identity services, `RegistrationRequestBuilder`, credential impersonation, ERC20 flow), `client.inprocess`, `client.query.inprocess`, `repository.crud`, `contracts.models`, `collections.indexes`, `segregated.data` (orga/orgb/orgc segregation verified against CouchDB), and `shared.inprocess`. Helpers and environment setup live in `tests/e2e/fabric.helpers.ts` and `tests/e2e/e2e.config.ts`; `tests/docker-host.ts` forwards localhost ports when Docker runs remotely.

Deployment-level suites remain under `deployment/tests/e2e/`: `setup.test.ts` validates network setup/onboarding, `transactions.test.ts` runs orga CRUD (`npm run test:infrastructure:transactions`), and `orgb-client.test.ts` covers orgb client flows (`npm run test:client`).

### Coverage and update workflow

- `jest.e2e.coverage.config.cjs` enforces global thresholds of 80% statements, 65% branches, 80% functions, and 80% lines, writing text/lcov/json-summary reports to `workdocs/reports/coverage-e2e/`. It excludes CLI entrypoints, `src/contract/**` and `src/contracts/**` (code executed inside chaincode containers), and `/deployment/`.
- Latest recorded E2E coverage (2026-12-24T12:38:58Z): lines 87.08% (2529/2904), statements 85.94% (2678/3116), functions 90.63% (474/523), branches 71.94% (1241/1725).
- `npm run update:contract` runs `npm run build`, rebuilds the contract image, and updates `simple-chaincode` on all live orgs: it increments the committed sequence, regenerates `META-INF` from `lib/cjs/contract/models`, recreates the contract containers, installs/approves/commits across live orgs, and waits for peers to report the new sequence. It does not update `simple-on-prem-chaincode`; bring orgb/orgc up before relying on multi-org updates.

### Teardown and cleanup

`npm run infrastructure:down` (alias `npm run test:infrastructure:down`) tears down orgc/orgb onboarding stacks (when present) and the base orga stack, then runs `infrastructure:clean`. Each compose teardown uses `docker compose -p <org> --profile <stage> -f <file> down --rmi local -v`, so that stack's containers and logs, networks, declared volumes (TLS/CA/MSP, world state, CouchDB, contract state), and locally built images are removed, and its published ports are released. `infrastructure:clean` removes `docker/docker-data`, `deployment/docker/docker-data`, `deployment/tests/infrastructure/{storage,tmp,sequence.txt}`, `docker/infrastructure/chaincode`, and `tests/integration/chaincodeTrackers/*.count`. Unrelated Docker resources, pulled base images, and build outputs (`lib/`, `dist/`, `docs/`) are not removed. See `deployment/README.md` for confirmation commands and troubleshooting.

Boot timings are environment-dependent; observed full boot (`infrastructure:up`) was about 9–10 minutes, and an E2E coverage run (Phase 1 suites) took about 222 s.

## FAQ / Known Issues

- **`FabricAdapter` / `FabricDispatch` do not exist.** Client classes are `FabricClientAdapter`, `FabricClientDispatch`, `FabricClientRepository`, `FabricClientContext`; import them from `@decaf-ts/for-fabric/client` or the root.
- **Root does not export contracts.** Contracts live under `@decaf-ts/for-fabric/contracts` (the root only exports client + shared). Import the contracts entrypoint before defining chaincode classes.
- **`PeerConfig` fields:** use `cryptoPath`, `keyCertOrDirectoryPath`, `certCertOrDirectoryPath`, `tlsCert`, `peerEndpoint`, `peerHostAlias`, `chaincodeName`, `channel`, `mspId`, and timeouts (`evaluateTimeout`, `endorseTimeout`, `submitTimeout`, `commitTimeout`). `tlsCertPath`/`certDirectoryPath`/`keyDirectoryPath`/`channelName`/`caTlsCertificate` from older examples are not `PeerConfig` fields.
- **`FabricContractDBSequence` does not exist.** Sequences are created through `adapter.Sequence(options)`; the internal `FabricContractSequence` class (and `CustomizableSequence`) is not re-exported from `@decaf-ts/for-fabric/contracts`.
- **`FabricContractStatement` is named `FabricStatement`.** It is exported from `@decaf-ts/for-fabric/contracts`.
- **ERC20 sample classes are not package exports:** `src/contracts/erc20/index.ts` only exports the `contracts` array and `FabricStatement`; import the sample from source paths or copy it.
- **`FabricClientStatement` / `FabricClientPaginator` are internal:** use `repo.statement(...)`/repo pagination methods instead of importing them from the client entrypoint.
- **`logFor` is not a FabricCrudContract method.** Use `ContractLogger` or the protected `logCtx`/`log` helpers inside contracts.
- **Model decorators:** use Decaf `@model()`, `@table()`, `@pk()`, `@column()`, not `@id()`/`@property()`.
- **Flavour:** `FabricFlavour` is `"hlf-fabric"` (not `"fabric"`). Use `@uses(FabricFlavour)` from `@decaf-ts/decoration`.
- **Client raw statements:** `FabricClientRepository` sets `allowRawStatements: false`; use prepared methods. The chaincode-side `FabricContractRepository` allows raw statements.
- **CreatedBy fields in chaincode** need `ctx.identity`/`clientIdentity`; missing identity throws `UnsupportedError`.
- **`syntheticEvents` was removed.** Client observers are fed only by native Fabric Gateway chaincode events emitted by deployed contracts; registering the first observer opens the event listener and removing the last one closes it (re-observing re-subscribes without replay). Contracts emit at most one deterministic event per transaction (bulk operations emit one bulk event), and `@privateData`/`@sharedData` create/update payloads are hydrated via authorized reads (never deletes). Chaincode events expose channel-wide metadata (table, operation, owner MSP, id, timing), so `mspEventOnly` is a client-side filter, not an authorization boundary.

## Coding Principles

- group similar functionality in folders (analog to namespaces but without any namespace declaration)
- one class per file;
- one interface per file (unless interface is just used as a type);
- group types as other interfaces in a types.ts file per folder;
- group constants or enums in a constants.ts file per folder;
- group decorators in a decorators.ts file per folder;
- always import from the specific file, never from a folder or index file (exceptions for dependencies on other packages);
- prefer the usage of established design patters where applicable:
  - Singleton (can be an anti-pattern. use with care);
  - factory;
  - observer;
  - strategy;
  - builder;
  - etc;

## Release Documentation Hooks
Stay aligned with the automated release pipeline by reviewing [Release Notes](./workdocs/reports/RELEASE_NOTES.md) and [Dependencies](./workdocs/reports/DEPENDENCIES.md) after trying these recipes (updated on 2025-11-26).
