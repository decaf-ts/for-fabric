import { Constructor } from "@decaf-ts/decoration";
import { CouchDBDesignDoc } from "@decaf-ts/for-couchdb";
import { Model } from "@decaf-ts/decorator-validation";
import { InternalError } from "@decaf-ts/db-decorators";
import { CollectionResolver } from "../../shared/index";
import { writeDesignDocs } from "../indexes/generation";
import { collectionsFor, mirroredAt } from "../../shared/introspection";

//
// export type FabricCollection = {
//   name: "collectionMarbles";
//   policy: "OR('Org1MSP.member', 'Org2MSP.member')";
//   requiredPeerCount: 0;
//   maxPeerCount: 3;
//   blockToLive: 0;
//   memberOnlyRead: true;
//   memberOnlyWrite: true;
//   endorsementPolicy: {
//     identities: [
//       { role: { name: "member"; mspId: "Org1MSP" } },
//       { role: { name: "member"; mspId: "Org2MSP" } },
//     ];
//     rule: "OR('Org1MSP.member', 'Org2MSP.member')";
//   };
// };

export type FabricPolicyIdentity = {
  role: {
    name: string;
    mspId: string;
  };
};

export type FabricCollection = {
  name: string;
  policy: string;
  requiredPeerCount: number;
  maxPeerCount: number;
  blockToLive: number;
  memberOnlyRead: boolean;
  memberOnlyWrite: boolean;
  endorsementPolicy: {
    identities: FabricPolicyIdentity[];
    rule: string;
  };
};

export type PrivateCollection = {
  name: string;
  policy: string;
  requiredPeerCount: number;
  maxPeerCount: number;
  blockToLive: number;
  memberOnlyRead: boolean;
  memberOnlyWrite: boolean;
  endorsementPolicy?: {
    signaturePolicy: string;
  };
};

export function collectionFor(
  collectionName: string,
  policy: string,
  requiredPeerCount: number,
  maxPeerCount: number,
  blockToLive: number,
  memberOnlyRead: boolean,
  memberOnlyWrite: boolean
): PrivateCollection {
  return {
    name: collectionName,
    policy: policy,
    requiredPeerCount,
    maxPeerCount,
    blockToLive,
    memberOnlyRead,
    memberOnlyWrite,
  };
}

export function privateCollectionFor(
  mspId: string,
  collectionName: string = `${mspId}Private`,
  requiredPeerCount: number = 0,
  maxPeerCount: number = 0,
  blockToLive: number = 0,
  memberOnlyRead: boolean = true,
  memberOnlyWrite: boolean = true
): PrivateCollection {
  const c = collectionFor(
    collectionName,
    `OR('${mspId}.member')`,
    requiredPeerCount,
    maxPeerCount,
    blockToLive,
    memberOnlyRead,
    memberOnlyWrite
  );

  c.endorsementPolicy = {
    signaturePolicy: `OR('${mspId}.peer')`,
  };
  return c;
}

export function sharedCollectionFor(
  mspIds: string[],
  collectionName: string,
  requiredPeerCount: number = 1,
  maxPeerCount: number = 2,
  blockToLive: number = 0,
  memberOnlyRead: boolean = true,
  memberOnlyWrite: boolean = true
): PrivateCollection {
  const c = collectionFor(
    collectionName,
    `OR(${mspIds.map((m) => `'${m}.member'`).join(",")})`,
    requiredPeerCount,
    maxPeerCount,
    blockToLive,
    memberOnlyRead,
    memberOnlyWrite
  );
  const uniqueMspIds = [...new Set(mspIds)];
  c.endorsementPolicy = {
    signaturePolicy: `AND(${uniqueMspIds.map((m) => `'${m}.peer'`).join(",")})`,
  };
  return c;
}

