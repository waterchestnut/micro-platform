/**
 * @fileOverview 操作mongodb中的llmUsage
 * @module daos/core/dac/llmUsageDac
 * @description
 * §14 自有账本的写入与聚合入口。G-6 门槛要的是"能出每 run 模型调用次数与每 run token 数"，
 * 所以这里除了 `upsertByMessageCode`，还把两个聚合做成方法：
 * 看板与探针都不该再自己写一遍 pipeline——口径一旦分叉，成本数字就对不上账。
 */

import {LlmUsage} from '../schema/index.js'
import {abandonedQuery, DEFAULT_OLDER_THAN_MS, LEDGER_PROGRESS, finalizeFilter} from '../policy/llmUsagePolicy.js'
import BaseDac from './BaseDac.js'

/**
 * `listAbandoned` 的投影。**必须包含服务层读到的每一个字段**，否则回填会静默失效——
 * 这不是假想：这一版之前它缺了 `progress` 与 `estPromptTokens`，
 * 于是 `planBackfill` 拿到的 `row.progress` 是 `undefined`，
 * `isAbandonedRun` 第一句 `progress !== 'processing'` 就判假 ⇒ **9 条候选全部被当成"心跳新鲜"跳过，
 * 一条都不会回填**，而日志看起来完全正常。
 * 是谁照出来的：计划视图（自带投影、含 progress）与任务层（走这个投影）给出**相互矛盾的读数**，
 * 我没有先信任何一边，而是把那 9 行的 `progress`/`updateTime` 直接打出来复算。
 * 现在这条约束由 `test/services/core/session/abandonedBackfill.test.js` 里的漂移守卫用例把住，
 * 不再靠"记得加字段"。
 */
export const LIST_ABANDONED_SELECT = {
    /** ↓ 这七个是 services/core/session/abandonedBackfill.js 实际读的字段，缺一个功能就哑 */
    messageCode: 1, conversationCode: 1, userCode: 1, progress: 1, updateTime: 1,
    modelCalls: 1, estPromptTokens: 1,
    /** ↓ 以下只为对账/展示用，缺了不影响判定 */
    channel: 1, llmModel: 1,
    billablePromptTokens: 1, completionTokens: 1, upstreamAttempts: 1,
    fallbackTo: 1, latencyMs: 1, insertTime: 1,
    /**
     * ↓ abandonedBackfill 的"usage 真值快照"（冻结事实复制，不是第二套活账——D66 防的是
     * live 双写，终态行的 last-writer 复制与 estPromptTokens 同族）。缺这些键回填行就只能
     * 报估计，前端过程账/`未产出` 归因（hasUsage:false）都哑掉。
     */
    promptTokens: 1, totalTokens: 1, credits: 1, creditsPriced: 1,
}

export class LlmUsageDac extends BaseDac {
    constructor(Model) {
        super(Model, 'messageCode')
    }

    /**
     * @description 按 messageCode 落一条 run 级用量（重复覆盖，一个 run 只一行）
     * @param {Object} info 用量记录，必须带 messageCode
     * @returns {Promise<Object|null>} 落库后的记录
     */
    async upsertByMessageCode(info = {}) {
        if (!info.messageCode) {
            throw new Error('messageCode 不能为空')
        }
        return await LlmUsage.findOneAndUpdate(
            {messageCode: info.messageCode},
            {$set: {...info, updateTime: new Date()}, $setOnInsert: {insertTime: new Date()}},
            {upsert: true, new: true, setDefaultsOnInsert: true},
        )
    }

