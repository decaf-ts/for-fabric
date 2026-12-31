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

Importing `@decaf-ts/for-fabric/shared` restores the static import-time
contract eagerly: it loads `./overrides`, which assigns the Fabric `Model`
statics and prototype helpers (`Model.isPrivate`, `Model.isShared`,
`Model.mirrored`, `Model.ownerOf`, `Model.mirroredAt`, `Model.collectionsFor`,
`Model.chaincodeOf`, `Model.contractOf`, `Model.channelOf`,
`Model.submissionOf`, `Model.prototype.isShared`, `Model.prototype.isPrivate`)
and registers the `"fabric"` segregation classifier. No separate setup step is
required.

```ts
import { Model } from "@decaf-ts/decorator-validation";
import "@decaf-ts/for-fabric/shared";

const isPrivate = Model.isPrivate(Asset);
const mirrored = Model.mirrored(Asset);
const chaincode = Model.chaincodeOf(Asset);
```

Fabric shared/contract decorator factories rely on the same import-time
contract, and `@decaf-ts/for-fabric/contracts/bootstrap` loads the shared layer
so the statics are present. Importing the package root
(`@decaf-ts/for-fabric`) also loads `./version`, which registers the package
version with `Metadata.registerLibrary`. `package.json#sideEffects` lists the
bootstrap, Fabric override, shared override, shared index, and version entries
that execute on import.

CLI/build tooling (`@rollup/plugin-commonjs`, `@rollup/plugin-node-resolve`, `@rollup/plugin-replace`, `commander`, `pkcs11js`, `rollup`, `typescript`) is listed under `optionalDependencies`; install the optional packages needed for contract compilation and the `for-fabric` CLI (`lib/cjs/bin/cli.cjs`) when using those workflows. `pkcs11js` is only required when using PKCS#11-backed crypto.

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

`FabricClientDispatch` observes a `FabricClientAdapter` and refreshes repository observers. By default (`syntheticEvents: true`) CRUD operations are proxied locally so observers fire without a live gateway connection; set `syntheticEvents: false` to subscribe to real chaincode events from the gateway.

```ts
import { Observer } from "@decaf-ts/core";
import { OperationKeys } from "@decaf-ts/db-decorators";
import { generateFabricEventName, parseEventName } from "@decaf-ts/for-fabric/shared";

const observer: Observer = {
  async refresh(table, operation, ids, payload) {
    if (operation === OperationKeys.CREATE) {
      console.log("created", table, ids, payload);
    }
  },
};
repo.observe(observer); // adapter wires FabricClientDispatch

const eventName = generateFabricEventName("assets", OperationKeys.CREATE, "Org1MSP");
// "assets_create_Org1MSP"
const parsed = parseEventName(eventName);
// { table: "assets", event: "create", owner: "Org1MSP" }
```

## Chaincode development

### Import the contracts entrypoint first

Import `@decaf-ts/for-fabric/contracts/bootstrap` (or `@decaf-ts/for-fabric/contracts`, which runs it) before defining contract classes so Fabric overrides and the shared layer are registered. The bootstrap module imports the upstream packages, Fabric/contract overrides, and the shared layer, which restores the Fabric shared statics on import.

```ts
import "@decaf-ts/for-fabric/contracts/bootstrap";
```

### Defining a chaincode model

```ts
import { model, ModelArg, required, date } from "@decaf-ts/decorator-validation";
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

  @date()
  deliveredOn?: Date;

  @ownedBy()
  owner!: string;

  constructor(arg?: ModelArg<Asset>) {
    super(arg);
  }
}
```

Date fields (`@date()` or `@column()` on a `Date` design type) register Fabric primitive `Property(prop, "string")` metadata that resolves to `{ type: "string" }`; they do not emit an unresolvable `$ref: "string:date"` during `fabric-contract-api` schema generation, while Decaf `@date` validation semantics stay unchanged. Other `@column()` fields map their TypeScript `design:type` to Ajv-resolvable Fabric schemas instead of delegating non-primitive types to `Property()`: `string`/`number`/`boolean` map to `{ type: "string" }`/`{ type: "number" }`/`{ type: "boolean" }`, `Array` to `{ type: "array", items: {} }`, `Object`/`Map`/`Record<string, any>` to `{ type: "object", additionalProperties: true }`, and custom classes to `{ type: "object" }`. Existing `fabric:object-properties` entries are preserved and registration is idempotent. `@decaf-ts/for-fabric/contracts/bootstrap` (and `@decaf-ts/for-fabric/contracts`) registers these overrides at import time; `fabricDateProperty`, `fabricColumnProperty`, and `registerFabricDateDecoration` are exported from `@decaf-ts/for-fabric/contracts` for custom registration.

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

`FabricContractRepositoryObservableHandler` emits `stub.setEvent(generateFabricEventName(table, event, owner), payload)`; pass a custom `supportedEvents` list to restrict which operations emit events. Contract repositories also support `Observer.on` registration via `repo.observe(observer)`; `refresh` receives `(table, event, id, owner?, payload?, ctx)`.

### ERC20 sample (internal source)

An ERC20 implementation and models (`FabricERC20Contract`, `ERC20Token`, `ERC20Wallet`, `Allowance`) live under `src/contracts/erc20/`, but `@decaf-ts/for-fabric/contracts` does not re-export those classes today (it exports only `contracts` and `FabricStatement`). To use the sample, import it from the package's source paths (`for-fabric/src/contracts/erc20/erc20contract` and `for-fabric/src/contracts/erc20/models`) or copy it into your chaincode package. The contract's `Initialize(ctx, token)` accepts an `ERC20Token` and returns `true` when initialization succeeds.

## Contract bootstrap

Use `@decaf-ts/for-fabric/contracts/bootstrap` at contract entrypoints/tests; importing `@decaf-ts/for-fabric/contracts` already triggers its side effects. It imports Decaf core, decorator-validation, db-decorators, injectable-decorators, transactional-decorators, ui-decorators, for-couchdb, Fabric overrides, the shared layer, and contract overrides. The shared layer restores the Fabric statics and `"fabric"` segregation classifier at import time; importing the package root also registers the library version with `Metadata.registerLibrary` via `./version`.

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
- **`generateModelIndexes` deduplicates instead of throwing `IndexError`:** `generateIndexes` produces duplicate-free index declarations by normalizing each index's field and composition list into an order-preserving deduplicated field list on the first pass. `generateModelIndexes` then appends the primary key as a tie-breaker to `defaultQuery` indexes that do not already include it (using the last field's sort direction) and returns the declarations; it no longer calls `validateGeneratedIndexes`, and malformed duplicate compositions are neutralized by deduplication rather than rejected.
- **Flavour:** `FabricFlavour` is `"hlf-fabric"` (not `"fabric"`). Use `@uses(FabricFlavour)` from `@decaf-ts/decoration`.
- **Client raw statements:** `FabricClientRepository` sets `allowRawStatements: false`; use prepared methods. The chaincode-side `FabricContractRepository` allows raw statements.
- **CreatedBy fields in chaincode** need `ctx.identity`/`clientIdentity`; missing identity throws `UnsupportedError`.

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
