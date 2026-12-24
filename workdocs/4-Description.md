### Description

`@decaf-ts/for-fabric` integrates Hyperledger Fabric with the Decaf.ts persistence stack. It is split into three layers:

1. **Client** (`@decaf-ts/for-fabric/client`, also re-exported from the package root):
   - `FabricClientAdapter` (gateway-based `Adapter<PeerConfig, Client, MangoQuery, FabricClientContext>`) with CRUD/bulk submission, prepared query flow, identity loading, event dispatch, and error translation.
   - `FabricClientRepository<M>` extends core `Repository`; it disables raw statements and forces prepared query generation (use `findBy`, `findOneBy`, `listBy`, `paginateBy`, `page`, and `statement`).
   - `FabricClientDispatch` subscribes to native Fabric Gateway chaincode events (the former `syntheticEvents` flag was removed) and refreshes repository observers with per-event contexts, tolerant sequential processing, and public/private/shared hydration; `FabricClientContext` carries Fabric client flags.
   - Internal `FabricClientStatement` / `FabricClientPaginator` implement client-side query/pagination (used by the adapter/repository; not re-exported from the client entrypoint).
   - Identity/CA services: `FabricIdentityService`, `FabricEnrollmentService`, `RegistrationRequestBuilder`, plus file helpers in `fabric-fs` (`readFile`, `getIdentity`, `getSigner`, `getCAUser`, `getFirstDirFileName`, ...).
   - Index/collection generators: `generateModelIndexes`, `generateModelDesignDocs`, `collectionFor`, `privateCollectionFor`, `sharedCollectionFor`, `writeIndexes`, `writeDesignDocs`, `writeCollections`.

2. **Shared** (`@decaf-ts/for-fabric/shared`, also re-exported from the root):
   - `FabricFlavour` (`"hlf-fabric"`), `FabricModelKeys`, `PeerConfig`, `CAConfig`, `FabricFlags`, `FabricClientFlags`, `SegregatedModel`.
   - Model base classes: `FabricBaseModel` (createdAt/updatedAt/version), `FabricIdentifiedBaseModel` (adds createdBy/updatedBy), `Identity`, `IdentityCredentials`.
   - Model decorators: class-level `@contract`, `@chaincode`, `@channel`, `@submission`, `@uses(FabricFlavour)`; property-level `@ownedBy`, `@transactionId`, `@mirror`, `@privateData`, `@sharedData`; collection resolvers `ModelCollection`, `NamespaceCollection`, `ImplicitPrivateCollection`; helper `applySegregationFlags`.
   - Serializers: `ClientSerializer`, `DeterministicSerializer`, `SimpleDeterministicSerializer`, `sortKeysOnlyRecursive`.
   - Shared events: `generateFabricEventName(table, event, owner?)`, `parseEventName(name)`.
   - Shared errors (e.g. `MvccReadConflictError`, `EndorsementError`, `MissingContextError`, `UnauthorizedPrivateDataAccess`), `FabricIdentifiedBaseModel`, math/ERC20 helpers.

3. **Contracts** (`@decaf-ts/for-fabric/contracts`, plus side-effect bootstrap at `@decaf-ts/for-fabric/contracts/bootstrap`):
   - `FabricContractAdapter` extends `CouchDBAdapter`; it uses `ChaincodeStub` world state, composite keys, Mango rich queries, private/shared collections, and deterministic serialization. Its client hook throws `UnsupportedError` because chaincode has no network client.
   - `FabricContractRepository<M>` extends core `Repository`; supports create/read/update/delete, bulk operations, `listBy`, `find`, `paginateBy`, `page`, `statement`, and event emission.
   - `FabricCrudContract<M>` (abstract) exposes chaincode CRUD/query endpoints (`create`, `read`, `update`, `delete`, bulk variants, `listBy`, `findOneBy`, `statement`, `page`, `query`, `raw`, `healthcheck`, aggregate helpers). `SerializedCrudContract<M>` exposes the same surface with JSON-string payloads.
   - `FabricContractContext` (stub, identity, timestamp, segregation metadata), `ContractLogger` (context-bound MiniLogger), `FabricContractRepositoryObservableHandler` (buffers/emits `stub.setEvent` events using generated event names), `FabricContractDispatch` (contract-side observer dispatch), `FabricStatement<M,R>` (CouchDB statement bridge), `FabricContractPaginator`. Internally, the event scope in `FabricEventScope.ts` (`withFabricEventScope`, `recordFabricEvent`; not re-exported from the contracts barrel) ensures one deterministic event per transaction.
   - Sequences: `adapter.Sequence(options)` creates the internal `FabricContractSequence` (world-state backed); `FabricContractSequence` and `CustomizableSequence` are internal implementation classes and are not re-exported from the contracts entrypoint.
   - `MigrationContract` is exported. An ERC20 sample exists under `src/contracts/erc20/` (`FabricERC20Contract`, `ERC20Token`, `ERC20Wallet`, `Allowance`), but the contracts entrypoint currently exports only its `contracts` array and `FabricStatement`; the sample classes are not re-exported from `@decaf-ts/for-fabric/contracts`.
   - Contract auth helpers: `hlfAllowIf`, `mspHandler`, `namespaceHandler`, `onlyMsp`, `onlyNamespaceRole`.

4. **Bootstrap** (`@decaf-ts/for-fabric/contracts/bootstrap`):
   - Side-effect imports for core, decorator-validation, db-decorators, injectable-decorators, transactional-decorators, ui-decorators, for-couchdb, Fabric overrides, shared layer, and contract overrides. Importing `@decaf-ts/for-fabric/contracts` also runs this bootstrap before exporting contract APIs.

Design notes:
- Deterministic serialization keeps world-state bytes stable across peers.
- `onCreate`/`onCreateUpdate` handlers set primary keys and creator/owner metadata.
- Mango queries are used for rich queries; index generation is provided by `generateModelIndexes` / collection helpers and `FabricContractAdapter`'s `index` support.
- Event emission is opt-in per operation type through `FabricContractRepositoryObservableHandler`'s `supportedEvents` list (defaults to CRUD + bulk operations). `FabricEventScope` flushes at most one deterministic chaincode event per transaction at commit (custom events win; bulk operations emit one bulk event; nested side-effect events are not emitted separately). Supported events carry `{ id, result? }` with `result` projected to public fields plus primary key; clients hydrate `@privateData`/`@sharedData` create/update payloads via authorized reads (bulk uses `readAll`; delete events are never hydrated).
- Mirroring (`@mirror`) routes reads/writes to org-specific collections; `@privateData`/`@sharedData` segregate fields into transient/private/shared payloads handled by the adapter and repository.