    /**
     * @description 取某用户某天的用量合计（预算与配额的主查询）
     * @param {String} userCode 用户标识
     * @param {String} day 归属日 yyyy-mm-dd
     * @returns {Promise<{runs: Number, modelCalls: Number, promptTokens: Number, cachedTokens: Number, billablePromptTokens: Number, completionTokens: Number, reasoningTokens: Number}>} 合计
     */
    async sumUserDay(userCode, day) {
        const rows = await LlmUsage.aggregate([
            {$match: {userCode, day}},
            {
                $group: {
                    _id: null,
                    runs: {$sum: 1},
                    modelCalls: {$sum: '$modelCalls'},
                    promptTokens: {$sum: '$promptTokens'},
                    cachedTokens: {$sum: '$cachedTokens'},
                    billablePromptTokens: {$sum: '$billablePromptTokens'},
                    completionTokens: {$sum: '$completionTokens'},
                    reasoningTokens: {$sum: '$reasoningTokens'},
                    // §5-4 后半：credits 三计数只做 $sum，语义归约在 usageStats（dao 不持有口径）
                    credits: {$sum: '$credits'},
                    creditsUnpriced: {$sum: {$cond: [{$eq: ['$creditsPriced', false]}, 1, 0]}},
                    creditsPricedTrue: {$sum: {$cond: [{$eq: ['$creditsPriced', true]}, 1, 0]}},
                },
            },
        ])
        return rows[0] || {runs: 0, modelCalls: 0, promptTokens: 0, cachedTokens: 0, billablePromptTokens: 0, completionTokens: 0, reasoningTokens: 0, credits: 0, creditsUnpriced: 0, creditsPricedTrue: 0}
    }

    /**
     * @description run 一开始就落一行"进行中"的账本
     * @param {Object} info 至少含 messageCode/conversationCode/userCode/channel/llmModel/day
     * @returns {Promise<Object|null>} 落库后的记录
     * @description
     * **为什么要在开局写、而不是等收尾**：v1.32 实测证明现网容器里 SIGTERM 到不了应用，
     * 发版时的在途 run 是被 SIGKILL 的——那种情况下 `persistTurn` 和"结束时才写"都不会执行，
     * 于是**蒸发的 run 在两张表里都不存在**：成本查不到（我用账本自证时读出"损失 0"，那其实是盲区），
     * 恢复也无从扫起（PR-E 要扫"未终态 run"，**没有行就没有未终态**）。
     * 开局落一行 progress:'processing' 之后，硬杀留下的就是一个可查的未完成行。
     *
     * **为什么这不必等 PR-G**：D64 的耦合针对的是 `message.progress` 被三端折成 `done`、
     * 刷新后渲染出一条空的"已完成"回答；而 `llmUsage` **不是任何前端读的面**，写它零渲染风险。
     * 换句话说：同一份"进行中"状态，放在业务表上要等前端一起改，放在账本里现在就能落。
     */
    async markStarted(info = {}) {
        if (!info.messageCode) {
            throw new Error('messageCode 不能为空')
        }
        return await LlmUsage.findOneAndUpdate(
            {messageCode: info.messageCode},
            {
                $set: {...info, progress: LEDGER_PROGRESS.PROCESSING, updateTime: new Date()},
                $setOnInsert: {insertTime: new Date()},
            },
            {upsert: true, new: true, setDefaultsOnInsert: true},
        )
    }

    /**
     * @description 查同一会话里仍未终态的上一轮（P5 的数据源）
     * @param {Object} params 参数
     * @param {String} params.conversationCode 会话标识
     * @param {String} [params.excludeMessageCode] 排除本轮自己（否则刚 markStarted 就会看见自己）
     * @returns {Promise<Object|null>} `{messageCode, insertTime}`；没有未终态行返回 null
     * @description
     * 为什么读账本而不是进程登记表：`runRegistry` 是**每 worker 一份**（PM2 下 2 个 worker 互不可见），
     * 而"两个标签页同时问同一个会话"最可能正好落到不同 worker——用进程内表会得到"没有并发"的假读数。
     *
     * **投影必须包含判定要读的每一个字段**（`messageCode`、`insertTime`）。
     * 这不是套话：`listAbandoned` 就曾经少投影了 `progress`，于是回填整条链路看起来一切正常、
     * 实际一条都不处理。这里少投影 `insertTime` 的话，症状会是"永远只记录、从不拒绝"，
     * 因为 `decideOverlap` 拿不到时间会走 `unreadable-time` 放行分支——由
     * `test/services/core/session/runOverlapWiring.test.js` 把这条约束钉住。
     */
    async findOpenRun({conversationCode = '', excludeMessageCode = ''} = {}) {
        if (!conversationCode) {
            return null
        }
        const filter = {conversationCode, progress: LEDGER_PROGRESS.PROCESSING}
        if (excludeMessageCode) {
            filter.messageCode = {$ne: excludeMessageCode}
        }
        const row = await LlmUsage
            .findOne(filter, {messageCode: 1, insertTime: 1, updateTime: 1})
            .sort({insertTime: -1})
            .lean()
            .exec()
        // updateTime 供队列第二入口判心跳新鲜（decideQueueOnStaleOpenRun）；投影少这键=心跳恒 unknown、入口恒放行
        return row ? {messageCode: row.messageCode, insertTime: row.insertTime, updateTime: row.updateTime} : null
    }

