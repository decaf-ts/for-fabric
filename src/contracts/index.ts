/**
 * @description Contracts submodule for Hyperledger Fabric integration
 * @summary Aggregates chaincode-side building blocks including repositories, sequences, adapters, and ERC20 helpers. This entrypoint re-exports contract-related elements such as {@link FabricContractRepository}, the contract decorator overrides (including the Fabric-scoped UUID decorator), the deterministic UUID helpers, and CRUD/ERC20 utilities for composing Fabric contracts. The `./overrides` module is exported first on purpose so Fabric-flavour decorators are registered before the remaining exports are consumed.
 * @namespace contracts
 * @memberOf module:for-fabric
 */
import "./bootstrap";

export * from "./overrides"; // first one on purpose
export * from "./uuid";
export * from "./auth";
export * from "./crud";
export * from "./erc20";
export * from "./ContractAdapter";
export * from "./ContractContext";
export * from "./FabricContractDispatch";
export * from "./FabricContractPaginator";
export * from "./FabricContractRepository";
export * from "./FabricContractRepositoryObservableHandler";
export * from "./logging";
export * from "./types";
export * from "./MigrationContract";
