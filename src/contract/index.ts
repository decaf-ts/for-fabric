import "../contracts/bootstrap";
import { FabricCrudContract } from "../contracts/crud/crud-contract";
console.log(FabricCrudContract.name);
import { type Contract } from "fabric-contract-api";
import { AddressContract } from "./AddressContract";
import { AuditContract } from "./AuditContract";
import { BatchContract } from "./BatchContract";
import { MarketContract } from "./MarketContract";
import { ProductContract } from "./ProductContract";
import { ProductStrengthContract } from "./ProductStrengthContract";
import { UserContract } from "./UserContract";
import { OtherProductSharedContract } from "./OtherProductSharedContract";
import { OtherProductStrengthContract } from "./OtherProductStrengthContract";
import { OtherMarketContract } from "./OtherMarketContract";
import { OtherProductImageContract } from "./OtherProductImageContract";
import { OtherAuditContract } from "./OtherAuditContract";
import { OtherProductContract } from "./OtherProductContract";
import { OtherBatchContract } from "./OtherBatchContract";
import { OtherLeafletContract } from "./OtherLeafletContract";
import { OtherLeafletFileContract } from "./OtherLeafletFileContract";
import { SegregatedPrivateDocumentContract } from "./SegregatedPrivateDocumentContract";
import { SegregatedSharedDocumentContract } from "./SegregatedSharedDocumentContract";
import { ERC20Contract } from "./ERC20Contract";
import { MigrationContract } from "../contracts/MigrationContract";
import "./migrations";

/**
 * @description Chaincode contracts exported for deployment
 * @summary Lists every contract included in the for-fabric chaincode bundle: all address, audit, batch, market, product, product strength and user contracts, the `Other*` product/batch/leaflet/audit variants, segregated private/shared document contracts, the ERC20 contract and the migration contract.
 * @constant {Array<Contract>} contracts
 */
export const contracts: (typeof Contract)[] = [
  AddressContract,
  AuditContract,
  BatchContract,
  MarketContract,
  ProductContract,
  ProductStrengthContract,
  UserContract,
  OtherProductStrengthContract,
  OtherProductContract,
  OtherBatchContract,
  OtherLeafletContract,
  OtherLeafletFileContract,
  OtherMarketContract,
  OtherProductImageContract,
  OtherAuditContract,
  OtherProductSharedContract,
  SegregatedPrivateDocumentContract,
  SegregatedSharedDocumentContract,
  ERC20Contract,
  MigrationContract,
];