    /**
     * @description /stop 的归属核验读行：只认"仍在途"的行（终态行不该再被停第二次）
     * @param {String} messageCode run 标识
     * @returns {Promise<Object|null>} {messageCode, userCode} 或 null
     */
    async findProcessingByMessageCode(messageCode) {
        if (!messageCode) {
            return null
        }
        const row = await LlmUsage
            .findOne({messageCode: String(messageCode), progress: LEDGER_PROGRESS.PROCESSING}, {userCode: 1})
            .lean()
            .exec()
        return row ? {messageCode: String(messageCode), userCode: row.userCode || ''} : null
    }

    /**
     * @description 在途刷新：每次真正发起上游调用时把累计计数写回去
     * @param {Object} info 含 messageCode 与本 run 累计值
     * @returns {Promise<Object|null>} 更新后的记录
     * @description
     * **只更新计数字段、不碰 `progress`**（这里显式 delete 掉）：
     * 进度状态归收尾写管，两处都能写就会互相覆盖，最后谁赢取决于时序——那正是 §2E-2"两份同值分家"的形状。
     */
    async touchInflight(info = {}) {
        if (!info.messageCode) {
            throw new Error('messageCode 不能为空')
        }
        const {messageCode, ...rest} = info
        delete rest.progress
        return await LlmUsage.findOneAndUpdate(
            {messageCode},
            {$set: {...rest, updateTime: new Date()}},
            {new: true},
        )
    }

    /**
     * @description 原子认领一条遗弃行（回填的前置闸门）
     * @param {Object} params 参数
     * @param {String} params.messageCode 本轮标识
     * @param {Number} [params.olderThanMs] 心跳阈值
     * @param {Function} [params.now] 时间源
     * @returns {Promise<Boolean>} 本次是否认领成功
     * @description
     * 只有把 `progress` 从 `processing` 改成 `abort` 的那个调用方返回 true。
     * **为什么必须先认领再写档案**：多进程（两个 pod、或 cron 与人工回填同时跑）下，
     * 先写档案会产出两条同 `messageCode` 的档案——重复档案同时污染历史与记忆采集，
     * 而 `messageCode` 上没有唯一索引可以兜底。认领用同一条心跳判据（`abandonedQuery`），
     * 所以"还没判死"的行不会被抢走。
     *
     * 代价要写明：认领后写档前进程崩了，这条会变成"账本 abort、档案没有"。
     * 窗口是毫秒级，失败方会把 `messageCode` 留在日志里便于人工补——比写重复行的后果轻。
     */
    async claimAbandoned({messageCode, olderThanMs = DEFAULT_OLDER_THAN_MS, now = Date.now} = {}) {
        if (!messageCode) {
            throw new Error('messageCode 不能为空')
        }
        const r = await LlmUsage.updateOne(
            {...abandonedQuery({olderThanMs, now}), messageCode},
            {$set: {progress: 'abort', updateTime: new Date()}},
        )
        return (r?.modifiedCount ?? 0) === 1
    }

