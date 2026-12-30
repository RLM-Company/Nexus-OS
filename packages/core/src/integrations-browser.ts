// Pure integration helpers for Next.js builds without precompiled server packages.
export { orderConnectorTools, scoreConnectorTask } from "./connector-ranking.js";
export { recordIdPath, recordMapping, type RecordMapping } from "./connector-records.js";
export {
  orderCsv,
  orderWorkBrief,
  parseOrder,
  reviewStock,
  type ParsedOrder
} from "./order-review.js";
