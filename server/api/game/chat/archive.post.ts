import { archiveGameChatBatch } from '../../../utils/db'

/** /api/game 中间件已核对服务端 HMAC、请求体和防重放信息。 */
export default defineEventHandler(async (event) => archiveGameChatBatch(await readBody(event)))
