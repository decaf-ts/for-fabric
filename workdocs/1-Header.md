![Banner](./workdocs/assets/decaf-logo.svg)
## Hyperledger Fabric Integration for DECAF

Client-side and chaincode-side building blocks for Hyperledger Fabric written in TypeScript. The package exposes a gateway-based client adapter/repository, CRUD contracts (object and serialized JSON), an ERC20 sample contract, Fabric-backed sequences, shared models/serializers/decorators, event emission, and context-aware logging. It adapts DECAF's data-access patterns to Fabric's world-state so applications and smart contracts share the same Repository/Model abstractions used elsewhere in DECAF.

Import map:
- `@decaf-ts/for-fabric` — root re-exports the client and shared layers
- `@decaf-ts/for-fabric/client` — client-side adapter, repository, identities, services, dispatch
- `@decaf-ts/for-fabric/shared` — shared models, decorators, serializers, constants, errors, events
- `@decaf-ts/for-fabric/contracts` — chaincode contracts, contract adapter/repository, sequences, logging, auth, ERC20
- `@decaf-ts/for-fabric/contracts/bootstrap` — contract entrypoint bootstrap (loads upstream/override imports and restores the Fabric shared static contract on import); retained as an intentional `sideEffects` entry

> Release docs refreshed on 2025-11-26. See [workdocs/reports/RELEASE_NOTES.md](./workdocs/reports/RELEASE_NOTES.md) for ticket summaries.