    /**
     * @description 把仍在中途的账本行原子收尾成给定终态（认领不到就说明别人已经写完或已是终态）
     * @param {Object} params 参数
     * @param {String} params.messageCode 本轮标识
     * @param {String} params.progress 目标终态（finish/abort/error）
     * @param {Object} [params.patch] 一并写入的字段（如 latencyMs）
     * @returns {Promise<Boolean>} 本次是否由我改成
     * @description
     * filter 里带着 `progress: processing` 是这条方法存在的全部理由：
     * 路由补写档案与 run 自己的收尾、与回填的 `claimAbandoned` **可能同时在动同一行**。
     * 先读后写会覆盖（把人家刚写的 finish 改回 error），而条件更新只有"抢到的人说话"这一种结果。
     *
     * 也正因为带条件，返回 false 不是失败：它说的是"这行已经不需要我收尾了"，调用方应当只记日志、不重试。
     */
    async finalizeIfProcessing({messageCode, progress, patch = {}} = {}) {
        if (!progress) {
            throw new Error('progress 不能为空（收尾必须给终态）')
        }
        /** 判据在 `finalizeFilter`（纯函数、有穷举用例）：这里只负责执行，条件不在这里拼 */
        const r = await LlmUsage.updateOne(
            finalizeFilter({messageCode}),
            {$set: {progress, ...patch, updateTime: new Date()}},
        )
        return (r?.modifiedCount ?? 0) === 1
    }

    /**
     * @description 查"被遗弃的 run"：progress 仍是从中、且早已不再刷新
     * @param {Object} params 参数
     * @param {Number} [params.olderThanMs] 多久没更新算遗弃（**必须大于一次正常 run 的墙钟上限**，否则把在途误判成损失）
     * @param {Number} [params.limit] 条数上限
     * @param {Function} [params.now] 时间源（测试注入用）
     * @returns {Promise<Object[]>} 未完成行
     * @description
     * 这是"发版到底丢了几轮"的**唯一可查口径**。v1.32 之前只能靠探针日志数（而我数错了两回），
     * 因为损失的 run 不留任何记录；有了它，PR-E 的恢复扫描和成本对账才第一次有数据源。
     * 默认 10 分钟的依据：实测 run 墙钟 2.3s / 10.2s / 24.0s、历史最长 31.2s，留一个量级的余量。
     */
    async listAbandoned({olderThanMs = DEFAULT_OLDER_THAN_MS, limit = 200, now = Date.now} = {}) {
        /**
         * 查询条件由 policy 生成，**不在这里重写判断**。
         * 一旦 dac 写一份、测试再手写一份，两者漂移时测试会去验证一个已经失效的口径；
         * 现在 dac 与用例共用同一个函数，规则只存在一份。
         */
        return await LlmUsage.find(abandonedQuery({olderThanMs, now}))
            .select(LIST_ABANDONED_SELECT)
            .lean()
            .limit(limit)
            .exec()
    }
    /**
     * @description 每 run 模型调用次数的分布（G-6 要的"循环告警基线"）
     * @param {Object} [match] 额外过滤条件（如 channel/day）
     * @param {Number} [limit] 样本上限
     * @returns {Promise<{n: Number, median: Number|null, p95: Number|null, max: Number|null, histogram: Object[], warnRuns: Number, noUsageRuns: Number}>} 分布
     * @description
     * 中位数单独算而不用 `$median`（Mongo 版本兼容性差），做法是取回排序后的数组在内存里定位——
     * 账本一行几百字节，十万行也只是几十 MB，比在聚合里做 `$bucket` 更可控。
     */
    async callCountDistribution(match = {}, limit = 100000) {
        const rows = await LlmUsage.find(match)
            .select({modelCalls: 1, callAlert: 1, hasUsage: 1})
            .lean()
            .limit(limit)
            .exec()
        const counts = (rows || []).map(r => Number(r.modelCalls) || 0).sort((a, b) => a - b)
        const n = counts.length
        if (!n) {
            return {n: 0, median: null, p95: null, max: null, histogram: [], warnRuns: 0, noUsageRuns: 0}
        }
        const at = (q) => counts[Math.min(n - 1, Math.floor(q * n))]
        const buckets = new Map()
        counts.forEach(c => buckets.set(c, (buckets.get(c) || 0) + 1))
        return {
            n,
            median: at(0.5),
            p95: at(0.95),
            max: counts[n - 1],
            histogram: [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([calls, cnt]) => ({calls, runs: cnt})),
            warnRuns: rows.filter(r => r.callAlert && r.callAlert !== 'ok').length,
            /** 没取到 usage 的 run：账本的可信度指标，绝不能默认当成 0 */
            noUsageRuns: rows.filter(r => !r.hasUsage).length,
        }
    }