export async function extractCollections<M extends Model>(
  m: Constructor<M>,
  mspIds: string[],
  overrides: {
    privateCols?: Partial<PrivateCollection>;
    sharedCols?: Partial<PrivateCollection>;
  } = {},
  mirror: boolean = false,
  ownerOverride?: string
) {
  let { privateCols, sharedCols } = collectionsFor(m);

  function resolveCollection(arg: string | CollectionResolver): string {
    try {
      if (typeof arg === "string") return arg;
      return arg(m, mspIds[0]) as string;
    } catch (e: unknown) {
      throw new InternalError(e as Error);
    }
  }

  // when an owner override is in effect, the overridden msp is replaced by the
  // main msp for policy generation, while collection names keep the original
  // msp suffix (names are resolved from the original mspIds)
  const ownerList = mspIds.map((id) =>
    ownerOverride && id === ownerOverride
      ? (mspIds.find((x) => x !== ownerOverride) ?? id)
      : id
  );

  privateCols = privateCols.map(resolveCollection);
  sharedCols = sharedCols.map(resolveCollection);

  const privateDefaults = Object.assign(
    {},
    {
      requiredPeerCount: 0,
      maxPeerCount: 0,
      blockToLive: 0,
      memberOnlyRead: true,
      memberOnlyWrite: true,
    },
    overrides?.privateCols || {}
  );
  const sharedDefaults = Object.assign(
    {},
    {
      requiredPeerCount: 1,
      maxPeerCount: 2,
      blockToLive: 0,
      memberOnlyRead: true,
      memberOnlyWrite: true,
    },
    overrides?.sharedCols || {}
  );

  const mirrorMeta = mirror ? mirroredAt(m) : undefined;

  const privates = ownerList
    .map((mspId) =>
      (privateCols as string[]).map((p) => {
        const { requiredPeerCount, maxPeerCount, blockToLive, memberOnlyRead } =
          privateDefaults;
        return privateCollectionFor(
          mspId,
          p,
          requiredPeerCount,
          maxPeerCount,
          blockToLive,
          memberOnlyRead,
          false
        );
      })
    )
    .flat();

  if (mirrorMeta && mirrorMeta.mspId) {
    const resolved =
      typeof mirrorMeta.resolver === "string"
        ? mirrorMeta.resolver
        : mirrorMeta.resolver(m, mirrorMeta.mspId);
    if (
      resolved &&
      !privates.some(
        (p) => p.name === resolved && p.policy.includes(mirrorMeta.mspId)
      )
    ) {
      const { requiredPeerCount, maxPeerCount, blockToLive, memberOnlyRead } =
        privateDefaults;
      privates.push(
        privateCollectionFor(
          mirrorMeta.mspId,
          resolved,
          requiredPeerCount,
          maxPeerCount,
          blockToLive,
          memberOnlyRead,
          false
        )
      );
    }
  }

  const shared = (sharedCols as string[]).map((p) => {
    const {
      requiredPeerCount,
      maxPeerCount,
      blockToLive,
      memberOnlyRead,
      memberOnlyWrite,
    } = sharedDefaults;
    return sharedCollectionFor(
      ownerList,
      p,
      requiredPeerCount,
      maxPeerCount,
      blockToLive,
      memberOnlyRead,
      memberOnlyWrite
    );
  });

  return {
    privates,
    shared,
  };
}

export function writeCollections(
  cols: PrivateCollection[],
  p: string = process.cwd(),
  fileName = "collections_config"
) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require("fs");
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require("path");

  function ensureDirectoryExistence(filePath: string) {
    const dirname: string = path.dirname(filePath) as string;
    if (fs.existsSync(dirname)) {
      return true;
    }
    ensureDirectoryExistence(dirname);
    fs.mkdirSync(dirname);
  }

  const file = path.resolve(path.join(p, `./META-INF/${fileName}.json`));
  ensureDirectoryExistence(file);
  fs.writeFileSync(file, JSON.stringify(cols, undefined, 2));
}

export function writeCollectionDesignDocs(
  docs: CouchDBDesignDoc[],
  p: string = process.cwd(),
  collection?: string
) {
  if (!docs?.length) return;
  writeDesignDocs(docs, p, collection);
}
