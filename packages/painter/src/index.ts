export * from "./contracts.js";
export { canonicalDigest } from "./canonical.js";
export { digestSource } from "./worker-client.js";
export {
  checkDirectory,
  paintDirectory,
  paint,
  paintWithAdapters,
  clearSyntaxFactsCache,
} from "./engine.js";
export { paintPortable } from "./portable-paint.js";
export * from "./source/directory.js";
export * from "./extract/adapter.js";
export { javascriptAdapter } from "./extract/javascript.js";
export { compareOpenApiOperation, matchHttpEndpoint } from "./adapters/openapi/index.js";
export { analyzeChannels, unresolvedChannelFacts } from "./adapters/channels.js";

export { buildProjection, graphSnapshot, indexGraph } from "./queries/projection.js";
export type { QueryIndex, QueryMode, RelationBundle } from "./queries/projection.js";
export {
  buildFileIndex,
  buildLeafSummary,
  buildRemovedHistory,
  resolveConnectionDetail,
  validateTransientMembers,
  queryPair,
  searchGraph,
  queryImpact,
} from "./queries/index.js";
export type {
  FileIndexPage,
  FileIndexQuery,
  FileIndexRow,
  LeafSummary,
  RemovedHistoryRow,
} from "./queries/index.js";
export type { ConnectionDetailPage, DetailOptions } from "./queries/detail.js";
export type {
  Projection as EvidenceProjection,
  ProjectionQuery as EvidenceProjectionQuery,
} from "./queries/projection.js";
export * from "./queries/modules.js";
export * from "./queries/module-dependencies.js";
