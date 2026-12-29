/**
 * @fileOverview AI 用量看板纯函数（A-08）：日界、分组归约与聚合编排（不 import 库模型，离线可测）
 * @module services/core/usageBoardPure
 * @description
 * 账本行（llmUsage）不含任何会话/消息内容，只含计数与归属键；本模块只读、不写库。
 * 口径：
 *  - 窗口日界一律按账本既有 `day` 字段（UTC yyyy-mm-dd）；缺省近 7 天，最长 31 天；
 *  - credits 三值语义复用 taskAccounting.reduceDailyTotals（有未计价行=false，全计价=true，无数据=null）；
 *  - 个人面只按调用者自己的 userCode 过滤（不接受外部传 userCode，杜绝枚举他人用量）；
 *  - 平台面聚合带可选 channel / userCode 过滤，用户维度只出 topN + 总数（不翻页拉全量名单）。
 */
import {reduceDailyTotals} from './session/taskAccounting.js'

export const USAGE_WINDOW_DAYS = {default: 7, max: 31}
export const PLATFORM_TOP_USERS = {default: 20, max: 50}
const UNLABELED = '未标注'
const SUM_KEYS = ['modelCalls', 'promptTokens', 'completionTokens', 'totalTokens', 'cachedTokens', 'billablePromptTokens', 'reasoningTokens']

const intIn = (v, fallback, min, max) => {
    const n = Math.floor(Number(v))
    if (!Number.isFinite(n) || n <= 0) return fallback
    return Math.min(Math.max(n, min), max)
}

/**
 * @description 窗口日界：{days, today, since, dayList}（day 口径=UTC yyyy-mm-dd，与账本 day 字段一致）
 * @param {Number} [days] 窗口天数（缺省 7，1~31）
 * @param {Date} [now] 当前时间（可注入便于测试）
 */
export function usageDayRange(days, now = new Date()) {
    const safeNow = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date()
    const n = days === undefined || days === null || days === ''
        ? USAGE_WINDOW_DAYS.default
        : intIn(days, USAGE_WINDOW_DAYS.default, 1, USAGE_WINDOW_DAYS.max)
    const end = Date.UTC(safeNow.getUTCFullYear(), safeNow.getUTCMonth(), safeNow.getUTCDate())
    const dayList = []
    for (let i = n - 1; i >= 0; i--) {
        dayList.push(new Date(end - i * 86400000).toISOString().slice(0, 10))
    }
    return {days: n, today: dayList[dayList.length - 1], since: dayList[0], dayList}
}

/**
 * @description 一组聚合原始值 → 对外形状（credits 三值归约 + 计数键瘦身）
 * @param {Object} raw $group 产物（runs/各 token/credits/creditsUnpriced/creditsPricedTrue）
 */
export function normalizeSums(raw = {}) {
    const acc = {
        runs: Number(raw.runs) || 0,
        credits: Number(raw.credits) || 0,
        creditsUnpriced: Number(raw.creditsUnpriced) || 0,
        creditsPricedTrue: Number(raw.creditsPricedTrue) || 0,
    }
    for (const k of SUM_KEYS) acc[k] = Number(raw[k]) || 0
    const out = reduceDailyTotals(acc)
    const view = {runs: out.runs}
    for (const k of SUM_KEYS) view[k] = out[k]
    view.credits = out.credits
    view.creditsPriced = out.creditsPriced
    return view
}

const ZERO_ROW = () => normalizeSums({})

function sumRaw(rows = []) {
    const acc = {runs: 0, credits: 0, creditsUnpriced: 0, creditsPricedTrue: 0}
    for (const k of SUM_KEYS) acc[k] = 0
    for (const r of rows) {
        if (!r) continue
        acc.runs += Number(r.runs) || 0
        for (const k of SUM_KEYS) acc[k] += Number(r[k]) || 0
        acc.credits += Number(r.credits) || 0
        acc.creditsUnpriced += Number(r.creditsUnpriced) || 0
        acc.creditsPricedTrue += Number(r.creditsPricedTrue) || 0
    }
    return normalizeSums(acc)
}

/**
 * @description 日序列补零（按窗口日升序，图表直接用）
 */
export function shapeDaily(dailyRaw = [], dayList = []) {
    const byDay = new Map()
    for (const r of dailyRaw || []) {
        if (r && typeof r._id === 'string') byDay.set(r._id, r)
    }
    return (dayList || []).map((day) => {
        const row = byDay.get(day)
        return row ? {day, ...normalizeSums(row)} : {day, ...ZERO_ROW()}
    })
}

