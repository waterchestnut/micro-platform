/**
 * @fileOverview AI 用量看板 IO 壳（A-08）：把 llmUsage 账本数据源接到纯函数聚合
 * @module services/core/usageBoard
 * @description 纯函数与口径在 usageBoardPure.js（离线可测）；这里只做数据源注入，供路由调用。
 */
import llmUsageDac from '../../daos/core/dac/llmUsageDac.js'
import {
    USAGE_WINDOW_DAYS, PLATFORM_TOP_USERS, usageDayRange, normalizeSums, shapeBoard, shapePlatformBoard,
    collectMyUsage, collectPlatformUsage,
} from './usageBoardPure.js'

export {USAGE_WINDOW_DAYS, PLATFORM_TOP_USERS, usageDayRange, normalizeSums, shapeBoard, shapePlatformBoard}

/**
 * @description 个人用量看板（只查调用者本人）
 * @param {String} userCode 调用者（来自 user-info）
 * @param {Object} [opts] {days}
 */
export async function getMyUsage(userCode, opts = {}) {
    return await collectMyUsage(userCode, opts, {dac: llmUsageDac})
}

/**
 * @description 平台用量看板（管理面；可按频道/用户过滤）
 * @param {Object} [opts] {days, channel, userCode, topUsers}
 */
export async function getPlatformUsage(opts = {}) {
    return await collectPlatformUsage(opts, {dac: llmUsageDac})
}

export default {getMyUsage, getPlatformUsage}
