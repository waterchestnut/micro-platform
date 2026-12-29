/**
 * @fileOverview AI 用量看板聚合纯函数单测（A-08，离线可跑）
 * @module test/services/usageBoard
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
    usageDayRange, normalizeSums, shapeBoard, shapePlatformBoard, collectMyUsage, collectPlatformUsage,
} from '../../services/core/usageBoardPure.js'

test('usageDayRange：窗口日界含端点、按 UTC 日口径、越界夹取', () => {
    const fixed = new Date('2026-12-29T15:30:00Z')
    const r = usageDayRange(7, fixed)
    assert.equal(r.days, 7)
    assert.equal(r.today, '2026-12-29')
    assert.equal(r.since, '2026-12-23')
    assert.equal(r.dayList.length, 7)
    assert.equal(r.dayList[0], '2026-12-23')
    assert.equal(r.dayList[6], '2026-12-29')
    const m = usageDayRange(3, new Date('2026-03-01T00:00:00Z'))
    assert.deepEqual(m.dayList, ['2026-02-27', '2026-02-28', '2026-03-01'])
    assert.equal(usageDayRange(undefined, fixed).days, 7)
    assert.equal(usageDayRange('abc', fixed).days, 7)
    assert.equal(usageDayRange(0, fixed).days, 7)
    assert.equal(usageDayRange(999, fixed).days, 31)
    assert.equal(usageDayRange(-3, fixed).days, 7)
    assert.equal(usageDayRange(0.5, fixed).days, 7)
})

test('normalizeSums：credits 三值语义（有未计价=false，全计价=true，无数据=null）', () => {
    const unpriced = normalizeSums({runs: 2, modelCalls: 3, totalTokens: 100, credits: 50, creditsUnpriced: 1, creditsPricedTrue: 1})
    assert.equal(unpriced.runs, 2)
    assert.equal(unpriced.totalTokens, 100)
    assert.equal(unpriced.credits, 50)
    assert.equal(unpriced.creditsPriced, false)
    assert.equal('creditsUnpriced' in unpriced, false)
    assert.equal('creditsPricedTrue' in unpriced, false)
    assert.equal(normalizeSums({runs: 3, credits: 5, creditsUnpriced: 0, creditsPricedTrue: 3}).creditsPriced, true)
    assert.equal(normalizeSums({runs: 0}).creditsPriced, null)
    assert.equal(normalizeSums({}).runs, 0)
    assert.equal(normalizeSums({runs: 'x', totalTokens: null, credits: 'abc'}).totalTokens, 0)
})

test('shapeBoard：日序列补零、按天升序、合计与分组排序', () => {
    const range = usageDayRange(3, new Date('2026-12-29T10:00:00Z'))
    const dailyRaw = [
        {_id: '2026-12-29', runs: 2, modelCalls: 2, totalTokens: 200, billablePromptTokens: 150, completionTokens: 50, credits: 20, creditsUnpriced: 2, creditsPricedTrue: 0},
        {_id: '2026-12-27', runs: 1, modelCalls: 1, totalTokens: 50, billablePromptTokens: 40, completionTokens: 10, credits: 5, creditsUnpriced: 0, creditsPricedTrue: 1},
    ]
    const channelRaw = [
        {_id: 'cw2pc_design', runs: 2, modelCalls: 2, totalTokens: 200, credits: 20, creditsUnpriced: 2, creditsPricedTrue: 0},
        {_id: 'other', runs: 1, modelCalls: 1, totalTokens: 50, credits: 5, creditsUnpriced: 0, creditsPricedTrue: 1},
    ]
    const modelRaw = [
        {_id: 'qwen-max', runs: 3, modelCalls: 3, totalTokens: 250, credits: 25, creditsUnpriced: 2, creditsPricedTrue: 1},
    ]
    const b = shapeBoard({dailyRaw, channelRaw, modelRaw, range})
    assert.equal(b.days, 3)
    assert.equal(b.since, '2026-12-27')
    assert.equal(b.today, '2026-12-29')
    assert.deepEqual(b.daily.map(d => d.day), ['2026-12-27', '2026-12-28', '2026-12-29'])
    assert.equal(b.daily[1].runs, 0)
    assert.equal(b.daily[1].totalTokens, 0)
    assert.equal(b.daily[2].runs, 2)
    assert.equal(b.totals.runs, 3)
    assert.equal(b.totals.totalTokens, 250)
    assert.equal(b.totals.credits, 25)
    assert.equal(b.totals.creditsPriced, false)
    assert.equal(b.byChannel.length, 2)
    assert.equal(b.byChannel[0].channel, 'cw2pc_design')
    assert.equal(b.byChannel[1].channel, 'other')
    assert.equal(b.byChannel[0].totalTokens, 200)
    assert.equal(b.byModel.length, 1)
    assert.equal(b.byModel[0].llmModel, 'qwen-max')
})

test('shapeBoard：空分组不抛错，全零日序列仍完整', () => {
    const range = usageDayRange(2, new Date('2026-12-29T10:00:00Z'))
    const b = shapeBoard({dailyRaw: [], channelRaw: [], modelRaw: [], range})
    assert.equal(b.totals.runs, 0)
    assert.equal(b.totals.creditsPriced, null)
    assert.equal(b.daily.length, 2)
    assert.deepEqual(b.byChannel, [])
    assert.deepEqual(b.byModel, [])
})

test('shapeBoard：分组缺名归为「未标注」，同量按名称稳定排序', () => {
    const range = usageDayRange(1, new Date('2026-12-29T10:00:00Z'))
    const b = shapeBoard({
        dailyRaw: [],
        channelRaw: [{_id: '', runs: 1, totalTokens: 10}, {_id: 'b', runs: 1, totalTokens: 10}, {_id: 'a', runs: 1, totalTokens: 10}],
        modelRaw: [], range,
    })
    assert.deepEqual(b.byChannel.map(x => x.channel), ['a', 'b', '未标注'])
})

test('shapePlatformBoard：按用户排序 + 截断 topN + userCount 保留全量', () => {
    const range = usageDayRange(1, new Date('2026-12-29T10:00:00Z'))
    const userRaw = [
        {_id: 'u1', runs: 1, totalTokens: 10, lastDay: '2026-12-29'},
        {_id: 'u2', runs: 2, totalTokens: 300, lastDay: '2026-12-28'},
        {_id: 'u3', runs: 1, totalTokens: 50},
    ]
    const b = shapePlatformBoard({dailyRaw: [], channelRaw: [], modelRaw: [], userRaw, range, topUsers: 2})
    assert.equal(b.userCount, 3)
    assert.equal(b.byUser.length, 2)
    assert.equal(b.byUser[0].userCode, 'u2')
    assert.equal(b.byUser[0].lastDay, '2026-12-28')
    assert.equal(b.byUser[1].userCode, 'u3')
    assert.equal('lastDay' in b.byUser[1], false, '无 lastDay 的原始行不输出空字段')
    const big = Array.from({length: 60}, (_, i) => ({_id: 'x' + i, runs: 1, totalTokens: 60 - i}))
    assert.equal(shapePlatformBoard({dailyRaw: [], channelRaw: [], modelRaw: [], userRaw: big, range, topUsers: 99}).byUser.length, 50)
    assert.equal(shapePlatformBoard({dailyRaw: [], channelRaw: [], modelRaw: [], userRaw: big, range}).byUser.length, 20)
})

test('collectMyUsage：只查本人、带日窗过滤、返回看板；无身份返回 null', async () => {
    const calls = []
    const dac = {
        groupUsage: async ({match, groupBy}) => {
            calls.push({match, groupBy})
            return groupBy === 'day'
                ? [{_id: '2026-12-29', runs: 1, totalTokens: 100, credits: 1, creditsUnpriced: 0, creditsPricedTrue: 1}]
                : []
        },
    }
    const now = new Date('2026-12-29T10:00:00Z')
    const b = await collectMyUsage('u1', {days: 3}, {dac, now})
    assert.equal(b.daily.length, 3)
    assert.equal(b.totals.runs, 1)
    assert.equal(b.totals.creditsPriced, true)
    assert.equal(calls.length, 3)
    for (const c of calls) {
        assert.equal(c.match.userCode, 'u1')
        assert.deepEqual(c.match.day, {$gte: '2026-12-27', $lte: '2026-12-29'})
    }
    assert.deepEqual(calls.map(c => c.groupBy).sort(), ['channel', 'day', 'llmModel'])
    assert.equal(await collectMyUsage('', {days: 3}, {dac, now}), null)
    assert.equal(await collectMyUsage('u1', {days: 3}, {}), null)
})

test('collectPlatformUsage：平台聚合带上 channel/userCode 过滤条件并产出按用户榜', async () => {
    const calls = []
    const dac = {
        groupUsage: async ({match, groupBy, limit}) => {
            calls.push({match, groupBy, limit})
            if (groupBy === 'userCode') return [{_id: 'u9', runs: 2, totalTokens: 80, lastDay: '2026-12-29'}]
            return []
        },
    }
    const now = new Date('2026-12-29T10:00:00Z')
    const b = await collectPlatformUsage({days: 2, channel: 'cw2pc_design', userCode: 'u9'}, {dac, now})
    assert.equal(b.days, 2)
    assert.equal(b.userCount, 1)
    assert.equal(b.byUser[0].userCode, 'u9')
    for (const c of calls) {
        assert.equal(c.match.channel, 'cw2pc_design')
        assert.equal(c.match.userCode, 'u9')
        assert.equal(c.match.day.$gte, '2026-12-28')
    }
    assert.ok(calls.some(c => c.groupBy === 'userCode'))
})

test('collectPlatformUsage：两级过滤可空 + 非法 days 被夹取', async () => {
    const calls = []
    const dac = {groupUsage: async (p) => { calls.push(p); return [] }}
    const b = await collectPlatformUsage({days: 99}, {dac, now: new Date('2026-12-29T10:00:00Z')})
    assert.equal(b.days, 31)
    for (const c of calls) {
        assert.equal(c.match.channel, undefined)
        assert.equal(c.match.userCode, undefined)
    }
})
