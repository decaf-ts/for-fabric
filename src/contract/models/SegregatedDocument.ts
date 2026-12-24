import type { ModelArg } from "@decaf-ts/decorator-validation";
import { model, required } from "@decaf-ts/decorator-validation";
import { column, pk, table } from "@decaf-ts/core";
import { uses } from "@decaf-ts/decoration";
import { FabricFlavour, ownedBy, privateData, sharedData } from "../../shared/index";
import { CollectionResolver } from "../../shared/decorators";
import { BaseIdentifiedModel } from "./BaseIdentifiedModel";

const SHARED_COLLECTION_A = "segregatedSharedCollectionA";
const SHARED_COLLECTION_B = "segregatedSharedCollectionB";
const PRIVATE_COLLECTION_A = "segregatedPrivateCollectionA";
const PRIVATE_COLLECTION_B = "segregatedPrivateCollectionB";

const ownedCollection =
  (base: string): CollectionResolver =>
  (_model, msp) =>
    `${base}${msp || ""}`;

/**
 * @description Document model with per-owner private notes
 * @summary Fully segregated document whose note fields are declared `@privateData` with owner-suffixed collection resolvers, so each owning organization stores its notes in its own private collection while the public record holds the shared metadata.
 * @class SegregatedPrivateDocument
 * @extends {BaseIdentifiedModel}
 */
@uses(FabricFlavour)
@table("segregated_private_document")
@model()
export class SegregatedPrivateDocument extends BaseIdentifiedModel {
  @pk()
  id!: string;

  @column()
  @required()
  title!: string;

  @column()
  @privateData(ownedCollection(PRIVATE_COLLECTION_A))
  privateNoteA?: string;

  @column()
  @privateData(ownedCollection(PRIVATE_COLLECTION_B))
  privateNoteB?: string;

  @column()
  @ownedBy()
  owner?: string;

  constructor(args?: ModelArg<SegregatedPrivateDocument>) {
    super(args);
  }
}

/**
 * @description Document model with per-owner shared notes
 * @summary Segregated document whose note fields are declared `@sharedData` with owner-suffixed collection resolvers, so notes are stored in owner-specific shared collections accessible to the configured participant organizations.
 * @class SegregatedSharedDocument
 * @extends {BaseIdentifiedModel}
 */
@uses(FabricFlavour)
@table("segregated_shared_document")
@model()
export class SegregatedSharedDocument extends BaseIdentifiedModel {
  @pk()
  id!: string;

  @column()
  @required()
  name!: string;

  @column()
  @sharedData(ownedCollection(SHARED_COLLECTION_A))
  sharedNoteA?: string;

  @column()
  @sharedData(ownedCollection(SHARED_COLLECTION_B))
  sharedNoteB?: string;

  @column()
  @ownedBy()
  owner?: string;

  constructor(args?: ModelArg<SegregatedSharedDocument>) {
    super(args);
  }
}
