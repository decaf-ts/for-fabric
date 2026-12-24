/**
 * @description Hyperledger Fabric Client namespace for Decaf-ts
 * @summary This namespace provides client-side utilities and adapters to interact with Hyperledger Fabric networks using Decaf-ts. It exposes the Fabric client adapter, event dispatch utilities, and filesystem helpers for loading identities and keys.
 * @namespace client
 * @memberOf module:for-fabric
 * @example
 * // Create a client adapter and submit a transaction
 * // See also: FabricClientAdapter and FabricClientDispatch
 */

export * from "./collections";
export * from "./erc20";
export * from "./ids";
export * from "./indexes";
export * from "./services";
export * from "./constants";
export * from "./crypto";
export * from "./services";
export * from "./FabricClientDispatch";
export * from "./FabricClientContext";
export * from "./fabric-fs";
export * from "./FabricClientAdapter";
export * from "./FabricClientRepository";
export * from "../shared/types";
export * from "./utils";