    /**
     * @description 每 run token 数的分布（主指标是非缓存输入 token，D41）
     * @param {Object} [match] 额外过滤条件
     * @param {Number} [limit] 样本上限
     * @returns {Promise<{n: Number, sumBillablePrompt: Number, sumCompletion: Number, avgBillablePrompt: Number|null, avgCompletion: Number|null, avgCalls: Number|null, cacheReadTotal: Number}>} 汇总
     */
    async tokenSummary(match = {}, limit = 100000) {
        const rows = await LlmUsage.find(match)
            .select({modelCalls: 1, billablePromptTokens: 1, completionTokens: 1, cachedTokens: 1, hasUsage: 1})
            .lean()
            .limit(limit)
            .exec()
        const list = (rows || []).filter(r => r.hasUsage)
        const n = list.length
        if (!n) {
            return {n: 0, sumBillablePrompt: 0, sumCompletion: 0, avgBillablePrompt: null, avgCompletion: null, avgCalls: null, cacheReadTotal: 0}
        }
        const sum = (key) => list.reduce((acc, r) => acc + (Number(r[key]) || 0), 0)
        return {
            n,
            sumBillablePrompt: sum('billablePromptTokens'),
            sumCompletion: sum('completionTokens'),
            avgBillablePrompt: Math.round(sum('billablePromptTokens') / n),
            avgCompletion: Math.round(sum('completionTokens') / n),
            avgCalls: Number((sum('modelCalls') / n).toFixed(2)),
            cacheReadTotal: sum('cachedTokens'),
        }
    }

    /**
     * @description 用量看板分组聚合（A-08）：按 day/channel/llmModel/userCode 之一分组求和
     * @param {Object} [params] {match 过滤条件, groupBy 分组维度（白名单）, limit 截断（0=不限）}
     * @returns {Promise<Object[]>} $group 行（_id=维度值；creditsUnpriced/creditsPricedTrue 供三值归约）
     * @description
     * 只允许四个白名单维度（维度名直接拼 `$` 表达式，不能收外部串）；
     * 口径（补零/三值归约/排序）归 usageBoard 纯函数，这里只出原始求和。
     */
    async groupUsage({match = {}, groupBy = 'channel', limit = 0} = {}) {
        const allowed = ['day', 'channel', 'llmModel', 'userCode']
        if (!allowed.includes(groupBy)) {
            throw new Error('用量看板不支持的分组维度')
        }
        const group = {
            _id: '$' + groupBy,
            runs: {$sum: 1},
            modelCalls: {$sum: '$modelCalls'},
            promptTokens: {$sum: '$promptTokens'},
            completionTokens: {$sum: '$completionTokens'},
            totalTokens: {$sum: '$totalTokens'},
            cachedTokens: {$sum: '$cachedTokens'},
            billablePromptTokens: {$sum: '$billablePromptTokens'},
            reasoningTokens: {$sum: '$reasoningTokens'},
            credits: {$sum: '$credits'},
            creditsUnpriced: {$sum: {$cond: [{$eq: ['$creditsPriced', false]}, 1, 0]}},
            creditsPricedTrue: {$sum: {$cond: [{$eq: ['$creditsPriced', true]}, 1, 0]}},
        }
        if (groupBy === 'userCode') {
            group.lastDay = {$max: '$day'}
        }
        const pipeline = [{$match: match}, {$group: group}, {$sort: {totalTokens: -1, runs: -1, _id: 1}}]
        if (Number(limit) > 0) pipeline.push({$limit: Number(limit)})
        return await LlmUsage.aggregate(pipeline)
    }
}

export default new LlmUsageDac(LlmUsage)
