/**
 * @fileOverview 用量看板路由闸门（A-08）：无身份 401、非法窗口 400（校验在触库前拦下）
 * @module test/routes/usage
 */
import {test} from 'node:test'
import * as assert from 'node:assert'
import {build} from '../helper.js'

const ui = Buffer.from(JSON.stringify({userCode: 'sim-usage', realName: '路由测试'})).toString('base64')

test('/core/usage/my/summary 无身份 ? 401 且不带出任何数据', async (t) => {
    const app = await build(t)
    const res = await app.inject({method: 'POST', url: '/core/usage/my/summary', payload: {}})
    assert.equal(res.statusCode, 401, `应 401，实得 ${res.statusCode}: ${res.payload}`)
    const body = JSON.parse(res.payload)
    assert.equal(body.data, undefined, '401 响应不应带出数据')
})

test('/core/usage/admin/summary 无身份 ? 401', async (t) => {
    const app = await build(t)
    const res = await app.inject({method: 'POST', url: '/core/usage/admin/summary', payload: {}})
    assert.equal(res.statusCode, 401, `应 401，实得 ${res.statusCode}: ${res.payload}`)
    assert.equal(JSON.parse(res.payload).data, undefined)
})

test('/core/usage/my/summary days 越界 ? 400 校验拒（不触库）', async (t) => {
    const app = await build(t)
    for (const days of [0, 32, -1]) {
        const res = await app.inject({method: 'POST', url: '/core/usage/my/summary', headers: {'user-info': ui}, payload: {days}})
        assert.equal(res.statusCode, 400, `days=${days} 应 400，实得 ${res.statusCode}: ${res.payload}`)
    }
})

test('/core/usage/admin/summary days 越界 ? 400 校验拒（不触库）', async (t) => {
    const app = await build(t)
    const res = await app.inject({method: 'POST', url: '/core/usage/admin/summary', headers: {'user-info': ui}, payload: {days: 99}})
    assert.equal(res.statusCode, 400, `应 400，实得 ${res.statusCode}: ${res.payload}`)
})
