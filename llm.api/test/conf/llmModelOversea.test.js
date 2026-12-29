/**
 * @fileOverview 海外族（oversea / oversea_image）档位配置：中转站 oversea-* 模型接入
 */
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {relayModels, listModelGroups, resolveModelKey} from '../../conf/llmModel.js'

const OVERSEA = [
    ['relay_oversea_pro', 'oversea-pro', 'pro', 'oversea'],
    ['relay_oversea_flash', 'oversea-flash', 'flash', 'oversea'],
    ['relay_oversea_low', 'oversea-low', 'low', 'oversea'],
    ['relay_oversea_image_pro', 'oversea-image-pro', 'pro', 'oversea_image'],
    ['relay_oversea_image_flash', 'oversea-image-flash', 'flash', 'oversea_image'],
    ['relay_oversea_image_low', 'oversea-image-low', 'low', 'oversea_image'],
]

test('oversea 族与 oversea_image 族六档：key/真实模型名/族/档位一致', () => {
    for (const [key, model, tier, family] of OVERSEA) {
        const m = relayModels[key]
        assert.ok(m, `缺档位 ${key}`)
        assert.equal(m.key, key)
        assert.equal(m.model, model)
        assert.equal(m.tier, tier)
        assert.equal(m.family, family)
        assert.equal(m.vision, false, `${key} 不是吃图视觉族`)
        assert.equal(m.baseURL, relayModels.relay_common_pro.baseURL, `${key} 应走同一个中转站`)
        assert.equal(m.apiKey, relayModels.relay_common_pro.apiKey, `${key} 应复用同一个中转站 key`)
    }
})

test('listModelGroups 按族分组包含 oversea 与 oversea_image，各三档', () => {
    const groups = listModelGroups()
    for (const family of ['oversea', 'oversea_image']) {
        const g = groups.find((x) => x.family === family)
        assert.ok(g, `缺族 ${family}`)
        assert.equal(g.models.length, 3)
        assert.deepEqual(g.models.map((x) => x.tier), ['pro', 'flash', 'low'])
    }
})

test('relay_oversea_* 可直接作为 llmModel 解析，不被回落默认', () => {
    assert.equal(resolveModelKey('relay_oversea_pro'), 'relay_oversea_pro')
    assert.equal(resolveModelKey('relay_oversea_image_flash'), 'relay_oversea_image_flash')
})
