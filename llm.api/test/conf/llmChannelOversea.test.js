/**
 * @fileOverview 海外设计助手频道配置单测（A-09）：cw2pc_design_oversea 存在、档位合法、选档优先级
 * @module test/conf/llmChannelOversea
 */
import {test} from 'node:test'
import assert from 'node:assert/strict'
import llmChannelDataSet, {getConfiguredChannels, validateChannelModels} from '../../conf/llmChannel.js'
import {relayModels, pickModelKey} from '../../conf/llmModel.js'

test('cw2pc_design_oversea 频道在册：文本档走海外族 Pro、带图档仍为视觉族 Pro', () => {
    assert.ok(getConfiguredChannels().includes('cw2pc_design_oversea'))
    const cfg = llmChannelDataSet.cw2pc_design_oversea
    assert.equal(cfg.model, 'relay_oversea_pro')
    assert.equal(relayModels[cfg.model].family, 'oversea')
    assert.equal(cfg.visionModel, 'relay_qwen_vl_pro')
    assert.equal(relayModels[cfg.visionModel].vision, true)
    assert.equal(cfg.enableMcp, false)
    assert.equal(cfg.skills?.enabled, false)
    assert.equal(typeof cfg.sysPrompt, 'string')
    assert.ok(cfg.sysPrompt.length > 20)
})

test('cw2pc_design_oversea 与 cw2pc_design 同提示词（共用一份原文）', () => {
    assert.equal(llmChannelDataSet.cw2pc_design_oversea.sysPrompt, llmChannelDataSet.cw2pc_design.sysPrompt)
})

test('频道档位校验门通过（validateChannelModels 无异常项）', () => {
    assert.deepEqual(validateChannelModels(), [])
})

test('选档：海外频道文本选 relay_oversea_pro，带图选 visionModel，显式 llmModel 优先', () => {
    const channelConfig = llmChannelDataSet.cw2pc_design_oversea
    assert.equal(pickModelKey({channelConfig}), 'relay_oversea_pro')
    assert.equal(pickModelKey({channelConfig, hasInputs: true}), 'relay_qwen_vl_pro')
    assert.equal(pickModelKey({llmModel: 'relay_oversea_flash', channelConfig}), 'relay_oversea_flash')
    assert.equal(pickModelKey({llmModel: 'relay_oversea_image_flash', channelConfig}), 'relay_oversea_image_flash')
})