function sortGroups(rows) {
    return rows.sort((a, b) => {
        if (b.totalTokens !== a.totalTokens) return b.totalTokens - a.totalTokens
        if (b.runs !== a.runs) return b.runs - a.runs
        return a.__key < b.__key ? -1 : a.__key > b.__key ? 1 : 0
    })
}

function shapeGroups(rawRows = [], keyName, withLastDay = false) {
    const out = (rawRows || []).map((r) => {
        const key = r && r._id !== undefined && r._id !== null && String(r._id) !== '' ? String(r._id) : UNLABELED
        const item = {[keyName]: key, ...normalizeSums(r), __key: key}
        if (withLastDay && r && r.lastDay) item.lastDay = String(r.lastDay)
        return item
    })
    return sortGroups(out).map(({__key, ...rest}) => rest)
}

/**
 * @description 个人/平台通用看板：{days, since, today, totals, daily, byChannel, byModel}
 */
export function shapeBoard({dailyRaw = [], channelRaw = [], modelRaw = [], range}) {
    return {
        days: range.days,
        since: range.since,
        today: range.today,
        totals: sumRaw(dailyRaw),
        daily: shapeDaily(dailyRaw, range.dayList),
        byChannel: shapeGroups(channelRaw, 'channel'),
        byModel: shapeGroups(modelRaw, 'llmModel'),
    }
}

/**
 * @description 平台看板 = 通用看板 + 按用户榜（topN，userCount 为窗口内全部用户数）
 */
export function shapePlatformBoard({dailyRaw = [], channelRaw = [], modelRaw = [], userRaw = [], range, topUsers}) {
    const board = shapeBoard({dailyRaw, channelRaw, modelRaw, range})
    const allUsers = shapeGroups(userRaw, 'userCode', true)
    const n = topUsers === undefined || topUsers === null || topUsers === ''
        ? PLATFORM_TOP_USERS.default
        : intIn(topUsers, PLATFORM_TOP_USERS.default, 1, PLATFORM_TOP_USERS.max)
    return {...board, byUser: allUsers.slice(0, n), userCount: allUsers.length, userLimit: n}
}

function windowMatch(range) {
    return {day: {$gte: range.since, $lte: range.today}}
}

function cleanFilter(v, maxLen = 80) {
    const s = String(v === undefined || v === null ? '' : v).trim()
    return s ? s.slice(0, maxLen) : ''
}

/**
 * @description 个人用量看板聚合（只查调用者本人；dac 由调用侧注入）
 * @param {String} userCode 调用者（来自 user-info，不接受外部传值）
 * @param {Object} [opts] {days}
 * @param {Object} deps {dac, now}（dac 需实现 groupUsage({match, groupBy})）
 */
export async function collectMyUsage(userCode, {days} = {}, deps = {}) {
    const uid = cleanFilter(userCode, 80)
    if (!uid || !deps.dac) return null
    const range = usageDayRange(days, deps.now)
    const match = {userCode: uid, ...windowMatch(range)}
    const [dailyRaw, channelRaw, modelRaw] = await Promise.all([
        deps.dac.groupUsage({match, groupBy: 'day'}),
        deps.dac.groupUsage({match, groupBy: 'channel'}),
        deps.dac.groupUsage({match, groupBy: 'llmModel'}),
    ])
    return shapeBoard({dailyRaw, channelRaw, modelRaw, range})
}

/**
 * @description 平台用量看板聚合（管理面；可按频道/用户过滤；dac 由调用侧注入）
 * @param {Object} [opts] {days, channel, userCode, topUsers}
 * @param {Object} deps {dac, now}
 */
export async function collectPlatformUsage({days, channel, userCode, topUsers} = {}, deps = {}) {
    if (!deps.dac) throw new Error('缺少用量账本数据源')
    const range = usageDayRange(days, deps.now)
    const match = windowMatch(range)
    const ch = cleanFilter(channel, 64)
    const uid = cleanFilter(userCode, 80)
    if (ch) match.channel = ch
    if (uid) match.userCode = uid
    const [dailyRaw, channelRaw, modelRaw, userRaw] = await Promise.all([
        deps.dac.groupUsage({match, groupBy: 'day'}),
        deps.dac.groupUsage({match, groupBy: 'channel'}),
        deps.dac.groupUsage({match, groupBy: 'llmModel'}),
        deps.dac.groupUsage({match, groupBy: 'userCode'}),
    ])
    return shapePlatformBoard({dailyRaw, channelRaw, modelRaw, userRaw, range, topUsers})
}

export default {
    USAGE_WINDOW_DAYS, PLATFORM_TOP_USERS, usageDayRange, normalizeSums, shapeBoard, shapePlatformBoard,
    collectMyUsage, collectPlatformUsage,
}
